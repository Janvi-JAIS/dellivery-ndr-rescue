# Runbook

## Deploy / preview
The app runs as a Cloudflare Worker with a D1 database (`DB`) and static assets (`public/`).

- Site id: `3f6f9a52-8f4b-4a1e-9b7a-2c1d5e6f7a8b` (see `site.json`)
- Preview URL: `https://dellivery-ndr-rescue-jxonkj-preview.freebuff.site`
- Sites manifest: `deploy.json` (worker modules `src/*.js`, assets `public/`, binding `DB` added with D1 storage)
- Re-deploy: use the Sites tool with `manifestPath: "deploy.json"`, environment `preview`.

### Environment variables
| Name | Default | Purpose |
|---|---|---|
| `EVAL_ENABLED` | `true` | Enables `/api/eval/*` hooks. Set `false` to turn them off. |
| `AUTO_CONTACT` | `false` | If `true`, `/api/poll` creates conversations for new open NDRs. |
| `TMS_BASE_URL` | `https://d2fx6o52qv8n2b.cloudfront.net` | TMS sandbox base URL. |
| `TMS_API_KEY` | unset | Optional default key for `/api/poll` and webhook auto-contact. |
| `BRAND_CONFIG` | unset | Optional JSON: `{"default": {...}, "brands": {"Plum": {"tone": "formal", "allowed_actions": [...], "languages": [...]}}}` |
| `EVAL_REMINDER_MS` | `30000` | Reminder delay for eval-mode conversations. |
| `EVAL_ESCALATE_MS` | `30000` | Hand-off delay after a reminder in eval mode. |

Per-brand config (G2) defaults live in `src/worker.js` (`BRAND_OVERRIDES`) and `DEFAULT_CONFIG` in `src/agent.js`
(tone, allowed actions, languages, reminder minutes). Read it with `GET /api/brands`.

## Local development
```bash
npm install
npm run dev            # wrangler dev on http://127.0.0.1:8787 (local D1, local assets)
npm test               # unit tests incl. all 300 sample conversations
```
Smoke test:
```bash
curl -s http://127.0.0.1:8787/api/health
```

## Eval harness
```bash
# 300 sample conversations against a running deployment (creates 8 sandbox tenants for rate-limit headroom)
node scripts/eval.mjs --base https://dellivery-ndr-rescue-jxonkj-preview.freebuff.site --tenants 8 --report eval-report.json
# quick subset with an existing key
node scripts/eval.mjs --base https://... --key tms_xxx --limit 20
```
The harness creates a fresh NDR per sample (`POST /v1/sandbox/ndr`), drives the eval hooks, then checks the TMS shipment state, conversation outcome, timeline and replies. It also prints outcome accuracy and cost per rescued shipment. See `docs/eval.md` for the latest results.

## Enabling the TMS feed
- **Webhook:** register `POST /api/webhooks/ndr` as the callback URL in the TMS (`POST /v1/webhooks {"url": "..."}`).
- **Polling (recommended, webhook drops events):** call `POST /api/poll` on a schedule with a TMS key. Open NDRs are read with pagination; new AWBs get a conversation when `auto_contact=true`.

## Reminders
- Every new conversation gets `reminder_due_at = now + reminder_minutes` (15 min default).
- The cron (`* * * * *`) and `POST /api/eval/run-reminders` send exactly one reminder, then hand the conversation to the ops queue if there is still no reply.
- In the console, "Send reminder" triggers the same logic manually.

## Failure playbook
- **TMS 500 / dropped response on a write:** the write row stays `pending` in `tms_ops`; the console shows it on the write-back tab. Press "Retry write-back" (or wait for the scheduled retry) — it reuses the same `Idempotency-Key`, so the TMS dedupes.
- **TMS 429:** the client waits per `Retry-After` and keeps its own 29/min window per key.
- **Wrong reschedule report:** open the shipment in the console → write-back tab shows the key, request, response and attempts; the TMS timeline shows every applied write. One re-attempt key per AWB means retries replay instead of double-booking.
- **Database:** schema is created on first request (`CREATE TABLE IF NOT EXISTS`) by `initDb`.

## Walkthrough talking points
- **Wrong reschedule role-play:** explain the key-per-shipment ledger first (no retry can double-book), show the stored response replay, then the escalation to ops for a slot change (new key would need a deliberate ops action, not an automatic retry).
- **Scoping trade-offs:** chat first (reachable in 30 min, no telephony contract), deterministic multilingual NLU (no PII leaves the Worker, zero cost per message, predictable on hidden phrasings we tested against 300 samples), one re-attempt per shipment, address changes re-validated with the pincode endpoint.
- **Week-1 measurement for a real rollout:** contact rate, reply rate, rescued %, re-attempt success (>70%), RTO rate (<24%), median time to resolve (<2h), write-back failure/retry rate, opt-out rate, complaint rate, cost per rescue (<₹10).
