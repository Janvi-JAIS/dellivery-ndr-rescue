# Architecture

```
TMS sandbox (webhook + polling)                  Customer (web chat, WhatsApp-style)
        │                                                      ▲
        ▼                                                      │ /chat/{id}
┌──────────────────────── Cloudflare Worker (src/worker.js) ───────────────┐
│  /api/webhooks/ndr, /api/poll  ──►  conversation store (D1)               │
│  /api/eval/conversations        ──►  agent (src/agent.js, deterministic)  │
│  /api/chat/{id}/messages        ──►  TMS client (src/tms.js)              │
│  /api/conversations* (ops API)  ──►  write-back ledger (tms_ops, D1)      │
│  /api/metrics, /api/timeline    ──►  timeline (D1)                        │
│  cron (* * * * *)               ──►  reminders + hand-off to ops          │
└───────────────────────────────────────────────────────────────────────────┘
        │
        ▼
Ops console (/, public/index.html + app.js) — live list, filters, chat view,
human takeover, ops reply, timeline, write-back ledger, metrics.
```

## Flow
1. **NDR in:** ops triggers polling (`POST /api/poll` with a TMS key) or the TMS posts to `/api/webhooks/ndr`. The eval hooks create a conversation directly from an AWB via `GET /v1/ndr?awb=`.
2. **Start:** the agent sends one reason-specific opening message in the customer's preferred language (or English), and stores the NDR snapshot in D1.
3. **Reply handling (`POST .../messages`):** language is detected on every customer message (Devanagari → Hindi, Tamil script → Tamil, Roman Hindi markers → Hinglish, else English). Intent is classified: opt-out, abuse, discount/refund ask, off-topic, RTO/refusal, address, prepaid, re-attempt, confirm, negate, unclear.
4. **Structured outcome:** the agent asks for missing details (day + slot, or address + landmark + 6-digit pincode), checks pincode serviceability `GET /v1/pincodes/{pin}`, then shows a summary and asks for a yes/no confirmation.
5. **Write-back:** on confirmation it writes the TMS (`reattempt` / `address` / `payment-mode` / `rto` / `opt-out`) with a deterministic `Idempotency-Key`, records the result in `tms_ops`, and adds timeline events. The reply is sent only after the write finishes.
6. **Reminder / hand-off:** if the customer does not reply, one reminder is due (`reminder_due_at`). If still no reply, the conversation is escalated to the ops queue and appears on the console.
7. **Ops:** the console lists conversations with filters, opens the chat + timeline + write-back ledger, can take over (agent stops auto-replying), reply as ops, send the reminder, or retry a pending write-back.

## Storage (D1)
- `conversations` — one row per NDR conversation (state machine, outcome, language, pending details, masked NDR snapshot for views; TMS key kept server-side and never returned by APIs).
- `messages` — chat transcript (agent / customer / ops / system).
- `timeline` — per-shipment timeline in the worker (TMS keeps its own timeline too).
- `tms_ops` — idempotent write-back ledger keyed by `Idempotency-Key`, with pending/done status, attempts, request and stored response.
- `optouts`, `inbound_events` — opt-out ledger and raw webhook/poll audit.

## Idempotency
- `Idempotency-Key` is deterministic: `dlv-{op}-{awb}` for re-attempt, prepaid, RTO, opt-out; `dlv-address-{awb}-{hash(line1|landmark|pincode)}` for address.
- Before calling TMS we check `tms_ops`: if the key is `done`, we replay the stored response and do not call TMS again.
- If a call fails (network error, timeout, 5xx after the write landed), the key stays `pending`. Retries inside `TmsClient` and later retries from ops or the scheduled job reuse the same key, so the TMS dedupes.
- One re-attempt key per shipment means even a second confirmed slot can never create a second booking; ops handles changes manually.

## Safety
- No LLM provider is called. Text processing happens inside the Worker, so customer phone numbers and addresses never reach a third-party AI log.
- Logs (`safeLog`) redact 10-digit phone numbers and pincodes. Timeline details for addresses are masked (`Flat 3…****`, `****21`).
- Templates have no refund/discount/free-delivery language. STOP is always honoured (chat + TMS opt-out) and blocks all further messages.
