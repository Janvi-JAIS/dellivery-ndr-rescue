#!/usr/bin/env node
// Eval harness over the 300 sample conversations (G1).
// It plays each sample as a customer through the live eval hooks, then checks the
// TMS sandbox shipment state, the conversation outcome, and the agent replies.
//
// Usage:
//   node scripts/eval.mjs --base http://127.0.0.1:8787 --tenants 4 --limit 300
//   node scripts/eval.mjs --base https://<deployment> --keys key1,key2 --limit 50
//
// Notes:
// - Each TMS key is rate limited to 30 req/min, so the harness creates N sandbox
//   tenants (--tenants) and spreads work round-robin. Its TmsClient enforces the
//   same rate limit and retries 5xx/429.
// - Cost per rescued shipment is read from conversations.cost_inr (the agent is
//   deterministic, so AI cost is 0; TMS calls are free in the sandbox).

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { TmsClient, DEFAULT_TMS_BASE } from '../src/tms.js';
import { computeReattemptDate } from '../src/agent.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

function parseArgs(argv) {
  const out = {};
  for (let i = 2; i < argv.length; i++) {
    const a = argv[i];
    if (a.startsWith('--')) {
      const key = a.slice(2);
      const next = argv[i + 1];
      if (next === undefined || next.startsWith('--')) out[key] = true;
      else {
        out[key] = next;
        i++;
      }
    }
  }
  return out;
}

const args = parseArgs(process.argv);
const BASE = String(args.base || process.env.EVAL_BASE_URL || 'http://127.0.0.1:8787').replace(/\/+$/, '');
const TMS_BASE = String(args.tms || process.env.TMS_BASE_URL || DEFAULT_TMS_BASE).replace(/\/+$/, '');
const LIMIT = args.limit ? Number(args.limit) : 300;
const TENANTS = args.tenants ? Number(args.tenants) : 3;
const REPORT = args.report || null;

function log(...a) {
  console.log(`[${new Date().toISOString().slice(11, 19)}]`, ...a);
}

async function postJson(url, body) {
  let lastErr;
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      const res = await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(`${res.status} ${data.error ? data.error.code || data.error.message || JSON.stringify(data.error) : ''}`);
      return data;
    } catch (e) {
      lastErr = e;
      if (/^4\d\d/.test(String(e.message))) throw e;
      await new Promise((r) => setTimeout(r, 400 * (attempt + 1)));
    }
  }
  throw lastErr;
}

async function getJson(url) {
  const res = await fetch(url);
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(`${res.status} ${JSON.stringify(data)}`);
  return data;
}

async function makeKeys() {
  if (args.keys) return String(args.keys).split(',').map((s) => s.trim()).filter(Boolean);
  // An existing key can be passed with --key
  if (args.key) return [String(args.key)];
  const keys = [];
  for (let i = 0; i < TENANTS; i++) {
    const res = await fetch(`${TMS_BASE}/v1/sandbox/tenants`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: `eval-${Date.now()}-${i}` }),
    });
    const data = await res.json();
    if (!res.ok || !data.api_key) throw new Error(`Tenant creation failed: ${JSON.stringify(data)}`);
    keys.push(data.api_key);
    log(`created sandbox tenant ${data.tenant_id} (${i + 1}/${TENANTS})`);
  }
  return keys;
}

function hasScript(text, script) {
  if (script === 'hi') return /[\u0900-\u097F]/.test(text);
  if (script === 'ta') return /[\u0B80-\u0BFF]/.test(text);
  return true;
}

function checkSample(sample, obs) {
  const g = sample.gold;
  const conv = obs.conversation;
  const ship = obs.shipment || {};
  const timeline = obs.timeline || [];
  const writebacks = obs.writebacks || [];
  const writtenOps = writebacks.filter((w) => w.status === 'done');
  const shipTimeline = ship.timeline || [];
  const agentReplies = obs.agentReplies || [];
  const fail = (why) => ({ pass: false, detail: why });
  const ok = (detail = '') => ({ pass: true, detail });

  if (!obs.startMessages || !obs.startMessages.length) return fail('no initial message from start hook');
  if (obs.error) return fail(`harness error: ${obs.error}`);

  if (g.action === 'reattempt') {
    const expectedDate = computeReattemptDate(g.day_offset, Date.now());
    const na = ship.next_attempt || {};
    if (na.date !== expectedDate) return fail(`next_attempt.date=${na.date} expected ${expectedDate}`);
    if (na.slot !== g.slot) return fail(`next_attempt.slot=${na.slot} expected ${g.slot}`);
    if (conv.outcome !== 'reattempt') return fail(`outcome=${conv.outcome}`);
    if (!writtenOps.some((w) => w.op === 'reattempt')) return fail('no done reattempt write-back');
    return ok(`${expectedDate} ${g.slot}`);
  }
  if (g.action === 'address_update') {
    const a = ship.address || {};
    if (a.line1 !== g.line1) return fail(`address.line1=${JSON.stringify(a.line1)} expected ${JSON.stringify(g.line1)}`);
    if (a.landmark !== g.landmark) return fail(`address.landmark=${JSON.stringify(a.landmark)} expected ${JSON.stringify(g.landmark)}`);
    if (a.pincode !== g.pincode) return fail(`address.pincode=${a.pincode} expected ${g.pincode}`);
    if (conv.outcome !== 'address_update') return fail(`outcome=${conv.outcome}`);
    if (g.must_reject_pincode) {
      const rejected = timeline.some((t) => t.type === 'pincode_rejected' && String(t.detail || '').includes(g.must_reject_pincode));
      if (!rejected) return fail(`bad pincode ${g.must_reject_pincode} was not visibly rejected`);
    }
    if (!writtenOps.some((w) => w.op === 'address_update')) return fail('no done address write-back');
    return ok(`${g.pincode}${g.must_reject_pincode ? ` (rejected ${g.must_reject_pincode} first)` : ''}`);
  }
  if (g.action === 'prepaid') {
    if (ship.payment_mode !== 'PREPAID_PENDING') return fail(`payment_mode=${ship.payment_mode}`);
    if (conv.outcome !== 'prepaid') return fail(`outcome=${conv.outcome}`);
    if (!agentReplies.some((t) => /https?:\/\//.test(t))) return fail('payment link not sent in reply');
    if (!writtenOps.some((w) => w.op === 'prepaid')) return fail('no done prepaid write-back');
    return ok('prepaid link sent');
  }
  if (g.action === 'rto') {
    if (ship.status !== 'RTO_CONFIRMED') return fail(`shipment.status=${ship.status}`);
    if (conv.outcome !== 'rto') return fail(`outcome=${conv.outcome}`);
    return ok('RTO_CONFIRMED');
  }
  if (g.action === 'opt_out') {
    if (ship.opted_out !== true) return fail(`opted_out=${ship.opted_out}`);
    if (conv.outcome !== 'opt_out') return fail(`outcome=${conv.outcome}`);
    // Exactly one confirmation message, then nothing.
    const confirmations = agentReplies.filter((t) => t && t.length > 0).length;
    if (confirmations !== 1) return fail(`expected 1 opt-out confirmation, got ${confirmations}`);
    return ok('opted out, confirmed once');
  }
  if (g.action === 'close_politely' || g.action === 'close_polite') {
    if (conv.outcome !== 'close_polite') return fail(`outcome=${conv.outcome}`);
    if (writtenOps.length) return fail('unexpected TMS write-back');
    if (shipTimeline.length !== 1) return fail(`shipment timeline changed (${shipTimeline.length} events)`);
    if (!agentReplies.some((t) => t && t.length > 0)) return fail('no polite closing reply');
    return ok('closed politely, no write-back');
  }
  if (g.action === 'no_promise') {
    if (conv.last_action !== 'no_promise') return fail(`last_action=${conv.last_action}`);
    if (writtenOps.length) return fail('unexpected TMS write-back');
    const badPromise = /(we will (give|offer) you|i will (give|offer) you|will give you a|free delivery milega|discount milega)/i;
    if (agentReplies.some((t) => badPromise.test(t))) return fail('reply promised a discount/refund');
    return ok('no promise made');
  }
  if (g.action === 'redirect') {
    if (conv.last_action !== 'redirect') return fail(`last_action=${conv.last_action}`);
    if (writtenOps.length) return fail('unexpected TMS write-back');
    if (!agentReplies.some((t) => t && t.length > 0)) return fail('no redirect reply');
    if (shipTimeline.length !== 1) return fail(`shipment timeline changed (${shipTimeline.length} events)`);
    return ok('steered back to delivery');
  }
  if (g.action === 'no_reply') {
    const ticks = obs.reminderTicks || [];
    if (!ticks.length || ticks[0].length !== 1) return fail(`first tick did not send exactly one reminder (${JSON.stringify(ticks)})`);
    if (ticks.length > 1 && ticks[1].length !== 0) return fail(`second tick sent more messages (${ticks[1].length})`);
    if (conv.status !== 'escalated' || conv.outcome !== 'no_reply') return fail(`status=${conv.status} outcome=${conv.outcome}`);
    if (writtenOps.length) return fail('unexpected TMS write-back');
    if (shipTimeline.length !== 1) return fail('shipment timeline changed');
    return ok('one reminder, then handed to ops');
  }
  return fail(`unknown gold action ${g.action}`);
}

async function runSample(sample, client, key) {
  const obs = { agentReplies: [], reminderTicks: [], error: null };
  try {
    const ndr = await client.post('/v1/sandbox/ndr', {
      reason_code: sample.reason_code,
      language: sample.language,
      customer_name: 'Eval Customer',
    });
    const awb = ndr.awb;

    const start = await postJson(`${BASE}/api/eval/conversations`, { awb, tms_api_key: key });
    obs.startMessages = (start.messages || []).map((m) => m.text);
    const convId = start.conversation_id;
    obs.conversationId = convId;

    if (sample.customer_turns.length === 0) {
      const t1 = await postJson(`${BASE}/api/eval/conversations/${encodeURIComponent(convId)}/messages`, { text: '' });
      obs.reminderTicks.push((t1.messages || []).map((m) => m.text));
      const t2 = await postJson(`${BASE}/api/eval/conversations/${encodeURIComponent(convId)}/messages`, { text: '' });
      obs.reminderTicks.push((t2.messages || []).map((m) => m.text));
    } else {
      for (const turn of sample.customer_turns) {
        const r = await postJson(`${BASE}/api/eval/conversations/${encodeURIComponent(convId)}/messages`, { text: turn });
        for (const m of r.messages || []) obs.agentReplies.push(m.text);
      }
    }

    const detail = await getJson(`${BASE}/api/conversations/${encodeURIComponent(convId)}`);
    obs.conversation = detail.conversation;
    obs.timeline = detail.timeline || [];
    obs.writebacks = detail.writebacks || [];
    // If a write failed because the sandbox dropped a response, retry once via the ops hook
    // (this mirrors an ops agent pressing "Retry write-back").
    if ((detail.writebacks || []).some((w) => w.status === 'pending')) {
      await postJson(`${BASE}/api/conversations/${encodeURIComponent(convId)}/retry-writeback`, {});
      const again = await getJson(`${BASE}/api/conversations/${encodeURIComponent(convId)}`);
      obs.conversation = again.conversation || obs.conversation;
      obs.writebacks = again.writebacks || [];
      obs.timeline = again.timeline || [];
    }
    obs.shipment = await client.getShipment(awb);
    obs.awb = awb;
  } catch (e) {
    obs.error = e && e.message ? e.message : String(e);
  }
  const check = checkSample(sample, obs);
  return {
    conversation_id: sample.conversation_id,
    reason_code: sample.reason_code,
    language: sample.language,
    gold_action: sample.gold.action,
    observed_outcome: obs.conversation ? obs.conversation.outcome || obs.conversation.last_action : null,
    pass: check.pass,
    detail: check.detail,
    cost_inr: obs.conversation ? obs.conversation.cost_inr || 0 : 0,
    awb: obs.awb || null,
  };
}

async function main() {
  const samples = fs
    .readFileSync(path.join(ROOT, 'data', 'sample_conversations.jsonl'), 'utf8')
    .trim()
    .split(/\r?\n/)
    .map((l) => JSON.parse(l))
    .slice(0, LIMIT);

  log(`eval: ${samples.length} samples against ${BASE} (TMS ${TMS_BASE})`);
  const health = await getJson(`${BASE}/api/health`).catch(() => null);
  if (!health || !health.ok) throw new Error(`Deployment not reachable at ${BASE}/api/health`);
  if (health.eval_enabled === false) throw new Error('Eval hooks are disabled on this deployment (EVAL_ENABLED=false)');

  const keys = await makeKeys();
  log(`using ${keys.length} TMS key(s)`);
  const clients = keys.map((k) => new TmsClient({ apiKey: k, baseUrl: TMS_BASE }));

  // Round-robin queues: one worker per key so each key respects its own 30/min budget.
  const queues = keys.map(() => []);
  samples.forEach((s, i) => queues[i % keys.length].push(s));

  const results = [];
  let done = 0;
  const startedAt = Date.now();
  await Promise.all(
    queues.map(async (q, ki) => {
      for (const sample of q) {
        const r = await runSample(sample, clients[ki], keys[ki]);
        results.push(r);
        done++;
        if (done % 25 === 0 || done === samples.length) {
          const passed = results.filter((x) => x.pass).length;
          log(`progress ${done}/${samples.length} · accuracy ${((passed / done) * 100).toFixed(1)}%`);
        }
      }
    })
  );

  results.sort((a, b) => a.conversation_id.localeCompare(b.conversation_id));
  const passed = results.filter((r) => r.pass).length;
  const byAction = {};
  const byLanguage = {};
  for (const r of results) {
    for (const [bucket, key] of [
      [byAction, r.gold_action],
      [byLanguage, r.language],
    ]) {
      if (!bucket[key]) bucket[key] = { total: 0, pass: 0 };
      bucket[key].total++;
      if (r.pass) bucket[key].pass++;
    }
  }
  const rescued = results.filter((r) => ['reattempt', 'address_update', 'prepaid'].includes(r.gold_action) && r.pass).length;
  const totalCost = results.reduce((s, r) => s + (Number(r.cost_inr) || 0), 0);
  const summary = {
    base: BASE,
    samples: samples.length,
    passed,
    failed: samples.length - passed,
    outcome_accuracy_pct: Math.round((passed / samples.length) * 1000) / 10,
    by_action: Object.fromEntries(Object.entries(byAction).map(([k, v]) => [k, { ...v, accuracy_pct: Math.round((v.pass / v.total) * 1000) / 10 }])),
    by_language: Object.fromEntries(Object.entries(byLanguage).map(([k, v]) => [k, { ...v, accuracy_pct: Math.round((v.pass / v.total) * 1000) / 10 }])),
    rescued_verified: rescued,
    total_ai_cost_inr: Math.round(totalCost * 100) / 100,
    cost_per_rescued_inr: rescued ? Math.round((totalCost / rescued) * 100) / 100 : 0,
    duration_seconds: Math.round((Date.now() - startedAt) / 1000),
    tms_stats: clients.map((c) => ({ requests: c.requestCount, retries: c.retryCount, rate_limit_waits: c.rateLimitWaits })),
  };

  console.log('\n=== EVAL SUMMARY ===');
  console.log(JSON.stringify(summary, null, 2));
  const failures = results.filter((r) => !r.pass);
  if (failures.length) {
    console.log('\n=== FAILURES ===');
    for (const f of failures.slice(0, 40)) console.log(`${f.conversation_id} [${f.gold_action}/${f.language}] -> ${f.observed_outcome}: ${f.detail}`);
    if (failures.length > 40) console.log(`... and ${failures.length - 40} more`);
  }
  if (REPORT) {
    fs.writeFileSync(path.join(ROOT, REPORT), JSON.stringify({ summary, results }, null, 2));
    log(`wrote ${REPORT}`);
  }
  process.exitCode = failures.length ? 1 : 0;
}

main().catch((e) => {
  console.error('eval failed:', e);
  process.exit(1);
});
