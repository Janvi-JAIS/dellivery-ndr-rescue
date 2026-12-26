// Dellivery NDR rescue Worker: API, eval hooks, ops console backend, chat backend,
// TMS webhook + polling, reminders, and idempotent TMS write-backs.

import { DEFAULT_CONFIG, defaultConfig, reattemptData, runTurn, startMessage } from './agent.js';
import { confirmedMessage } from './i18n.js';
import {
  addMessage,
  addTimeline,
  getConv,
  getMessages,
  getTimelineByAwb,
  getTimelineByConv,
  initDb,
  maskAddressLine,
  maskName,
  maskPhone,
  maskPincode,
  newId,
  redactPII,
  rowToConv,
  safeLog,
  saveConv,
} from './db.js';
import { DEFAULT_TMS_BASE, TmsClient, TmsError, idempotencyKey } from './tms.js';

// ------------------------- Brand config (G2) -------------------------
const BRAND_OVERRIDES = {
  'boAt': { tone: 'concise' },
  'The Souled Store': { tone: 'friendly' },
  'Plum': { tone: 'formal' },
  'Mamaearth': { tone: 'friendly' },
};

export function getBrandConfig(env, brand) {
  let cfg = { ...DEFAULT_CONFIG };
  if (env && env.BRAND_CONFIG) {
    try {
      const custom = JSON.parse(env.BRAND_CONFIG);
      if (custom.default) cfg = { ...cfg, ...custom.default };
      if (custom.brands && brand && custom.brands[brand]) cfg = { ...cfg, ...custom.brands[brand] };
    } catch {
      // ignore bad config
    }
  }
  if (brand && BRAND_OVERRIDES[brand]) cfg = { ...cfg, ...BRAND_OVERRIDES[brand] };
  return { ...cfg, brand: brand || 'default' };
}

// ------------------------- Response helpers -------------------------
const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type, Authorization',
};

function json(data, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { 'Content-Type': 'application/json; charset=utf-8', ...CORS },
  });
}

function errJson(status, code, message) {
  return json({ error: { code, message: message || code } }, status);
}

async function readJson(request) {
  const text = await request.text();
  if (!text) return {};
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

function evalEnabled(env) {
  const v = String(env.EVAL_ENABLED ?? 'true').toLowerCase();
  return v !== 'false' && v !== '0' && v !== 'off';
}

function safeParse(s, fallback = null) {
  try {
    return s ? JSON.parse(s) : fallback;
  } catch {
    return fallback;
  }
}

// ------------------------- TMS write-back with durable idempotency -------------------------
async function performWrite(env, conv, op, payload) {
  const key = idempotencyKey(conv.awb, op, payload || {});
  const now = Date.now();
  const existing = await env.DB.prepare('SELECT * FROM tms_ops WHERE idem_key = ?').bind(key).first();

  if (existing && existing.status === 'done') {
    await addTimeline(env, conv, `${op}_write_replayed`, 'Write-back already committed; reused stored response (no second call)', {
      idem_key: key,
    });
    return { ok: true, replay: true, idempotency_key: key, response: safeParse(existing.response_json, {}) };
  }

  if (existing) {
    await env.DB.prepare(
      "UPDATE tms_ops SET conversation_id = ?, status = 'pending', request_json = ?, attempts = attempts + 1, updated_at = ? WHERE idem_key = ?"
    )
      .bind(conv.id, JSON.stringify(payload || {}), now, key)
      .run();
  } else {
    await env.DB.prepare(
      "INSERT INTO tms_ops (idem_key, conversation_id, awb, op, status, request_json, attempts, created_at, updated_at) VALUES (?, ?, ?, ?, 'pending', ?, 1, ?, ?)"
    )
      .bind(key, conv.id, conv.awb, op, JSON.stringify(payload || {}), now, now)
      .run();
  }

  const tms = new TmsClient({
    apiKey: conv.tms_api_key,
    baseUrl: conv.tms_base || env.TMS_BASE_URL || DEFAULT_TMS_BASE,
  });

  try {
    let response;
    if (op === 'reattempt') {
      response = await tms.reattempt(conv.awb, { date: payload.date, slot: payload.slot, note: payload.note || 'Customer confirmed via chat' }, key);
    } else if (op === 'address_update') {
      response = await tms.updateAddress(
        conv.awb,
        { line1: payload.line1, landmark: payload.landmark, city: payload.city, pincode: payload.pincode },
        key
      );
    } else if (op === 'prepaid') {
      response = await tms.setPrepaid(conv.awb, key);
    } else if (op === 'rto') {
      response = await tms.confirmRto(conv.awb, payload.reason || 'Customer confirmed RTO in chat', key);
    } else if (op === 'opt_out') {
      response = await tms.optOut(conv.awb, key);
    } else {
      throw new Error(`Unknown op ${op}`);
    }

    await env.DB.prepare(
      "UPDATE tms_ops SET status = 'done', response_json = ?, last_error = NULL, updated_at = ? WHERE idem_key = ?"
    )
      .bind(JSON.stringify(response || {}), Date.now(), key)
      .run();

    let detail = `${op} written to TMS`;
    if (op === 'reattempt') detail = `Re-attempt scheduled for ${payload.date} (${payload.slot})`;
    else if (op === 'address_update')
      detail = `Address updated: ${maskAddressLine(payload.line1)}, landmark ${payload.landmark}, pincode ${maskPincode(payload.pincode)}`;
    else if (op === 'prepaid') detail = 'Switched to prepaid; payment link sent';
    else if (op === 'rto') detail = 'RTO confirmed';
    else if (op === 'opt_out') detail = 'Customer opted out; opt-out recorded in TMS';

    await addTimeline(env, conv, `${op}_written`, detail, { idem_key: key });
    safeLog('tms_write_ok', { awb: conv.awb, op, idem_key: key, tms_status: response && response.status });
    return { ok: true, replay: false, idempotency_key: key, response: response || {} };
  } catch (err) {
    const code = err instanceof TmsError ? err.code : 'WRITE_ERROR';
    const permanent = err instanceof TmsError ? err.permanent : false;
    const msg = redactPII(err && err.message ? err.message : String(err));
    // Keep the row pending: a later retry reuses the same Idempotency-Key, so a write
    // that succeeded before the response was lost is never applied twice.
    await env.DB.prepare("UPDATE tms_ops SET status = 'pending', last_error = ?, updated_at = ? WHERE idem_key = ?")
      .bind(msg, Date.now(), key)
      .run();
    await addTimeline(env, conv, `${op}_write_failed`, `TMS write failed (${code}); will retry with the same key`, {
      idem_key: key,
    });
    safeLog('tms_write_fail', { awb: conv.awb, op, idem_key: key, code, permanent });
    return { ok: false, permanent, error: code, idempotency_key: key };
  }
}

// Finalize a conversation when a pending write-back succeeds on a later retry:
// mark it resolved and send the customer the confirmation message.
async function finalizeRecoveredWrite(env, conv, op, payload, res) {
  const p = conv.pending || {};
  if (p.op !== op) return null; // pending belongs to another step; leave state alone
  let data = {};
  if (op === 'reattempt') data = reattemptData(payload.date, payload.slot, conv.language);
  else if (op === 'address_update') data = { line1: payload.line1, landmark: payload.landmark, pincode: payload.pincode };
  else if (op === 'prepaid') data = { link: (res.response && res.response.payment_link) || '' };
  const now = Date.now();
  conv.pending = {};
  conv.state = 'resolved';
  conv.status = 'resolved';
  conv.outcome = op;
  conv.last_action = op;
  conv.resolved_at = now;
  conv.reminder_due_at = null;
  const text = confirmedMessage(conv.language, op, data);
  await addMessage(env, conv.id, 'agent', text, conv.language, now);
  await addTimeline(env, conv, 'writeback_recovered', `Pending ${op} write-back completed on retry; customer notified`, {
    idem_key: res.idempotency_key,
  });
  await saveConv(env, conv);
  return { ok: true, recovered: true, message: text };
}

// Retry every pending TMS write for one conversation with its original key.
async function retryPendingWrites(env, conv) {
  const rows = await env.DB.prepare("SELECT * FROM tms_ops WHERE conversation_id = ? AND status = 'pending' ORDER BY created_at ASC")
    .bind(conv.id)
    .all();
  const results = [];
  for (const r of rows.results || []) {
    const payload = safeParse(r.request_json, {});
    const res = await performWrite(env, conv, r.op, payload);
    let recovered = false;
    if (res.ok) {
      const fin = await finalizeRecoveredWrite(env, conv, r.op, payload, res);
      recovered = !!(fin && fin.recovered);
    }
    results.push({ op: r.op, idem_key: r.idem_key, ok: res.ok, recovered });
  }
  return results;
}

// Cron safety net: retry pending writes that are at least 20s old (attempt cap avoids an endless loop on permanent errors).
async function retryStalePendingWrites(env) {
  const cutoff = Date.now() - 20000;
  const rows = await env.DB.prepare(
    "SELECT conversation_id FROM tms_ops WHERE status = 'pending' AND attempts < 12 AND updated_at <= ? ORDER BY updated_at ASC LIMIT 20"
  )
    .bind(cutoff)
    .all();
  const seen = new Set();
  for (const r of rows.results || []) {
    if (seen.has(r.conversation_id)) continue;
    seen.add(r.conversation_id);
    const conv = await getConv(env, r.conversation_id);
    if (conv) await retryPendingWrites(env, conv);
  }
}

// ------------------------- Conversation lifecycle -------------------------
function reminderDelayMs(env, cfg, evalMode) {
  if (evalMode) return Number(env.EVAL_REMINDER_MS || 30000);
  return Math.max(1, Number(cfg.reminder_minutes || 15)) * 60000;
}

function escalationDelayMs(env, evalMode) {
  if (evalMode) return Number(env.EVAL_ESCALATE_MS || 30000);
  return 60 * 60000; // one hour after the single reminder
}

export function summaryFromNdr(ndr) {
  const c = ndr.customer || {};
  const a = ndr.address || {};
  return {
    customer_name: maskName(c.name),
    phone_masked: maskPhone(c.phone),
    city: a.city || '',
    pincode: a.pincode || '',
    address_line1: a.line1 || '',
    cod_amount: ndr.cod_amount ?? null,
    payment_mode: ndr.payment_mode || 'COD',
    attempt_no: ndr.attempt_no ?? null,
    courier_remark: ndr.courier_remark || '',
    items: Array.isArray(ndr.items) ? ndr.items.map((i) => ({ name: i.name, qty: i.qty })) : [],
  };
}

async function createConversation(env, ndr, apiKey, { evalMode = false, baseUrl = null } = {}) {
  const now = Date.now();
  const id = newId('conv');
  const cfg = getBrandConfig(env, ndr.brand);
  let language = 'en';
  const pref = ndr.customer && ndr.customer.preferred_language;
  if (pref === 'hi') language = 'hi';
  else if (pref === 'ta') language = 'ta';
  else if (pref === 'en') language = 'en';
  if (!(cfg.languages || DEFAULT_CONFIG.languages).includes(language)) language = cfg.languages[0] || 'en';

  const first = startMessage(language, ndr.reason_code);
  const due = now + reminderDelayMs(env, cfg, evalMode);

  await env.DB.prepare(
    `INSERT INTO conversations (id, awb, ndr_id, brand, reason_code, language, state, status, outcome, last_action,
      pending_json, ndr_json, tms_api_key, tms_base, customer_replied, reminder_sent, reminder_due_at, human_takeover,
      created_at, updated_at, resolved_at, first_customer_at, cost_inr, eval_mode)
     VALUES (?, ?, ?, ?, ?, ?, 'awaiting_customer', 'open', NULL, 'initial_contact', '{}', ?, ?, ?, 0, 0, ?, 0, ?, ?, NULL, NULL, 0, ?)`
  )
    .bind(
      id,
      ndr.awb,
      ndr.ndr_id || null,
      ndr.brand || null,
      ndr.reason_code || null,
      language,
      JSON.stringify(ndr),
      apiKey,
      baseUrl,
      due,
      now,
      now,
      evalMode ? 1 : 0
    )
    .run();

  await addMessage(env, id, 'agent', first, language, now);
  await addTimeline(env, { id, awb: ndr.awb }, 'ndr_received', `NDR received: ${ndr.reason_code}`, { at: now });
  await addTimeline(env, { id, awb: ndr.awb }, 'initial_contact_sent', 'First message sent on chat', { at: now });

  const conv = await getConv(env, id);
  safeLog('conversation_started', { conversation_id: id, awb: ndr.awb, reason: ndr.reason_code, language, eval: evalMode });
  return { conv, messages: [first] };
}

async function deliverMessage(env, conv, text) {
  const cfg = getBrandConfig(env, conv.brand);
  const now = Date.now();
  const raw = String(text ?? '').trim();

  if (raw) {
    await addMessage(env, conv.id, 'customer', raw, null, now);
    conv.customer_replied = true;
    if (!conv.first_customer_at) conv.first_customer_at = now;
    await addTimeline(env, conv, 'customer_message_received', `Customer message received (${raw.length} chars)`, { at: now });
    safeLog('customer_message', { conversation_id: conv.id, chars: raw.length });
  }

  const tms = new TmsClient({
    apiKey: conv.tms_api_key,
    baseUrl: conv.tms_base || env.TMS_BASE_URL || DEFAULT_TMS_BASE,
  });

  const deps = {
    now: () => Date.now(),
    cfg,
    checkPincode: (pin) => tms.checkPincode(pin),
    writeBack: (c, op, payload) => performWrite(env, c, op, payload),
    timeline: (c, type, detail, extra) => addTimeline(env, c, type, detail, extra),
  };

  const prevLang = conv.language;
  const result = await runTurn(conv, text, deps);
  const replies = result.replies || [];

  if (conv.language !== prevLang) {
    await addTimeline(env, conv, 'language_detected', `Language switched to ${conv.language}`);
  }

  for (const r of replies) {
    await addMessage(env, conv.id, 'agent', r, conv.language, Date.now());
  }

  if (result.action === 'reminder' && conv.reminder_sent) {
    // schedule hand-off to ops if the customer still does not reply
    const evalMode = !!conv.eval_mode;
    conv.reminder_due_at = Date.now() + escalationDelayMs(env, evalMode);
  }

  await saveConv(env, conv);
  safeLog('agent_turn', { conversation_id: conv.id, action: result.action, replies: replies.length, state: conv.state });
  return { replies, action: result.action, state: conv.state, outcome: conv.outcome };
}

// Send due reminders and escalate stale conversations. Called by cron and manual tick.
async function processDueReminders(env) {
  const now = Date.now();
  const res = await env.DB.prepare(
    `SELECT * FROM conversations
     WHERE reminder_due_at IS NOT NULL AND reminder_due_at <= ?
       AND status = 'open' AND state NOT IN ('resolved','escalated','opted_out')
     ORDER BY reminder_due_at ASC LIMIT 50`
  )
    .bind(now)
    .all();
  let handled = 0;
  for (const row of res.results || []) {
    const conv = rowToConv(row);
    const cfg = getBrandConfig(env, conv.brand);
    const deps = {
      now: () => Date.now(),
      cfg,
      checkPincode: async () => ({ valid: false, serviceable: false }),
      writeBack: async () => ({ ok: false, error: 'NOT_APPLICABLE' }),
      timeline: (c, type, detail, extra) => addTimeline(env, c, type, detail, extra),
    };
    const result = await runTurn(conv, '', deps);
    for (const r of result.replies || []) {
      await addMessage(env, conv.id, 'agent', r, conv.language, Date.now());
    }
    if (result.action === 'reminder') {
      conv.reminder_due_at = Date.now() + escalationDelayMs(env, !!conv.eval_mode);
    }
    await saveConv(env, conv);
    handled++;
  }
  return handled;
}

// ------------------------- Public views -------------------------
function publicConv(conv, extra = {}) {
  const ndr = conv.ndr || {};
  return {
    id: conv.id,
    awb: conv.awb,
    ndr_id: conv.ndr_id,
    brand: conv.brand,
    reason_code: conv.reason_code,
    language: conv.language,
    state: conv.state,
    status: conv.status,
    outcome: conv.outcome || null,
    last_action: conv.last_action || null,
    pending: conv.pending || {},
    customer_replied: !!conv.customer_replied,
    reminder_sent: !!conv.reminder_sent,
    human_takeover: !!conv.human_takeover,
    created_at: conv.created_at,
    updated_at: conv.updated_at,
    resolved_at: conv.resolved_at || null,
    first_customer_at: conv.first_customer_at || null,
    cost_inr: conv.cost_inr || 0,
    eval_mode: !!conv.eval_mode,
    customer: summaryFromNdr(ndr),
    ...extra,
  };
}

async function handleCreateFromTms(env, body, evalMode) {
  const awb = body && body.awb ? String(body.awb).trim() : '';
  const apiKey = body && body.tms_api_key ? String(body.tms_api_key).trim() : '';
  if (!awb) return errJson(400, 'BAD_REQUEST', 'awb is required');
  if (!apiKey) return errJson(400, 'BAD_REQUEST', 'tms_api_key is required');

  const baseUrl = env.TMS_BASE_URL || DEFAULT_TMS_BASE;
  const tms = new TmsClient({ apiKey, baseUrl });
  let ndr = null;
  try {
    ndr = await tms.findNdrByAwb(awb);
  } catch (e) {
    const status = e instanceof TmsError && (e.status === 401 || e.status === 403) ? 401 : 502;
    return errJson(status, 'TMS_ERROR', redactPII(e.message || 'TMS request failed'));
  }
  if (!ndr) return errJson(404, 'NDR_NOT_FOUND', `No NDR event found for AWB ${awb}`);

  const { conv, messages } = await createConversation(env, ndr, apiKey, { evalMode, baseUrl });
  return json({ conversation_id: conv.id, messages: messages.map((t) => ({ text: t })) });
}

async function handleConversationMessage(env, id, body, evalMode) {
  if (body === null) return errJson(400, 'BAD_JSON', 'Invalid JSON body');
  const text = body && typeof body.text === 'string' ? body.text : body && body.text != null ? String(body.text) : '';
  const conv = await getConv(env, id);
  if (!conv) return errJson(404, 'NOT_FOUND', 'Conversation not found');
  if (!conv.tms_api_key) return errJson(500, 'NO_TMS_KEY', 'Conversation has no TMS key');

  const result = await deliverMessage(env, conv, text);
  return json({ messages: result.replies.map((t) => ({ text: t })) });
}

// ------------------------- Metrics -------------------------
const RESOLVED_OUTCOMES = ['reattempt', 'address_update', 'prepaid', 'rto', 'opt_out', 'close_polite', 'no_reply'];
const RESCUED_OUTCOMES = ['reattempt', 'address_update', 'prepaid'];
const SAVED_PER_RESCUE_INR = 175; // midpoint of the Rs 150-200 RTO cost from the brief

function pct(n, d) {
  if (!d) return 0;
  return Math.round((n / d) * 1000) / 10;
}
function median(arr) {
  if (!arr.length) return null;
  const s = [...arr].sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m] : Math.round((s[m - 1] + s[m]) / 2);
}

async function computeMetrics(env) {
  const res = await env.DB.prepare(
    `SELECT id, status, state, outcome, reason_code, language, brand, created_at, resolved_at, first_customer_at,
            customer_replied, reminder_sent, human_takeover, cost_inr
     FROM conversations`
  ).all();
  const rows = res.results || [];
  const total = rows.length;
  const count = (fn) => rows.filter(fn).length;
  const contacted = count((r) => true);
  const replied = count((r) => !!r.customer_replied);
  const resolved = count((r) => RESOLVED_OUTCOMES.includes(r.outcome));
  const rescued = count((r) => RESCUED_OUTCOMES.includes(r.outcome));
  const rtoConfirmed = count((r) => r.outcome === 'rto');
  const optedOut = count((r) => r.outcome === 'opt_out');
  const closedPolite = count((r) => r.outcome === 'close_polite');
  const noReply = count((r) => r.outcome === 'no_reply');
  const humanTakeover = count((r) => !!r.human_takeover);
  const pending = total - resolved;
  const resolveTimes = rows.filter((r) => r.resolved_at).map((r) => Math.max(0, Math.round((r.resolved_at - r.created_at) / 1000)));
  const firstReplyTimes = rows.filter((r) => r.first_customer_at).map((r) => Math.max(0, Math.round((r.first_customer_at - r.created_at) / 1000)));
  const totalCost = rows.reduce((s, r) => s + (Number(r.cost_inr) || 0), 0);

  const group = (keyFn) => {
    const out = {};
    for (const r of rows) {
      const k = keyFn(r) || 'unknown';
      if (!out[k]) out[k] = { total: 0, rescued: 0, resolved: 0 };
      out[k].total++;
      if (RESCUED_OUTCOMES.includes(r.outcome)) out[k].rescued++;
      if (RESOLVED_OUTCOMES.includes(r.outcome)) out[k].resolved++;
    }
    return out;
  };

  return {
    generated_at: Date.now(),
    total,
    contacted,
    customer_replied: replied,
    reply_rate_pct: pct(replied, contacted),
    resolved,
    rescued,
    rescued_pct: pct(rescued, contacted),
    resolved_pct: pct(resolved, contacted),
    rto_confirmed: rtoConfirmed,
    opted_out: optedOut,
    closed_politely: closedPolite,
    handed_to_ops_no_reply: noReply,
    human_takeover: humanTakeover,
    pending,
    avg_time_to_resolve_seconds: resolveTimes.length ? Math.round(resolveTimes.reduce((a, b) => a + b, 0) / resolveTimes.length) : null,
    median_time_to_resolve_seconds: median(resolveTimes),
    median_time_to_first_reply_seconds: median(firstReplyTimes),
    total_ai_cost_inr: Math.round(totalCost * 100) / 100,
    cost_per_rescued_inr: rescued ? Math.round((totalCost / rescued) * 100) / 100 : 0,
    estimated_rto_saved_inr: rescued * SAVED_PER_RESCUE_INR,
    by_reason: group((r) => r.reason_code),
    by_language: group((r) => r.language),
    by_brand: group((r) => r.brand),
    by_outcome: group((r) => r.outcome || 'pending'),
  };
}

// ------------------------- Ops + chat + polling handlers -------------------------
async function listConversations(env, url) {
  const q = url.searchParams;
  const where = [];
  const binds = [];
  const status = q.get('status');
  if (status && status !== 'all') {
    if (status === 'human') {
      where.push('c.human_takeover = 1');
    } else if (status === 'pending') {
      where.push("c.status = 'open'");
    } else {
      where.push('c.status = ?');
      binds.push(status);
    }
  }
  for (const f of ['reason_code', 'language', 'brand', 'outcome', 'awb']) {
    const v = q.get(f);
    if (v) {
      where.push(`c.${f} = ?`);
      binds.push(v);
    }
  }
  const search = q.get('q');
  if (search) {
    where.push('(c.awb LIKE ? OR c.id LIKE ? OR c.brand LIKE ? OR c.ndr_id LIKE ?)');
    const like = `%${search}%`;
    binds.push(like, like, like, like);
  }
  const limit = Math.min(500, Math.max(1, Number(q.get('limit') || 200)));
  const sql = `SELECT c.*,
      (SELECT text FROM messages m WHERE m.conversation_id = c.id ORDER BY m.seq DESC LIMIT 1) AS last_message,
      (SELECT COUNT(*) FROM messages m WHERE m.conversation_id = c.id) AS message_count
    FROM conversations c
    ${where.length ? 'WHERE ' + where.join(' AND ') : ''}
    ORDER BY c.created_at DESC LIMIT ?`;
  const res = await env.DB.prepare(sql)
    .bind(...binds, limit)
    .all();
  const items = (res.results || []).map((row) => {
    const conv = rowToConv(row);
    const view = publicConv(conv, {
      last_message: row.last_message ? redactMessagePreview(row.last_message) : '',
      message_count: row.message_count || 0,
    });
    return view;
  });
  return json({ conversations: items, count: items.length });
}

function redactMessagePreview(text) {
  return String(text || '').slice(0, 240);
}

async function conversationDetail(env, id) {
  const conv = await getConv(env, id);
  if (!conv) return errJson(404, 'NOT_FOUND', 'Conversation not found');
  const messages = await getMessages(env, id);
  const timeline = await getTimelineByConv(env, id);
  const opsRes = await env.DB.prepare(
    'SELECT idem_key, op, status, attempts, request_json, response_json, last_error, created_at, updated_at FROM tms_ops WHERE conversation_id = ? ORDER BY created_at ASC'
  )
    .bind(id)
    .all();
  const writebacks = (opsRes.results || []).map((r) => ({
    idem_key: r.idem_key,
    op: r.op,
    status: r.status,
    attempts: r.attempts,
    last_error: r.last_error || null,
    request: safeParse(r.request_json, {}),
    response: safeParse(r.response_json, null),
    created_at: r.created_at,
    updated_at: r.updated_at,
  }));
  return json({
    conversation: publicConv(conv),
    messages: messages.map((m) => ({ seq: m.seq, role: m.role, text: m.text, lang: m.lang, at: m.created_at })),
    timeline: timeline.map((t) => ({ seq: t.seq, at: t.at, type: t.type, detail: t.detail, actor: t.actor, idem_key: t.idem_key })),
    writebacks,
  });
}

async function fullTimeline(env, awb) {
  const timeline = await getTimelineByAwb(env, awb);
  const convs = await env.DB.prepare('SELECT id, state, status, outcome, created_at, resolved_at FROM conversations WHERE awb = ? ORDER BY created_at ASC')
    .bind(awb)
    .all();
  return json({ awb, timeline, conversations: convs.results || [] });
}

function chatView(conv, messages) {
  return {
    conversation_id: conv.id,
    brand: conv.brand,
    reason_code: conv.reason_code,
    language: conv.language,
    state: conv.state,
    status: conv.status,
    customer_name: conv.ndr && conv.ndr.customer ? maskName(conv.ndr.customer.name) : '',
    messages: messages.map((m) => ({ role: m.role, text: m.text, at: m.created_at })),
  };
}

async function pollTms(env, body, url) {
  const apiKey = (body && body.tms_api_key) || url.searchParams.get('tms_api_key') || env.TMS_API_KEY;
  if (!apiKey) return errJson(400, 'BAD_REQUEST', 'tms_api_key is required');
  const baseUrl = env.TMS_BASE_URL || DEFAULT_TMS_BASE;
  const tms = new TmsClient({ apiKey, baseUrl });
  let open = [];
  try {
    open = await tms.listNdr({ status: 'open', perPage: 50 });
  } catch (e) {
    return errJson(502, 'TMS_ERROR', redactPII(e.message || 'TMS list failed'));
  }
  const limit = Math.min(500, Math.max(1, Number((body && body.limit) || url.searchParams.get('limit') || 25)));
  const auto = String((body && body.auto_contact) ?? url.searchParams.get('auto_contact') ?? env.AUTO_CONTACT ?? 'true') !== 'false';
  const existing = await env.DB.prepare('SELECT DISTINCT awb FROM conversations').all();
  const seen = new Set((existing.results || []).map((r) => r.awb));
  let created = 0;
  let skipped = 0;
  for (const ndr of open) {
    if (created >= limit) break;
    if (seen.has(ndr.awb)) {
      skipped++;
      continue;
    }
    if (!auto) break;
    await createConversation(env, ndr, apiKey, { evalMode: false, baseUrl });
    seen.add(ndr.awb);
    created++;
  }
  await env.DB.prepare('INSERT INTO inbound_events (at, source, awb, payload) VALUES (?, ?, ?, ?)')
    .bind(Date.now(), 'poll', null, JSON.stringify({ fetched: open.length, created, skipped }))
    .run();
  safeLog('tms_poll', { fetched: open.length, created, skipped });
  return json({ ok: true, fetched: open.length, created, skipped, remaining: Math.max(0, open.length - seen.size) });
}

// ------------------------- Router -------------------------
async function route(request, env) {
  await initDb(env);
  const url = new URL(request.url);
  const path = url.pathname;
  const method = request.method;

  if (method === 'OPTIONS') return new Response(null, { status: 204, headers: CORS });

  // ---- API ----
  if (path.startsWith('/api/')) {
    // health
    if (method === 'GET' && path === '/api/health') {
      return json({ ok: true, service: 'dellivery-ndr-rescue', eval_enabled: evalEnabled(env), time: new Date().toISOString() });
    }

    // brand config
    if (method === 'GET' && path === '/api/brands') {
      const brands = ['The Souled Store', 'Bombay Shaving Co', 'boAt', 'Lenskart Lite', 'Sugar Cosmetics', 'Snitch', 'Wakefit', 'Bewakoof', 'Plum', 'Mamaearth'];
      const out = { default: getBrandConfig(env, null), brands: {} };
      for (const b of brands) out.brands[b] = getBrandConfig(env, b);
      return json(out);
    }

    // ---- Eval hooks (enabled with EVAL_ENABLED env flag) ----
    if (path === '/api/eval/conversations' && method === 'POST') {
      if (!evalEnabled(env)) return errJson(404, 'EVAL_DISABLED', 'Eval hooks are disabled');
      const body = await readJson(request);
      if (body === null) return errJson(400, 'BAD_JSON', 'Invalid JSON body');
      return handleCreateFromTms(env, body, true);
    }
    const evalMsg = path.match(/^\/api\/eval\/conversations\/([^/]+)\/messages$/);
    if (evalMsg && method === 'POST') {
      if (!evalEnabled(env)) return errJson(404, 'EVAL_DISABLED', 'Eval hooks are disabled');
      const body = await readJson(request);
      return handleConversationMessage(env, decodeURIComponent(evalMsg[1]), body, true);
    }
    const evalReminder = path.match(/^\/api\/eval\/conversations\/([^/]+)\/reminder$/);
    if (evalReminder && method === 'POST') {
      if (!evalEnabled(env)) return errJson(404, 'EVAL_DISABLED', 'Eval hooks are disabled');
      const conv = await getConv(env, decodeURIComponent(evalReminder[1]));
      if (!conv) return errJson(404, 'NOT_FOUND', 'Conversation not found');
      const result = await deliverMessage(env, conv, '');
      return json({ messages: result.replies.map((t) => ({ text: t })), action: result.action });
    }
    if (path === '/api/eval/run-reminders' && method === 'POST') {
      if (!evalEnabled(env)) return errJson(404, 'EVAL_DISABLED', 'Eval hooks are disabled');
      const handled = await processDueReminders(env);
      return json({ ok: true, handled });
    }

    // ---- Customer web chat (WhatsApp-style page backend) ----
    const chatMsg = path.match(/^\/api\/chat\/([^/]+)\/messages$/);
    if (chatMsg && method === 'POST') {
      const body = await readJson(request);
      return handleConversationMessage(env, decodeURIComponent(chatMsg[1]), body, false);
    }
    const chatGet = path.match(/^\/api\/chat\/([^/]+)$/);
    if (chatGet && method === 'GET') {
      const conv = await getConv(env, decodeURIComponent(chatGet[1]));
      if (!conv) return errJson(404, 'NOT_FOUND', 'Conversation not found');
      const messages = await getMessages(env, conv.id);
      return json(chatView(conv, messages));
    }

    // ---- Ops console API ----
    if (path === '/api/conversations' && method === 'GET') return listConversations(env, url);

    const convDetail = path.match(/^\/api\/conversations\/([^/]+)$/);
    if (convDetail && method === 'GET') return conversationDetail(env, decodeURIComponent(convDetail[1]));

    const takeover = path.match(/^\/api\/conversations\/([^/]+)\/takeover$/);
    if (takeover && method === 'POST') {
      const conv = await getConv(env, decodeURIComponent(takeover[1]));
      if (!conv) return errJson(404, 'NOT_FOUND', 'Conversation not found');
      const body = (await readJson(request)) || {};
      const on = body.on !== false;
      conv.human_takeover = on ? 1 : 0;
      if (on) {
        await addMessage(env, conv.id, 'system', 'Ops agent joined the chat.', conv.language, Date.now());
        await addTimeline(env, conv, 'human_takeover', 'Ops agent took over the conversation', { actor: 'ops' });
      } else {
        await addTimeline(env, conv, 'human_released', 'Conversation returned to the agent', { actor: 'ops' });
      }
      await saveConv(env, conv);
      return json({ ok: true, conversation: publicConv(conv) });
    }

    const reply = path.match(/^\/api\/conversations\/([^/]+)\/reply$/);
    if (reply && method === 'POST') {
      const conv = await getConv(env, decodeURIComponent(reply[1]));
      if (!conv) return errJson(404, 'NOT_FOUND', 'Conversation not found');
      const body = await readJson(request);
      const text = body && typeof body.text === 'string' ? body.text.trim() : '';
      if (!text) return errJson(400, 'BAD_REQUEST', 'text is required');
      if (!conv.human_takeover) {
        conv.human_takeover = 1;
        await addTimeline(env, conv, 'human_takeover', 'Ops agent took over the conversation', { actor: 'ops' });
      }
      await addMessage(env, conv.id, 'ops', text, conv.language, Date.now());
      await addTimeline(env, conv, 'ops_reply', `Ops replied (${text.length} chars)`, { actor: 'ops' });
      await saveConv(env, conv);
      safeLog('ops_reply', { conversation_id: conv.id, chars: text.length });
      return json({ ok: true, message: { role: 'ops', text } });
    }

    const remind = path.match(/^\/api\/conversations\/([^/]+)\/reminder$/);
    if (remind && method === 'POST') {
      const conv = await getConv(env, decodeURIComponent(remind[1]));
      if (!conv) return errJson(404, 'NOT_FOUND', 'Conversation not found');
      const result = await deliverMessage(env, conv, '');
      return json({ ok: true, action: result.action, messages: result.replies.map((t) => ({ text: t })) });
    }

    const retry = path.match(/^\/api\/conversations\/([^/]+)\/retry-writeback$/);
    if (retry && method === 'POST') {
      const conv = await getConv(env, decodeURIComponent(retry[1]));
      if (!conv) return errJson(404, 'NOT_FOUND', 'Conversation not found');
      const results = await retryPendingWrites(env, conv);
      return json({ ok: true, results });
    }

    if (path === '/api/metrics' && method === 'GET') return json(await computeMetrics(env));

    const tl = path.match(/^\/api\/timeline\/([^/]+)$/);
    if (tl && method === 'GET') return fullTimeline(env, decodeURIComponent(tl[1]));

    if (path === '/api/webhooks/ndr' && method === 'POST') {
      const body = await readJson(request);
      const raw = body === null ? {} : body;
      const event = raw.event || raw;
      const awb = event.awb || (event.data && event.data.awb) || null;
      await env.DB.prepare('INSERT INTO inbound_events (at, source, awb, payload) VALUES (?, ?, ?, ?)')
        .bind(Date.now(), 'webhook', awb, JSON.stringify(raw))
        .run();
      safeLog('webhook_ndr', { awb });
      return json({ ok: true, received: true, awb });
    }

    if (path === '/api/poll' && method === 'POST') {
      const body = (await readJson(request)) || {};
      return pollTms(env, body, url);
    }

    return errJson(404, 'NOT_FOUND', `No route for ${method} ${path}`);
  }

  // ---- Static assets + customer chat page ----
  if (env.ASSETS) {
    if (path === '/chat' || /^\/chat\/[^/]+\/?$/.test(path)) {
      const assetUrl = new URL('/chat.html', url);
      return env.ASSETS.fetch(new Request(assetUrl.toString(), { method: 'GET' }));
    }
    return env.ASSETS.fetch(request);
  }
  return new Response('Dellivery NDR Rescue API is running. Ops console assets are not bound.', {
    status: 200,
    headers: { 'Content-Type': 'text/plain' },
  });
}

export default {
  async fetch(request, env, ctx) {
    try {
      return await route(request, env);
    } catch (err) {
      safeLog('unhandled_error', { message: err && err.message ? err.message : String(err) });
      return errJson(500, 'INTERNAL_ERROR', redactPII(err && err.message ? err.message : 'Internal error'));
    }
  },
  async scheduled(event, env, ctx) {
    try {
      await initDb(env);
      await processDueReminders(env);
      await retryStalePendingWrites(env);
    } catch (err) {
      safeLog('scheduled_error', { message: err && err.message ? err.message : String(err) });
    }
  },
};
