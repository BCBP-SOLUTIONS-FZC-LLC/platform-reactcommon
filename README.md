# platform-reactcommon

The platform's shared **frontend SDK for React micro-frontends**: the browser-side system of record for how the shell and every remote identify the page, sign users in, call APIs, handle errors, trace, log, emit metrics, translate, sanitize HTML, load remotes and react to new deployments. It is the frontend counterpart of platform-gincommon:
- the same identity vocabulary and metric registry (Enterprise Platform Observability Standard);
- the same RFC 9457 error contract, header names and redaction rules;
- the same trace sampler.

It is also the browser's side of IAM: Keycloak sign-in with tokens kept in memory only, workspace (realm) choice, session restore, step-up MFA.

**Repository:** `github.com/BCBP-SOLUTIONS-FZC-LLC/platform-reactcommon`
**Packages:** `@bcbp-solutions-fzc-llc/frontend-sdk` · `@bcbp-solutions-fzc-llc/webpack-preset` · `@bcbp-solutions-fzc-llc/eslint-plugin`. pnpm monorepo, Node ≥ 22, TypeScript 6, ESM only, React 19. One version for all three (`1.0.0-alpha.N` until the first environment); the latest release is **`v1.0.0-alpha.12`** (2026-12-18; `alpha.1` was the first, 2026-11-03), on GitHub Packages; see [CHANGELOG.md](CHANGELOG.md). **Never deployed**: consumers install the packages; `examples/` holds a reference shell and remote that are built and checked in CI, never run in production.
**Design:**
- **Decisions:** [`docs/design/frontend-sdk-design.md`](docs/design/frontend-sdk-design.md) is the decision record, including the public API per subpath.
- **Implementation:** [ARCHITECTURE.md](ARCHITECTURE.md) and the [LLD](docs/lld/platform-reactcommon-lld.md) describe what's built.
- **Contracts:** everything backend-shaped is generated from pinned backend commits ([`contracts/`](packages/frontend-sdk/contracts/README.md)).
- **Errors:** every API error is read as an [RFC 9457](docs/problem-details/README.md) problem.

---

## Mental model

| This library owns | It does NOT own |
|---|---|
| The **page identity** (`domain`, `service`, `environment`, `buildVersion`) validated against the platform registry, set once by the shell; remotes are told apart by `mfe` | Which identity a backend service has: gincommon / fastapicommon |
| **Sign-in in the browser**: Authorization Code + PKCE against Keycloak, tokens in a closure (never storage), silent restore, single-flight refresh per tab, idle timeout, logout, workspace switch, step-up | Token validation and identity headers: Envoy `jwt_authn` + IAM AuthZ Enrichment validate the token and inject identity. The browser never sends `x-user-id`, `x-tenant-id`, … |
| **UI permissions** (`hasPermission`, `<Can>`) from the user's roles | Authorization decisions: the gateway and services. UI permissions are hints |
| The **`ApiClient`**: route templates, correlation headers, token only to the page's origin, retries, 401 refresh, RFC 9457 problems | The APIs themselves, rate limiting, CORS (same-origin through CloudFront) |
| **Telemetry export** over OTLP/HTTP to `/otel`: correlated, redacted, consent-gated, bounded queues; registry rules for metrics | The OTel Collector, Tempo, Loki, Mimir, Grafana; ratifying new registry entries (observability governance) |
| **Micro-frontend runtime**: the remote manifest, `loadRemote`, kill switches, chunk-load recovery, new-version detection; the shared-module map (`@bcbp-solutions-fzc-llc/webpack-preset`) | CloudFront, S3 and the deploy pipeline (`examples/cloudfront` documents what they must do) |
| **UI support**: i18n (ICU-lite, RTL), formatting, HTML sanitizing, the Trusted Types policy | UI components and the design system (`@bcbp-solutions-fzc-llc/ui`) |
| **Per-tenant browser storage** that refuses token-like keys | IAM APIs (PUB-1 resolve, P-35 session context): the shell implements them as ports over the `ApiClient` |

Shell and remotes import **subpaths only** (`@bcbp-solutions-fzc-llc/frontend-sdk/http`); the package root throws. Remotes take the SDK from the shell through Module Federation (`import: false`), never bundling it, so the whole page shares one identity, one session, one consent state and one token source.

**Tracing guarantee:** every API call is a span whose `traceparent` the backend continues. The server's `X-Trace-ID` comes back on every response and error, so one trace id finds the browser span, the gateway, the service logs and Tempo.

---

## Why this library exists

Every remote needs the same cross-cutting concerns: who the user is, how to call an API, what an error means, how to log and measure, how not to break under the CSP, and how to fail without taking the shell down. Centralizing them in one library means:

- **One trust model.** Tokens never touch storage, identity headers are never sent, HTML is always sanitized, redirects are always checked. This is implemented and tested once, and enforced in consumer code by `@bcbp-solutions-fzc-llc/eslint-plugin`.
- **One error contract.** Every remote reads gincommon's and fastapicommon's problems the same way. Interop tests run the SDK's own parser against both servers.
- **One log and metric vocabulary.** Browser logs carry the same fields as backend logs (`trace_id`, `request_id`, `session_id`), and browser metrics follow the same registry and `metricslint` rules as every service. Cross-tier queries work without translation.
- **One micro-frontend runtime.** Remotes load, fail, recover and update the same way, and share exactly one copy of React, the OTel API and the SDK.

This is enforced structurally:
- **Dependency rules:** the 17 subpaths follow layer rules generated from one file (`subpaths.json`) and checked by ESLint and dependency-cruiser.
- **Generated contracts:** everything backend-shaped is generated from pinned commits, and CI fails on drift.
- **Every PR runs** the coverage gate, API reports, smoke tests of the packed packages and interop tests.

---

## API overview

The source of truth for the public API is [`packages/frontend-sdk/api/<subpath>.api.md`](packages/frontend-sdk/api/) (api-extractor). CI fails when the code drifts from it, and every change needs a changeset. `src/internal`, the test seams and `examples/` are not public.

The 17 subpaths fall into seven functional areas, each with its own page in [`docs/areas/`](docs/areas/README.md).

### Foundation — `/core`, `/config`, `/problem`

| Subpath | Main exports |
|---|---|
| `/core` | `initializeCore`, `getIdentity`, `setConsentProvider`, `hasConsent`, `getSessionId`, `newRequestId`, `sanitizeString`, `sanitizeFields`, `isSensitiveKey`, `DOMAINS`, `ENVIRONMENTS` |
| `/config` | `loadRuntimeConfig`, `setRuntimeConfig`, `getConfig`, `tryGetConfig`, `RuntimeConfigSchema`, `RuntimeConfigError` |
| `/problem` | `ProblemError`, `isProblemError`, `parseProblemResponse`, `parseProblemBody`, `PlatformProblemTypes`, `defineProblemType`, `typeForStatus`, `toFieldErrorMap`, `gatewayDenyCode`, `TimeoutError`, `NetworkError`, `AbortedError` |

### Observability — `/tracing`, `/logging`, `/metrics`

| Subpath | Main exports |
|---|---|
| `/tracing` | `initializeTracing`, `getTracer`, `withSpan`, `currentTraceId`, `injectTraceHeaders`, `shutdownTracing` |
| `/logging` | `initializeLogging`, `getLogger({ mfe })`, `setRouteTemplate`, `serializeError` |
| `/metrics` | `initializeMetrics`, `getDomainMeter`, `getServiceMeter`, `startWebVitals`, `InvalidMetricError` |

### Data access — `/http`

| Subpath | Main exports |
|---|---|
| `/http` | `createApiClient({ baseUrl, mfe, auth: false })` → `get` / `post` / `put` / `patch` / `delete`, `stream` (a POST or GET whose `text/event-stream` body is read frame by frame), `openEventStream` (ticketed SSE), `setTokenSource`, `isOnline`, `subscribeOnline`, `FORBIDDEN_REQUEST_HEADERS` |

### Identity & access — `/auth`, `/authz`, `/storage`

| Subpath | Main exports |
|---|---|
| `/auth` | `createOidcProvider` → `init`, `login`, `logout`, `refresh`, `switchWorkspace`, `reauthenticate`, `needsStepUp`, `subscribe`, `beforeRedirect`; `initializeAuth`, `getSession`, `chooseWorkspace`, `rememberWorkspace`, `cachedWorkspace`, `slugFromPath`, `isWrongWorkspace`, `signInAgain`; ports `WorkspaceResolver`, `SessionContextSource` |
| `/authz` | `roleMapAuthorizer`, `setAuthorizer`, `setAuthzSubject`, `hasPermission`, `denyAll` |
| `/storage` | `storage(appId, { area })`, `clearAllAppStorage`, `workspaceNamespace`, `ForbiddenStorageKeyError` |

### Micro-frontend platform — `/mfe`, `/flags`, `/nav` (+ `@bcbp-solutions-fzc-llc/webpack-preset`)

| Subpath / package | Main exports |
|---|---|
| `/mfe` | `loadManifest`, `loadRemote`, `RemoteDisabledError`, `RemoteLoadError`, `isChunkLoadError`, `reloadOnceForChunkError`, `startVersionPolling`, `subscribeAppUpdate` |
| `/flags` | `getFlag`, `setFlagProvider`, `runtimeConfigFlagProvider`, `sessionContextFlagProvider`, `isRemoteKilled` |
| `/nav` | `navigate(appId, path)`, `registerNavigator`, `isSafeRedirect` |
| `@bcbp-solutions-fzc-llc/webpack-preset` | webpack 5: `platformWebpackConfig({ role, name, exposes, mode })`, `platformShared`, `sharedFor(role)`, `containerName(remote)` (`__platform_mfe_<name>`), `ProvideSdkPlugin` (added to the shell: every SDK subpath in the share scope), `SdkVersionPlugin` (the installed SDK must be the preset's version), `ChunkIntegrityPlugin`. **Rspack:** `/rspack` → `platformRspackConfig(…)` (same settings, Rspack's v1-compatible Module Federation). **Rsbuild:** `/rsbuild` → `pluginPlatform({ role, name, exposes })` |

### UI support — `/i18n`, `/security`

| Subpath | Main exports |
|---|---|
| `/i18n` | `initializeI18n`, `registerNamespace`, `setLocale`, `t`, `problemMessage`, `formatDate`, `formatNumber`, `formatMoney` |
| `/security` | `installTrustedTypesPolicy`, `sanitizeHtml`, `isAllowedOrigin` |

### Developer surface — `/react`, `/testing` (+ `@bcbp-solutions-fzc-llc/eslint-plugin`)

| Subpath / package | Main exports |
|---|---|
| `/react` | `PlatformProvider`, `useSession`, `useCurrentUser`, `useWorkspace`, `useIsOperator`, `useSessionContext`, `useApi`, `useApiClient`, `useT`, `useLocale`, `useFeatureFlag`, `useHasPermission`, `Can`, `useStepUp`, `useReadOnly`, `useRouteTemplate`, `useBeforeAuthRedirect`, `useOnlineStatus`, `useAppUpdate`, `useSwitchWorkspace`, `useSignOut`, `useRefreshSessionContext`, `Writable`, `MFEErrorBoundary`, `RemoteBoundary`, `installGlobalErrorHandlers` |
| `/testing` (dev only) | `createTestPlatform`, `mockApi`, `mockProblem`, `mockSse`, `renderMetricInventory` |
| `@bcbp-solutions-fzc-llc/eslint-plugin` | `configs.recommended`; rules `no-sdk-root-import`, `no-sdk-deep-import`, `no-identity-headers`, `no-raw-storage`, `no-unsafe-html`, `no-runtime-css-in-js`, `api-route-template` |

---

## Input validation

The SDK validates everything that crosses into the page (runtime config, the remote manifest, callbacks, problem bodies) and everything app code hands it (identity, templates, storage keys, redirect targets, metric names). Failures are typed errors with the offending field named, never silent fixes.

An error from an API is always an RFC 9457 problem. A non-problem answer is replaced by one synthesized from the status, and its body is never surfaced:

```json
{
  "type": "https://errors.company.com/platform/validation-failed",
  "title": "Validation failed",
  "status": 400,
  "instance": "/api/v1/tenders/42",
  "traceId": "4bf92f3577b34da6a3ce929d0e0e4736",
  "errorCode": "VALIDATION_FAILED",
  "timestamp": "2026-10-30T12:13:47Z",
  "validationErrors": [{ "field": "deadline", "message": "must be in the future" }]
}
```

### Notable validation rules

| Rule | Enforcement |
|---|---|
| The page identity uses the registry vocabulary | `initializeCore`: `domain` ∈ registry domains, `environment` ∈ `local\|dev\|test\|staging\|prod`, service pattern → `InvalidIdentityError`; a different second identity → `IdentityMismatchError` |
| `runtime.json` is strict | Unknown keys rejected at every level; exact origins; same-origin paths; bounded numbers → `RuntimeConfigError` with every offending key path (the bootstrap shows a static "unavailable" page) |
| Identity headers are never sent | `x-user-id`, `x-tenant-id`, `x-tenant-roles`, `x-departments`, `x-plan`, `x-feature-flags`, `x-residency-mode`, `x-auth-time` (generated from gincommon + AuthZ Enrichment): dropped with an essential warn log; `TypeError` in local/dev |
| API paths are route templates | `/…` with no query, fragment, whitespace or `..`; every `:name` filled, no unused params → `TypeError`. The template is the metric `route` label |
| Tokens go to the page's origin only | `Authorization` only for same-origin URLs; correlation headers only for the page and exact allowlisted origins |
| Sign-in callbacks are verified | One-time PKCE record per `state` (10-minute expiry), RFC 9207 `iss`, then ID-token `iss` / `aud` / `azp` / `nonce` / `exp` / `iat` (±60 s) → otherwise `anonymous`, the code never exchanged |
| Redirect targets are same-origin | `isSafeRedirect`: http(s), same origin, no credentials; whitespace, control characters, U+2028/2029 and backslashes refused before parsing |
| A workspace's realm fits its slug | Paid `tenant-<slug>` or the trial realm; anything else from PUB-1 is rejected and not cached; realms matching `^[a-z0-9][a-z0-9-]{0,62}$` only |
| Storage never holds credentials | Keys that look like credentials → `ForbiddenStorageKeyError`; writes before sign-in (`anon`) are no-ops |
| Remote entries come from allowed origins | Manifest: name pattern (not `shell`), same origin or exact allowed origin, version pattern, registry `ownerDomain`, SRI format; the origin is checked again before the script is added |
| Metric names and labels follow the registry | `getDomainMeter` / `getServiceMeter`: tier namespace, `_total` / `_seconds` / `_bytes`, prohibited labels and suffixes, registry values and buckets, at most 8 Tier 3 labels besides `domain` / `service` / `environment` → `InvalidMetricError`; Tier 3 label values capped at 100 (`__other__`) |
| Problem bodies are bounded | Over 1 MiB or not `application/problem+json` → synthetic problem; extension member names validated |

---

## Architecture

```
packages/
  frontend-sdk/        17 subpaths (src/<subpath>/index.ts is the only public surface of each)
    src/internal/      PlatformRuntime registry, change events, instrument port, generated contracts
    contracts/         generated from pinned backend commits; never edited
    api/               api-extractor report per subpath
    subpaths.json      subpaths, layers, functional areas, allowed imports (single source)
  webpack-preset/      Module Federation shared map, CSP-safe output
  eslint-plugin/       consumer lint rules
test/                  unit · integration · e2e · smoke · fixtures · testenv (as platform-gincommon)
examples/              shell, remote-tenders, cloudfront (built and checked in CI)
scripts/               contracts, exports, docs, API reports, metrics parity, example checks
.githooks/pre-commit   local commit gates (pnpm run install-hooks)
docs/                  design · architecture · lld · areas · observability · problem-details
```

Full diagrams: [ARCHITECTURE.md](ARCHITECTURE.md).

### Dependency rules

Six layers, generated from `subpaths.json` into ESLint (`eslint-plugin-boundaries`, `no-restricted-imports`) and dependency-cruiser, and checked in CI:

```
L0  core · problem · authz          L3  http · flags · i18n
L1  config · security · storage     L4  auth · mfe · nav
L2  tracing · logging · metrics     L5  react · testing
```

- **Imports:** a subpath imports only the subpaths below it that it lists, and only through their `index.ts`. `/auth` never imports `/http`: `/http` gets tokens through the `TokenSource` port.
- **Third-party packages:** only `/react` and `/testing` import React; only `/tracing`, `/logging` and `/metrics` import OpenTelemetry.
- **Shared state:** subpaths never read each other's module state. They share state through the `PlatformRuntime`.

### Runtime components

| Component | Responsibility |
|---|---|
| `PlatformRuntime` (`globalThis[Symbol.for('@bcbp-solutions-fzc-llc/frontend-sdk')]`) | One registry per page (identity, consent, config, session, token source, flags, permissions, manifest, i18n, change listeners) shared by every SDK copy; a second copy logs one error and binds to it when its version is compatible (the same major, or for a pre-release the same version) |
| OIDC provider (`/auth`) | Holds tokens in a closure; per-tab refresh lineage; `BroadcastChannel('platform-auth')` for `logout` / `workspace-switched` (never a token) |
| Export pipelines (`/tracing`, `/logging`, `/metrics`) | OTLP/HTTP to `/otel`; drop-oldest bounded queues; consent gates; beacon on page hide |
| Instrument port (`src/internal/instruments.ts`) | Where `/http`, `/mfe` and `/react` record platform metrics without importing names; bound to the ratified Tier 1 names by `initializeMetrics` (a no-op before it runs) |

### Browser storage and messaging

| Concern | Technology | Notes |
|---|---|---|
| **Page state** | `PlatformRuntime` on `globalThis` (memory) | One per page, shared by every SDK copy; config, manifest and flags frozen |
| **Tokens** | `/auth` closure (memory only) | Never storage, the channel, a log or a span; every page load restores with one silent `prompt=none` round trip (after one discovery-document request for a paid workspace) |
| **Durable state** | `localStorage` | SDK-reserved keys (session id, workspace cache, signed-out mark, last activity, last user) and `/storage` values per workspace; LLD §12.3 |
| **Per-tab state** | `sessionStorage` | Pending login (10 min), restore loop guard, chunk-reload guard, `/storage` area `session` |
| **Cross-tab messages** | `BroadcastChannel('platform-auth')` | `logout` and `workspace-switched` only |
| **In-page events** | Runtime topics `session`, `flags`, `authz`, `read-only`, `i18n` | What the `/react` hooks subscribe to |
| **Telemetry transport** | OTLP/HTTP JSON to same-origin `/otel` | `fetch`; on page hide and `pagehide`, `sendBeacon` / keepalive within one 60 KiB budget |

Details and bounds: [ARCHITECTURE.md § Cache strategy](ARCHITECTURE.md#cache-strategy), [§ Data model](ARCHITECTURE.md#data-model), [§ Cross-tab and in-page events](ARCHITECTURE.md#cross-tab-and-in-page-events).

### Sibling platform libraries

| Library | Relationship |
|---|---|
| platform-gincommon | Source of the registry, problem types and rules, header names, redaction rules, log fields and the trace sampler's algorithm (generated contracts); `metricslint` runs in `metrics:parity` |
| platform-fastapicommon | Same problem and registry contract; its vendored registry is compared for drift |
| platform-interop-tests | Shared fixtures (headers, identity, redaction, problem bodies) and pair 4: the SDK's `/http` + `/problem` against live Go and Python servers |
| iam-authz-enrichment, iam-org-membership | Gateway deny codes and injected headers; PUB-1 / P-35 response shapes (contract cases checked against the swagger) |

---

## Integrating into a consuming app

### 1. Prerequisites

- **Toolchain:** React 19 (`^19.0.0`; one React major for the shell and every remote, see [VERSIONING.md](VERSIONING.md#supported-react-versions)), a bundler with the preset: webpack 5 (`@bcbp-solutions-fzc-llc/webpack-preset`), Rspack 2 (`…/webpack-preset/rspack`) or Rsbuild 2 (`…/webpack-preset/rsbuild`), Node ≥ 22 for builds. Shells and remotes built with different ones work together (the same Module Federation protocol and shared map).
- **Packages:** `@bcbp-solutions-fzc-llc/frontend-sdk`, plus `@bcbp-solutions-fzc-llc/webpack-preset` and `@bcbp-solutions-fzc-llc/eslint-plugin` as dev dependencies. They're published to GitHub Packages: map the scope in `.npmrc` and authenticate with a `read:packages` token ([VERSIONING.md](VERSIONING.md#consume-a-release)).
- **Hosting:** the app is served behind the platform's CloudFront distribution: same-origin `/api`, `/otel`, `/config/runtime.json`, `/remotes/`, and the response headers of [`examples/cloudfront`](examples/cloudfront/README.md) (the CSP with the three Trusted Types policies).

### 2. Shell

The shell runs the bootstrap once, in this order (design doc §C2; [`examples/shell/src/bootstrap.tsx`](examples/shell/src/bootstrap.tsx) is the full code). The essentials:

```ts
installTrustedTypesPolicy();
const cfg = await loadRuntimeConfig();   // first: runtime.json names the environment, so one build serves every environment
initializeCore({ serviceName: 'web-app', domain: 'portal', environment: cfg.environment!, buildVersion: __BUILD_VERSION__ }); // the reference shell checks it is set first (bootstrap.tsx)
setRuntimeConfig(cfg);
setConsentProvider(cmp);
initializeTracing({ otlpBaseUrl: cfg.telemetry.otlpBaseUrl, sampleRatio: cfg.telemetry.sampleRatio, propagationAllowlist: cfg.api.propagationAllowlist });
initializeLogging({ otlpBaseUrl: cfg.telemetry.otlpBaseUrl, level: cfg.telemetry.logLevel });
initializeMetrics({ otlpBaseUrl: cfg.telemetry.otlpBaseUrl });
installGlobalErrorHandlers();

const idp = createOidcProvider(cfg.auth, workspaceResolver);
setTokenSource(initializeAuth(idp));
const session = await idp.init();             // may redirect once (prompt=none) and never settle
// anonymous → signed-out screen / login-required → idp.login(state.workspace ?? (no /t/<slug>: chooseWorkspace) ?? identifier screen) / none → chooseWorkspace ?? identifier screen
// authenticated → session context → authorizer, flags, rememberWorkspace → i18n → loadManifest → render
```

Its build config is `platformWebpackConfig({ role: 'shell', mode })` (webpack), `platformRspackConfig({ role: 'shell', mode })` from `@bcbp-solutions-fzc-llc/webpack-preset/rspack` (Rspack), or, with Rsbuild:

```ts
// rsbuild.config.ts
import { defineConfig } from '@rsbuild/core';
import { pluginReact } from '@rsbuild/plugin-react';
import { pluginPlatform } from '@bcbp-solutions-fzc-llc/webpack-preset/rsbuild';

export default defineConfig({ plugins: [pluginReact(), pluginPlatform({ role: 'shell' })] }); // the mode follows Rsbuild's
```

With Rsbuild, don't set its `moduleFederation` option: it adds Rspack's v2 Module Federation, which the platform's shells and remotes don't speak (the plugin refuses it).

**A standalone page** (a host page that is not web-shell and loads no remote, such as the anonymous sign-up page) uses `role: 'shell'` with no `remotes`. This is a supported setup: the build emits no federation container (no `remoteEntry.js`, no `__platform_mfe_*` global) and keeps the preset's protections (hashed assets under `/assets/`, sha384 on every lazy chunk and on the HTML's scripts and stylesheets, the `platform-webpack` Trusted Types policy, hidden source maps). `test/unit/webpack-preset/standalone-page.test.ts` builds one with webpack, Rspack and Rsbuild and pins it. There is no `role: 'app'`.

### 3. Remote

```tsx
// webpack: platformWebpackConfig({ role: 'remote', name: 'tenders', exposes: { './EditTender': './src/EditTender.tsx' }, mode })
// Rspack: platformRspackConfig({ …the same }) · Rsbuild: pluginPlatform({ role: 'remote', name: 'tenders', exposes: { … } })
export default function EditTender({ id }: { id: string }) {
  return (
    <MFEErrorBoundary mfe="tenders" resetKeys={[id]}>
      <EditTenderForm id={id} />
    </MFEErrorBoundary>
  );
}

function EditTenderForm({ id }: { id: string }) {
  useRouteTemplate('/tenders/:id/edit');
  const t = useT('tenders');
  const canEdit = useHasPermission('update', 'tender');
  const { data, error, loading } = useApi((c, signal) => c.get<Tender>('/tenders/:id', { params: { id }, signal }), [id]);
  if (loading) return <p>{t('loading')}</p>;
  if (error) throw error;                     // the boundary shows traceId / requestId
  return <TenderForm tender={data} readOnly={!canEdit} />;
}
```

A remote's code that also runs inside a shell never initializes anything; it reads the shell's state. A remote's own standalone page, when no shell is present, is its host page: it runs `initializeCore`, `loadRuntimeConfig` and `setRuntimeConfig` itself, and a standalone page that sends a signed-out user to sign in reads `tryGetConfig()?.auth.signInUrl`. The shell renders it with `<RemoteBoundary remote="tenders" module="./EditTender" props={{ id }} />`. Full example: [`examples/remote-tenders`](examples/remote-tenders/src/EditTender.tsx).

### 4. Implementing the IAM ports (shell)

`/auth` never calls IAM directly. The shell implements two ports over the `ApiClient` ([`examples/shell/src/iam.ts`](examples/shell/src/iam.ts)), tested against the contract cases:
- **`WorkspaceResolver`:** PUB-1 `GET /api/v1/public/tenants/resolve?identifier=` → `Workspace`. A `shared` strategy is the trial realm; a paid slug is the realm after `tenant-`; `tenant_id` becomes `tenantIdHint`. Only `{ found: false }` is "not found"; anything else that is not a resolve response (a 429, a WAF challenge page even with a 2xx) must throw, so the SDK keeps the saved workspace. The SDK asks it for a saved trial workspace before each sign-in, and for a saved paid one when Keycloak no longer serves its realm (a reverted conversion or an offboarding deletes it) or the server ended the session (`forceResolve`, for the URL's slug).
- **`SessionContextSource`:** P-35 `GET /api/v1/me/session-context` → `SessionContext` (snake_case → camelCase, lists never null).
- **`refreshContext`** (optional, on the `PlatformProvider` value): load P-35 again and apply it (authz subject, flags, `context`, `rememberWorkspace`); resolve `true` only when applied. Another tenant's context or a refusal is the shell's to show (`false`); never reject. Without it a remote's `useRefreshSessionContext()` resolves `false` ([`examples/shell/src/bootstrap.tsx`](examples/shell/src/bootstrap.tsx)).

### 5. API calls

Use `useApi` / `useApiClient` (React) or `createApiClient({ mfe })`. Always use templates plus `params` and `query`; never build URLs (the `api-route-template` lint rule).
- **`POST`:** each one carries an `Idempotency-Key`. `PUT`, `PATCH` and `DELETE` send one only when you pass `idempotencyKey`. Opt into retries for a non-idempotent call with `retry: { unsafe: true }` only when the server honours the key.
- **Large responses:** pass `dedupe: false` to opt out of GET de-duplication.
- **Streamed responses** (an AI draft, a long answer: `text/event-stream` on a POST): `api.stream('POST', '/v1/sections/drafts', { body, signal })` resolves when 2xx headers arrive, then `for await (const f of stream)` yields `{ event, data, id }`. Before the first byte it is `post()` (token, one 401 refresh, problems); after it there is **no retry and no total deadline**, only `idleTimeoutMs` (default 45 s; any chunk, a heartbeat comment included, resets it). A drop throws `NetworkError`, silence `TimeoutError`; `close()` or an abort ends the loop without throwing, so check `signal.aborted`. An `error` frame is data: `parseProblemBody(f.data)`. `close()` or your own abort ends the loop quietly, so treat the stream as finished only when R&G's terminal `verdict` frame arrived; a sign-out or workspace switch throws `AbortedError` instead. `jsonFrames<T>(stream)` parses each frame's `data`. Replaying is yours to decide (pass the same `idempotencyKey`). Test with `mockSse([...])`.

### 6. Custom metrics

```ts
getServiceMeter({ mfe: 'tenders' })
  .counter('tender_management_tenders_drafts_saved_total', 'Drafts saved.', ['outcome'])
  .add(1, { outcome: 'ok' });
```

- **Naming:** Tier 3 names are `<ownerDomain>_<remote>_*`. Tier 2 (`getDomainMeter`) accepts only registry entries for the remote's domain.
- **Labels:** never use user, tenant or request ids as labels; registration rejects them.
- **CI:** pipe `renderMetricInventory()` (from `/testing`) to gincommon's `metricslint check`.

### 7. Tracing and logging outside components

`getLogger({ mfe })` and `getTracer(scope)` / `withSpan(name, fn)` work anywhere. Logs carry the active trace, and `attrs.request_id` links a log to an API call. Use `attrs.error` for exceptions (serialized, stack capped at 4 KiB), and `essential: true` only for warnings that must be sent without telemetry consent.

### 8. Returning and handling errors

Match problems by type, never by message:

```ts
if (isProblemError(e) && e.is(PlatformProblemTypes.ValidationFailed)) setFieldErrors(toFieldErrorMap(e));
else if (isProblemError(e)) setFormError(problemMessage(e));      // localized by type, else the title
```

Gateway denials: `gatewayDenyCode(e)`.

| Code | What the UI does |
|---|---|
| `DENY_MFA_STALE` | Step-up |
| `DENY_TENANT_READ_ONLY` | `useReadOnly()` |
| `DENY_UNRESOLVABLE_SUBJECT` | "Workspace being set up" with bounded retries, never a sign-out |
| `DENY_MEMBER_SUSPENDED` | "Access paused" (a suspended member) |
| `DENY_ROLE_INSUFFICIENT` | Show the problem message; refresh the roles once with `useRefreshSessionContext()`, never retry the request |

Details: [docs/problem-details](docs/problem-details/README.md).

### 9. Feature flags and kill switches

`useFeatureFlag(key, fallback)` reads platform flags from `runtime.json` (`flags`), then tenant flags from the session context. A remote is switched off without a deploy by `remotes.killSwitch` or the flag `remote.<name>.disabled`; its slot then shows the boundary's "unavailable" fallback.

**Navigating to another remote:** `navigate(appId, path)` (`/nav`) goes through the shell's router.

| Rule | Detail |
|---|---|
| The path decides | The shell's navigator routes by `path`: a path under its router's basename (`${auth.workspacePathPrefix}<slug>/`, default `/t/<slug>/`) is a router navigation with no page load; any other same-origin path (another workspace, a page outside the router) is a full page load |
| `appId` | The app the path belongs to (a remote's name, or `'shell'`). Informational: a shell's navigator may ignore it |
| Full workspace path | A cross-remote path carries the workspace prefix (`/t/${slug}/admin/users` with the default prefix), the slug from `useSessionContext()` (`useWorkspace()` may have none: a trial signed in from an invitation), never hard-coded. Offer the link once the context has loaded: before that the slug is undefined and the path would be `/t/undefined/…`. A bare `/admin/users` leaves the router's basename: a full page load |
| Within a remote | The remote's own router (`Link`, `useNavigate`), not `navigate()` |
| Links | Not a root-relative `<a href="/t/…">` into another remote: it is a full page load (a silent sign-in round trip, the page's state lost) |
| Standalone | No registered navigator: a full page load |
| The mounted remote | A shell's navigator must make a path inside the remote already mounted reach that remote's router (remount it, or have its router follow the URL); otherwise the URL changes and the page does not |
| Routers | `react-router-dom` is not shared: no remote imports another's routes or router |

Read-only workspaces: wrap a mutation control in `<Writable fallback={…}>` (`/react`), inside `<Can>` (`Writable` checks no permission and shows its children before the session context loads; `<Can>` denies until then), or read `useReadOnly()`. The shell tells the user why; the remote only stops offering the action.

### 10. Testing a remote

```ts
const p = createTestPlatform({ permissions: ['update:tender'], flags: { 'ai.drafting': true } });
mockApi({ 'GET /tenders/:id': Response.json(tender), 'PUT /tenders/:id': mockProblem(PlatformProblemTypes.Conflict) });
// render(<p.Wrapper><EditTender id="1" /></p.Wrapper>) …
expect(p.logs.filter((l) => l.level === 'error')).toEqual([]);
```

`createTestPlatform` runs the real SDK with fakes only at the edges: in-memory exporters, a signed-in identity provider, a role-map authorizer. `storage(appId)` is scoped to the test workspace, as after a real sign-in (`storageNamespace: 'anon'` tests the signed-out case, where nothing is written). Its shell provides `signOut`, so `useSignOut()` works and each call is recorded in `p.signOuts`. `p.reset()` clears records and undoes `mockApi`; a new `createTestPlatform` stops the previous one (unload listeners, logging, tracing, identity provider). Pass `refreshContext` (what the shell resolves) to test `useRefreshSessionContext()`: each call is counted in `p.contextRefreshes`; without it the hook resolves `false`, as under an older shell.

### 11. Upgrading between alpha versions

During `1.0.0-alpha.N`, a breaking change bumps `N`. Each one is listed in [CHANGELOG.md](CHANGELOG.md). The shell shares the SDK as a strict singleton under `^1.0.0-0`, and each remote requires the SDK version it was built against (a shell with an older SDK refuses the remote inside its boundary), so usually the shell upgrades first. Keep the preset and the SDK at the same version in each app: `SdkVersionPlugin` fails the build otherwise.

**`alpha.3` → `alpha.4`**: rebuild every remote with the new preset and deploy them with the new shell at the same time, since a remote's container global is now `__platform_mfe_<name>` and the new SDK does not read the old one. Before deploying the shell, add the IdP origin to the CSP's `form-action` (sign-out is a form POST). Values saved through `storage()` under the old keys are not read again, a Tier 3 metric may declare at most 8 labels besides the identity ones, and `no-raw-storage` / `no-unsafe-html` report more code. CHANGELOG's `[1.0.0-alpha.4]` lists each change with its upgrade step.

**`alpha.4` → `alpha.5`**: no breaking changes; `runtime.json` gains the optional `auth.signInUrl`. The shell upgrades first (a remote built against `alpha.5` requires `^1.0.0-alpha.5`, which an `alpha.4` shell refuses), and a `runtime.json` sets `auth.signInUrl` only once its page runs `alpha.5` (earlier versions refuse the unknown key).

**`alpha.5` → `alpha.6`**: no breaking changes. To build the shell once for every environment, add `environment` to each environment's `runtime.json`, load the config before `initializeCore` and pass `cfg.environment` (`examples/shell/src/bootstrap.tsx`); then drop the build-time environment. Shells that keep calling `initializeCore` first still work. Set `environment` only once the page runs `alpha.6`.

**`alpha.6` → `alpha.7`** (breaking; shell first): stop sending `x-auth-time` (the gateway injects it; the time of sign-in is `SessionUser.authTime`); compare `GatewayDenyCode` values, not indexes, and give an exhaustive `switch` a `DENY_MEMBER_SUSPENDED` case; on `anonymous { login-required }` with no `workspace`, show the identifier-first screen under `/t/<slug>` (with no slug, `chooseWorkspace`).

**`alpha.7` → `alpha.8`**: no breaking changes. Make the shell's `WorkspaceResolver` throw on anything that is not a PUB-1 resolve response (a WAF challenge page, even with a 2xx) and return `undefined` only for `{ found: false }` (`examples/shell/src/iam.ts`).

**`alpha.8` → `alpha.9`**: no breaking changes. The SDK probes a saved paid realm on Keycloak before redirecting to it (CSP `connect-src` already allows the IdP); a shell may pass `signInAgain({ prompt })`.

**`alpha.9` → `alpha.10`**: no breaking changes. A shell may provide `refreshContext` on its `PlatformProvider` value (remotes' `useRefreshSessionContext()` resolves `false` without it) and should route `navigate()` by the path, not by `appId`; remotes may use `<Writable>` inside `<Can>`. The shell upgrades first.

**`alpha.10` → `alpha.11`**: no breaking changes for a tenant deployment. The new `runtime.json` keys (`auth.operatorRealm`, `operatorClientId`, `operatorMfaFreshnessSeconds`) are refused by an older SDK, so the shell upgrades first, then remotes; `auth`, `remotes` and `appUpdate` become optional for a host page that does not use them. New for remotes: `openEventStream`, `createApiClient({ auth: false })`, `ProblemError.retryAfterSeconds`, `useIsOperator()`.

**`alpha.11` → `alpha.12`**: no breaking changes. `ApiClient.stream()` is new (a remote that fakes `ApiClient` by hand needs a `stream` member), so the shell upgrades first and a remote that calls it requires the SDK it was built against.

`1.0.0` is cut with the first environment, and SemVer is strict from then on.

---

### 12. Subscribing to SDK events

The shell's state changes reach every remote through the runtime, not imports. In React, use the hooks; outside components, the two subscription functions. Each returns an unsubscribe function.

| Change | React | Outside components |
|---|---|---|
| Session (signed in, expired, signed out, another tab's logout) | `useSession()`, `useCurrentUser()`, `useWorkspace()` | `getSession()` |
| Permissions and the subject | `useHasPermission()`, `<Can>` | — |
| Feature flags, kill switches | `useFeatureFlag()` | `getFlag()` |
| Read-only tenant (a 403 deny) | `useReadOnly()`, `<Writable>` | — |
| Locale and catalogs | `useLocale()`, `useT()` | — |
| A new deployment | `useAppUpdate()` | `subscribeAppUpdate(listener)` |
| Network online / offline | `useOnlineStatus()` | `subscribeOnline(listener)` |

### 13. Rate limits and backoff

The SDK has no request rate limiter: limits are the gateway's and WAF's (`/otel` and `/csp-report` have WAF rate rules, `examples/cloudfront`). What the SDK does is back off:

| Where | Behaviour |
|---|---|
| `ApiClient` retries | Idempotent calls only (default 2, at most 5); 250 ms doubling to 5 s with jitter; a `Retry-After` is honoured up to 30 s |
| Token refresh | Retried only on 429, or 503 with `Retry-After`: 2 s doubling to 30 s, while the access token is still valid |
| Global error logs | The same error (type, message, first stack frame) is logged a bounded number of times per minute; the rest are counted |
| "No response" logs | At most 10 per minute per page |
| Telemetry | Bounded queues drop the oldest; at most two sends in flight per signal |

### 14. Background activity you may observe

What a signed-in page does on its own, without user input:

| Activity | When | Purpose |
|---|---|---|
| Token refresh | 60 s before the access token expires (at most a third of its lifetime, with jitter) | Keep the session; one in flight per tab |
| Idle check | Every 15 s (or the idle timeout, if shorter) | Expire after `auth.idleTimeoutMs` without activity in any tab |
| Activity write | At most every 5 s while the user interacts | Share activity across tabs (`auth:last-activity`) |
| Silent restore | Page load with a cached workspace and no tokens; after `online` following a lost refresh | One `prompt=none` redirect per tab (loop-guarded) |
| `/version.json` poll | Every `appUpdate.pollIntervalMs` | Offer an update when a new build is deployed |
| Span export | Batches every 5 s (up to 512, queue 2 048) | Traces |
| Log export | Batches of 50, every 5 s (queue 1 000) | Logs |
| Metric export | Every 60 s (`exportIntervalMs`), and on page hide | Tier 2/3 metrics |
| Catalog retry | 2, 4 and 8 s after a failed i18n load, while its locale is shown | Recover a missing catalog |
| P-35 retry (example shell) | 1, 2 and 4 s after a transient failure | Recover permissions and tenant flags |

## Local development

### Prerequisites

Node 22 (`.nvmrc`) and pnpm via corepack (`corepack enable`; the version comes from `packageManager`). To regenerate contracts or run metrics parity you also need Go (for go-probe and gincommon's `metricslint`), and sibling checkouts at the commits pinned in `contracts/sources.json`. The default layout is the workspace root two levels up; set `PLATFORM_ROOT` and `IAM_REPOS_DIR` to change it.

### Setup

```bash
pnpm run setup   # pnpm install + install-hooks (once per clone: .githooks/pre-commit)
pnpm verify
```

### Common commands

| Command | What it does |
|---|---|
| `pnpm verify` | Exports and docs checks, lint, typecheck, all tests, build, example checks, API reports, dependency rules (what CI's quality and test gates run) |
| `pnpm test` / `pnpm test:coverage` | Vitest (coverage of `packages/*/src`) |
| `pnpm lint` · `pnpm typecheck` · `pnpm build` | Individually |
| `pnpm api` / `pnpm api:check` | Update / check the api-extractor reports |
| `pnpm exports:sync` | Exports map + the SDK facts generated into the tooling packages |
| `pnpm contracts:sync` / `contracts:check` | Regenerate / check `contracts/` (`--update-pins` moves the pins to the checkouts' HEAD) |
| `pnpm docs:sync` / `docs:check` | Generated docs and the diagram blocks in ARCHITECTURE.md |
| `pnpm metrics:parity` | The SDK's metric checks vs gincommon's `metricslint` |
| `pnpm publish:check` | The packed tarballs (`dist-packages/`) are publishable to GitHub Packages: scope, registry, repository link, `engines.node` `>=22`, a `README.md` in each tarball, one version, no `workspace:` specifiers; `--dist-tag` prints the tag a release uses |
| `pnpm metrics:tier1` | The `platform_web_*` entries of gincommon's pinned registry, judged by `metricslint` (`registry`, `check -strict` on a sample scrape, `refs` on `monitoring/`) |
| `pnpm run rules-check` / `dashboards-check` | `promtool` check and unit tests for `monitoring/prometheus`, and the dashboards' PromQL syntax (Docker) |
| `pnpm examples:check` | CSP and sharing checks on the example builds (after `pnpm build`) |
| `pnpm run test-browser` | Playwright in Chromium, Firefox and WebKit under the production CSP (`--project=<engine>` for one; `test-browser-install` once) |
| `pnpm run test-collector` | The reference two-tier Collector (`examples/collector`) in the Collector image: two gateways, two aggregators (Docker) |
| `pnpm run stack-up` · `test-stack` · `stack-down` | The integrated stack (`docker-compose.yml`): Keycloak, Envoy, the real IAM services, floci, the Collectors; then the suite in three engines (about 16 min); `stack-up` takes the private Go modules token from `gh auth token` |
| `pnpm changeset` | Record a change to a published package |
| `pnpm run version-packages` | Release PR only: `changeset version` + `exports:sync` |
| `pnpm run ci` | Everything CI's quality and test gates run, with the coverage gate and the audit |

### Make-style commands

The same task names as platform-gincommon's Makefile, as `package.json` scripts. Call them with `pnpm run <name>`: `pnpm setup` and `pnpm help` are pnpm's own commands (`pnpm setup` edits your shell profile).

| `pnpm run …` | gincommon | What it does |
|---|---|---|
| `help` | `make help` | List every script and its command |
| `setup` | `make setup` | `pnpm install`, then `install-hooks` (no `.env`: the SDK reads no environment variables) |
| `install-hooks` | `make install-hooks` | Copy `.githooks/pre-commit` into the repository's hooks directory |
| `tidy` | `make tidy` | Bring `pnpm-lock.yaml` in line with the `package.json` files |
| `mod-verify` | `make mod-verify` | Frozen, offline install: the lockfile matches and the store has every package |
| `fmt` | `make fmt` | `eslint . --fix` (no separate formatter; there is no `fmt-check`, `lint` covers it) |
| `lint` | `make lint` | ESLint, with the layer rules generated from `subpaths.json` |
| `vet` | `make vet` | Typecheck and dependency rules |
| `vuln-check` | `make vuln-check` | `pnpm audit --prod --audit-level high` (as CI) |
| `test` | `make test` | Unit, integration and e2e tests, plus the examples' and scripts' tests (not smoke) |
| `test-unit` | `make test-unit` | `test/unit` and the scripts' tests |
| `test-int` | `make test-int` | `test/integration`: several subpaths wired together |
| `test-e2e` | `make test-e2e` | `test/e2e`: the reference shell and remote booted end to end |
| `test-examples` | (none) | The examples' own tests: the shell's IAM ports, CloudFront CSP and Lambda |
| `test-cover` | `make test-cover` | Tests with coverage (`coverage/`) |
| `test-smoke` | `make test-smoke` | `test/smoke`: the example builds served as CloudFront serves them (after `pnpm build`), or a deployed shell with `SMOKE_BASE_URL` |
| `test-browser` | (none) | `test/browser`: Playwright in Chromium, Firefox and WebKit under the production CSP (`test-browser-install` installs the browsers once) |
| `test-react-floor` | (none) | The typecheck, unit suite, build and example checks on React 19.0.0, the floor of the peer range (CI job `react-floor`); restores the lockfile afterwards |
| `test-eslint-9` | (none) | The eslint-plugin's tests (every rule, `configs.recommended`) on ESLint 9, the lower major of its peer range (CI job `eslint-9`); restores the lockfile afterwards |
| `test-stack` | `stack-up` | `test/stack`: the example shell in the three browsers against Keycloak, Envoy with the real IAM services, the distribution on floci and an OTel Collector (`stack-up` / `stack-down` start and remove it) |
| `test-smoke-package` | `make test-smoke-image` | Build, pack the tarballs and run CI's tarball smoke tests against them (needs npm registry access) |
| `build` | `make build` | Packages, then the example builds |
| `cover` / `cover-func` | `make cover` / `make cover-func` | Coverage HTML report (`coverage/index.html`) / per-file table |
| `cover-check` | `make cover-check` | Coverage run + the ≥ 98% gate (CI's script) |
| `ci` | `make ci` | `mod-verify`, exports and docs checks, `lint`, `vet`, `cover-check`, `build`, example checks, API reports, `vuln-check` |
| `metrics-lint` | `make metrics-lint` | Parity with gincommon's `metricslint`, and inventory drift |
| `metrics-inventory` | `make metrics-inventory` | Regenerate `docs/observability/metric-registry.md` (`docs:sync`) |
| `clean` | `make clean` | Remove `coverage/`, `dist-packages/`, every `dist/` and api-extractor's `temp/` |

Not carried over: `run` and `docker-*` (there's no server here, and the root `docker-compose.yml` is the `test/stack` harness, started with `stack-up` / `stack-down`; the [observability section](#against-a-local-collector) uses gincommon's), `godoc` (the API reports in `packages/frontend-sdk/api/` are the reference), `pin-base-images` (no Dockerfile), and `race`/`test-ci` (no race detector in JavaScript).

### Running a single test

```bash
pnpm exec vitest run test/unit/http
pnpm exec vitest run -t "single-flight"
```

### Building the examples

`pnpm build` builds the packages and then `examples/shell` and `examples/remote-tenders` (webpack production builds into their `dist/`). The shell is built once for every environment: its environment comes from `runtime.json` at runtime, and a `runtime.json` without `environment` stops it at the "unavailable" page. `examples/shell/public/config/runtime.json` is a base with no `environment` on purpose: each environment's file sets its own, so a copied base fails closed instead of running as another environment. `pnpm examples:check` then verifies the bundles:
- the remote defines its container as `window.__platform_mfe_tenders` and contains no SDK code;
- nothing needs `eval`;
- source maps are emitted but hidden;
- `index.html` has no inline script.

The example shell can't run end to end on its own: it needs Keycloak, the IAM APIs and a CloudFront-like origin.

### Developer tools

| Tool | Use |
|---|---|
| `.githooks/pre-commit` | Before each commit, in about 10 s: lockfile drift, action SHA pins, `exports:check`, `docs:check`, lint, typecheck, dependency rules. Tests, the build and the API reports stay in `pnpm verify` and CI |
| `actionlint`, `shellcheck -x` | Workflows and `.github/scripts` (both clean; CI runs the pin and hygiene checks) |
| api-extractor reports | Review public API changes in `packages/frontend-sdk/api/` |
| [mermaid.live](https://mermaid.live) or an IDE preview | Architecture diagrams in `docs/architecture/mermaid/` |

---

## Running the integrated stack locally

`docker-compose.yml` is the `test/stack` harness: the example shell and tenders remote behind a CloudFront emulation, against real Keycloak, Envoy, IAM services and Collectors. Use it to see a change working end to end.

### Step 1 — Prerequisites

- Docker; `gh auth login` (the IAM services build from private Go modules: `stack-up` passes `gh auth token` to BuildKit as a secret, never to a file).
- The IAM repositories checked out next to this workspace (`../../../XPertPMS/IAM`, or set `IAM_ROOT`).
- Port 443 free, or `STACK_HTTPS_PORT` in `.state/stack.env`.

### Step 2 — Start it

```bash
pnpm run stack-up        # builds the examples, renders runtime.json and the CloudFront inputs, starts and waits (≤ 10 min)
```

It prints `stack-up: ready (https://app.localtest.me)`. `*.localtest.me` resolves to 127.0.0.1; the edge's certificate is self-signed.

### Step 3 — Use it

Open `https://app.localtest.me`, sign in through Keycloak at `https://auth.localtest.me` (test users such as `alice` are defined in `test/stack/stack-constants.ts`), and open a tender. Or run the suite:

```bash
caffeinate -i pnpm run test-stack     # macOS: keep the Mac awake for the ~15 min run
pnpm exec playwright test -c test/stack/playwright.config.ts --project=chromium -g "sign-out"   # one engine, one group
```

### Step 4 — Inspect

| What | Where |
|---|---|
| A service's logs | `docker compose -p reactcommon-e2e logs <service>` (`authz-enrichment`, `org-membership`, `envoy`, `keycloak`, `edge`, `otel-gateway`) |
| What reached the Collector | `.state/otel/{traces,logs,metrics}.jsonl` |
| Envoy admin | `http://127.0.0.1:19901` |
| Keycloak admin | `http://127.0.0.1:18080` |
| A failed test | `test-results/stack/…/trace.zip` → `pnpm exec playwright show-trace <file>` |

### Step 5 — Stop it

```bash
pnpm run stack-down
```

### Troubleshooting the stack

| Symptom | Cause |
|---|---|
| `stack-up: set GO_PRIVATE_TOKEN or log in with gh` | Not logged in to `gh` |
| Sign-in test fails with `[503, 200]` on `/api/v1/me/session-context` | Integrated report Issue 12 (reopened): a cold org-membership lookup; IAM's to fix |
| A remote never renders (SRI mismatch) | A floci bucket from an older run: `stack-down`, then `stack-up` |
| WebKit: "The Internet connection appears to be offline" | The Mac slept: re-run under `caffeinate -i`, on power |

More known causes: [`.claude/skills/ci-triage/known-causes.md`](.claude/skills/ci-triage/known-causes.md); the full report: [`docs/e2e/integrated-deployment-report.md`](docs/e2e/integrated-deployment-report.md).

---

## Testing observability locally

### How the pipeline works

```
shell / remotes
    ├── spans ──OTLP/HTTP POST /otel/v1/traces──┐                     Collector gateway ──traces, logs──▶ Tempo · Loki
    ├── logs  ──OTLP/HTTP POST /otel/v1/logs ───┼──▶ CloudFront /otel/* ──▶ (scrub, allowlists,
    └── metrics ─OTLP/HTTP POST /otel/v1/metrics┘                      route by stream) ──metrics──▶ aggregator ──▶ Mimir
                                                                                         (delta → cumulative)
```

The reference Collector configuration is [`examples/collector`](examples/collector/README.md) (LLD §7.6). When the page is hidden or closing, the three signals share the browser's keepalive budget in one order: the metrics interval's share, then logs, then the newest spans; requests that must outlive the tab start inside the listener (LLD §7.5).

### In tests (no infrastructure)

`createTestPlatform()` exports to memory: `p.logs` and `p.spans` hold exactly what the collector would receive (envelope fields, redaction, levels). Assert on them in unit tests.

### Against a local collector

gincommon's local stack (`make docker-up` in platform-gincommon) runs a collector with an OTLP/HTTP receiver on `localhost:4318` and a **traces pipeline to Tempo** (`localhost:3200`, Grafana on `3000`). Serve your app with a dev proxy that forwards `/otel` to `http://localhost:4318`, and set `telemetry.sampleRatio: 1` in `runtime.json` to see spans in Grafana Explore → Tempo. That collector has no logs or metrics pipelines: inspect those payloads in the browser's network panel (`/otel/v1/logs`, `/otel/v1/metrics`), or in tests.

### Troubleshooting observability

| Symptom | Check |
|---|---|
| No logs or spans at all | Consent: without `telemetry`, only errors and essential warnings are sent |
| Some logs missing | `telemetry.logLevel`; queue drops under load (`loggingStats` in tests) |
| Few traces | `telemetry.sampleRatio` (default 0.1); `ParentBased` follows the caller's decision |
| No `traceparent` on a call | Cross-origin calls get it only for exact origins in `api.propagationAllowlist` |
| A remote's metric throws | `InvalidMetricError` names the violated registry rule |

---

## Testing

Tests live under `test/`, laid out as platform-gincommon's:

```
test/
  unit/<subpath>/        one folder per SDK subpath; unit/sdk (root import, dependency rules),
                         unit/webpack-preset, unit/eslint-plugin
  integration/           several subpaths wired together in-process (bootstrap, auth + http + telemetry, consent, MFE)
  e2e/                   the reference shell and remote booted end to end in-process (sign-in, remote, logout)
  smoke/                 the example builds served as CloudFront serves them, or a deployed shell (SMOKE_BASE_URL)
  browser/               Playwright: the SDK in Chromium, Firefox and WebKit under the production CSP (test/browser/README.md)
  stack/                 Playwright against the production-like stack in docker-compose.yml and docker/
                         (docs/e2e/integrated-deployment-report.md); nightly in CI (stack-nightly.yml)
  collector/             the reference Collector (examples/collector) in its image, two tiers (Docker)
  fixtures/              shared fakes and helpers (Keycloak, render, parity cases, the boundaries tree)
  testenv/               loads .env and sets defaults (OBSERVABILITY_DOMAIN, ENVIRONMENT, SMOKE_BASE_URL)
```

`pnpm test` runs unit, integration and e2e (and the examples' and scripts' own tests); smoke is left out, as in gincommon, and runs with `pnpm run test-smoke`. The real-browser suite runs with `pnpm run test-browser` (`--project=chromium|firefox|webkit` for one engine; `pnpm run test-browser-install` installs the browsers once). The Docker suites run on their own: `pnpm run test-collector`, and `pnpm run stack-up && pnpm run test-stack`. Coverage is measured on `packages/*/src`.

### Canonical tests (do not break)

- **`test/unit/auth/oidc.test.ts`**: against a Keycloak fake that revokes the whole session on any refresh-token reuse. It covers:
  - single-flight refresh, and two tabs refreshing alternately without reuse;
  - ambiguous failures restoring silently, never resending a token;
  - every callback check, the loop guard and the signed-out mark;
  - that no token ever reaches storage or the channel.
- **`test/unit/http/http.test.ts`**: identity headers never sent, the token only to the page's origin, retries and `Retry-After`, the 401 refresh path, de-duplication.
- **`test/unit/core/identity.test.ts`**, **`sanitize.test.ts`**: the identity and redaction fixtures shared with Go (go-probe) and Python.
- **`test/unit/problem/parse.test.ts`**: real gincommon and fastapicommon error bodies decode as gincommon's own client decodes them.
- **`test/unit/config/schema-csp.test.ts`**: parsing the runtime config never constructs a `Function` (CSP `script-src 'self'`).
- **`test/unit/sdk/dependency-rules.test.ts`** + `scripts/lib/subpaths.test.ts`: the layer rules and functional areas from `subpaths.json`.
- **`examples/shell/test/iam.test.ts`**: the shell's PUB-1 / P-35 ports against the contract cases (contract #18).
- **`test/unit/webpack-preset/preset.test.ts`**: real webpack builds. Checks the container global, no SDK in remotes and no `eval`, and that the shared version ranges agree with webpack's own semver.
- **`test/unit/webpack-preset/rspack.test.ts`**: real Rspack and Rsbuild builds with the same checks (container, no SDK, no `eval` or `Function`, chunk integrity, the HTML pinned, every SDK subpath provided), and a mixed estate: an Rspack shell serving the SDK to a webpack remote and the other way round. `test/browser/integrity.spec.ts` runs the SRI checks on the remote built by each bundler.
- **`examples/cloudfront/test/cloudfront.test.ts`**: the CSP equals the design doc's, and covers the SPA rewrite and the `/csp-report` Lambda.

### Coverage

`Validate / Test` fails below **98%** statement coverage of `packages/*/src` (`.github/scripts/coverage-gate.sh`), as platform-gincommon. It's 98.6% today (1755 tests in 64 files). Don't lower the threshold.

---

## Runtime configuration

The SDK reads no environment variables in the browser. Its configuration is one `/config/runtime.json` per environment, loaded by the host page (the shell, or a remote's standalone page) and validated strictly. Unknown keys fail. The full reference is in [LLD §12.1](docs/lld/platform-reactcommon-lld.md#121-runtimejson).

| Key | Default | Purpose |
|---|---|---|
| `environment` | none | `local` · `dev` · `test` · `staging` · `prod`. Lets one shell build serve every environment: load the config first and pass it to `initializeCore`; when the identity is already set, they must match |
| `api.baseUrl` | — (**required**) | Same-origin API path (`/api`) |
| `api.timeoutMs` | `35000` | Client deadline per call (above gincommon's 30 s server timeout) |
| `api.propagationAllowlist` | `[]` | Exact origins, besides the page's, that get correlation and trace headers |
| `telemetry.otlpBaseUrl` · `sampleRatio` · `logLevel` · `sendSessionHeader` | `/otel` · `0.1` · `info` · `true` | Telemetry export |
| `auth.idpOrigin` · `clientId` · `scopes` | `https://auth.bcbpsolutions.com` · `tender-web` · `["openid"]` | Keycloak |
| `auth.trialRealm` · `paidRealmPrefix` · `workspacePathPrefix` | `trial` · `tenant-` · `/t/` | Workspace (realm) rules |
| `auth.idleTimeoutMs` · `auth.redirectPath` | `1800000` · `/auth/callback` | Idle timeout (1 min – 8 h); the callback path |
| `auth.signInUrl` | none | Where users sign in (the shell's URL), for pages without a shell, such as a remote run standalone |
| `auth.operatorRealm` | none | The platform operator realm. Set, the deployment is the operator one: sign-in goes to this realm only (no PUB-1, no slug, no workspace cache, no `/t/<slug>/` URL) and a tenant workspace is refused; unset, an operator workspace is refused. Not `trialRealm`, not starting with `paidRealmPrefix` |
| `auth.operatorClientId` | `auth.clientId` | OIDC client for the operator realm |
| `auth.operatorMfaFreshnessSeconds` | none | Step-up window for an operator (1 to 86400 s); a tenant's comes from the session context, which an operator does not have |
| `flags` | `{}` | Platform flags and kill switches |
| `remotes.killSwitch` · `allowedOrigins` | `[]` · `[]` | Remotes switched off; extra entry origins |
| `remotes.loadTimeoutMs` · `remotes.retries` | `10000` · `2` | Remote loading |
| `i18n.defaultLocale` · `supportedLocales` | — (**required**) | Canonical BCP 47 tags |
| `appUpdate.pollIntervalMs` | `300000` | `/version.json` polling (≥ 10 s) |

Build-time constant (shell): `__BUILD_VERSION__` (webpack's or Rspack's `DefinePlugin`, Rsbuild's `source.define`), passed to `initializeCore`. The environment is not a build-time constant: it comes from `runtime.json` (`environment`), so one build is promoted through every environment.

---

## Environment variables

The SDK reads none in the browser (its configuration is `runtime.json`, above). These are read at build, test and CI time:

| Variable | Default | Read by | Purpose |
|---|---|---|---|
| `BUILD_VERSION` | the example's `package.json` version | `examples/shell` build | `__BUILD_VERSION__`, passed to `initializeCore` |
| `NODE_AUTH_TOKEN` | — | `pnpm install` in consuming apps | GitHub Packages, `read:packages` |
| `NODE_OPTIONS` | `--max-old-space-size=4096` in the build script | SDK build | The declaration build needs more than Node's default heap on 7 GB runners |
| `OBSERVABILITY_DOMAIN` · `ENVIRONMENT` | `portal` · `test` | `test/testenv` (also from `.env`) | The page identity the suites boot with |
| `SMOKE_BASE_URL` | unset (in-process) | `test/smoke` | Run the smoke suite against a deployed shell |
| `BROWSER_TEST_PORT` | random | `test/browser` | The browser suite's local server port |
| `PLATFORM_ROOT` · `IAM_REPOS_DIR` | `../..` · `../../../XPertPMS/IAM` | `contracts:sync`, `metrics:parity`, `metrics:tier1` | Where the pinned sibling repositories are checked out |
| `IAM_ROOT` | `../../../XPertPMS/IAM` | `stack-up` (`prepare.mjs`, `docker-compose.yml`) | The IAM services the stack builds |
| `SHARED_ROOT` | `../..` | `docker-compose.yml` | The platform libraries `go-probe` builds from (interop-tests, gincommon, events, pgcommon) |
| `GO_PRIVATE_TOKEN` | `gh auth token` | `stack-up` | Private Go modules for the IAM images; a BuildKit secret only |
| `STACK_HTTPS_PORT` | `443` | `.state/stack.env` | The edge's HTTPS port |
| `PKG_DIR` | `dist-packages` | `publish:check` | Where the packed tarballs are |

## Security

| Topic | Guidance |
|---|---|
| **Tokens** | Held in one closure in `/auth`; never in storage, globals, logs or the cross-tab channel; the access token only to the page's own origin; the ID token kept only as `id_token_hint` for a global logout |
| **Identity headers** | Never sent from the browser (dropped by `/http`, reported by the lint rule); the gateway derives identity from the token and strips any it receives |
| **Sign-in** | PKCE S256, one-time `state` records, RFC 9207 `iss`, ID-token claim checks; refresh tokens never re-sent after an ambiguous failure (reuse would revoke every tab's session) |
| **Permissions** | `/authz`, flags and `useReadOnly` are UI hints; the gateway authorizes every request |
| **Content Security Policy** | Works under `script-src 'self'`, `style-src 'self'`, `require-trusted-types-for 'script'` (policies `platform-sdk`, `platform-webpack`, `dompurify`); no `eval` anywhere (checked on the example builds); violations logged after bootstrap, `/csp-report` before; `form-action` must allow the IdP origin (global sign-out is a form POST) |
| **HTML** | Only through `sanitizeHtml` (DOMPurify + Trusted Types); lint rule `no-unsafe-html` |
| **Tenant isolation in the browser** | Storage namespaced by realm or `trial:<tenant_id>` under the SDK's key prefix; cleared on logout and workspace switch, together with the UI permissions, flags and read-only mark; nothing written before sign-in |
| **Redirects** | Every `returnUrl` and `navigate` target passes `isSafeRedirect` |
| **Remote code** | Entries only from the page's origin or exact allowed origins, checked twice; SRI on the entry when the manifest gives it, and on every lazily loaded chunk, JS and CSS, in production builds (`ChunkIntegrityPlugin`: the entry carries each chunk's sha384, a chunk without one fails closed; lazily loaded CSS must come through mini-css-extract-plugin, `CssExtractRspackPlugin` or native CSS, or the build fails); the shell's `index.html` pins its scripts and stylesheets; kill switch |
| **Telemetry** | Redacted with gincommon's rules (sensitive keys, JWT, `Bearer`, URL queries); consent-gated; the collector drops per-browser attributes |
| **Supply chain** | Actions pinned to commit SHAs; Trivy on dependencies, secrets and config; `pnpm audit --prod`; CycloneDX SBOM; Cosign-signed release checksums. Vulnerability reporting and trust model: [SECURITY.md](SECURITY.md) |

---

## Observability

**SLOs.** The SDK defines no SLO of its own. The browser metrics (below) are what client-side SLOs and alerts are built on; [runbooks.md](docs/observability/runbooks.md) lists the alerts on them.

### Metrics

This follows the [Enterprise Platform Observability Standard](docs/observability/README.md)'s three tiers. The page identity (`domain`, `service`, `environment`) is injected centrally, never declared at a call site.

- **Tier 1, `platform_web_*` (emitted by the SDK, approved in platform-gincommon v2.12.0):**
  - `platform_web_http_client_duration_seconds`, `platform_web_http_client_failures_total`;
  - `platform_web_http_stream_duration_seconds`, `platform_web_http_stream_failures_total` (`ApiClient.stream` bodies);
  - `platform_web_remote_load_seconds`, `platform_web_remote_load_failures_total`;
  - `platform_web_errors_total`;
  - `platform_web_vitals_seconds`, `platform_web_vital_ratings_total`.

  They're recorded through the instrument port, which `initializeMetrics` binds (nothing is recorded before it, or without telemetry consent); `startWebVitals()` reports the vitals with `web-vitals`. The record of the submission, with dependencies, SLOs and the interim logs-and-traces coverage: [tier1-ratification.md](docs/observability/tier1-ratification.md); the entries: [metric-registry.md](docs/observability/metric-registry.md) (generated). The dashboard and rules that use them are in `monitoring/`.
- **Tier 2, `<domain>_*`:** registry entries only, through `getDomainMeter`.
- **Tier 3, `<domain>_<service>_*`:** free to add through `getServiceMeter`, validated at registration and by `metricslint` in the remote's CI.

The registry the SDK validates against: [metric-registry.md](docs/observability/metric-registry.md) (generated).

### Alerts and dashboards

Built on the Tier 1 metrics (active once a shell sends data):

| File | Contents |
|---|---|
| [`monitoring/prometheus/platform-web.rules.yml`](monitoring/prometheus/platform-web.rules.yml) | Recording and alert rules on `platform_web_*` (unit-tested by `platform-web.rules.test.yml` with `promtool`) |
| [`monitoring/grafana/platform-web.json`](monitoring/grafana/platform-web.json) | The web dashboard |

Per-alert runbooks: [runbooks.md](docs/observability/runbooks.md).

### Tracing and logs

Spans follow the W3C standard (`traceparent` / `tracestate`), with gincommon's sampler. The resource carries `service.name`, `service.version`, `service.namespace` (= domain) and `deployment.environment.name`.

Every log carries `trace_id`, `span_id`, `request_id`, `session_id`, `mfe` and `page_route`, and is redacted. The SDK's own log events (`remote failed to load`, `sign-in callback rejected`, `content security policy violation`, …) are catalogued in [LLD §11.1](docs/lld/platform-reactcommon-lld.md#111-log-event-catalogue).

---

## Releases

### Nothing is deployed

This repository publishes npm packages; the shell and remotes that use them are deployed elsewhere. A release is a **git tag `vX.Y.Z`**, and its GitHub Release carries:

| Artefact | Purpose |
|---|---|
| `bcbp-solutions-fzc-llc-frontend-sdk-X.Y.Z.tgz`, `…-webpack-preset-…`, `…-eslint-plugin-…` | The tarballs published to GitHub Packages (`@bcbp-solutions-fzc-llc/*`; [VERSIONING.md](VERSIONING.md#consume-a-release)), also attached here |
| `checksums.txt` + `checksums.txt.sigstore.json` (Cosign) | Integrity of the tarballs and the SBOM |
| `sbom.cyclonedx.json` | CycloneDX SBOM (Trivy) |

### Versioning

SemVer over the public API ([VERSIONING.md](VERSIONING.md): what counts as public API, guarantees, how versions interact with Module Federation, compatibility matrix). All three packages share one version (changesets `fixed`). Every change to a published package adds a `.changeset/*.md` (the bump) and an entry under `[Unreleased]` in the root [CHANGELOG.md](CHANGELOG.md) (the history, [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), as platform-gincommon).

| Version | Status | Notes |
|---|---|---|
| `1.0.0-alpha.N` | Current line; **`1.0.0-alpha.12`** released 2026-12-18 (`alpha.11` 2026-12-04, `alpha.1` and `alpha.2` 2026-11-03, `alpha.3` 2026-11-04, `alpha.4` to `alpha.6` 2026-11-05, `alpha.7` 2026-11-24, `alpha.8` to `alpha.10` 2026-11-25) | Pre-release while nothing is deployed; a breaking change bumps `N`; remotes require the SDK they were built against (`^<version>`). `alpha.2` added the preset's Rspack and Rsbuild entry points; `alpha.3` fixed `createTestPlatform`'s storage; `alpha.4` has breaking changes (container global, `/storage` keys, the CSP `form-action` for the sign-out POST, Tier 3 label limit, stricter lint rules): the shell and every remote upgrade together; `alpha.5` added the optional `auth.signInUrl` and `alpha.6` the optional `environment` (both not breaking; shell first); `alpha.7` is breaking (`x-auth-time` forbidden, `GATEWAY_DENY_CODES` order and `DENY_MEMBER_SUSPENDED`, `login-required` without a workspace; shell first); `alpha.8` (PUB-1 non-answers fail the resolver), `alpha.9` (a deleted paid realm re-checked, `signInAgain({ prompt })`), `alpha.10` (`useRefreshSessionContext`, `<Writable>`, the `navigate()` contract) `alpha.11` (the operator workspace, `openEventStream`, an anonymous `ApiClient`, optional config blocks) and `alpha.12` (`ApiClient.stream`, the bound Tier 1 metrics) are not breaking (shell first) |
| `1.0.0` | Cut with the first end-to-end environment | Strict SemVer from then on |

### Cutting a release

1. Open a release PR: `pnpm run version-packages` bumps all three packages, consumes the changesets and regenerates the SDK facts (`exports:sync`: the version remotes require); rename `## [Unreleased]` in [CHANGELOG.md](CHANGELOG.md) to `## [X.Y.Z] - YYYY-MM-DD` (the version it set) and add a new empty `[Unreleased]`. Commit the result, run `pnpm install` if the lockfile changes, and merge.
2. Tag the merge commit `vX.Y.Z` (the version it set) and push the tag. `release.yml` does the rest:
   1. **Verify.** The tag must be reachable from `origin/main` (and a manual dispatch must start from `main` or the tag), all package versions must equal the tag, and `CHANGELOG.md` must have its section (`## [X.Y.Z]`; a pre-release tag may use its base version's section).
   2. **Gates.** The same gates as `ci.yml`, at the tag: tests, quality, contracts, package, Trivy, smoke, interop, React floor, ESLint 9 (not `browser` or `collector`).
   3. **npm-publish.** The tarballs go to GitHub Packages under the dist-tag `publish:check` derives (`alpha`, `rc`, `latest`), each with a build-provenance attestation. Only if publishing is gated (`.github/scripts/check-npm-environment.sh`): this private repository on GitHub Team has no environment reviewers, so the `npm` environment accepts only release tags and the "release tags" ruleset lets only admins create, move or delete `v*` tags; pushing the tag is the approval.
   4. **Publish.** Checksums over the tarballs and SBOM, a Cosign keyless `sign-blob` with verification, and the GitHub Release with that CHANGELOG section as its notes. A tag with a pre-release part is marked as a pre-release.

In changesets v3's pre mode, `version-packages` moves the consumed changesets into `.changeset/pre/`; that is expected, and `changelog-check.yml` treats it as a release PR.

**Verifying a release** (needs [cosign](https://docs.sigstore.dev/cosign/system_config/installation/) ≥ 2.4):

```bash
TAG=v1.0.0-alpha.12
REPO=BCBP-SOLUTIONS-FZC-LLC/platform-reactcommon
IDENTITY="^https://github\.com/${REPO}/\.github/workflows/release\.yml@refs/(tags/${TAG}|heads/main)$"
gh release download "$TAG" -R "$REPO" -p checksums.txt -p checksums.txt.sigstore.json -p 'bcbp-solutions-fzc-llc-*.tgz'
cosign verify-blob --bundle checksums.txt.sigstore.json \
  --certificate-identity-regexp "$IDENTITY" \
  --certificate-oidc-issuer https://token.actions.githubusercontent.com \
  checksums.txt
sha256sum --check --ignore-missing checksums.txt   # macOS: shasum -a 256 -c --ignore-missing
```

---

## CI

Seven workflow files and one shared setup action. Shell logic lives in `.github/scripts/` (shellcheck-clean), and every third-party action is pinned to a full commit SHA (checked in CI). Dependabot opens **security updates only** (`.github/dependabot.yml`: npm for the pnpm workspace, and GitHub Actions). Version updates stay **disabled**: `open-pull-requests-limit: 0` stops them and leaves security updates on (raise it to re-enable version updates). Security updates also need *Dependabot security updates* turned on in the repository settings. `@opentelemetry/api` stays within `~1.10` and React within `^19` (ignore rules), so an advisory fixed only outside those ranges is handled by hand.

- **`ci.yml`:** the orchestrator, on every PR (any base) and pushes to `main`, skipping Markdown-only commits.
  1. In parallel: `validate-test`, `validate-quality`, `validate-contracts` and `package` (build + `pnpm pack` ×3).
  2. Then `trivy` (filesystem scan: runtime dependencies, secrets, config; CRITICAL/HIGH/UNKNOWN fails; SARIF; CycloneDX SBOM) and `smoke` (the tarballs installed into an empty consumer).
  3. After `validate-test` alone (in parallel with step 2): `interop` (platform-interop-tests at a pinned SHA, pair 4 at this ref), `browser` (Playwright, three engines), `react-floor` (React 19.0.0), `eslint-9` (the eslint-plugin's tests on ESLint 9) and `collector` (the reference Collector in its image).
  4. Finally `pr-summary` (one updated PR comment, also on failure).
- **`validate-test.yml`** (reusable): a frozen install, then `pnpm test:coverage`, then `coverage-gate.sh` (**≥ 98%**), then the coverage report is uploaded.
- **`validate-quality.yml`** (reusable), in order:
  1. HTML-escaped-operator guard, action SHA pins, lockfile drift;
  2. exports and docs checks;
  3. lint (with `@bcbp-solutions-fzc-llc/eslint-plugin` on the examples), typecheck, build;
  4. API reports, dependency-cruiser, example CSP checks;
  5. `pnpm audit --prod`.
- **`validate-contracts.yml`** (reusable): checks out the seven backend repos at their pins, then runs `contracts:check` and `metrics:parity`.
- **`changelog-check.yml`:** a PR that changes a published package must add a `.changeset/*.md` and update `CHANGELOG.md`. A release PR (which consumes changesets: deletes them, or in pre mode moves them into `.changeset/pre/`) passes with the `CHANGELOG.md` change alone.
- **`release.yml`** (`v*` tags or manual): `verify`, then the `ci.yml` gates at the tag, then `npm-publish` (GitHub Packages, gated), then `publish` (GitHub Release).
- **`stack-nightly.yml`** (01:30 UTC, dispatch with `upstream: pinned|main`, and PRs that change `contracts/sources.json`, the stack's config (`docker-compose.yml`, `docker/`, the CloudFront and Collector examples) or `test/stack`; not a required check): the integrated stack (`test/stack`) against the backends checked out at their pins; a failing scheduled run opens or comments on one issue.

**Secrets:** the org secrets `CI_REPO_READ_TOKEN` (private checkouts; `PLATFORM_REPOS_TOKEN` overrides it if set) and `GO_PRIVATE_TOKEN` (interop, and the nightly's IAM image builds as a BuildKit secret), as platform-gincommon and the IAM services use them.

**Runners:** the repository is private, so jobs run on GitHub's private-repository runners (7 GB RAM, 2 cores). The SDK build sets its own heap (`--max-old-space-size=4096`), and timing-dependent tests wait on real time, not only on fake clocks.

---

## Hosting (CloudFront)

There's no image. The shell and remotes are static files on S3 behind CloudFront. [`examples/cloudfront`](examples/cloudfront/README.md) documents the setup as IaC snippets (nothing deploys from here):
- the behaviors in precedence order, with `/api/*` going to the gateway;
- the response-headers policy (CSP, HSTS, COOP/CORP, …) generated from one source;
- the SPA-rewrite CloudFront Function (never a 403/404 → `index.html` error response, which would turn `/api` 404s into HTML);
- the `/csp-report` Lambda;
- the deploy order: remotes, then the manifest, then the shell, then `/version.json` last.

---

## Docker

No image is built from this repository's packages. Docker runs two test harnesses.

### What `docker-compose.yml` starts (the integrated stack)

| Service | Image | Host port | Purpose |
|---|---|---|---|
| `edge` | `node:22-alpine` | `443` (`STACK_HTTPS_PORT`) | CloudFront emulation: TLS for `app.` / `auth.localtest.me`, the behaviors, the SPA rewrite, the response headers |
| `floci` · `web-deploy` | `floci/floci:2.1.0-compat` | `127.0.0.1:18566` | AWS emulation (S3, CloudFront API, Lambda, WAF, SNS/SQS); `web-deploy` uploads the build in deploy order |
| `keycloak` | `quay.io/keycloak/keycloak:26.8.1` | `127.0.0.1:18080` | Realms from iam-realm-provisioner's template |
| `envoy` | `envoyproxy/envoy:v1.40.2` | `127.0.0.1:19901` (admin) | The gateway: `jwt_authn`, `ext_authz`, identity headers, rate limits |
| `authz-enrichment` · `org-membership` (+ `org-membership-seed`) | built from `IAM_ROOT` | — | The real IAM services behind the gateway |
| `go-probe` | built from platform-interop-tests' `go-probe` (`SHARED_ROOT`) | — | A gincommon service behind Envoy: problem+json shapes and header propagation |
| `postgres` · `pgbouncer` · `valkey` | `postgres:17-alpine` · `edoburu/pgbouncer` · `valkey/valkey:8-alpine` | — | The IAM services' stores |
| `otel-gateway` · `otel-aggregator` · `otel-collector` | `otel/opentelemetry-collector-contrib:0.164.0` | — | The reference two-tier Collector (`examples/collector`) and a sink to `.state/otel` |

`stack-up` waits for every service's health check (`--wait`, 10 min) and force-recreates the services that read their config only at start.

### The Collector suite

`pnpm run test-collector` runs `examples/collector`'s configuration in the same Collector image, alone (CI job `collector`).

---

## Platform dependencies

### 1. Consuming apps (apps → this library)

| App | Uses |
|---|---|
| Shell `app.bcbpsolutions.com` (`domain: portal`, `service: web-app`) | Every area; the bootstrap; the IAM ports; `@bcbp-solutions-fzc-llc/webpack-preset` (role `shell`) |
| Remotes (tenders, IAM administration, workflow design, dashboard) | Subpaths from the shell (`import: false`), `MFEErrorBoundary`, `useApi`, `useT`, `getServiceMeter`; `@bcbp-solutions-fzc-llc/webpack-preset` (role `remote`); `@bcbp-solutions-fzc-llc/eslint-plugin` |

None is deployed yet; [`examples/shell`](examples/shell) and [`examples/remote-tenders`](examples/remote-tenders) are the reference implementations, built and checked in CI.

### 2. Sibling libraries

| Library | Direction | Contract |
|---|---|---|
| `platform-gincommon` | contracts ← | Registry, problem types and rules, headers, redaction, log fields (pinned commit); `metricslint` for parity |
| `platform-fastapicommon` | contracts ← | Same contracts; its vendored registry is compared |
| `platform-interop-tests` | fixtures ←, CI → | Shared fixtures; pair 4 runs this SDK against both servers |
| `iam-authz-enrichment`, `iam-org-membership` | contracts ← | Deny codes, injected headers; PUB-1 / P-35 shapes |

### 3. Infrastructure dependencies

| System | Role | On failure |
|---|---|---|
| **CloudFront + S3** | Serves the app, `runtime.json`, the manifest, remotes, `/version.json` | `runtime.json` failure is fatal at bootstrap (static page); manifest failure → every remote shows its fallback |
| **Keycloak** (`auth.bcbpsolutions.com`) | Sign-in, refresh, logout | Refresh refused unprocessed (429, or 503 with `Retry-After`) → the tokens are kept and the refresh retried with backoff while the access token is valid; outcome unknown (network error, 500, 502, 504, bare 503) → the lineage is dropped and restored silently once reachable; no sign-out |
| **API gateway** | Validates tokens, injects identity, denies with problem bodies | Calls fail with typed errors; deny codes drive the UI (step-up, read-only, workspace set-up) |
| **OTel Collector** (`/otel`) | Receives all three signals | Bounded queues drop the oldest items; nothing else is affected |
| **IAM PUB-1 / P-35** | Workspace resolve; session context | Cached workspaces still work; without the context: deny-all permissions, platform flags only, while the example shell retries a transient failure 3 times (1 s, 2 s, 4 s) |

---

## Out of scope

| Concern | Where it lives |
|---|---|
| Token validation, identity headers, authorization decisions | API gateway (Envoy) + IAM AuthZ Enrichment |
| Realms, clients, token lifetimes, MFA policy | IAM realm provisioner / Keycloak |
| Business validation and domain logic | Each remote and its services |
| UI components and design system | `@bcbp-solutions-fzc-llc/ui` |
| Collector, Tempo, Loki, Mimir, Grafana | Platform observability infrastructure |
| Ratifying new registry entries | Observability governance (registry PRs in platform-gincommon) |
| CloudFront, S3, WAF, deploys | Infrastructure (`examples/cloudfront` documents the requirements) |

Keeping scope to **identity, data access, errors, observability and the micro-frontend runtime** keeps the SDK safe to upgrade across every app without business-logic risk.

---

## Contributing

| Document | Description |
|---|---|
| [ARCHITECTURE.md](ARCHITECTURE.md) | Layers, runtime registry, flow diagrams, invariants, threat model |
| [`docs/design/frontend-sdk-design.md`](docs/design/frontend-sdk-design.md) | The design and its decisions: public API per subpath, contracts, backend changes it relies on |
| [`docs/lld/platform-reactcommon-lld.md`](docs/lld/platform-reactcommon-lld.md) | Low-level design: implementation, limits, algorithms, state, failure handling, open items |
| [`docs/areas/`](docs/areas/README.md) | The seven functional areas, one page each |
| [`docs/architecture/`](docs/architecture/README.md) | Mermaid sources of the diagrams |
| [`docs/observability/README.md`](docs/observability/README.md) | The observability standard in the SDK |
| [`docs/observability/metric-registry.md`](docs/observability/metric-registry.md) | Generated registry inventory (`pnpm docs:sync`) |
| [`docs/observability/migration.md`](docs/observability/migration.md) | Moving an existing app onto the SDK |
| [`docs/observability/runbooks.md`](docs/observability/runbooks.md) | Frontend runbooks and alerts |
| [`docs/problem-details/`](docs/problem-details/README.md) | RFC 9457 in the browser; generated type registry |
| [`packages/frontend-sdk/contracts/README.md`](packages/frontend-sdk/contracts/README.md) | Each generated contract and its source |
| [VERSIONING.md](VERSIONING.md) | SemVer rules, public API, Module Federation and versions, release process, compatibility matrix |
| [SECURITY.md](SECURITY.md) | Vulnerability reporting, supported versions, trust model and known limitations, scope |
| [CONTRIBUTING.md](CONTRIBUTING.md) | Setup, layout, adding a subpath, metric, lint rule or contract, testing, PR checklist, releases |
| [CHANGELOG.md](CHANGELOG.md) | Release history (Keep a Changelog) |

**A change to a published package:**
- follows the design doc (update it in the same PR if behaviour changes);
- keeps `pnpm verify` green;
- updates the API reports (`pnpm api`) when the public API changes;
- adds a changeset (`pnpm changeset`) and a `CHANGELOG.md` entry under `[Unreleased]`.

**Contracts:**
- never edit them by hand;
- move a pin with `pnpm contracts:sync --update-pins`, review the diff, then run `pnpm docs:sync`.

---

## License / ownership

BCBP Solutions FZC LLC — internal platform shared library. Not for external distribution.
