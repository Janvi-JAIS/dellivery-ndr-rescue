# Dellivery NDR Rescue

AI chat agent for Dellivery's failed COD deliveries (NDR). It reaches the customer on a WhatsApp-style chat within minutes, in English / Hinglish / Hindi / Tamil, fixes what can be fixed (new delivery slot, corrected address, switch to prepaid), writes the outcome back to the TMS safely, and gives the NDR desk a live console with human takeover.

- **Live deployment (preview):** https://dellivery-ndr-rescue-jxonkj-preview.freebuff.site
- **Ops console:** https://dellivery-ndr-rescue-jxonkj-preview.freebuff.site/
- **Eval hooks (enabled by default, `EVAL_ENABLED=true`):**
  - `POST /api/eval/conversations` body `{"awb", "tms_api_key"}` → `{"conversation_id", "messages": [{"text"}]}`
  - `POST /api/eval/conversations/{id}/messages` body `{"text"}` → `{"messages": [{"text"}]}` (returns after the TMS write-back finishes)
  - `{"text": ""}` acts as a no-reply tick: first call sends the one reminder, second hands to ops.

## Architecture

```
TMS (poll / webhook) → Worker orchestrator (D1) → multilingual agent → customer web chat /chat/{id}
                                 │                      │
                                 │                      └─→ TMS write-back (retries, rate limit, Idempotency-Key, ledger)
                                 └─→ Ops console (/) : live list, filters, takeover, reply, timeline, metrics
```

Stack: Cloudflare Worker (ES modules, no runtime dependencies) + D1 + static assets. The agent is deterministic and runs locally inside the Worker — no customer text goes to any third-party AI.

See [docs/architecture.md](docs/architecture.md), [docs/discovery.md](docs/discovery.md), [docs/api.md](docs/api.md), [docs/runbook.md](docs/runbook.md), [docs/eval.md](docs/eval.md).

## Requirements coverage

| Req | Where |
|---|---|
| **M1 Discovery note** | [docs/discovery.md](docs/discovery.md) — users, current process, metrics, scope/non-scope, risks |
| **M2 TMS integration** | [src/tms.js](src/tms.js) + `performWrite` in [src/worker.js](src/worker.js): retries with exponential backoff + jitter on 5xx/network, 30 req/min per-key sliding-window limiter + `Retry-After` on 429, `next_page` pagination, deterministic `Idempotency-Key` + D1 `tms_ops` ledger so retries after a lost response never double-book a reschedule |
| **M3 Conversation agent** | [src/agent.js](src/agent.js) + [src/i18n.js](src/i18n.js): reason-specific opener, language mirroring for en/hinglish/hi/ta, structured outcomes (re-attempt day+slot with Sunday/3-day rules, address with `GET /v1/pincodes` serviceability check, prepaid link), confirm-back summary, one reminder then ops hand-off, polite close on abuse, redirect off-topic, refuse discount/refund asks |
| **M4 Write-back & timeline** | Outcomes update the TMS (`reattempt`, `address`, `payment-mode`, `rto`, `opt-out`); per-shipment timeline at `GET /api/timeline/{awb}` and in the console; TMS timeline updated too |
| **M5 Ops console** | [public/index.html](public/index.html) + [public/app.js](public/app.js): live list, filters (status/reason/language/brand/search), chat view, timeline, write-back ledger, human takeover + ops reply, manual reminder, metrics (contacted, resolved, rescued %, time to resolve, cost per rescue) |
| **M6 Safety** | No third-party LLM calls; PII redacted in logs and masked in timeline/console (`redactPII`, `maskPhone`, `maskAddressLine`, `maskPincode`); no refund/discount/free-delivery promises; `STOP` opts out once and never messages again (`POST /opt-out` in TMS) |
| **G1 Eval harness + cost** | [scripts/eval.mjs](scripts/eval.mjs): plays all 300 sample conversations through the live hooks, verifies TMS state + outcome + replies, reports accuracy and ₹ cost per rescued shipment — results in [docs/eval.md](docs/eval.md) |
| **G2 Brand config** | `DEFAULT_CONFIG` / `BRAND_OVERRIDES` / `BRAND_CONFIG` env: tone, allowed actions, languages, reminder minutes; `GET /api/brands` |
| **Bonus** | Pincode serviceability check (live) and Hindi/Tamil script replies (live). Outbound voice call is not built (no telephony contract). |

## Run locally

```bash
npm install
npm run dev      # wrangler dev on http://127.0.0.1:8787 (local D1 + assets)
npm test         # unit tests, including all 300 sample conversations
```

## Eval harness

```bash
node scripts/eval.mjs --base http://127.0.0.1:8787 --key <tms_key> --limit 20
node scripts/eval.mjs --base https://dellivery-ndr-rescue-jxonkj-preview.freebuff.site --tenants 8 --report eval-report.json
```

It creates a fresh NDR per sample (`POST /v1/sandbox/ndr`), plays the customer turns, retries a pending write-back once like an ops agent would, then checks the TMS shipment, conversation outcome, timeline and replies.

## Repo layout

```
src/worker.js      API, eval hooks, chat, ops API, poll/webhook, reminders, write-back ledger
src/agent.js       language detection, intent/date/address parsing, conversation state machine
src/i18n.js        en / hinglish / hi / ta templates (no promises, no PII)
src/tms.js         TMS client: retries, rate limit, pagination, Idempotency-Key
src/db.js          D1 schema, PII masking/redaction, data helpers
public/            ops console (index.html, app.js, styles.css) + customer chat (chat.html, chat.js)
scripts/eval.mjs   eval harness over the 300 sample conversations + cost per rescue
tests/             node:test unit + flow tests
data/              pilot pack data (2,000 NDR events, 300 sample conversations)
docs/              discovery, architecture, API, runbook, eval results, pilot pack copies
wrangler.toml      local dev config
deploy.json        Sites deploy manifest
```

## Walkthrough notes
- **Explaining a wrong reschedule to the ops head:** start with the write-back ledger (`tms_ops`): every write has a deterministic `Idempotency-Key` (`dlv-reattempt-{awb}`) stored before the call. A retry after a lost response reuses the same key, so the TMS returns the original result instead of creating a second booking. A duplicate customer "yes" hits the stored `done` row and replays the response without calling the TMS. A slot change is a deliberate ops action, not an automatic retry.
- **Scoping trade-offs:** chat first (reachable inside 30 minutes without a telephony contract); deterministic local NLU (zero per-message cost, PII never leaves the Worker, validated against all 300 sample conversations); one re-attempt per shipment; address changes are re-checked against TMS pincode serviceability; voice calls deferred.
- **Week 1 of a real rollout:** contact rate, reply rate, rescued %, re-attempt success (>70%), RTO rate (31% → <24%), median time to resolve (<2h), write-back failure/retry rate, opt-out rate, complaint rate per 100 chats, cost per rescued shipment (<₹10).
