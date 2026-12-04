# Handoff to web-shell and IAM: operator workspace support in the SDK

| | |
|---|---|
| From | `platform-reactcommon` (`@bcbp-solutions-fzc-llc/frontend-sdk`, `[Unreleased]` after `1.0.0-alpha.10`; branch `feat/operator-workspace`) |
| To | `web-shell` (the operator deployment and `mfe-operator`), IAM (the platform realm, its client, the operator step-up window) |
| Answers | the operator handoff of 2026-11-26 (`reactcommon-operator-handoff.md`) |
| Date | 2026-12-04 |
| Not breaking | A `runtime.json` without `auth.operatorRealm` behaves exactly as before. The shell upgrades first (an older SDK rejects the new config keys), then remotes |

## What the SDK now does

With `auth.operatorRealm` set, the page is **an operator deployment**:

- Sign-in, silent restore and `chooseWorkspace` use the operator realm only: no PUB-1 call, no realm probe, no slug, no tenant workspace cache, no `/t/<slug>/` URL.
- A tenant `Workspace` is refused by `login`, `switchWorkspace` (before the session is dropped) and the sign-in callback. Without `operatorRealm`, an operator `Workspace` is refused the same way. A tenant session cannot reach the operator realm, nor the reverse.
- The operator realm uses `auth.operatorClientId` (default `auth.clientId`) for the authorize request, token and refresh calls, the `aud` / `azp` check and the sign-out POST. `iss` must be the operator realm's issuer.
- An operator ID token has no `tenant_id`; no error is logged for it. Storage namespace is the realm name.
- Step-up, idle timeout, expiry and cross-tab sign-out work as for tenants. Sign-out is global by default.
- `rememberWorkspace` does nothing for an operator workspace.

## Config

```json
"auth": {
  "operatorRealm": "bcbp-platform",
  "operatorClientId": "platform-web",
  "operatorMfaFreshnessSeconds": 900
}
```

| Key | Rule |
|---|---|
| `operatorRealm` | slug-shaped; not `trialRealm`, not starting with `paidRealmPrefix`, not `anon` or `master` |
| `operatorClientId` | optional, an OIDC client id; default `auth.clientId` |
| `operatorMfaFreshnessSeconds` | optional, 1 to 86400; the operator's step-up window |

## Items for web-shell

| # | What to do |
|---|---|
| 1 | Build the operator deployment with its own `runtime.json` that sets `auth.operatorRealm` (and `operatorClientId`). Do not mix tenant and operator in one deployment: `operatorRealm` set means tenants are refused |
| 2 | Bootstrap: `initializeAuth` then `chooseWorkspace` returns the operator workspace (`{ realm, trial: false, operator: true }`, also `operatorWorkspace(cfg.auth)`). Call `login({ workspace })` from the signed-out screen. Skip PUB-1 and the identifier-first screen |
| 3 | Do not call `rememberWorkspace` for an operator (it is a no-op) and do not load P-35: an operator has no session context, so `useSessionContext()` is `undefined` by design. Provide no `context` in the `PlatformProvider` value |
| 4 | Gate operator screens with `setAuthzSubject` (for example role `platform_operator`) and `useHasPermission` / `<Can>`. With no subject, everything is denied |
| 5 | `useIsOperator()` tells a page it is in operator mode. It is a UI hint only; the gateway authorises every request. Never treat it as permission |
| 6 | The operator origin's CSP and `form-action` must allow the IdP origin for the sign-out POST, as for the tenant shell. The SDK made no CSP-builder change; tell us if the separate origin needs one |
| 7 | Use `examples/shell` as the pattern for the rest of the bootstrap |

## Items for IAM

Answered by Realm Provisioner on 2026-12-04 (it owns the platform realm's bootstrap, LLD rev 1.61, RP-D36). Realm Provisioner's change is **not yet deployed**, and it creates no client until `PLATFORM_WEB_BASE_URL` is set for the environment.

| # | Question or ask | Answer | Status |
|---|---|---|---|
| 1 | Confirm the realm is the operator signal (no role claim in the ID token) | Yes. AuthZ Enrichment accepts the platform realm's issuer only on `/api/v1/operator/*` and injects `platform_operator` itself. The SDK needs no claim. The realm is **`bcbp-platform`** (not `platform`), issuer `<idpOrigin>/realms/bcbp-platform` | Settled |
| 2 | Where does an operator's MFA freshness window come from? | Not decided. The platform realm requires OTP on every login and has 5-minute access tokens, but nothing sets a step-up window. Product and IAM to decide | **Open** |
| 3 | The platform realm needs a public client with PKCE S256, redirect URI `<operator origin>/auth/callback`, post-logout redirect `<operator origin>/`, and `aud` / `azp` equal to the client id | Realm Provisioner now converges client **`platform-web`**: public, standard flow only, PKCE S256, **exact** redirect `<origin>/auth/callback`, post-logout `<origin>/`, web origin `<origin>`, access-token audience mapper (so `aud` = the client id) | Built, not deployed. Needs the operator origin per environment (web-shell to supply) |
| 4 | An operator ID token must carry `iss`, `sub` and `auth_time`; `tenant_id` is not needed | Keycloak's defaults carry all three and the platform realm has no `tenant_id` mapper. Not yet checked against a real token | Expected; verify after deploy |
| 5 | Will `master` ever be used as the operator realm? | No. The operator realm is `bcbp-platform` | Settled |

### Values web-shell sets in the operator deployment's `runtime.json`

```json
"auth": {
  "operatorRealm": "bcbp-platform",
  "operatorClientId": "platform-web"
}
```

`operatorClientId` must equal Realm Provisioner's `PLATFORM_WEB_CLIENT_ID` (default `platform-web`). Redirect URIs are exact, so the operator origin in each environment must be given to IAM before sign-in can work; a trailing path or a wildcard is refused.

## Open

- The operator `mfaFreshnessSeconds` source (IAM item 2).
- The operator origin per environment (dev, staging, prod), needed by Realm Provisioner to register the redirect URIs (item 3).
- Whether the operator origin needs a CSP-builder change (web-shell item 6).
- Whether a role claim is wanted later (handoff option B). Not built.

## Where to look

| What | Where |
|---|---|
| Behaviour | `packages/frontend-sdk/src/auth/workspace.ts` (`operatorWorkspace`, `workspaceFitsMode`), `auth/oidc.ts` |
| Config | `packages/frontend-sdk/src/config/schema.ts`; LLD §12 |
| Tests | `test/unit/auth/operator.test.ts`, `test/unit/react/react.test.tsx` ("operator workspace") |
| Release notes | `CHANGELOG.md`, `[Unreleased]`, "Added (2026-12-04 — operator workspace)" |
