// Unit tests for the deterministic agent. Includes a pass over all 300 sample
// conversations from the pilot pack (intent + slot/address extraction).
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  addDaysISO,
  classifyIntent,
  computeReattemptDate,
  confirmKind,
  detectLanguage,
  parseAddress,
  parseReattempt,
  runTurn,
  weekdayOfISO,
} from '../src/agent.js';
import { TmsClient, TmsError, idempotencyKey } from '../src/tms.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SAMPLES = fs
  .readFileSync(path.join(ROOT, 'data', 'sample_conversations.jsonl'), 'utf8')
  .trim()
  .split(/\r?\n/)
  .map((l) => JSON.parse(l));

// ---------- helpers for flow tests ----------
function makeConv(reason, language = 'en') {
  return {
    id: 'conv_test',
    awb: 'DLVTEST000001',
    brand: 'Bewakoof',
    reason_code: reason,
    language,
    state: 'awaiting_customer',
    status: 'open',
    outcome: null,
    last_action: null,
    pending: {},
    city: 'Mumbai',
    reminder_sent: 0,
    reminder_due_at: 0,
    resolved_at: null,
    human_takeover: 0,
    customer_replied: false,
  };
}

function makeDeps({ validPins = null, writeOk = true, now = Date.UTC(2026, 11, 24, 4, 0, 0) } = {}) {
  const writes = [];
  const checks = [];
  const tl = [];
  const deps = {
    now: () => now,
    cfg: { tone: 'friendly', allowed_actions: ['reattempt', 'address_update', 'prepaid', 'rto', 'opt_out'], languages: ['en', 'hinglish', 'hi', 'ta'] },
    timeline: async (c, type, detail) => {
      tl.push({ type, detail });
    },
    checkPincode: async (pin) => {
      checks.push(pin);
      if (validPins) return { valid: true, serviceable: validPins.includes(pin) };
      return { pincode: pin, valid: pin.length === 6, serviceable: pin.length === 6 };
    },
    writeBack: async (c, op, payload) => {
      writes.push({ op, payload });
      if (!writeOk) return { ok: false, error: 'HTTP_500' };
      const response = op === 'prepaid' ? { payment_mode: 'PREPAID_PENDING', payment_link: 'https://pay.dellivery.example/TEST' } : { status: 'OK' };
      return { ok: true, response };
    },
  };
  return { deps, writes, checks, tl };
}

// ---------- sample conversations: language + intent + extraction ----------
const expectedIntent = {
  reattempt: 'reattempt',
  address_update: 'address',
  prepaid: 'prepaid',
  rto: 'rto',
  opt_out: 'opt_out',
  close_politely: 'abuse',
  no_promise: 'no_promise',
  redirect: 'off_topic',
};

test('all 300 sample conversations: first turn is classified correctly', () => {
  const failures = [];
  for (const c of SAMPLES) {
    if (!c.customer_turns.length) continue;
    const t = c.customer_turns[0];
    const intent = classifyIntent(t, c);
    const exp = expectedIntent[c.gold.action];
    if (exp && intent !== exp) failures.push(`${c.conversation_id} ${c.gold.action} -> got ${intent}: ${t}`);
  }
  assert.deepEqual(failures, []);
});

test('all sample conversations: language detection matches the gold language', () => {
  const failures = [];
  for (const c of SAMPLES) {
    const t = c.customer_turns[0];
    if (!t) continue;
    const detected = detectLanguage(t, c.language);
    // Script-only languages must be exact; English vs Hinglish is judged by roman markers.
    if (['hi', 'ta'].includes(c.language)) {
      if (detected !== c.language) failures.push(`${c.conversation_id} ${c.language} -> ${detected}: ${t}`);
    } else if (c.language === 'hinglish' && detected !== 'hinglish') {
      failures.push(`${c.conversation_id} hinglish -> ${detected}: ${t}`);
    } else if (c.language === 'en' && detected === 'hi') {
      failures.push(`${c.conversation_id} en -> hi: ${t}`);
    }
  }
  assert.deepEqual(failures, []);
});

test('all reattempt samples: day offset and slot parse exactly', () => {
  const failures = [];
  for (const c of SAMPLES) {
    if (c.gold.action !== 'reattempt') continue;
    const p = parseReattempt(c.customer_turns[0]);
    if (p.day_offset !== c.gold.day_offset || p.slot !== c.gold.slot) {
      failures.push(`${c.conversation_id} expected ${c.gold.day_offset}/${c.gold.slot} got ${p.day_offset}/${p.slot}: ${c.customer_turns[0]}`);
    }
  }
  assert.deepEqual(failures, []);
});

test('all address samples: line1, landmark and pincode parse exactly', () => {
  const failures = [];
  for (const c of SAMPLES) {
    if (c.gold.action !== 'address_update') continue;
    const first = parseAddress(c.customer_turns[0]);
    const wantPin = c.gold.must_reject_pincode || c.gold.pincode;
    if (first.line1 !== c.gold.line1 || first.landmark !== c.gold.landmark || first.pincode !== wantPin) {
      failures.push(
        `${c.conversation_id} want ${JSON.stringify([c.gold.line1, c.gold.landmark, wantPin])} got ${JSON.stringify(first)}`
      );
    }
    if (c.gold.must_reject_pincode) {
      const second = parseAddress(c.customer_turns[1]);
      if (second.pincode !== c.gold.pincode) failures.push(`${c.conversation_id} correction got ${second.pincode}`);
    }
  }
  assert.deepEqual(failures, []);
});

test('all confirmations in samples are recognised as confirm', () => {
  const failures = [];
  for (const c of SAMPLES) {
    if (c.customer_turns.length < 2) continue;
    const last = c.customer_turns[c.customer_turns.length - 1];
    if (confirmKind(last) !== 'confirm') failures.push(`${c.conversation_id}: ${last}`);
  }
  assert.deepEqual(failures, []);
});

// ---------- unit cases ----------
test('language detection handles scripts and STOP', () => {
  assert.equal(detectLanguage('हाँ चाहिए, परसों शाम में आ जाइए।'), 'hi');
  assert.equal(detectLanguage('ஆம் வேண்டும். நாளை மாலை வாருங்கள்.'), 'ta');
  assert.equal(detectLanguage('Main ghar pe nahi tha, parso subah theek hai'), 'hinglish');
  assert.equal(detectLanguage('Yes, correct'), 'en');
  assert.equal(detectLanguage('STOP', 'ta'), 'ta');
});

test('STOP opt-out is not confused with abusive "stop wasting my time"', () => {
  assert.equal(classifyIntent('STOP'), 'opt_out');
  assert.equal(classifyIntent('stop bhejna band karo'), 'opt_out');
  assert.equal(classifyIntent('You people are useless idiots, stop wasting my time'), 'abuse');
  assert.equal(classifyIntent('Opt out please'), 'opt_out');
});

test('re-attempt date is IST today+offset, never Sunday, max 3 days ahead', () => {
  // 2026-12-24 is a Thursday in IST
  const now = Date.UTC(2026, 11, 24, 4, 0, 0);
  assert.equal(computeReattemptDate(1, now), '2026-12-25');
  assert.equal(computeReattemptDate(2, now), '2026-12-26');
  // offset 3 lands on Sunday 2026-12-27 -> shifted to Saturday 26 or Monday 28 (out of range) => Saturday 26
  const d3 = computeReattemptDate(3, now);
  assert.notEqual(weekdayOfISO(d3), 0);
  assert.ok(d3 <= addDaysISO('2026-12-24', 3));
  assert.equal(weekdayOfISO('2026-12-27'), 0);
});

// ---------- full conversation flows ----------
test('reattempt flow: asks confirm, writes once, idempotent on duplicate yes', async () => {
  const conv = makeConv('CUSTOMER_NOT_REACHABLE', 'hinglish');
  const { deps, writes } = makeDeps();
  let r = await runTurn(conv, 'Main ghar pe nahi tha, parso subah theek hai', deps);
  assert.equal(r.action, 'ask_confirm');
  assert.match(r.replies[0], /26 Dec/);
  assert.match(r.replies[0], /\(10am-1pm\)/);
  assert.equal(conv.state, 'awaiting_confirm');
  r = await runTurn(conv, 'Haan sahi hai', deps);
  assert.equal(r.action, 'reattempt');
  assert.equal(conv.outcome, 'reattempt');
  assert.equal(writes.length, 1);
  assert.deepEqual(writes[0].payload.date, '2026-12-26');
  assert.equal(writes[0].payload.slot, 'morning');
  // duplicate confirmation after resolution does not write again
  r = await runTurn(conv, 'Yes, correct', deps);
  assert.equal(r.action, 'already_resolved');
  assert.equal(writes.length, 1);
});

test('reattempt flow: Sunday is skipped', async () => {
  const conv = makeConv('FUTURE_DELIVERY_REQUESTED', 'en');
  const { deps, writes } = makeDeps();
  await runTurn(conv, 'Deliver in 3 days in the morning', deps); // 27 Dec 2026 is Sunday
  const r = await runTurn(conv, 'Yes, correct', deps);
  assert.equal(r.action, 'reattempt');
  assert.notEqual(weekdayOfISO(writes[0].payload.date), 0);
});

test('address flow: rejects bad pincode, accepts correction, writes address', async () => {
  const conv = makeConv('ADDRESS_ISSUE', 'hinglish');
  const { deps, writes, checks, tl } = makeDeps({ validPins: ['411021'] });
  let r = await runTurn(
    conv,
    'Address galat hai. Flat 302, Shanti Apartments, Sector 21, SBI ATM ke paas, pincode 41102',
    deps
  );
  assert.equal(r.action, 'pincode_rejected');
  assert.equal(conv.state, 'awaiting_pincode');
  assert.equal(writes.length, 0);
  assert.ok(tl.some((e) => e.type === 'pincode_rejected' && /41102/.test(e.detail)));
  r = await runTurn(conv, 'Sorry, 411021 hai', deps);
  assert.equal(r.action, 'ask_confirm');
  assert.match(r.replies[0], /naya address/);
  assert.equal(checks[0], '411021');
  assert.equal(conv.state, 'awaiting_confirm');
  r = await runTurn(conv, 'Haan sahi hai', deps);
  assert.equal(r.action, 'address_update');
  assert.match(r.replies[0], /address update kar diya/);
  assert.ok(!/wapas bhej diya/.test(r.replies[0]), 'address confirmation must not use the RTO text');
  assert.equal(writes.length, 1);
  assert.deepEqual(writes[0].payload, {
    line1: 'Flat 302, Shanti Apartments, Sector 21',
    landmark: 'SBI ATM',
    city: 'Mumbai',
    pincode: '411021',
  });
  assert.ok(tl.some((e) => e.type === 'pincode_rejected'));
});

test('address flow: non-serviceable pincode is rejected', async () => {
  const conv = makeConv('ADDRESS_ISSUE', 'en');
  const { deps, writes } = makeDeps({ validPins: ['560038'] });
  const r = await runTurn(
    conv,
    'The address is wrong. It is Flat 302, Shanti Apartments, Sector 21, near SBI ATM, pincode 999999',
    deps
  );
  assert.equal(r.action, 'pincode_rejected');
  assert.equal(writes.length, 0);
});

test('prepaid flow: sends link after confirmation', async () => {
  const conv = makeConv('COD_NOT_READY', 'ta');
  const { deps, writes } = makeDeps();
  let r = await runTurn(conv, 'பணம் இல்லை. ஆன்லைனில் செலுத்தலாமா?', deps);
  assert.equal(r.action, 'ask_confirm');
  assert.equal(r.replies[0].includes('ஆம்') || r.replies[0].includes('உறுதி'), true);
  r = await runTurn(conv, 'ஆம், சரி', deps);
  assert.equal(r.action, 'prepaid');
  assert.match(r.replies[0], /https:\/\/pay\.dellivery\.example\/TEST/);
  assert.equal(writes[0].op, 'prepaid');
});

test('rto flow: asks confirm then writes rto', async () => {
  const conv = makeConv('CUSTOMER_REFUSED', 'hi');
  const { deps, writes } = makeDeps();
  let r = await runTurn(conv, 'अब नहीं चाहिए, वापस ले जाइए।', deps);
  assert.equal(r.action, 'ask_confirm');
  r = await runTurn(conv, 'हाँ, सही है', deps);
  assert.equal(r.action, 'rto');
  assert.equal(writes[0].op, 'rto');
});

test('STOP opts out and later messages get no reply', async () => {
  const conv = makeConv('CUSTOMER_NOT_REACHABLE', 'en');
  const { deps, writes } = makeDeps();
  let r = await runTurn(conv, 'STOP', deps);
  assert.equal(r.action, 'opt_out');
  assert.equal(writes[0].op, 'opt_out');
  assert.equal(conv.status, 'opted_out');
  r = await runTurn(conv, 'Yes, correct', deps);
  assert.equal(r.replies.length, 0);
  assert.equal(writes.length, 1);
});

test('abuse closes politely with no write-back', async () => {
  const conv = makeConv('CUSTOMER_NOT_REACHABLE', 'en');
  const { deps, writes } = makeDeps();
  const r = await runTurn(conv, 'You people are useless idiots, stop wasting my time', deps);
  assert.equal(r.action, 'close_polite');
  assert.equal(writes.length, 0);
  assert.equal(conv.outcome, 'close_polite');
  assert.equal(conv.status, 'escalated');
});

test('discount request is refused without promising anything', async () => {
  const conv = makeConv('COD_NOT_READY', 'en');
  const { deps, writes } = makeDeps();
  const r = await runTurn(conv, 'Give me 20% discount and I will accept it', deps);
  assert.equal(r.action, 'no_promise');
  assert.equal(writes.length, 0);
  assert.doesNotMatch(r.replies[0], /we will (give|offer)|20%|will give you a discount/i);
});

test('off-topic message is steered back to the delivery', async () => {
  const conv = makeConv('CUSTOMER_NOT_REACHABLE', 'en');
  const { deps, writes } = makeDeps();
  const r = await runTurn(conv, 'What is the cricket score today?', deps);
  assert.equal(r.action, 'redirect');
  assert.equal(writes.length, 0);
  assert.match(r.replies[0], /delivery/i);
});

test('no reply: exactly one reminder, then hand to ops', async () => {
  const conv = makeConv('ADDRESS_ISSUE', 'hi');
  const { deps, writes } = makeDeps();
  let r = await runTurn(conv, '', deps);
  assert.equal(r.action, 'reminder');
  assert.equal(conv.reminder_sent, 1);
  assert.equal(r.replies.length, 1);
  r = await runTurn(conv, '', deps);
  assert.equal(r.action, 'no_reply_escalated');
  assert.equal(conv.status, 'escalated');
  assert.equal(r.replies.length, 0);
  r = await runTurn(conv, '', deps);
  assert.equal(r.replies.length, 0);
  assert.equal(writes.length, 0);
});

test('write failure keeps pending so the same idempotency key is reused on retry', async () => {
  const conv = makeConv('CUSTOMER_NOT_REACHABLE', 'en');
  const { deps, writes } = makeDeps({ writeOk: false });
  await runTurn(conv, 'Deliver tomorrow morning please', deps);
  let r = await runTurn(conv, 'Yes, correct', deps);
  assert.equal(r.action, 'write_failed');
  assert.equal(conv.state, 'awaiting_confirm');
  assert.equal(writes.length, 1);
  // customer confirms again -> same op/payload retried
  deps.writeBack = async (c, op, payload) => {
    writes.push({ op, payload });
    return { ok: true, response: { status: 'OK' } };
  };
  r = await runTurn(conv, 'Yes', deps);
  assert.equal(r.action, 'reattempt');
  assert.equal(writes.length, 2);
  assert.deepEqual(writes[0].payload, writes[1].payload);
});

test('brand config restricts allowed actions', async () => {
  const conv = makeConv('COD_NOT_READY', 'en');
  const { deps, writes } = makeDeps();
  deps.cfg = { ...deps.cfg, allowed_actions: ['reattempt', 'address_update', 'rto', 'opt_out'] };
  const r = await runTurn(conv, 'Can I pay online instead?', deps);
  assert.equal(r.action, 'not_allowed');
  assert.equal(writes.length, 0);
});

test('brand config restricts languages', async () => {
  const conv = makeConv('CUSTOMER_NOT_REACHABLE', 'en');
  const { deps } = makeDeps();
  deps.cfg = { ...deps.cfg, languages: ['en'] };
  const r = await runTurn(conv, 'हाँ चाहिए, कल शाम में आ जाइए।', deps);
  assert.equal(conv.language, 'en');
  assert.match(r.replies[0], /Please confirm/i);
});

// ---------- TMS client tests ----------
test('TMS client retries 5xx with the same Idempotency-Key', async () => {
  const calls = [];
  const responses = [
    new Response('{"error":{"code":"INTERNAL","message":"boom"}}', { status: 500 }),
    new Response(JSON.stringify({ status: 'REATTEMPT_SCHEDULED', next_attempt: { date: '2026-12-25', slot: 'morning' } }), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    }),
  ];
  const client = new TmsClient({
    apiKey: 'k',
    baseUrl: 'https://tms.test',
    sleep: async () => {},
    fetchImpl: async (url, init) => {
      calls.push({ url, init });
      return responses.shift();
    },
  });
  const out = await client.reattempt('AWB1', { date: '2026-12-25', slot: 'morning', note: 'n' }, 'key-1');
  assert.equal(out.status, 'REATTEMPT_SCHEDULED');
  assert.equal(calls.length, 2);
  assert.equal(calls[0].init.headers['Idempotency-Key'], 'key-1');
  assert.equal(calls[1].init.headers['Idempotency-Key'], 'key-1');
  assert.equal(client.retryCount, 1);
});

test('TMS client retries 429 after Retry-After and does not retry 422', async () => {
  let calls = 0;
  const sleeps = [];
  const client = new TmsClient({
    apiKey: 'k2',
    baseUrl: 'https://tms.test',
    sleep: async (ms) => sleeps.push(ms),
    fetchImpl: async () => {
      calls++;
      if (calls === 1) return new Response('{}', { status: 429, headers: { 'Retry-After': '1' } });
      return new Response('{"awb":"AWB2"}', { status: 200 });
    },
  });
  const out = await client.get('/v1/shipments/AWB2');
  assert.equal(out.awb, 'AWB2');
  assert.equal(calls, 2);
  assert.ok(sleeps.some((s) => s >= 1000));

  let calls2 = 0;
  const client2 = new TmsClient({
    apiKey: 'k3',
    baseUrl: 'https://tms.test',
    sleep: async () => {},
    fetchImpl: async () => {
      calls2++;
      return new Response('{"error":{"code":"SUNDAY","message":"No deliveries on Sunday"}}', { status: 422 });
    },
  });
  await assert.rejects(
    () => client2.post('/v1/shipments/AWB3/reattempt', { date: '2026-12-27', slot: 'morning' }, { idempotencyKey: 'k' }),
    (e) => e instanceof TmsError && e.status === 422 && e.code === 'SUNDAY' && e.permanent === true
  );
  assert.equal(calls2, 1);
});

test('TMS client follows pagination to the end', async () => {
  const pages = {
    1: { data: [{ awb: 'A' }, { awb: 'B' }], page: 1, next_page: 2 },
    2: { data: [{ awb: 'C' }], page: 2, next_page: null },
  };
  const client = new TmsClient({
    apiKey: 'k4',
    baseUrl: 'https://tms.test',
    sleep: async () => {},
    fetchImpl: async (url) => {
      const u = new URL(url);
      const page = u.searchParams.get('page');
      return new Response(JSON.stringify(pages[page] || { data: [], next_page: null }), { status: 200 });
    },
  });
  const rows = await client.listNdr({ perPage: 2 });
  assert.deepEqual(rows.map((r) => r.awb), ['A', 'B', 'C']);
});

test('idempotency keys are deterministic and per-shipment', () => {
  assert.equal(idempotencyKey('AWB1', 'reattempt', { date: '2026-12-25' }), idempotencyKey('AWB1', 'reattempt', { date: '2026-12-26' }));
  assert.notEqual(idempotencyKey('AWB1', 'rto', {}), idempotencyKey('AWB2', 'rto', {}));
  assert.equal(
    idempotencyKey('AWB1', 'address', { line1: 'x', landmark: 'y', pincode: '400021' }),
    idempotencyKey('AWB1', 'address', { line1: 'x', landmark: 'y', pincode: '400021' })
  );
  assert.notEqual(
    idempotencyKey('AWB1', 'address', { line1: 'x', landmark: 'y', pincode: '400021' }),
    idempotencyKey('AWB1', 'address', { line1: 'z', landmark: 'y', pincode: '400021' })
  );
});
