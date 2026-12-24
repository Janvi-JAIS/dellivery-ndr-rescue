# Discovery note — Dellivery NDR rescue pilot

## Users and jobs
- **NDR desk agents (40 people, Gurugram):** today they call customers from a spreadsheet. They need every failed-COD conversation in one screen, the ability to jump in, and a visible outcome.
- **NDR desk lead (Fatima):** needs to stop the manual calling, keep angry or confused customers handled politely, and never double-book a courier.
- **Head of Last-Mile Ops (Ritu Malhotra):** owns RTO rate and brand retention. Needs measurable RTO reduction and a cost per rescued shipment under ₹10.
- **TMS team (Karan):** owns the sandbox TMS. Needs a polite client: rate limited, retry-safe, no duplicate reschedules.
- **Customer (COD buyer):** wants the delivery fixed in their language, on chat, within 30 minutes of the failed attempt.

## Today's process
1. Courier fails a COD delivery: customer unreachable, address issue, refused, COD not ready, or asked for a later date.
2. TMS creates an NDR event in an open, paginated feed (50 per page).
3. Desk agents open a spreadsheet and dial numbers by hand. They reach about 35%, often after the courier has already marked the parcel for return.
4. If the customer is reached, the agent notes a new slot or address in the sheet and re-enters it in the TMS (or does not).
5. If no answer, the parcel goes back to origin (RTO). Each RTO costs the brand ₹150–200 in two-way freight.

## What we built (scope)
- **TMS integration:** client with retries + backoff on 5xx/network, 30 req/min per-key rate limiting, `Retry-After` handling, `next_page` pagination, and deterministic `Idempotency-Key` per shipment/operation. A D1 ledger (`tms_ops`) stores every write so a retry after a lost response reuses the same key and never double-books.
- **Conversation agent:** chat-first agent on a WhatsApp-style web chat. Deterministic, local multilingual NLU for English, Hinglish, Hindi and Tamil. It starts with a reason-specific opening, collects a structured outcome (re-attempt slot, corrected address with pincode serviceability check, or switch to prepaid), confirms the summary, then writes to the TMS.
- **No-reply and edge handling:** one reminder, then hand to ops. STOP opts out once and never messages again. Abuse gets a polite close with no write-back. Discount/refund asks are refused without promises. Off-topic messages are steered back.
- **Write-back and timeline:** outcomes update the TMS (`REATTEMPT_SCHEDULED`, `ADDRESS_UPDATED`, `PREPAID_PENDING`, `RTO_CONFIRMED`, opt-out). Every event is on a per-shipment timeline in our database and in the TMS timeline.
- **Ops console:** live list with filters (status, reason, language, brand, search), conversation view, timeline, write-back ledger, human takeover + reply, manual reminder, write-back retry, and metrics (contacted, resolved, rescued %, time to resolve, cost per rescued).
- **Safety:** no customer text leaves the Worker (no third-party LLM calls), PII masked in logs/timeline summaries, templates never promise refunds/discounts/free delivery, STOP opt-out is honoured in chat and in TMS.

## Non-scope
- Outbound voice calls (bonus, not built live: no telephony contract yet).
- Courier-side app UI, brand-side refunds/cancellations, WhatsApp Business API onboarding (the web chat is the pilot channel; the agent is channel-agnostic behind `POST /messages`).
- English-only brand admin UI for editing configs (brand config exists as code/env; see `GET /api/brands`).
- Actual payment collection: the TMS issues the link; we hand it to the customer.

## Success metrics (4-week pilot)
| Metric | Baseline | Target | How we measure |
|---|---|---|---|
| RTO rate on pilot brands | 31% | < 24% | TMS shipments ending in RTO / total NDR shipments |
| Re-attempt success | unknown (~35% reached) | > 70% | Delivered after a chat-scheduled re-attempt |
| Median time to resolve | hours (manual) | < 2 h | Conversation created → TMS write-back / resolution |
| Contact rate | 35% phone | 100% contacted on chat | Conversations reached / NDR events |
| Rescued % (pilot week) | – | tracked | Re-attempt/address/prepaid write-backs / contacted |
| Cost per rescued shipment | ₹150–200 per RTO | < ₹10 | AI + messaging cost / rescued shipments |

## Risks and mitigations
- **Wrong reschedule (worst case for couriers):** one idempotency key per ship­ment/op stored in D1; retries reuse it; duplicate confirmations replay the stored response. Ops can see the ledger.
- **TMS flakiness (500s, dropped responses, 429s):** retries with backoff and jitter, rate limiter at 29/min with headroom, pending writes are retried with the same key via scheduled job and ops "Retry write-back".
- **Wrong pincode or address:** we call `GET /v1/pincodes/{pin}` before writing; bad or non-serviceable pincodes are rejected and the customer is asked again.
- **Legal / PII:** no third-party AI call; logs redact phone numbers and pincodes; STOP is written to the TMS opt-out endpoint and blocks all future messages.
- **Brand promises:** templates and a reply guard never offer refunds, discounts or free delivery.
- **Abusive customers:** one polite close, then ops queue, no argument and no write-back.
- **Sunday / date-window rejection:** re-attempt dates are computed in IST (today to +3 days), Sundays are skipped, and TMS 422s are surfaced to ops.

## Rollout plan
- **Week 1:** run on one brand, one city cluster; compare rescue rate, re-attempt success and time to resolve against the manual desk; watch the write-back ledger for failed/retried writes. Measure contact rate, rescue %, median time to resolve, cost per rescue, opt-out rate, complaint rate per 100 chats, and write-back error rate.
- **Weeks 2–4:** expand brands and languages, add voice fallback for non-responders if messaging ROI holds, review rescued shipments and RTO rate weekly.
