---
'@bcbp-solutions-fzc-llc/frontend-sdk': minor
---

/config: optional `auth.operatorRealm`, `auth.operatorClientId` and `auth.operatorMfaFreshnessSeconds`. /auth: `Workspace.operator` and `operatorWorkspace(cfg)`; with `auth.operatorRealm` set the deployment signs in to the platform operator realm only (no PUB-1, no slug, no workspace cache, no `/t/<slug>/` URL) and refuses a tenant workspace, and without it an operator workspace is refused. /react: `useIsOperator()`; `useStepUp` uses `operatorMfaFreshnessSeconds` for an operator, who has no session context.
