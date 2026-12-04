---
'@bcbp-solutions-fzc-llc/frontend-sdk': minor
---

/http: `openEventStream` (a ticketed Server-Sent Events stream with reconnect, a fresh ticket and `last_event_id`, for routes outside the gateway's JWT chain such as Workflow's `GET /api/v1/stream`), and `Idempotency-Key` on PUT, PATCH and DELETE when `idempotencyKey` is given (never generated; POST is unchanged).
