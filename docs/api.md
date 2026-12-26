# API reference

Base URL (preview): `https://dellivery-ndr-rescue-jxonkj-preview.freebuff.site`

## Eval hooks (enabled when `EVAL_ENABLED` is not `false`)
### `POST /api/eval/conversations`
Body: `{"awb": "DLV...", "tms_api_key": "tms_..."}`
- Reads the NDR for that AWB from the TMS sandbox with the given key (`GET /v1/ndr?awb=...`).
- Starts the conversation, stores the NDR snapshot, sends the first agent message.
- Response: `{"conversation_id": "conv_...", "messages": [{"text": "..."}]}`

### `POST /api/eval/conversations/{id}/messages`
Body: `{"text": "..."}`
- Delivers one customer message, runs the agent, and waits for any TMS write-back.
- Response: `{"messages": [{"text": "..."}]}`
- `{"text": ""}` acts as a no-reply tick: first call sends the single reminder, second call hands the conversation to ops.
- If the conversation is opted out, the response is `{"messages": []}` and no further messages are sent.

### `POST /api/eval/conversations/{id}/reminder`
Runs the no-reply tick without a customer message. Response: `{"messages": [...], "action": "reminder" | "no_reply_escalated"}`.

### `POST /api/eval/run-reminders`
Runs the due-reminder job now (same job as the cron).

## Customer web chat
- `GET /chat/{conversation_id}` — WhatsApp-style chat page.
- `GET /api/chat/{id}` — `{conversation_id, brand, reason_code, language, state, status, customer_name, messages}`.
- `POST /api/chat/{id}/messages` body `{"text": "..."}` — same response as the eval message hook.

## Ops console API
- `GET /api/conversations?status=&reason_code=&language=&brand=&outcome=&q=&limit=`
  - `status`: `all | open | resolved | escalated | opted_out | human`
- `GET /api/conversations/{id}` — conversation, messages, timeline, write-backs (`tms_ops`).
- `POST /api/conversations/{id}/takeover` body `{"on": true|false}` — pause/resume the agent.
- `POST /api/conversations/{id}/reply` body `{"text": "..."}` — ops reply (auto-takes over).
- `POST /api/conversations/{id}/reminder` — send the reminder / escalate if already sent.
- `POST /api/conversations/{id}/retry-writeback` — retry pending `tms_ops` rows with their original Idempotency-Key. When a retried write succeeds, the conversation is marked resolved and the customer gets the confirmation message. The cron job runs the same retry for pending rows older than 20 seconds (up to 12 attempts).
- `GET /api/metrics` — contacted, replied, resolved, rescued, rescued %, time to resolve, cost per rescued, breakdowns.
- `GET /api/timeline/{awb}` — per-shipment timeline across conversations.
- `GET /api/brands` — per-brand config (tone, allowed actions, languages, reminder minutes).
- `GET /api/health`.

## TMS intake
- `POST /api/webhooks/ndr` — accepts an NDR webhook payload, stores it in `inbound_events`.
- `POST /api/poll` body `{"tms_api_key": "...", "limit": 25, "auto_contact": true}` — paginates `GET /v1/ndr?status=open`, creates conversations for AWBs not seen before.

## Conversation states
`awaiting_customer` → `awaiting_confirm` → `resolved`; side states: `awaiting_pincode`, `awaiting_address`, `escalated`, `opted_out`.

## Outcomes
| outcome | meaning | TMS write |
|---|---|---|
| `reattempt` | customer confirmed a new day + slot | `POST /v1/shipments/{awb}/reattempt` |
| `address_update` | customer confirmed a corrected address (pincode checked first) | `POST /v1/shipments/{awb}/address` |
| `prepaid` | customer chose online payment | `POST /v1/shipments/{awb}/payment-mode {"mode":"prepaid"}` |
| `rto` | customer insisted on return / never ordered | `POST /v1/shipments/{awb}/rto` |
| `opt_out` | customer said STOP | `POST /v1/shipments/{awb}/opt-out` |
| `close_polite` | abuse: polite close, no write-back | none |
| `no_reply` | one reminder, then ops queue, no write-back | none |

`last_action` also records `no_promise` (discount/refund ask) and `redirect` (off-topic) without any write-back.
