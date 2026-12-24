# Eval results (G1)

Harness: `scripts/eval.mjs`. It plays every sample conversation through the live eval hooks on the deployed Worker, then checks:
- the TMS sandbox shipment after the write-back (`next_attempt.date/slot`, `address.line1/landmark/pincode`, `payment_mode`, `status`, `opted_out`, timeline length),
- the conversation outcome / last action,
- that bad pincodes were visibly rejected before a corrected one was written,
- that opt-out confirmed once, no-reply sent one reminder then escalated, abuse and off-topic/discount cases made no write-back,
- ₹ cost per rescued shipment from `conversations.cost_inr`.

## Run of 2026-12-24 against the deployed preview Worker

Command:
```bash
node scripts/eval.mjs --base https://dellivery-ndr-rescue-jxonkj-preview.freebuff.site --tenants 8 --report eval-report.json
```

| Metric | Result |
|---|---|
| Samples | 300 / 300 |
| Outcome accuracy | **100%** (300 passed, 0 failed) |
| Re-attempts verified in TMS | 97 / 97 (date IST today+offset, Sunday skipped, slot exact) |
| Address updates verified in TMS | 55 / 55 (line1, landmark, pincode exact; 11 bad pincodes rejected first, then corrected) |
| Prepaid switches verified in TMS | 31 / 31 (payment link delivered in reply) |
| RTO confirmed in TMS | 26 / 26 |
| STOP opt-outs verified in TMS | 15 / 15 (one confirmation only) |
| Polite close on abuse (no write-back) | 20 / 20 |
| No reply (one reminder, then ops) | 21 / 21 |
| Discount/refund asks refused without promise | 17 / 17 |
| Off-topic steered back | 18 / 18 |
| TMS requests | 631 across 8 keys |
| TMS retries (random 5xx) | 31, all recovered with the same Idempotency-Key |
| 429 waits | 6, all honoured |
| Rescued shipments verified | 183 (97 reattempt + 55 address + 31 prepaid) |
| Total AI cost | ₹0.00 |
| **Cost per rescued shipment** | **₹0.00** (target < ₹10) |
| Estimated RTO cost avoided | ₹32,025 (183 × ₹175 midpoint of ₹150–200) |
| Duration | 248 s (rate limited by TMS 30 req/min/key) |

By language: en 94/94, hinglish 88/88, hi 69/69, ta 49/49.

Unit tests (`npm test`, 26 tests) include the same 300 samples offline: first-turn intent, language detection, exact day/slot and address extraction, all confirmations, plus flow tests for pincode rejection/correction, STOP, abuse, no-promise, redirect, no-reply, write-failure retry with the same idempotency key, brand-config restrictions, TMS retry/429/422/pagination and idempotency-key determinism.

## Cost note
The agent is deterministic and runs inside the Worker, so there is no per-message LLM charge. WhatsApp-style web chat is the pilot channel (hosting + D1 fit in free-tier allowances for a pilot). If a brand later wants an LLM for open-ended phrasing, the same architecture can call it with masked templates and would add its token cost to `conversations.cost_inr`; the metric formula (`sum(cost_inr) / rescued`) stays the same.

## Known limits
- `no_promise` and `redirect` conversations stay `open` (the customer can still pick a re-attempt or return afterwards), so they count as pending in the live metrics until they resolve.
- Outbound voice fallback for non-responders is not built (bonus).
- Re-attempts use one idempotency key per AWB: a customer-driven slot *change* after confirmation is handled by ops, not by an automatic second booking (this is what stops double reschedules).
