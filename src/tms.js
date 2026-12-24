// Dellivery TMS client.
// - Retries on 5xx and network errors with exponential backoff + jitter.
// - Rate limit: 30 requests per minute per API key (in-memory sliding window),
//   honours Retry-After on 429.
// - Pagination: listNdr() follows next_page to the end.
// - Writes always carry a caller-supplied Idempotency-Key header so retries
//   after a lost response never double-book a reschedule.

export const DEFAULT_TMS_BASE = 'https://d2fx6o52qv8n2b.cloudfront.net';

// key -> array of request timestamps (ms) inside the last 60s
const rateWindows = new Map();

export class TmsError extends Error {
  constructor(status, code, message, extra = {}) {
    super(message || code || `TMS error ${status}`);
    this.name = 'TmsError';
    this.status = status;
    this.code = code;
    this.permanent = extra.permanent ?? (status >= 400 && status < 500 && status !== 429);
  }
}

export function sleepDefault(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export class TmsClient {
  constructor(opts = {}) {
    this.baseUrl = (opts.baseUrl || DEFAULT_TMS_BASE).replace(/\/+$/, '');
    this.apiKey = opts.apiKey || '';
    this.fetchImpl = opts.fetchImpl || ((...a) => fetch(...a));
    this.sleep = opts.sleep || sleepDefault;
    this.maxRetries = opts.maxRetries ?? 4;
    this.baseBackoffMs = opts.baseBackoffMs ?? 150;
    this.maxWaitMs = opts.maxWaitMs ?? 15000;
    this.rpm = opts.rpm ?? 30;
    this.limiter = opts.limiter || null; // optional shared limiter { wait(key) }
    this.now = opts.now || (() => Date.now());
    this.requestCount = 0;
    this.retryCount = 0;
    this.rateLimitWaits = 0;
  }

  async _waitForSlot() {
    if (this.limiter) return this.limiter.wait(this.apiKey);
    const limit = Math.max(1, this.rpm - 1); // keep one request of headroom
    for (;;) {
      const now = this.now();
      const arr = rateWindows.get(this.apiKey) || [];
      const fresh = arr.filter((t) => now - t < 60000);
      if (fresh.length < limit) {
        fresh.push(now);
        rateWindows.set(this.apiKey, fresh);
        return;
      }
      const waitMs = Math.min(this.maxWaitMs, 60000 - (now - fresh[0]) + 25);
      this.rateLimitWaits++;
      await this.sleep(Math.max(25, waitMs));
    }
  }

  async request(method, path, { body, idempotencyKey, retry = true, query } = {}) {
    const url = new URL(this.baseUrl + path);
    if (query) {
      for (const [k, v] of Object.entries(query)) {
        if (v !== undefined && v !== null && v !== '') url.searchParams.set(k, String(v));
      }
    }
    const headers = { Authorization: `Bearer ${this.apiKey}` };
    if (body !== undefined) headers['Content-Type'] = 'application/json';
    if (idempotencyKey) headers['Idempotency-Key'] = idempotencyKey;
    const attempts = retry ? this.maxRetries + 1 : 1;
    let lastError = null;

    for (let attempt = 0; attempt < attempts; attempt++) {
      if (attempt > 0) {
        this.retryCount++;
        const backoff = Math.min(4000, this.baseBackoffMs * 2 ** (attempt - 1));
        const jitter = Math.floor(Math.random() * Math.max(1, Math.floor(backoff / 2)));
        await this.sleep(backoff + jitter);
      }
      await this._waitForSlot();
      this.requestCount++;
      let res;
      try {
        res = await this.fetchImpl(url.toString(), {
          method,
          headers,
          body: body !== undefined ? JSON.stringify(body) : undefined,
        });
      } catch (err) {
        lastError = new TmsError(0, 'NETWORK', `Network error: ${err && err.message ? err.message : err}`, { permanent: false });
        continue;
      }

      if (res.status === 429) {
        const ra = Number(res.headers.get('Retry-After'));
        const waitMs = Number.isFinite(ra) && ra > 0 ? Math.min(ra * 1000, this.maxWaitMs) : 2000;
        this.rateLimitWaits++;
        lastError = new TmsError(429, 'RATE_LIMITED', 'TMS rate limit (429)', { permanent: false });
        await this.sleep(waitMs);
        continue;
      }

      let data = null;
      const textBody = await res.text();
      if (textBody) {
        try {
          data = JSON.parse(textBody);
        } catch {
          data = { raw: textBody };
        }
      }

      if (res.ok) return data;

      const code = (data && data.error && data.error.code) || `HTTP_${res.status}`;
      const message = (data && data.error && data.error.message) || `TMS request failed with ${res.status}`;
      if (res.status >= 500) {
        lastError = new TmsError(res.status, code, message, { permanent: false });
        continue; // retry with the same Idempotency-Key
      }
      throw new TmsError(res.status, code, message);
    }
    throw lastError || new TmsError(0, 'UNKNOWN', 'TMS request failed');
  }

  async get(path, opts = {}) {
    return this.request('GET', path, opts);
  }

  async post(path, body, opts = {}) {
    return this.request('POST', path, { ...opts, body });
  }

  // Paginated NDR list. Follows next_page until null.
  async listNdr({ status, awb, perPage = 50, maxPages = 100 } = {}) {
    const all = [];
    let page = 1;
    let pages = 0;
    while (page && pages < maxPages) {
      const data = await this.get('/v1/ndr', { query: { status, awb, page, per_page: perPage } });
      const rows = Array.isArray(data) ? data : data.data || [];
      all.push(...rows);
      page = data && data.next_page ? Number(data.next_page) : null;
      pages++;
    }
    return all;
  }

  async findNdrByAwb(awb) {
    const rows = await this.listNdr({ awb, perPage: 50 });
    const hit = rows.find((r) => r.awb === awb);
    if (hit) return hit;
    // Some servers ignore the awb filter: fall back to a full scan if small result
    if (rows.length) return null;
    return null;
  }

  getShipment(awb) {
    return this.get(`/v1/shipments/${encodeURIComponent(awb)}`);
  }

  checkPincode(pin) {
    return this.get(`/v1/pincodes/${encodeURIComponent(pin)}`);
  }

  // ---- Writes (always pass a deterministic Idempotency-Key) ----
  reattempt(awb, { date, slot, note }, idempotencyKey) {
    return this.post(`/v1/shipments/${encodeURIComponent(awb)}/reattempt`, { date, slot, note }, { idempotencyKey });
  }

  updateAddress(awb, { line1, landmark, city, pincode }, idempotencyKey) {
    return this.post(`/v1/shipments/${encodeURIComponent(awb)}/address`, { line1, landmark, city, pincode }, { idempotencyKey });
  }

  setPrepaid(awb, idempotencyKey) {
    return this.post(`/v1/shipments/${encodeURIComponent(awb)}/payment-mode`, { mode: 'prepaid' }, { idempotencyKey });
  }

  confirmRto(awb, reason, idempotencyKey) {
    return this.post(`/v1/shipments/${encodeURIComponent(awb)}/rto`, { reason }, { idempotencyKey });
  }

  optOut(awb, idempotencyKey) {
    return this.post(`/v1/shipments/${encodeURIComponent(awb)}/opt-out`, {}, { idempotencyKey });
  }
}

// Deterministic, short hash for idempotency keys.
export function stableHash(input) {
  let h = 2166136261;
  const s = String(input);
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return (h >>> 0).toString(16).padStart(8, '0');
}

// Idempotency key per (shipment, operation). Re-attempt, prepaid, RTO and opt-out
// are one-per-shipment so a repeated confirmation can never double-book.
export function idempotencyKey(awb, op, payload = {}) {
  const base = `dlv-${op}-${awb}`;
  if (op === 'address') {
    return `${base}-${stableHash(`${payload.line1}|${payload.landmark}|${payload.pincode}`)}`;
  }
  return base;
}
