// D1 schema and small data helpers.

const SCHEMA = [
  `CREATE TABLE IF NOT EXISTS conversations (
    id TEXT PRIMARY KEY,
    awb TEXT NOT NULL,
    ndr_id TEXT,
    brand TEXT,
    reason_code TEXT,
    language TEXT,
    state TEXT NOT NULL DEFAULT 'awaiting_customer',
    status TEXT NOT NULL DEFAULT 'open',
    outcome TEXT,
    last_action TEXT,
    pending_json TEXT,
    ndr_json TEXT,
    tms_api_key TEXT,
    tms_base TEXT,
    customer_replied INTEGER DEFAULT 0,
    reminder_sent INTEGER DEFAULT 0,
    reminder_due_at INTEGER,
    human_takeover INTEGER DEFAULT 0,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL,
    resolved_at INTEGER,
    first_customer_at INTEGER,
    cost_inr REAL DEFAULT 0,
    eval_mode INTEGER DEFAULT 0
  )`,
  `CREATE INDEX IF NOT EXISTS idx_conv_awb ON conversations(awb)`,
  `CREATE INDEX IF NOT EXISTS idx_conv_status ON conversations(status)`,
  `CREATE TABLE IF NOT EXISTS messages (
    seq INTEGER PRIMARY KEY AUTOINCREMENT,
    conversation_id TEXT NOT NULL,
    role TEXT NOT NULL,
    text TEXT NOT NULL,
    lang TEXT,
    created_at INTEGER NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS idx_msg_conv ON messages(conversation_id, seq)`,
  `CREATE TABLE IF NOT EXISTS timeline (
    seq INTEGER PRIMARY KEY AUTOINCREMENT,
    conversation_id TEXT,
    awb TEXT NOT NULL,
    at INTEGER NOT NULL,
    type TEXT NOT NULL,
    detail TEXT,
    actor TEXT DEFAULT 'agent',
    idem_key TEXT
  )`,
  `CREATE INDEX IF NOT EXISTS idx_tl_awb ON timeline(awb, seq)`,
  `CREATE TABLE IF NOT EXISTS tms_ops (
    idem_key TEXT PRIMARY KEY,
    conversation_id TEXT,
    awb TEXT NOT NULL,
    op TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'pending',
    request_json TEXT,
    response_json TEXT,
    attempts INTEGER DEFAULT 1,
    last_error TEXT,
    created_at INTEGER,
    updated_at INTEGER
  )`,
  `CREATE TABLE IF NOT EXISTS optouts (
    awb TEXT PRIMARY KEY,
    conversation_id TEXT,
    created_at INTEGER
  )`,
  `CREATE TABLE IF NOT EXISTS inbound_events (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    at INTEGER,
    source TEXT,
    awb TEXT,
    payload TEXT
  )`,
];

// Run schema creation once per Worker isolate.
const ready = new WeakSet();

export async function initDb(env) {
  const db = env.DB;
  if (!db) throw new Error('D1 binding DB is missing');
  if (ready.has(db)) return;
  const stmts = SCHEMA.map((sql) => db.prepare(sql));
  await db.batch(stmts);
  ready.add(db);
}

export function newId(prefix = 'c') {
  const bytes = new Uint8Array(8);
  crypto.getRandomValues(bytes);
  return `${prefix}_${Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('')}`;
}

// ---------- PII helpers ----------
export function maskPhone(phone) {
  const s = String(phone || '');
  if (s.length <= 4) return '****';
  return `${'*'.repeat(Math.max(0, s.length - 4))}${s.slice(-4)}`;
}

export function maskName(name) {
  const s = String(name || '').trim();
  if (!s) return '';
  const parts = s.split(/\s+/);
  return parts.length > 1 ? `${parts[0]} ${parts[parts.length - 1][0]}.` : parts[0];
}

export function maskAddressLine(line1) {
  const s = String(line1 || '').trim();
  if (!s) return '';
  if (s.length <= 8) return '****';
  return `${s.slice(0, 6)}…****`;
}

export function maskPincode(pin) {
  const s = String(pin || '');
  if (s.length < 2) return '******';
  return `${'*'.repeat(Math.max(0, s.length - 2))}${s.slice(-2)}`;
}

// Redact phone numbers, pincodes and long digit runs from free text before logging.
export function redactPII(input) {
  return String(input ?? '')
    .replace(/\b\d{10}\b/g, '[phone]')
    .replace(/\b[1-9]\d{5}\b/g, '[pincode]')
    .replace(/\b\d{6,}\b/g, '[number]');
}

export function safeLog(event, data = {}) {
  try {
    const clean = {};
    for (const [k, v] of Object.entries(data)) {
      if (v === undefined || v === null) continue;
      clean[k] = typeof v === 'string' ? redactPII(v) : v;
    }
    console.log(JSON.stringify({ at: new Date().toISOString(), event, ...clean }));
  } catch {
    // never throw from logging
  }
}

export async function addTimeline(env, conv, type, detail, extra = {}) {
  const at = extra.at || Date.now();
  await env.DB.prepare(
    'INSERT INTO timeline (conversation_id, awb, at, type, detail, actor, idem_key) VALUES (?, ?, ?, ?, ?, ?, ?)'
  )
    .bind(conv.id || null, conv.awb, at, type, detail || null, extra.actor || 'agent', extra.idem_key || null)
    .run();
}

export async function addMessage(env, conversationId, role, text, lang, at = Date.now()) {
  await env.DB.prepare(
    'INSERT INTO messages (conversation_id, role, text, lang, created_at) VALUES (?, ?, ?, ?, ?)'
  )
    .bind(conversationId, role, text, lang || null, at)
    .run();
}

export function rowToConv(row) {
  if (!row) return null;
  let pending = {};
  let ndr = null;
  try {
    pending = row.pending_json ? JSON.parse(row.pending_json) : {};
  } catch {
    pending = {};
  }
  try {
    ndr = row.ndr_json ? JSON.parse(row.ndr_json) : null;
  } catch {
    ndr = null;
  }
  return {
    ...row,
    pending,
    ndr,
    customer_replied: !!row.customer_replied,
    reminder_sent: !!row.reminder_sent,
    human_takeover: !!row.human_takeover,
    eval_mode: !!row.eval_mode,
    city: ndr && ndr.address ? ndr.address.city : null,
  };
}

export async function saveConv(env, conv) {
  conv.updated_at = Date.now();
  await env.DB.prepare(
    `UPDATE conversations SET
      language = ?, state = ?, status = ?, outcome = ?, last_action = ?,
      pending_json = ?, customer_replied = ?, reminder_sent = ?, reminder_due_at = ?,
      human_takeover = ?, updated_at = ?, resolved_at = ?, first_customer_at = ?, cost_inr = ?
     WHERE id = ?`
  )
    .bind(
      conv.language || null,
      conv.state,
      conv.status,
      conv.outcome || null,
      conv.last_action || null,
      JSON.stringify(conv.pending || {}),
      conv.customer_replied ? 1 : 0,
      conv.reminder_sent ? 1 : 0,
      conv.reminder_due_at ?? null,
      conv.human_takeover ? 1 : 0,
      conv.updated_at,
      conv.resolved_at ?? null,
      conv.first_customer_at ?? null,
      conv.cost_inr ?? 0,
      conv.id
    )
    .run();
}

export async function getConv(env, id) {
  const row = await env.DB.prepare('SELECT * FROM conversations WHERE id = ?').bind(id).first();
  return rowToConv(row);
}

export async function getMessages(env, conversationId, limit = 500) {
  const res = await env.DB.prepare(
    'SELECT seq, role, text, lang, created_at FROM messages WHERE conversation_id = ? ORDER BY seq ASC LIMIT ?'
  )
    .bind(conversationId, limit)
    .all();
  return res.results || [];
}

export async function getTimelineByConv(env, conversationId) {
  const res = await env.DB.prepare(
    'SELECT seq, at, type, detail, actor, idem_key FROM timeline WHERE conversation_id = ? ORDER BY seq ASC'
  )
    .bind(conversationId)
    .all();
  return res.results || [];
}

export async function getTimelineByAwb(env, awb) {
  const res = await env.DB.prepare(
    'SELECT seq, conversation_id, awb, at, type, detail, actor, idem_key FROM timeline WHERE awb = ? ORDER BY seq ASC'
  )
    .bind(awb)
    .all();
  return res.results || [];
}
