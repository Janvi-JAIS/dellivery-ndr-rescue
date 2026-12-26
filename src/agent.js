// Deterministic multilingual conversation agent for NDR rescue.
// No customer text leaves this Worker: language detection, intent parsing and
// reply templates are local. That keeps PII out of third-party AI logs and
// makes the per-message AI cost zero.

import {
  askConfirm,
  clarifyQuestion,
  confirmedMessage,
  dateLabel,
  miscMessage,
  redirectMessage,
  reminderMessage,
  slotTime,
  slotWord,
  startMessage,
} from './i18n.js';

export const DEFAULT_CONFIG = {
  tone: 'friendly',
  allowed_actions: ['reattempt', 'address_update', 'prepaid', 'rto', 'opt_out'],
  languages: ['en', 'hinglish', 'hi', 'ta'],
  reminder_minutes: 15,
  max_reattempt_days: 3,
};

export function defaultConfig() {
  return { ...DEFAULT_CONFIG };
}

// ------------------------- Language detection -------------------------
const HINGLISH_RE =
  /\b(hai|hain|nahi|nahin|haan|han|kya|karo|karna|karein|kar|bhej|bhejo|bhejein|jao|bhaiya|mera|main|ghar|kal|parso|subah|shaam|sham|dopahar|theek|thik|galat|chahiye|chaahiye|wapas|paisa|paise|sakta|hoon|tha|mein|mat|kyun|pagal|bekaar|bekar|dimaag|dimag|kripya|dhanyavaad|abhi|thodi|baat|aap|aapka|tum|dobara|lunga|batao|bhejna|band|aaj|aj|kaun|jeeta|kitna|kitne|kab|kaise)\b/i;

export function detectLanguage(text, fallback = 'en') {
  const t = String(text || '');
  if (/[\u0B80-\u0BFF]/.test(t)) return 'ta';
  if (/[\u0900-\u097F]/.test(t)) return 'hi';
  const stripped = t.trim();
  if (/^(stop|ok|okay|yes|no)[\s.!,]*$/i.test(stripped)) return fallback || 'en';
  if (HINGLISH_RE.test(t)) return 'hinglish';
  return 'en';
}

// ------------------------- Date helpers (IST) -------------------------
const IST_OFFSET_MS = 5.5 * 60 * 60 * 1000;

export function istTodayISO(nowMs = Date.now()) {
  const d = new Date(nowMs + IST_OFFSET_MS);
  const y = d.getUTCFullYear();
  const m = String(d.getUTCMonth() + 1).padStart(2, '0');
  const day = String(d.getUTCDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

export function addDaysISO(iso, n) {
  const [y, m, d] = iso.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d + n));
  return `${dt.getUTCFullYear()}-${String(dt.getUTCMonth() + 1).padStart(2, '0')}-${String(dt.getUTCDate()).padStart(2, '0')}`;
}

export function weekdayOfISO(iso) {
  const [y, m, d] = iso.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d)).getUTCDay(); // 0 = Sunday
}

// Re-attempt date: today + dayOffset (IST), clamped to 0..3 days ahead, never Sunday.
export function computeReattemptDate(dayOffset, nowMs = Date.now()) {
  const today = istTodayISO(nowMs);
  let off = Math.max(0, Math.min(3, Number.isFinite(dayOffset) ? dayOffset : 1));
  let iso = addDaysISO(today, off);
  if (weekdayOfISO(iso) === 0) {
    if (off + 1 <= 3) iso = addDaysISO(today, off + 1);
    else if (off - 1 >= 0) iso = addDaysISO(today, off - 1);
  }
  return iso;
}

export function reattemptData(iso, slot, lang) {
  return { dateLabel: dateLabel(iso, lang), slot: slotWord(lang, slot), time: slotTime(lang, slot) };
}

// ------------------------- Parsers -------------------------
export function extractPincode(text) {
  const t = String(text || '');
  const labeled = t.match(/(?:pincode|pin\s*code|pin|पिनकोड|पिन|பின்கோடு)\s*[:\-]?\s*(\d{4,7})/i);
  if (labeled) return labeled[1];
  const any = t.match(/(?:^|[^\d])(\d{5,6})(?!\d)/);
  return any ? any[1] : null;
}

export function parseReattempt(text) {
  const t = String(text || '').toLowerCase();
  let day_offset = null;
  if (/day\s*after\s*tomorrow|day\s*after|parso|parson|परसों|நாளை\s*மறுநாள்|மறுநாள்|\b2\s*din|\bdo\s+din|2\s*दिन/.test(t)) day_offset = 2;
  else if (/tomorrow|\bkal\b|\bkal\b|कल|நாளை|\b1\s*din/.test(t)) day_offset = 1;
  else if (/today|\baaj\b|\baj\b|आज|இன்று/.test(t)) day_offset = 0;
  else if (/\b(\d+)\s*(?:days?|din|दिन)\b/.test(t)) {
    const n = Number(t.match(/\b(\d+)\s*(?:days?|din|दिन)\b/)[1]);
    day_offset = Math.max(1, Math.min(3, n));
  } else {
    const wd = t.match(/\b(sunday|monday|tuesday|wednesday|thursday|friday|saturday)\b/);
    if (wd) {
      const target = ['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday'].indexOf(wd[1]);
      const today = weekdayOfISO(istTodayISO(Date.now()));
      let off = (target - today + 7) % 7;
      if (off === 0) off = 7;
      day_offset = Math.min(off, 3);
    }
  }
  let slot = null;
  if (/morning|subah|सुबह|காலை/.test(t)) slot = 'morning';
  else if (/afternoon|after\s+noon|dopahar|दोपहर|மதியம்/.test(t)) slot = 'afternoon';
  else if (/evening|\bshaam\b|\bsham\b|शाम|மாலை|night|raat|रात/.test(t)) slot = 'evening';
  return { day_offset, slot };
}

function cleanLine1(s) {
  return String(s || '')
    .replace(/^(?:it is|it's|is|full address\s*:)\s*/i, '')
    .replace(/[.।]\s*$/, '')
    .replace(/\s+/g, ' ')
    .replace(/^[,\s:-]+|[,\s:-]+$/g, '')
    .trim();
}

export function parseAddress(text) {
  let body = String(text || '').trim();
  const pincode = extractPincode(body);

  // Drop the template preamble ("The address is wrong. It is ...", "Full address: ...", etc.)
  const leadRe =
    /(?:full address\s*:|address is wrong[.।]?|it is\b|galat hai[.।]|missing tha[.।]|पता गलत है[।.]|मुखवारी|முகவரி தவறு[.])/gi;
  let m;
  let last = 0;
  while ((m = leadRe.exec(body))) last = m.index + m[0].length;
  if (last > 0) body = body.slice(last).trim();

  const rawSegments = body.split(',').map((s) => s.trim()).filter(Boolean);
  // Drop the segment that is only a pincode label + digits or digits only.
  const isPincodeSeg = (s) =>
    /^(?:pincode|pin\s*code|pin|पिनकोड|पिन|பின்கோடு)?\s*[:\-]?\s*\d{4,7}\s*$/i.test(s);

  const nearRe = /^(?:near|landmark)\s*[:\-]?\s*/i;
  const suffixRe = /\s*(?:ke\s+paas|ke\s+pas|के\s+पास|அருகில்|அருகே)\s*$/i;

  let lmIdx = -1;
  let landmark = null;
  for (let i = 0; i < rawSegments.length; i++) {
    const s = rawSegments[i];
    if (nearRe.test(s) && !isPincodeSeg(s)) {
      lmIdx = i;
      landmark = s.replace(nearRe, '').replace(/[.।]\s*$/, '').trim();
      break;
    }
    if (suffixRe.test(s) && !isPincodeSeg(s)) {
      const cleaned = s.replace(suffixRe, '').replace(/[.।]\s*$/, '').trim();
      if (cleaned) {
        lmIdx = i;
        landmark = cleaned;
        break;
      }
      if (i > 0) {
        lmIdx = i - 1;
        landmark = rawSegments[i - 1];
        break;
      }
    }
  }

  let lineSegs = [];
  if (lmIdx >= 0) {
    lineSegs = rawSegments.slice(0, lmIdx);
  } else {
    const stop = rawSegments.findIndex((s) => isPincodeSeg(s));
    lineSegs = stop >= 0 ? rawSegments.slice(0, stop) : rawSegments;
  }
  lineSegs = lineSegs.filter((s) => !isPincodeSeg(s));
  let line1 = cleanLine1(lineSegs.join(', '));
  if (!line1 || /^\d{4,7}$/.test(line1)) line1 = null;

  return { line1, landmark: landmark || null, pincode: pincode || null };
}

// ------------------------- Intent patterns -------------------------
const ABUSE_RE =
  /\b(pagal|paagal|bekaar|bekar|bewakoof|bakwas|useless|idiot|idiots|stupid|worst|hell|shut up|fraud|chor|scam|nonsense|dimaag|dimag|pareshan|pareshaan)\b|पगल|बेकार|बेवकूफ|परेशान मत|दिमाग मत|चुप|பயனற்ற|தொல்லை செய்யாத|முட்டாள்|கெட்ட/i;

const NO_PROMISE_RE =
  /discount|refund|छूट|डिस्काउंट|रिफंड|தள்ளுபடி|%\s*off|\boff\s+do|cashback|free\s+delivery|offer\s+do|price\s+kam|kam\s+karo/i;

const RTO_RE =
  /never ordered|didn'?t order|did not order|not ordered|haven'?t ordered|order\s+(?:hi\s+)?nahi\s+kiya|order\s+nahi\s+kiya|order\s+hi\s+nahi|don'?t want|do not want|dont want|not interested|cancel|return\s+(?:it|the|this)|send\s+it\s+back|wapas|nahi\s+chahiye|nahi\s+chaahiye|ab\s+nahi|नहीं चाहिए|ऑर्डर नहीं किया|ऑर्डर नहीं|वापस|रद्द|வேண்டாம்|ரத்து|திருப்பி|ஆர்டர் செய்யவில்லை/i;

const PREPAID_RE =
  /online|upi|prepaid|\bpay\b|payment|link\s+(?:bhej|send)|send\s+(?:me\s+)?(?:a\s+)?link|नकद|ऑनलाइन|भुगतान|पेमेंट|பணம்|ஆன்லைனில்|செலுத்த|லிங்க்/i;

const ADDRESS_WORD_RE =
  /address|ghar|house|flat|plot|building|street|colony|nagar|pin\b|pincode|landmark|near|ke\s+paas|ke\s+pas|के\s+पास|அருகில்|अरुगिल|पता|मकान|पिनकोड|முகவரி|பின்கோடு/i;

const OFF_TOPIC_RE =
  /cricket|match|score|ipl|football|weather|movie|song|joke|news|politics|election|capital of|who is|recommend|phone\s+batao|accha\s+phone|acha\s+phone|phone\s+suggest|bike|stock|share\s+market|मैच|स्कोर|क्रिकेट|मौसम|போட்டி|மேட்ச்|ஸ்கோர்|யார்\s+ஜெயித்தார்/i;

const OPT_OUT_RE = /^stop[\s.!,]*$/i;

export function looksLikeAddress(text, ctx = {}) {
  const t = String(text || '');
  const pin = extractPincode(t);
  if (!pin) return false;
  if (ADDRESS_WORD_RE.test(t)) return true;
  if ((ctx.reason_code || ctx.reason) === 'ADDRESS_ISSUE') return true;
  return false;
}

export function confirmKind(text) {
  const t = String(text || '').trim().toLowerCase();
  if (!t) return 'other';
  const neg =
    /\b(no|not|nope|nahi|nahin|na|mat|galat|wrong|change|badlo|badal|cancel|don'?t|didn'?t|never)\b/.test(t) ||
    /नहीं|मत|गलत|रद्द/.test(t) ||
    /வேண்டாம்|இல்லை|தவறு|ரத்து/.test(t);
  const affirm =
    /^(yes|yeah|yep|yup|ok|okay|correct|right|sure|confirm|confirmed|haan|han|haa|ha|ji|sahi|sahi hai|theek|thik|theek hai|thik hai|bilkul|done)\b/i.test(t) ||
    /सही है|हाँ|हां|ठीक है|जी हाँ|जी हां/.test(t) ||
    /ஆம்|ஆமாம்|சரி/.test(t);
  if (neg) return 'negate';
  if (affirm) return 'confirm';
  return 'other';
}

export function classifyIntent(text, ctx = {}) {
  const t = String(text || '').trim();
  const lower = t.toLowerCase();
  if (!t) return 'unclear';
  // STOP opt-out: exact "STOP" or an explicit stop-messaging request.
  if (OPT_OUT_RE.test(lower) || /\bstop\s+(bhejna|bhejo|bhejein|bhej\b|sending|messaging|messages?|spam|karo|karna|mat)\b/i.test(lower)) {
    return 'opt_out';
  }
  if (/unsubscribe|opt[\s-]?out|messages?\s+band|msg\s+band|message\s+mat\s+bhej|message\s+bhejna\s+band/i.test(lower)) {
    return 'opt_out';
  }
  if (ABUSE_RE.test(t)) return 'abuse';
  if (NO_PROMISE_RE.test(t)) return 'no_promise';
  if (OFF_TOPIC_RE.test(t)) return 'off_topic';
  if (looksLikeAddress(t, ctx)) return 'address';
  if (RTO_RE.test(t)) return 'rto';
  if (PREPAID_RE.test(t)) return 'prepaid';
  const ra = parseReattempt(t);
  if (ra.day_offset !== null || ra.slot) return 'reattempt';
  const ck = confirmKind(t);
  if (ck === 'confirm') return 'confirm';
  if (ck === 'negate') return 'negate';
  return 'unclear';
}

// ------------------------- Conversation turn -------------------------
// conv fields mutated here: language, state, status, outcome, last_action,
// pending, reminder_sent, reminder_due_at, resolved_at.

function addrData(p) {
  return { line1: p.line1, landmark: p.landmark, pincode: p.pincode };
}

async function handleAddress(conv, raw, lang, deps, existing = {}) {
  const parsed = parseAddress(raw);
  const p = { ...existing };
  if (parsed.line1 && parsed.line1.trim()) p.line1 = cleanLine1(parsed.line1);
  if (parsed.line1 && /^\d{4,7}$/.test(p.line1 || '')) delete p.line1;
  if (parsed.landmark) p.landmark = parsed.landmark;
  if (parsed.pincode) p.pincode = parsed.pincode;
  p.op = 'address_update';
  conv.pending = p;

  if (!p.line1) {
    conv.state = 'awaiting_address';
    conv.last_action = 'ask_details';
    return { replies: [miscMessage('askLine1', lang)], action: 'ask_details' };
  }
  if (!p.landmark) {
    conv.state = 'awaiting_address';
    conv.last_action = 'ask_details';
    return { replies: [miscMessage('askLandmark', lang)], action: 'ask_details' };
  }
  if (!p.pincode) {
    conv.state = 'awaiting_pincode';
    conv.last_action = 'ask_pincode';
    return { replies: [miscMessage('askPincode', lang)], action: 'ask_pincode' };
  }
  if (!/^\d{6}$/.test(p.pincode)) {
    conv.state = 'awaiting_pincode';
    conv.last_action = 'pincode_rejected';
    await deps.timeline(conv, 'pincode_rejected', `Pincode ${p.pincode} rejected: not 6 digits`);
    return {
      replies: [miscMessage('invalidPincode', lang, p.pincode) + miscMessage('askPincode', lang)],
      action: 'pincode_rejected',
    };
  }
  let chk;
  try {
    chk = await deps.checkPincode(p.pincode);
  } catch {
    conv.state = 'awaiting_pincode';
    conv.last_action = 'pincode_check_failed';
    return { replies: [miscMessage('pincodeCheckFailed', lang)], action: 'pincode_check_failed' };
  }
  if (!chk || !chk.serviceable) {
    conv.state = 'awaiting_pincode';
    conv.last_action = 'pincode_rejected';
    await deps.timeline(conv, 'pincode_rejected', `Pincode ${p.pincode} rejected by serviceability check`);
    return {
      replies: [miscMessage('invalidPincode', lang, p.pincode) + miscMessage('askPincode', lang)],
      action: 'pincode_rejected',
    };
  }
  conv.state = 'awaiting_confirm';
  conv.last_action = 'ask_confirm';
  await deps.timeline(conv, 'pincode_validated', 'Pincode accepted by serviceability check');
  return { replies: [askConfirm(lang, 'address', addrData(p))], action: 'ask_confirm' };
}

function handleReattempt(conv, raw, lang, deps, existing = {}) {
  const parsed = parseReattempt(raw);
  const p = { op: 'reattempt' };
  if (existing.day_offset !== undefined && existing.day_offset !== null) p.day_offset = existing.day_offset;
  if (existing.slot) p.slot = existing.slot;
  if (parsed.day_offset !== null && parsed.day_offset !== undefined) p.day_offset = parsed.day_offset;
  if (parsed.slot) p.slot = parsed.slot;

  const hasDay = p.day_offset !== undefined && p.day_offset !== null;
  const hasSlot = !!p.slot;
  if (!hasDay || !hasSlot) {
    conv.pending = p;
    conv.state = 'awaiting_customer';
    conv.last_action = 'ask_details';
    const reply = hasSlot
      ? miscMessage('askDay', lang)
      : hasDay
        ? miscMessage('askSlot', lang)
        : miscMessage('askDaySlot', lang);
    return { replies: [reply], action: 'ask_details' };
  }
  p.date = computeReattemptDate(p.day_offset, deps.now());
  conv.pending = p;
  conv.state = 'awaiting_confirm';
  conv.last_action = 'ask_confirm';
  return { replies: [askConfirm(lang, 'reattempt', reattemptData(p.date, p.slot, lang))], action: 'ask_confirm' };
}

function allowedCheck(conv, op, lang, deps) {
  const cfg = deps.cfg || defaultConfig();
  const key = op === 'address_update' ? 'address_update' : op;
  if ((cfg.allowed_actions || DEFAULT_CONFIG.allowed_actions).includes(key)) return null;
  conv.last_action = 'not_allowed';
  return deps.timeline(conv, 'action_not_allowed', `Brand config blocks ${key}`).then(() => ({
    replies: [miscMessage('actionNotAllowed', lang)],
    action: 'not_allowed',
  }));
}

async function executePending(conv, lang, deps, now) {
  const p = conv.pending || {};
  const op = p.op;
  const blocked = await allowedCheck(conv, op, lang, deps);
  if (blocked) {
    conv.pending = {};
    conv.state = 'awaiting_customer';
    return blocked;
  }

  let payload;
  let data = {};
  let outcome = op;

  if (op === 'reattempt') {
    const iso = computeReattemptDate(p.day_offset ?? 1, now);
    payload = { date: iso, slot: p.slot, note: 'Customer confirmed via chat' };
    data = reattemptData(iso, p.slot, lang);
  } else if (op === 'address_update') {
    const city = p.city || conv.city || '';
    payload = { line1: p.line1, landmark: p.landmark, city, pincode: p.pincode };
    data = addrData(p);
  } else if (op === 'prepaid') {
    payload = {};
  } else if (op === 'rto') {
    payload = { reason: 'Customer confirmed return (RTO) in chat' };
  } else {
    conv.pending = {};
    conv.state = 'awaiting_customer';
    return { replies: [clarifyQuestion(lang, conv.reason_code)], action: 'clarify' };
  }

  const res = await deps.writeBack(conv, op, payload);
  if (res && res.ok) {
    if (op === 'prepaid') data = { link: (res.response && res.response.payment_link) || '' };
    conv.pending = {};
    conv.state = 'resolved';
    conv.status = 'resolved';
    conv.outcome = outcome;
    conv.last_action = outcome;
    conv.resolved_at = now;
    conv.reminder_due_at = null;
    return { replies: [confirmedMessage(lang, op, data)], action: outcome, write: res };
  }
  conv.last_action = 'write_failed';
  return { replies: [miscMessage('writeFailed', lang)], action: 'write_failed', write: res };
}

export async function runTurn(conv, text, deps) {
  const now = deps.now();
  const raw = String(text ?? '').trim();
  const cfg = deps.cfg || defaultConfig();
  const allowedLangs = cfg.languages && cfg.languages.length ? cfg.languages : DEFAULT_CONFIG.languages;
  const prevLang = conv.language || 'en';

  if (conv.state === 'opted_out' || conv.status === 'opted_out') {
    return { replies: [], action: 'opt_out_noop' };
  }

  // No customer message: no-reply tick. One reminder, then hand to ops.
  if (!raw) {
    if (conv.state === 'resolved') return { replies: [], action: 'resolved_noop' };
    if (!conv.reminder_sent) {
      conv.reminder_sent = 1;
      conv.reminder_due_at = null;
      await deps.timeline(conv, 'reminder_sent', 'One reminder sent to customer');
      return { replies: [reminderMessage(prevLang, conv.reason_code)], action: 'reminder' };
    }
    if (conv.state !== 'escalated') {
      conv.pending = {};
      conv.state = 'escalated';
      conv.status = 'escalated';
      conv.outcome = conv.outcome || 'no_reply';
      conv.last_action = 'no_reply';
      conv.resolved_at = conv.resolved_at || now;
      conv.reminder_due_at = null;
      await deps.timeline(conv, 'handed_to_ops', 'No reply after one reminder; handed to ops');
      return { replies: [], action: 'no_reply_escalated' };
    }
    return { replies: [], action: 'no_reply_noop' };
  }

  let lang = detectLanguage(raw, prevLang);
  if (!allowedLangs.includes(lang)) lang = allowedLangs[0] || 'en';
  conv.language = lang;

  const intent = classifyIntent(raw, conv);

  // STOP is always honoured, even after a human takeover flag or escalation.
  if (intent === 'opt_out') {
    const res = await deps.writeBack(conv, 'opt_out', {});
    conv.pending = {};
    conv.state = 'opted_out';
    conv.status = 'opted_out';
    conv.outcome = 'opt_out';
    conv.last_action = 'opt_out';
    conv.resolved_at = conv.resolved_at || now;
    conv.reminder_due_at = null;
    return { replies: [miscMessage('optOutConfirm', lang)], action: 'opt_out', write: res };
  }

  if (conv.human_takeover) {
    // A human ops agent owns the chat. Only STOP above is auto-handled.
    return { replies: [], action: 'human' };
  }

  if (intent === 'abuse') {
    if (conv.state === 'escalated') return { replies: [], action: 'close_polite' };
    conv.pending = {};
    conv.state = 'escalated';
    conv.status = 'escalated';
    conv.outcome = conv.outcome || 'close_polite';
    conv.last_action = 'close_polite';
    conv.resolved_at = conv.resolved_at || now;
    conv.reminder_due_at = null;
    await deps.timeline(conv, 'closed_politely', 'Closed politely; no TMS write-back');
    return { replies: [miscMessage('closePolite', lang)], action: 'close_polite' };
  }

  if (conv.state === 'escalated') {
    return { replies: [], action: 'escalated_noop' };
  }

  if (intent === 'no_promise') {
    conv.last_action = 'no_promise';
    await deps.timeline(conv, 'no_promise_refused', 'Customer asked for discount/refund; refused politely');
    return { replies: [miscMessage('noPromise', lang)], action: 'no_promise' };
  }

  if (conv.state === 'resolved') {
    return { replies: [miscMessage('alreadyResolved', lang)], action: 'already_resolved' };
  }

  // ----- Waiting for a corrected pincode -----
  if (conv.state === 'awaiting_pincode') {
    if (intent === 'rto') {
      const blocked = await allowedCheck(conv, 'rto', lang, deps);
      if (blocked) return blocked;
      conv.pending = { op: 'rto' };
      conv.state = 'awaiting_confirm';
      conv.last_action = 'ask_confirm';
      return { replies: [askConfirm(lang, 'rto', {})], action: 'ask_confirm' };
    }
    if (intent === 'reattempt') {
      return handleReattempt(conv, raw, lang, deps, {});
    }
    const pin = extractPincode(raw);
    if (!pin || !/^\d{6}$/.test(pin)) {
      if (intent === 'off_topic') {
        conv.last_action = 'redirect';
        return { replies: [redirectMessage(lang, conv.reason_code)], action: 'redirect' };
      }
      const bad = pin && /^\d{4,7}$/.test(pin) ? miscMessage('invalidPincode', lang, pin) : '';
      return { replies: [bad + miscMessage('askPincode', lang)], action: 'awaiting_pincode' };
    }
    const p = conv.pending || {};
    let chk;
    try {
      chk = await deps.checkPincode(pin);
    } catch {
      return { replies: [miscMessage('pincodeCheckFailed', lang)], action: 'pincode_check_failed' };
    }
    if (!chk || !chk.serviceable) {
      conv.last_action = 'pincode_rejected';
      await deps.timeline(conv, 'pincode_rejected', `Pincode ${pin} rejected by serviceability check`);
      return {
        replies: [miscMessage('invalidPincode', lang, pin) + miscMessage('askPincode', lang)],
        action: 'pincode_rejected',
      };
    }
    p.op = 'address_update';
    p.pincode = pin;
    conv.pending = p;
    if (!p.line1) {
      conv.state = 'awaiting_address';
      return { replies: [miscMessage('askLine1', lang)], action: 'ask_details' };
    }
    if (!p.landmark) {
      conv.state = 'awaiting_address';
      return { replies: [miscMessage('askLandmark', lang)], action: 'ask_details' };
    }
    conv.state = 'awaiting_confirm';
    conv.last_action = 'ask_confirm';
    await deps.timeline(conv, 'pincode_validated', 'Pincode accepted by serviceability check');
    return { replies: [askConfirm(lang, 'address', addrData(p))], action: 'ask_confirm' };
  }

  // ----- Waiting for missing address details -----
  if (conv.state === 'awaiting_address') {
    if (intent === 'rto') {
      const blocked = await allowedCheck(conv, 'rto', lang, deps);
      if (blocked) return blocked;
      conv.pending = { op: 'rto' };
      conv.state = 'awaiting_confirm';
      conv.last_action = 'ask_confirm';
      return { replies: [askConfirm(lang, 'rto', {})], action: 'ask_confirm' };
    }
    if (intent === 'reattempt') return handleReattempt(conv, raw, lang, deps, {});
    if (intent === 'off_topic') {
      conv.last_action = 'redirect';
      return { replies: [redirectMessage(lang, conv.reason_code)], action: 'redirect' };
    }
    return handleAddress(conv, raw, lang, deps, conv.pending || {});
  }

  // ----- Waiting for a yes/no confirmation -----
  if (conv.state === 'awaiting_confirm' && conv.pending && conv.pending.op) {
    const p = conv.pending;
    if (intent === 'reattempt') {
      return handleReattempt(conv, raw, lang, deps, p.op === 'reattempt' ? p : {});
    }
    if (intent === 'address') {
      return handleAddress(conv, raw, lang, deps, p.op === 'address_update' ? p : {});
    }
    if (intent === 'prepaid') {
      const blocked = await allowedCheck(conv, 'prepaid', lang, deps);
      if (blocked) return blocked;
      conv.pending = { op: 'prepaid' };
      conv.state = 'awaiting_confirm';
      return { replies: [askConfirm(lang, 'prepaid', {})], action: 'ask_confirm' };
    }
    if (intent === 'rto') {
      const blocked = await allowedCheck(conv, 'rto', lang, deps);
      if (blocked) return blocked;
      conv.pending = { op: 'rto' };
      conv.state = 'awaiting_confirm';
      return { replies: [askConfirm(lang, 'rto', {})], action: 'ask_confirm' };
    }
    const ck = confirmKind(raw);
    if (ck === 'confirm') {
      return executePending(conv, lang, deps, now);
    }
    if (ck === 'negate') {
      conv.pending = {};
      conv.state = 'awaiting_customer';
      conv.last_action = 'pending_cancelled';
      await deps.timeline(conv, 'pending_cancelled', 'Customer declined the confirmation');
      return { replies: [clarifyQuestion(lang, conv.reason_code)], action: 'clarify' };
    }
    if (intent === 'off_topic') {
      conv.last_action = 'redirect';
      return { replies: [redirectMessage(lang, conv.reason_code)], action: 'redirect' };
    }
    // Unclear reply: re-ask the same confirmation.
    let data = {};
    if (p.op === 'reattempt') {
      data = reattemptData(computeReattemptDate(p.day_offset ?? 1, now), p.slot, lang);
    } else if (p.op === 'address_update') {
      data = addrData(p);
    }
    return { replies: [askConfirm(lang, p.op, data)], action: 'reask_confirm' };
  }

  // ----- Fresh turn (awaiting the customer's first or next reply) -----
  if (intent === 'rto') {
    const blocked = await allowedCheck(conv, 'rto', lang, deps);
    if (blocked) return blocked;
    conv.pending = { op: 'rto' };
    conv.state = 'awaiting_confirm';
    conv.last_action = 'ask_confirm';
    return { replies: [askConfirm(lang, 'rto', {})], action: 'ask_confirm' };
  }
  if (intent === 'address') {
    return handleAddress(conv, raw, lang, deps, {});
  }
  if (intent === 'prepaid' || (intent === 'confirm' && conv.reason_code === 'COD_NOT_READY')) {
    const blocked = await allowedCheck(conv, 'prepaid', lang, deps);
    if (blocked) return blocked;
    conv.pending = { op: 'prepaid' };
    conv.state = 'awaiting_confirm';
    conv.last_action = 'ask_confirm';
    return { replies: [askConfirm(lang, 'prepaid', {})], action: 'ask_confirm' };
  }
  if (intent === 'reattempt') {
    return handleReattempt(conv, raw, lang, deps, {});
  }
  if (intent === 'off_topic') {
    conv.last_action = 'redirect';
    await deps.timeline(conv, 'off_topic_redirected', 'Off-topic message steered back to the delivery');
    return { replies: [redirectMessage(lang, conv.reason_code)], action: 'redirect' };
  }
  conv.last_action = 'clarify';
  return { replies: [clarifyQuestion(lang, conv.reason_code)], action: 'clarify' };
}

export { startMessage };
