---
'@bcbp-solutions-fzc-llc/frontend-sdk': minor
---

/http: `createApiClient({ auth: false })` makes an anonymous client that never sends the token (for a host page with no sign-in). /problem: `ProblemError.retryAfterSeconds`, from the Retry-After response header (0 to 86400 s), on problem and synthetic errors. /metrics: `getServiceMeter` documents the no-scope form for a host page with no remote manifest.
