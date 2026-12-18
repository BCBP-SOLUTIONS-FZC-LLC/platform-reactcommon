# Changelog

All notable changes to this project are documented in this file. The three packages (`@bcbp-solutions-fzc-llc/frontend-sdk`, `@bcbp-solutions-fzc-llc/webpack-preset`, `@bcbp-solutions-fzc-llc/eslint-plugin`) share one version and this one history.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html); see [VERSIONING.md](VERSIONING.md) (pre-release `1.0.0-alpha.N` until the first environment).

How this file is organised:
- **One section per release**, newest first. A released section is frozen: it is the release's GitHub Release notes (`extract-release-notes.sh`), and breaking entries say how to upgrade.
- **`[Unreleased]`** collects what the next release will contain, grouped by date and topic (`### Added (YYYY-MM-DD — topic)`), as the platform services' changelogs do. Each entry names the subpath or package, the files, the tests, and what it replaced (*Previously:*). It ends with the gaps still open, so the release notes say what is not done yet.
- The release PR renames `[Unreleased]` to the version (`.claude/skills/release/release-changelog.mjs`); every change to a published package also carries a `.changeset/*.md` (the *Changelog check* workflow requires both).

## [Unreleased]

### Changed (2026-12-18 — first-byte guidance from R&G's figures)

- **Docs only, no default change.** `docs/design/frontend-sdk-design.md` (`/http`) records R&G's first-byte figures (about 5 s p95 locally; deadlines 12 s on R-2, 40 s on R-3 and A-6) and says to set `firstByteTimeoutMs` per call above the route's deadline (mfe-drafting passes 45 s on R-3 and A-6). `docs/handoff/platform-stream-deployment-handoff.md` Part A: the gateway and CloudFront must not cut the two draft routes before 50 s to the first byte.

### Changed (2026-12-18 — interop pin: stream timeout and refusal checks)

- **Tests only; no package change.** The `platform-interop-tests` pin moves to `f332c5a` (#27, from Frontend's stream follow-ups): pair 4 now runs python-probe with a 2 s request timeout and shows that fastapicommon's `TimeoutMiddleware` does not cut a stream that has started (3.5 s against 2 s: every frame and the verdict arrive), that a handler silent past the timeout before its first byte is a 503 `REQUEST_TIMEOUT` problem, and that a 400 with field errors and a 422 with extensions before the first byte are `ProblemError`s. `ci.yml` and `release.yml` use the new sha.

## [1.0.0-alpha.12] - 2026-12-18

Not breaking: additive (`ApiClient.stream`, `parseProblemBody`, `mockSse`, `startWebVitals`; `DOMAINS` gains `llm` and `commercial`). **Deploy order:** the shell upgrades first (a remote built against this version requires it), then mfe-drafting. A deployed Collector's metric allowlist needs the two stream names before the first stream runs (`docs/handoff/platform-stream-deployment-handoff.md`).

### Added (2026-12-18 — deployment handoff for streamed responses)

- **`docs/handoff/platform-stream-deployment-handoff.md`**: for Platform and Platform observability, kept with the repository for each deployment: the per-hop requirements and the `curl -N` check for POST `text/event-stream` on `/api/*` (with a pass record per environment), the Collector allowlist change for the two stream metrics, and the order (Collector, path check, release). Linked from `examples/cloudfront/README.md`. Docs only; no package change.

### Added (2026-12-18 — Tier 1 metrics proven end to end)

- **`test/browser/platform-metrics.spec.ts`** (Chromium, Firefox, WebKit): the SDK in a real browser records HTTP client calls, the three stream outcomes, web errors and the Core Web Vitals through the bound instrument port and sends them over OTLP/JSON when the page is hidden; the test checks names, labels (the registry's, plus the injected identity), units, bucket presets and delta temporality, and that nothing is sent without telemetry consent. The harness gains `startVitals()` and `webError()`.
- **`test/collector`**: the nine `platform_web_*` names cross the real gateway allowlist and aggregator, and the aggregator now also exposes a Prometheus endpoint (`aggregator.override.yaml`) that the test scrapes: `_bucket`/`_sum`/`_count`, `_total` kept, no doubled unit suffix, `page_route` and `mfe` kept, no per-browser series. This closes the OTLP → Prometheus name translation check. Finding: the translator adds `otel_scope_name`, `otel_scope_schema_url` and `otel_scope_version` to every sample (LLD §15).
- Tests only; no package change.

### Added (2026-12-18 — Tier 1 metrics binding, design step 15)

- **`/metrics`: the instrument port is bound.** The nine `platform_web_*` metrics were ratified in platform-gincommon v2.12.0 (PRs #89, #90; platform-fastapicommon re-vendored them in #110). `initializeMetrics` installs `platformInstruments()` (`src/metrics/metrics.ts`) on the runtime: `httpClient` → `platform_web_http_client_duration_seconds` (+ `…_failures_total` when the call had no HTTP status), `httpStream` → `platform_web_http_stream_duration_seconds` (`complete` = `success`; `idle_timeout`/`network`/`limit` = `error`; `aborted` has no duration) and `platform_web_http_stream_failures_total`, `remoteLoad` → `platform_web_remote_load_seconds` / `…_failures_total`, `webError` → `platform_web_errors_total`. Points go through the same label, vocabulary and cardinality checks as Tier 2/3; `shutdownMetrics` puts the no-op port back. *Previously:* a no-op.
- **`startWebVitals()`** reports LCP, INP, TTFB and FCP in `platform_web_vitals_seconds` and every vital (CLS included) in `platform_web_vital_ratings_total`, by the `web-vitals` rating, on the page's registered route. New dependency `web-vitals` (6.2.3), loaded with a dynamic import. *Previously:* a no-op.
- **Tests:** `test/unit/metrics/platform-instruments.test.ts` (each hook through an in-memory exporter; the stream outcome mapping; vocabulary drops; vitals with a fake library).

### Changed (2026-12-18 — the Tier 1 proposal is retired)

- `monitoring/registry/platform-web.proposal.json`, its generated `docs/observability/tier1-proposal.md`, `scripts/lib/proposal.ts` and `pnpm metrics:proposal` are removed; `pnpm metrics:tier1` judges the approved entries of the pinned registry instead (`registry`, `check -strict` on a sample scrape with no proposed-owner allowance, `refs` on `monitoring/`).
- `/core`: `DOMAINS` and `Domain` gain `llm` and `commercial` (the registry's domains since gincommon v2.4.0 and v2.7.0); `api/core.api.md` updated.
- Contracts re-synced against platform-gincommon v2.12.0 (`contracts/` and `src/internal/generated/`; the other pins unchanged except platform-fastapicommon, now at its v2.12.0 vendoring).
- Rules: `platform_web.proposed.*` groups are now `platform_web.recording` / `platform_web.alerts`, `metric_status: proposed` is dropped; `test/unit/monitoring` fails if either comes back. The runbooks and the dashboard no longer say "proposed".
- Reference Collector: the gateway allowlists the nine ratified names (including the two stream ones) and the ten registry domains (`llm`, `commercial` added); `examples/collector/test` reads them from the registry. A deployed Collector's allowlist needs the same entries.

### Added (2026-12-18 — Tier 1 proposal for streamed responses)

- **Documentation and monitoring only; no package change.** `monitoring/registry/platform-web.proposal.json` proposes two more entries for the Platform Observability Registry, `platform_web_http_stream_duration_seconds` (`route`, `outcome` success or error, `mfe`) and `platform_web_http_stream_failures_total` (`route`, `reason` aborted, idle_timeout, network or limit, `mfe`), with the bucket preset `web_stream` (1 to 300 s), for the SDK's `httpStream` hook; the entry for `platform_web_http_client_duration_seconds` now says a streamed response ends it at the headers. The proposal is nine metrics. The reference Collector's browser allowlist (`examples/collector/gateway.yaml`) names the two new metrics, or it would drop them. Added a dashboard row and three recording rules (`*.proposed` groups), and [`docs/handoff/gincommon-stream-metrics-handoff.md`](docs/handoff/gincommon-stream-metrics-handoff.md) for platform-gincommon and governance. `pnpm metrics:proposal` passes (124 metrics). Still waiting: ratification, then binding `httpStream` in `/metrics`.

### Added (2026-12-18 — streaming a POST response: `ApiClient.stream`)

From `platform-reactcommon-post-event-stream.md` (Frontend, for `mfe-drafting`; LLM-FE-Q3): R&G's answer and draft routes are POST requests that answer `text/event-stream`, which `request()` (it reads the body with `res.text()` under a 35 s deadline, and retries POST with `unsafe`) and `openEventStream` (GET, ticket, auto-reconnect) cannot read. Additive: web-shell upgrades first (the SDK is a strict singleton), then `mfe-drafting`.

- **`/http`: `ApiClient.stream(method, template, options)`** returns an `ApiStream` (`status`, `headers`, `requestId`, `traceId`, `close()`, and `for await` over `StreamFrame { event, data, id }`) once 2xx headers arrive. Before the first byte it is `post()`'s pipeline (token on the page origin, one 401 refresh, forbidden headers refused, `Idempotency-Key` (generated for POST; pass `idempotencyKey` to repeat a call), trace headers, problems, metrics, span); `firstByteTimeoutMs` (default `api.timeoutMs`) is the only deadline and `retry` applies before the first byte only. After it: no retry, no total deadline, `idleTimeoutMs` (default 45 s, reset by every chunk, comments included), frame size 1 MiB and stream size 16 MiB bounds. A drop throws `NetworkError`, an idle stream `TimeoutError`; `close()` or an abort of `signal` ends the iterator without throwing. New: `src/http/sse.ts` (WHATWG parser), types `ApiStream`, `StreamFrame`, `StreamOptions`. Tests: `test/unit/http/api-stream.test.ts`. `ApiClient` gains a required `stream` member, so a hand-written `ApiClient` fake needs one (a function that rejects is enough).
- A stream nobody iterates or closes ends after the idle timeout (so it cannot hold its connection and span), and a frame over 1 MiB is refused even when it arrives whole in one chunk.
- **Sign-out and workspace switch end an open stream** (`auth/oidc.ts` `forgetUser`, `PlatformRuntime.openStreams`): its iterator throws `AbortedError`, unlike `close()` or the caller's own abort, so a draft cut off by a sign-out is never read as finished. Tests: `test/unit/auth/oidc.test.ts`, `api-stream.test.ts`.
- **`/http`: `jsonFrames<T>(stream)`** reads frames with `data` parsed as JSON (a `TypeError` that never quotes the frame when one is not JSON).
- **`examples/cloudfront/README.md`: "Streaming responses on `/api/*`"**, the requirements for CloudFront, WAF and the gateway, to verify per environment (nothing here exercises the real path).
- **`/problem`: `parseProblemBody(json, { status?, requestId? })`**, the same rules and size bound as `parseProblemResponse`, for a stream's `error` frame.
- **`/testing`: `mockSse(frames, { status?, headers?, dropAfter? })`**, a `text/event-stream` Response for a `mockApi` route (frames with `event`, `data`, `comment`, `delayMs`).
- **Internal:** `PlatformInstruments.httpStream` (optional; outcome `complete`, `aborted`, `idle_timeout`, `network`, `limit`). Decision: no provisional metric names before the Tier 1 contract was ratified; the ratified names are bound in the same release (see *Tier 1 metrics binding* above).
- **Browser test:** `test/browser/http.spec.ts` `stream()` runs in Chromium, Firefox and WebKit against a new POST `/api/sse` route of the test server: frames delivered before the response ends, a comment skipped, multi-byte text split across chunks, a drop (`NetworkError`), silence (`TimeoutError`), `close()` and an abort (no throw).
- **Interop pair:** `platform-interop-tests#26` (merged 2026-12-17) adds `POST /stream` to python-probe (Retrieval & Generation's wire format as a fastapicommon `StreamingResponse`) and 13 `stream` checks to ts-probe (pair 4); `ci.yml` and `release.yml` pin its merge commit `329cada`.

### Changed (2026-12-05 — a flaky e2e test: diagnostics and a retry)

- **Tests only; no package change.** `test/e2e/shell.test.tsx` "the session context retries are bounded" failed twice on the React 19.0.0 floor job (the page was empty at the wait on the input) and could not be reproduced locally, at React 19.0.0 or the latest 19.x, in 12 runs of the test and 8 of the file under CPU load. `until()` now logs how many turns it ran, the real time at turn 200, the time spent and the pending fake timers when it gives up (also on an attempt that is retried), and that one test retries twice. Remove the retry once a failure's log names the cause.

## [1.0.0-alpha.11] - 2026-12-04

Not breaking for tenant deployments: a `runtime.json` without `auth.operatorRealm` behaves as before. From the operator handoff (`reactcommon-operator-handoff.md`): web-shell's `mfe-operator` remote needs a platform operator to sign in to the platform realm.

### Added (2026-12-04 — operator workspace)

- **`/config`: `auth.operatorRealm`, `auth.operatorClientId`, `auth.operatorMfaFreshnessSeconds`**, all optional (`packages/frontend-sdk/src/config/schema.ts`). `operatorRealm` is slug-shaped and must not equal `trialRealm` or start with `paidRealmPrefix`, so an operator realm can never be mistaken for a tenant one; `operatorClientId` defaults to `clientId`; `operatorMfaFreshnessSeconds` (1 to 86400) is the step-up window, because IAM's session context, which carries a tenant's, is a tenant call.
- **`/auth`: `Workspace.operator` and `operatorWorkspace(cfg)`** (`auth/types.ts`, `auth/workspace.ts`, `auth/oidc.ts`). With `auth.operatorRealm` set the deployment is the operator one: `chooseWorkspace` and the page-load restore use the operator realm only (no PUB-1, no realm probe, no slug, never the tenant cache, no `/t/<slug>/` URL); `login`, `switchWorkspace` (refused before the session is dropped) and the sign-in callback refuse any other workspace; `rememberWorkspace` does nothing for an operator workspace. Without it an operator workspace is refused everywhere, so a tenant session can never reach the operator realm nor the reverse. The operator realm uses `operatorClientId` for the authorize request, the token and refresh calls, the `aud`/`azp` check and the sign-out POST; `iss` must be the operator realm's issuer. An operator ID token has no `tenant_id` and logs no error for it; its storage namespace is the realm name. Step-up, idle timeout, expiry and cross-tab sign-out are unchanged. *Previously:* every `Workspace` was a tenant's. Tests: `test/unit/auth/operator.test.ts`.
- **`/react`: `useIsOperator()`**, true while the signed-in workspace is the configured operator one. The realm is the signal (handoff option A): a UI hint only, nothing grants a permission from it; gate operator screens with `setAuthzSubject` and `useHasPermission` / `<Can>`. An authenticated operator has no session context, so `useSessionContext()` is `undefined` by design. `useStepUp` takes `operatorMfaFreshnessSeconds` for an operator. Tests: `test/unit/react/react.test.tsx` ("operator workspace").

**Deploy order:** an older SDK refuses the new config keys, so the shell upgrades first, then remotes. **Open (with IAM and web-shell):** the operator's `mfaFreshnessSeconds` source (the config key is the interim), and whether the separate operator origin needs a CSP-builder change (none made here).

### Changed (2026-12-04 — `SessionUser.sub` documented as the IAM user ID)

- **Documentation only.** `SessionUser.sub` (`packages/frontend-sdk/src/auth/types.ts`) now says it is the IAM user ID: the gateway sets `x-user-id` to the JWT `sub` unmodified (IAM authz-enrichment LLD). Answers the Workflow task-list handoff (item 2): remotes filter `assignee_user_id` with `useCurrentUser().sub`; no new field is needed. IAM has not yet confirmed it in writing for paid and trial workspaces; until it does, treat this as the documented contract, not a tested one. Test: `useCurrentUser().sub` passes through unchanged (`test/unit/react/react.test.tsx`).

### Security (2026-12-04 — dependency)

- **`dompurify` raised to ^3.5.1** (was ^3.4.17), for GHSA-hrxw-jjj6-2g2j (high) and GHSA-qm7q-q8h9-jg8q (moderate): a `SAFE_FOR_TEMPLATES` bypass. `pnpm audit --prod` is clean again; the *Vulnerability check* step had failed on it. Not breaking.

Not breaking. Two SDK-side fixes from checking the SDK against the Workflow services.

### Added (2026-12-01 — Workflow alignment)

- **`/http`: `openEventStream`**, a ticketed SSE stream (`packages/frontend-sdk/src/http/stream.ts`). Workflow's Stream Gateway serves `GET /api/v1/stream` outside the gateway's JWT chain, so a browser `EventSource` (which cannot send `Authorization`) opens it with a short-lived ticket in the query, minted by an ordinary authenticated call you pass as `mintTicket`. The helper delivers the named events you list, calls `onResync` for the server's `resync-required` frame, and on an error closes, waits (1 s to 30 s, jittered, a 429's `Retry-After` honoured), takes a fresh ticket (the previous one while it is valid) and reconnects with `last_event_id`; a 401 or 403 from the mint ends the stream. The ticket is never logged (URL queries are stripped from logs). The URL must be a same-origin path without dot segments (`isSameOriginPath` now refuses `.` and `..` segments and control characters everywhere it is used, as the config schema already did). A stream whose connection keeps failing is retried without limit (backoff capped at 30 s, `onError` each time): call `close()` to stop. *Previously:* each remote would have written its own. Tests: `test/unit/http/stream.test.ts`.
- **`/http`: `Idempotency-Key` on PUT, PATCH and DELETE** when `idempotencyKey` is passed (Workflow Definition takes it on `PUT` and `DELETE …/draft`, and on `DELETE /modules/{id}` and `/starters/{id}`). *Previously:* it was sent on POST only, and a key passed to another method was dropped. It is never generated for them. Tests: `test/unit/http/http.test.ts` ("sends Idempotency-Key on PUT, PATCH and DELETE only when given …").

Not fixed here, because the code is in the Workflow repos: their problem `type` URIs (`api.workflow.platform/errors/…`, `errors.bcbp.io/execution/…`) do not match the SDK's `platform/<name>` type ids, and Execution and Stream Gateway are on platform-gincommon v1.6.0 while the SDK is pinned to v2.3.0.

Not breaking. Five asks from `mfe-signup`, the anonymous sign-up host page (its handoff, items 1 to 5): `runtime.json` no longer has to carry sign-in, remote and update-polling keys a page does not use; an anonymous `ApiClient`; `Retry-After` on `ProblemError`; the no-scope `getServiceMeter` documented; and `role: 'shell'` without remotes confirmed as a supported standalone preset setup.

### Added (2026-12-01 — anonymous host page, from mfe-signup)

- **`/http`: `createApiClient({ auth: false })`**, an anonymous client: no call sends the access token, even with a per-call `auth: true`, so a host page cannot attach a token by omission (`packages/frontend-sdk/src/http/client.ts`). Tests: `test/unit/http/http.test.ts` ("an anonymous client …").
- **`/problem`: `ProblemError.retryAfterSeconds`**, from the `Retry-After` response header (seconds or HTTP-date, 0 to 86400 s), set on problem and synthetic errors; undefined when absent or unparsable. *Previously:* the header was readable only inside the client's own GET retries (`packages/frontend-sdk/src/problem/parse.ts`). Tests: `test/unit/problem/parse.test.ts` ("Retry-After on a problem").
- **`/metrics`: `getServiceMeter` doc comment** says `{ mfe }` must name a manifest remote and that a host page with no manifest calls it with no scope after `initializeCore` (metrics named `<domain>_<serviceName>_*`). No behaviour change.

### Changed (2026-12-01 — optional runtime config blocks, from mfe-signup)

- **`/config`: `auth`, `remotes` and `appUpdate` are optional**, and the five keys that had no default now have the values the SDK already fell back to elsewhere: `auth.idleTimeoutMs` 30 min, `auth.redirectPath` `/auth/callback`, `remotes.loadTimeoutMs` 10 s, `remotes.retries` 2, `appUpdate.pollIntervalMs` 5 min (`packages/frontend-sdk/src/config/schema.ts`). *Previously:* each was required, so an anonymous host page carried inert sign-in, remote and polling values. `RuntimeConfig` is unchanged (always fully populated), and `auth.signInUrl` and `auth.workspacePathPrefix` are read through `getConfig()` as before. Nothing starts on its own: omitting `remotes` or `appUpdate` loads no remote and starts no polling, because the page does not call `loadManifest` or `startVersionPolling`. Existing files stay valid. **Deploy order:** an older SDK still requires the keys, so pages run the new SDK before a file drops them. Tests: `test/unit/config/config.test.ts` ("defaults … when left out", "accepts a config without the auth, remotes and appUpdate blocks …").

### Added (2026-12-01 — standalone page preset, from mfe-signup)

- **`webpack-preset`: `role: 'shell'` without remotes is a supported setup for a standalone host page** (mfe-signup handoff item 3, LLD §16 #10). The build emits no federation container (no `remoteEntry.js`, no `__platform_mfe_*` global) and keeps `/assets/` output, sha384 on lazy chunks, the Trusted Types policy and hidden source maps. No code change and no `role: 'app'`. Tests: `test/unit/webpack-preset/standalone-page.test.ts` (webpack, Rspack, Rsbuild). Docs: README §2.

## [1.0.0-alpha.10] - 2026-11-25

Not breaking. A remote can ask the shell to reload the session context (`useRefreshSessionContext`, the shell's optional `refreshContext`); `<Writable>` gates mutation controls in a read-only workspace; the `navigate()` contract is written down, and the reference shell gets a navigator (below).

### Added (2026-11-25 — web-shell's shared-components and navigation ask, for mfe-admin)

- **`/react`: `<Writable fallback?>`**, a read-only gate shaped like `<Can>`: `children` while the workspace is writable, `fallback` (e.g. the same control, disabled) when `useReadOnly()` is true (the session context's `readOnly`, or a `DENY_TENANT_READ_ONLY` seen on the page without a new context); nothing without a fallback. No styling and no text: the shell tells the user why. It checks no permission and shows its children before the session context loads, so a mutation control goes inside `<Can>` (deny-all until then) (`packages/frontend-sdk/src/react/provider.tsx`; design doc §C1 `/react`, LLD §5.4.6). The tenders remote shows Save disabled in a read-only workspace (`examples/remote-tenders/src/EditTender.tsx`, design doc §C4). Tests: `test/unit/react/react.test.tsx` ("Writable: …"), `test/e2e/shell.test.tsx` ("a read-only workspace keeps the form but stops offering Save …").
- **Docs: the `navigate()` contract** (`/nav`). The path decides (under the shell router's basename a router navigation, any other same-origin path a full page load); `appId` names the app the path belongs to and is informational, so a shell's navigator may ignore it (*Previously:* the JSDoc's "in `appId`" read as a target the shell routes by); cross-remote paths carry the workspace prefix and the slug from `useSessionContext()` (`useWorkspace()` may have none after a trial sign-in from an invitation), offered once the context has loaded; within a remote, its own router; no root-relative `<a href="/t/…">` into another remote; a path inside the mounted remote must reach that remote's router (the shell's navigator remounts it or the router follows the URL). In the `navigate` and `registerNavigator` JSDoc (`packages/frontend-sdk/src/nav/index.ts`), README (*Navigating to another remote*), design doc §C1 `/nav`, LLD §5.4.6, `docs/areas/mfe-platform.md`, `.claude/request-flows.md`; `navigate`'s `TypeError` example is now a full workspace path. No API change, but a shell whose navigator routed by `appId` (the old JSDoc's example: a route prefix per app) must route by the path, since remotes send full workspace paths; web-shell already does.
- **Reference shell: a navigator** (`examples/shell/src/navigator.ts`, registered in `bootstrap.tsx`). A path in the current workspace is a history navigation that the App follows on `popstate` (`App.tsx`), with no page load, and the mounted remote gets its new route params; any other same-origin path is a full page load (*Previously:* no navigator, so every `navigate()` was a full page load). Tests: `test/e2e/shell.test.tsx` ("navigate() routes by the path …"); `test/fixtures/keycloak.ts`'s page gains `history.pushState` and `dispatchEvent`.

### Added (2026-11-25 — web-shell's session-context refresh ask, for mfe-admin)

- **`/react`: `useRefreshSessionContext()` and `ShellContextValue.refreshContext?`.** A remote asks the shell to reload the session context (IAM P-35: roles, departments, plan, flags) without a full page reload, e.g. after the user changed their own roles (P-28) or after a `403 DENY_ROLE_INSUFFICIENT`. The shell's optional `refreshContext(): Promise<boolean>` loads and applies it; hooks reading the context re-render through the provider. The hook's function is stable across renders and shell values, never rejects (a rejecting or throwing `refreshContext` resolves `false` with one `warn`, `session context refresh failed`), and resolves `false` at once under a shell without `refreshContext` (an older shell, a standalone remote), so it needs no paired deploy. Calls are shared page-wide in the `PlatformRuntime`: calls in the same tick share one `refreshContext` call, and a call made while one is in flight gets one more that starts after it, because the running one may have read P-35 before the change the caller wants to see. `false` covers both "nothing applied" and "the shell took over the page": refusals (`MEMBER_SUSPENDED`, `TENANT_TRIAL_EXPIRED`, another workspace) are the shell's to show, and a remote refreshes once instead of retrying the denied request (`packages/frontend-sdk/src/react/hooks.ts`, `context.ts`; design doc §C1 `/react`, LLD §5.4.5). The reference shell implements `refreshContext` (same workspace → applied; another tenant's context → the wrong-workspace dialog, a new slug for the same tenant is applied; any failure → the old context; overlapping loads (a refresh, the background P-35 retry) apply only the latest-started one) and the tenders remote refreshes once on `DENY_ROLE_INSUFFICIENT` (`examples/shell/src/bootstrap.tsx`, `examples/remote-tenders/src/EditTender.tsx`; the remote's half also in design doc §C4). Tests: `test/unit/react/react.test.tsx` ("useRefreshSessionContext …"), `test/e2e/shell.test.tsx` ("a 403 DENY_ROLE_INSUFFICIENT makes the remote refresh …", "a refresh that fails keeps the old context …").
- **`/testing`: `createTestPlatform({ refreshContext })`** passes the callback to its shell value and counts each call in `contextRefreshes` (reset by `reset()`); without it the hook resolves `false`, as under an older shell (`packages/frontend-sdk/src/testing/platform.tsx`).

## [1.0.0-alpha.9] - 2026-11-25

Not breaking. A saved paid workspace whose realm was deleted (a reverted conversion, an offboarding) is re-checked with PUB-1 instead of sending every reload to Keycloak's 404 page; `signInAgain` takes a `prompt` callback; `/testing`'s `mockApi` answers realm discovery documents (below).

### Fixed (2026-11-25 — web-shell's alpha.8 follow-ups)

- **`/auth`: a saved paid workspace whose realm is gone is re-checked with PUB-1** (web-shell follow-up 1). Realm Provisioner RP-4 reverts a trial → paid conversion within 7 days and deletes `tenant-<slug>` (PUB-1 then answers the trial realm again), and offboarding deletes it too, so a realm deleted under a saved entry is expected. A redirect to it ends on Keycloak's 404 page, which the SPA never sees: on every page load (the `prompt=none` silent restore) and on every sign-in, until the user cleared site data. Before a redirect to a saved paid realm, in `init()`'s restore and in `chooseWorkspace` (so also `signInAgain`; a `forceResolve` re-check for the URL's slug asks PUB-1 directly, as before), the SDK now loads the realm's OIDC discovery document (internal `confirmPaid`, `realmAvailable`: one request to Keycloak, credentials omitted, 3 s `REALM_PROBE_TIMEOUT_MS`, 1.5 s `RESTORE_PROBE_TIMEOUT_MS` on the page-load restore that every reload waits for; no PUB-1 call, so the per-IP limit is not touched). Then only evidence that the realm is gone re-checks it with PUB-1: a readable 404, a 2xx that is not this realm's discovery document (an edge's HTML fallback), or a failed fetch while the trial realm's discovery document is served. Keycloak answers a missing realm 404 *without* CORS headers, which the browser reports exactly as an unreachable Keycloak, so the trial realm (always there, public) tells the two apart. A probe slower than 3 s (`REALM_PROBE_TIMEOUT_MS`, also with the body still arriving), a readable 5xx/429, or a Keycloak that fails both probes keeps the entry with no PUB-1 call, so a slow or unreachable Keycloak does not cost a PUB-1 call on every page load. The re-check works as for a trial entry (5 s, `RECHECK_TIMEOUT_MS`): the trial workspace (with `tenantIdHint`) replaces it after a revert, and a `login_required` answer from the trial realm does not ask PUB-1 again; "not found" drops it (`init()` then settles `anonymous { login-required }` with no workspace and no redirect, so under `/t/<slug>` the shell asks without a second PUB-1 call); PUB-1 down or slow keeps it. A sign-out or workspace switch in another tab during that check stops the restore, as on the callback path (*Previously:* a saved paid entry was used as it was) (`packages/frontend-sdk/src/auth/workspace.ts`, `oidc.ts`). `chooseWorkspace` with a cached paid entry therefore makes a request (two when the first fails), may return the trial workspace or `undefined`, and rejects with the caller's `signal` reason when it aborts, as it already did for a trial entry. It costs one request to Keycloak before each redirect to a saved paid realm; CSP `connect-src` already allows `idpOrigin`. Tests: `test/unit/auth/workspace.test.ts` ("a saved paid workspace whose realm is gone"), `test/unit/auth/oidc.test.ts` ("restore: a saved paid realm …", "restore: another tab signs out …", "… switches workspace …", "restore: after a revert, login_required … does not ask PUB-1 a second time"); `test/fixtures/keycloak.ts` serves discovery documents and `deletedRealms`. **Still open:** with PUB-1 down (or rate-limited) when a saved paid realm is gone, the saved entry is still used and the redirect still ends on Keycloak's 404 page; it clears on the first load after PUB-1 answers.
- **Docs: `anonymous { login-required }` without a workspace** (web-shell follow-up 2). The `SessionState` documentation, the design doc (§C2 sample and the `'login-required'` rule), README, LLD §8.2 rule 6 and the diagrams now say what the reference shell does: under `/t/<slug>`, the identifier-first screen, never another cached workspace; with no slug in the URL, `chooseWorkspace` (the next cached workspace, the one a reload would restore anyway), else the identifier-first screen (*Previously:* they said "identifier-first screen" for both, and the `1.0.0-alpha.7` Breaking entry's "a shell that falls through to `chooseWorkspace` would sign in to another cached workspace" applies only under `/t/<slug>`).

### Added (2026-11-25 — web-shell's alpha.8 follow-ups)

- **`/testing`: `mockApi` answers a realm's discovery document on `auth.idpOrigin`** (`/realms/<realm>/.well-known/openid-configuration`) with that realm's document, so `/auth`'s probe of a saved paid workspace sees the realm as existing (*Previously:* every unmatched request answered 404 `ROUTE_NOT_FOUND`, which the probe would read as "gone" and then call the test's `WorkspaceResolver`) (`packages/frontend-sdk/src/testing/mock-api.ts`). Tests: `test/unit/testing/testing.test.tsx` ("answers a realm's discovery document …").

- **`/auth`: `signInAgain({ prompt })`**, a function of the chosen workspace (web-shell follow-up 3): `'login'` forces the credentials page. `signInAgain` chooses the workspace itself, so the shell cannot know it in advance; e.g. a trial workspace with neither a slug nor a `tenantIdHint` cannot be checked after sign-in, and the shared trial realm's SSO session may be another tenant's. `state.idle` still forces `'login'` whatever it answers (*Previously:* only `state.idle` set `prompt`) (`packages/frontend-sdk/src/auth/index.ts`). The reference shell passes `prompt: (w) => w.trial && w.slug === undefined && !w.tenantIdHint ? 'login' : undefined` (`examples/shell/src/bootstrap.tsx`, and the design doc's §C2 sample). Tests: `test/unit/auth/oidc.test.ts` ("prompt callback: …").

## [1.0.0-alpha.8] - 2026-11-25

Not breaking. A shell's `WorkspaceResolver` must now throw on anything that is not a PUB-1 resolve response, a WAF challenge page included, so the saved workspace is kept (below; the reference shell does). Two contract pins move with no generated changes.

### Fixed (2026-11-25 — PUB-1 challenge pages)

- **Reference shell: a PUB-1 answer that is not a resolve response fails the call** (`examples/shell/src/iam.ts`). A WAF challenge page sent with a 2xx (AWS WAF's Challenge answers 202 with HTML), an empty body, or JSON without a boolean `found` now throws, so the SDK keeps the saved workspace; only `{ found: false }` is "not found" (*Previously:* such an answer was read as "not found", which dropped the saved entry and showed the identifier screen). `/auth`'s `WorkspaceResolver` documentation states the rule for every shell's resolver. Tests: `examples/shell/test/iam.test.ts` ("answers that are not PUB-1 answers fail"). IAM confirmed (2026-11-25) that PUB-1 has no CAPTCHA, only 20 requests per IP per hour (429); the planned WAF CAPTCHA (PUBRES-3) is to apply to no-match answers only, pending infra and O&M LLD OQ-10.

### Fixed (2026-11-25 — nightly stack: interop pin)

- **platform-interop-tests is pinned at `194da88`** (#11) in `packages/frontend-sdk/contracts/sources.json` (*Previously:* `93e3481`, #9). The nightly stack builds go-probe from the pin, and the stack test's identity-header check (`test/stack/e2e.spec.ts`, which forges `x-auth-time` since `1.0.0-alpha.7`) needs #10, whose `/echo` reports `x-auth-time`; at `93e3481` it failed in every browser. #11 also brings the Cross-language job's Postgres wait over TCP. No generated contract changes. `VERSIONING.md`'s pin table and `.claude/skills/ci-triage/known-causes.md` updated.

### Changed (2026-11-25 — AuthZ Enrichment pin on its release tag)

- **iam-authz-enrichment is pinned at `v0.2.0`** (`5404641`, #46) in `packages/frontend-sdk/contracts/sources.json` (*Previously:* the untagged commit `ceff0df`, #44, because no release tag had `api/deny-codes.json`). `api/deny-codes.json` and `internal/domain/decision.go` are the same at both commits, so `pnpm contracts:sync` changes no generated file: `GATEWAY_DENY_CODES` and `FORBIDDEN_REQUEST_HEADERS` stay as in `1.0.0-alpha.7`. `VERSIONING.md`'s pin table names the tag.

## [1.0.0-alpha.7] - 2026-11-24

Breaking for code that sends `x-auth-time`, switches exhaustively over `GatewayDenyCode`, or signs in to `chooseWorkspace` when `login-required` has no workspace (below). The shell upgrades first: a remote built against this version requires it (`^<this version>`).

### Added (2026-11-24 — the IAM screens: web-shell's asks of 2026-11-24)

- **`/auth`: `switchWorkspace(w, { prompt: 'login' })`** forces the credentials page (web-shell ask 3). From a refusal screen ("Your trial has ended", "Your access is paused", the wrong-workspace dialog), a switch within the same realm (the same workspace, or another trial) otherwise rides Keycloak's live SSO session back to the same user, and on a shared device the next person can't sign in from there. Credentials are also asked for without the option when `w` is in the current realm (the signed-in one, or the one an anonymous or expired state names) (so the reference shell's dialog and `useSwitchWorkspace` are covered too) and after a sign-out on this device, as `login()` already did; a switch to another realm sends no `prompt` (*Previously:* a same-realm switch, or one after a sign-out, could ride the live SSO session) (`packages/frontend-sdk/src/auth/oidc.ts`, `types.ts`). Tests: `test/unit/auth/oidc.test.ts` ("passes prompt: 'login' through", "a switch within the current realm asks for credentials", "after a sign-out, a switch asks for credentials").
- **`/problem`: `DENY_MEMBER_SUSPENDED`** (403, a suspended member) in `GATEWAY_DENY_CODES` and `gatewayDenyCode()`, from iam-authz-enrichment #44 (web-shell ask 2). While that gateway rolls out, a suspended member can get either it or `DENY_UNRESOLVABLE_SUBJECT`.

### Changed (2026-11-24 — the IAM screens)

- **`/auth`: a cached trial workspace is re-checked with PUB-1 before an interactive sign-in** (web-shell ask 1, High). Realm Provisioner's trial → paid conversion (iam-realm-provisioner #61) moves the tenant and every user to `tenant-<slug>` and emails them a link to `/t/<slug>/`; the cached `trial` entry sent them to a sign-in page that can only refuse them.
  - `chooseWorkspace` re-resolves a cached trial entry (for the URL's slug, or the most recent one) as `forceResolve` does, and replaces it when PUB-1 answers `tenant-<slug>`. A paid entry still skips PUB-1 (with `forceResolve`, only the URL's own slug re-checks a paid entry; with no slug in the URL the most recent paid entry is used as it is); PUB-1 down still falls back to the cached entry (`packages/frontend-sdk/src/auth/workspace.ts`: `resolveSlug`, shared with the provider).
  - `init()`: when a silent restore of a trial workspace answers `login_required`, the workspace it hands back is re-checked the same way; when PUB-1 no longer knows the slug, `anonymous { login-required }` has no workspace, and the shell shows the identifier-first screen rather than another cached workspace (`oidc.ts`: `confirmTrial`; `examples/shell/src/bootstrap.tsx`). This is the provider's only use of the resolver; bounded at 5 s like every re-check of a cached entry (below). A record slug that is not a slug is not sent to PUB-1.
  - Costs one PUB-1 call before every trial sign-in (PUB-1 is rate-limited per IP; the answer is not reused, so the `tenantIdHint` it carries is always there). A resolved trial workspace carries `tenantIdHint`, so `isWrongWorkspace` now applies to it.
  - A re-check of a cached entry (`chooseWorkspace` and `init()`) waits at most 5 s (`RECHECK_TIMEOUT_MS`), then uses the cached entry; an answer arriving later does not change the cache. A caller's abort settles the call at once, even when the resolver ignores the signal; other errors are not reported as a timeout.
  - Only a workspace with its own slug is re-checked: every trial tenant shares the trial realm, so a workspace signed in through an email identifier (no slug in the provider) cannot be re-checked in `init()`; its usual conversion path, a refresh the server ends, re-resolves through `forceResolve`. A sign-out in another tab during the re-check settles `init()` as signed out, with the workspace; a workspace switch there settles it `anonymous { none }`, so the shell chooses again from the URL and the cache as they are now.
  - PUB-1 "not found" drops the cached entry while it still names the realm that was checked, so a deleted tenant no longer costs a silent restore and PUB-1 calls on every visit, and a newer entry another tab cached is kept.
  - Tests: `test/unit/auth/workspace.test.ts` (converted, the most recent entry, still trial, PUB-1 down), `test/unit/auth/oidc.test.ts` (trial `login-required`: converted, PUB-1 down, not found; a paid one is not re-checked).
  *(Previously: a cached entry, trial or paid, was used without PUB-1 unless the server had ended the session in an open tab.)*
- **`contracts/gateway-deny-codes.json` comes from AuthZ Enrichment's published `api/deny-codes.json`** and carries each code's problem `type`, `title`, `detail`, `retryable` and `action` (`step_up`, `retry_with_backoff`, `none`). `scripts/sync-contracts.ts` checks its codes and statuses against `decision.go`'s `DenyReason` constants and `HTTPStatus()`, and validates every field (`scripts/lib/contracts.ts`, tests in `scripts/lib/contracts.test.ts`). Each code's `type` and `title` must be the platform problem type for its status. `docs/problem-details/registry.md` shows Retryable and Action. iam-authz-enrichment is pinned at `ceff0df` (#44): it has no release tag with the list yet (`v0.1.0` predates it), so the pin stays a sha.
  *(Previously: parsed from `decision.go` and checked against `TestDenyCodes_Pinned`; codes and statuses only.)*
- **`/auth`: `rememberWorkspace` replaces a different slug in the URL**, not only adds a missing one, and dispatches `popstate` when it does, so a router already mounted (a session-context retry) follows (`workspace.ts`). After "not found" the user picks another workspace while the URL still names the old slug; the next load then restored nothing and asked for sign-in on every reload. The reference shell's wrong-workspace dialog now passes `{ prompt: 'login' }` (`examples/shell/src/SessionScreens.tsx`). Tests: `test/unit/auth/workspace.test.ts`.
  *(Previously: a URL that already had a slug was left as it was.)*
- **Breaking:** **`/auth`: `anonymous { login-required }` can come without a `workspace`** (PUB-1 no longer knows the trial slug the silent restore tried; the type already made it optional). **Upgrade:** show the identifier-first screen then (`session.workspace ?? ask()`); a shell that falls through to `chooseWorkspace` would sign in to another cached workspace. No opt-out.
- **`/auth`: a sign-in finishing while another tab switched workspace is dropped** (`anonymous { none }`, and the user read from its ID token is forgotten, now also after another tab's sign-out), as one finishing after another tab's sign-out already was: it would write the old workspace's storage, which the other tab had just cleared (`oidc.ts`). The same holds during `init()`'s PUB-1 re-check. Test: `test/unit/auth/oidc.test.ts`.
- **`/auth`: with no slug in the URL, `chooseWorkspace` drops a most recent trial entry PUB-1 no longer knows and uses the next cached one**, instead of asking (`workspace.ts`; a cache that cannot be written still ends at the identifier screen). Tests: `test/unit/auth/workspace.test.ts`.
- **`examples/shell`: a trial session whose session-context slug is not the workspace's shows the wrong-workspace dialog** and caches nothing. The trial realm is shared, so a silent restore can ride another trial tenant's SSO session, and a cached entry has no `tenantIdHint` for `isWrongWorkspace` (`bootstrap.tsx`). A trial session with a slug waits for its session context before anything mounts, and shows "We couldn't load your workspace" when it never loads, so nothing of a possibly foreign session shows. A context that arrives on a later retry is checked before the app sees it. A `login-required` without a workspace and with no slug in the URL signs in to the next cached workspace (`chooseWorkspace`), as `/` does; under `/t/<slug>` it asks. Tests: `test/e2e/shell.test.tsx`.
- **Breaking:** **`x-auth-time` is a forbidden request header** (`FORBIDDEN_REQUEST_HEADERS`; `@bcbp-solutions-fzc-llc/eslint-plugin` `no-identity-headers`, in `configs.recommended`): the gateway injects it (AuthZ Enrichment at `ceff0df`), and the same pin move picks it up. `/http` drops it with a warn log (a `TypeError` in local/dev), and the lint rule reports it. The reference stack's Envoy strips it too (`docker/envoy/envoy.template.yaml`). **Upgrade:** stop sending it; the time of sign-in is `SessionUser.authTime`. No opt-out (the gateway strips it anyway).
- **Breaking:** `/problem`: `GATEWAY_DENY_CODES` follows AuthZ Enrichment's order, and `GatewayDenyCode` includes `DENY_MEMBER_SUSPENDED`. **Upgrade:** compare codes by value, not by index; an exhaustive `switch` on `GatewayDenyCode` needs a `DENY_MEMBER_SUSPENDED` case. No opt-out (the list is AuthZ Enrichment's).
- **`docs/problem-details/README.md`: `DENY_MALFORMED_IDENTITY` shows an error instead of "sign in again"**, as AuthZ Enrichment's list says (signing in again does not fix it; an expired token gets the gateway's own 401 first). `DENY_MEMBER_SUSPENDED` added (README, the error-handling diagram).

Still open: `retryable` and `action` are in the contract only; `/http` and `/react` do not act on them yet. P-1 and P-27 have no contract cases, and `SessionContext` has no `readOnlyUntil` (web-shell reads both from P-1).

## [1.0.0-alpha.6] - 2026-11-05

Not breaking. The shell upgrades first: a remote built against this version requires it (`^<this version>`).

### Added (2026-11-05 — `runtime.json` names the environment: one shell build for every environment)

- **`/config`: optional `environment` in `runtime.json`** (`local`, `dev`, `test`, `staging`, `prod`, the registry vocabulary; no aliases). One shell build is promoted through every environment instead of one build per environment, as the Frontend Architecture Constitution's "build once, deploy everywhere" requires. A host page loads the config first, passes `cfg.environment` to `initializeCore`, then calls `setRuntimeConfig`. Existing configs without it, and shells that call `initializeCore` first, keep working. Set it in a deployed `runtime.json` only once the page runs this version: earlier versions refuse the unknown key.
  - `loadRuntimeConfig` (which stores nothing) checks local http origins against the file's own `environment` when no identity is set yet. `setRuntimeConfig` does not: a config set before `initializeCore` must not vouch for itself (`packages/frontend-sdk/src/config/runtime-config.ts`, `schema.ts`).
  - Once the identity is set, a config whose `environment` differs is a `RuntimeConfigError` (`environment: must equal the page identity's environment`).
  - Tests: `test/unit/config/config.test.ts` (the vocabulary, load-before-identity, set-before-identity refused, a mismatch on both paths).

### Changed (2026-11-05 — the identity and the example shell follow the runtime environment)

- **`/core`: `initializeCore` throws when the runtime config is already set and names another environment** (`packages/frontend-sdk/src/core/identity.ts`; it reads the runtime slot, so `/core` still imports nothing from `/config`). Together with the entry above, a page can't end up running as one environment with a config written for another. Test: `make initializeCore refuse another environment than the config set before it`.
  *(Previously: `initializeCore` did not look at the config.)*
- **`examples/shell` is built once for every environment.** `bootstrap.tsx` loads `runtime.json`, refuses one without `environment` (the "unavailable" page), then calls `initializeCore` with it. `__ENVIRONMENT__`, `PLATFORM_ENVIRONMENT` and `environment.mjs` are gone from the shell's build; `__BUILD_VERSION__` stays. The example base `examples/shell/public/config/runtime.json` has no `environment` on purpose, so a deployed file copied from it fails closed instead of running as another environment. Test: `test/e2e/shell.test.tsx` (the identity takes the file's environment; a file without one stops at the static page), replacing review 2 item 1's build-time check.
  *(Previously: a production build without `PLATFORM_ENVIRONMENT` failed, and each environment needed its own build.)*
- **The integrated stack builds the shell once** and writes `environment` into the environment's `runtime.json` (`test/stack/scripts/prepare.mjs`). Run on 2026-11-05: 61 passed; the one failure is integrated report Issue 12 (IAM, below).

### Added (2026-11-05 — calendar dates in `formatDate`, from mfe-dashboard's SDK audit)

- **`/i18n`: `formatDate` accepts a string** (`packages/frontend-sdk/src/i18n/i18n.ts`):
  - a calendar date `YYYY-MM-DD` (a due date, a birthday) is that day in every time zone, formatted in UTC so neither the viewer's zone nor `o.timeZone` can shift it; days that don't exist (`2026-02-30`) give `''`, and years 0–99 stay themselves;
  - an RFC 3339 date-time with `Z` or an offset is an instant; fractions past milliseconds (Go's RFC3339Nano) are cut, since ECMAScript only guarantees three digits;
  - any other string, or a date-time without an offset (local time, a different instant on each viewer's clock), gives `''`.
  Tests: `test/unit/i18n/i18n.test.ts`. PR #54.
  *(Previously: `formatDate(d: Date | number)` only. `new Date('2026-10-25')` is midnight UTC, which showed **Oct 24** west of UTC; mfe-dashboard had its own `calendarDate()` helper.)*

### Changed (2026-11-05 — warnings reach the console while logging is off, from mfe-dashboard's SDK audit)

- **`/logging`: `warn` and `error` go to the console in every environment while logging is not running** (before `initializeLogging`, with `telemetry.enabled: false`, or on a remote's standalone page, which has no collector), redacted like an exported record. `debug` and `info` still reach the console only in local and dev; once logging runs, nothing changes (`packages/frontend-sdk/src/logging/logging.ts`). Tests: `test/unit/logging/logging.test.ts`. PR #54.
  *(Previously: dropped outside local and dev, so a standalone page's "`runtime.json` unavailable" warning was lost in test, staging and prod.)*

### Changed (2026-11-05 — repository: API reports, documentation, security policy)

- **API reports are written with LF line endings** (`newlineKind: 'lf'` in `scripts/api-report.ts`); five reports that were CRLF are normalised, with no content change. *(Previously: api-extractor's CRLF default left mixed endings that flipped on regeneration.)*
- **Documentation modelled on iam-org-membership's:** ARCHITECTURE.md gains nine sections with a diagram each (workspace resolution, integration touchpoints, cache strategy, data model, cross-tab events, workspace isolation, deployment, schema lifecycle, implementation decisions); the README gains browser storage and messaging, SDK events, rate limits and backoff, background activity, running the integrated stack, environment variables, alerts and dashboards, Docker; CONTRIBUTING, VERSIONING and SECURITY gain their missing sections.
- **One security response timeline.** `SECURITY.md` and `.github/SECURITY.md` (the page GitHub shows reporters) gave different targets; both now say 48 hours to acknowledge, 5 business days to assess, 14 days to a fix for critical or high.

### Known gaps (open at this point)

The full register is LLD §15. The ones that block `1.0.0`:
- **Staging validation on real AWS and Keycloak.** The integrated stack emulates AWS (floci).
- **Tier 1 `platform_web_*` metric names** await governance ratification; until then the SDK records none of them.
- **Integrated report Issue 12 reopened (IAM):** on a fresh stack, AuthZ Enrichment's first membership lookup can exceed its 120 ms cold timeout and the first P-35 is denied 503. The SDK's retry hides it for that GET; a non-idempotent first call would fail.
- **Gateway issues 3, 9 and 14** (Envoy's own errors are not problem+json; JWKS caching on key rotation; `x-request-id` rewritten), with Platform.
- **The deploy pipeline's `environment` check:** each environment's `runtime.json` must name its own environment; the SDK trusts the deployed file.
- **No bundle-size budget** in CI (measured 2026-11-05: the example shell's JavaScript is about 198 KB gzipped), and no load or soak testing yet.

## [1.0.0-alpha.5] - 2026-11-05

### Added

- `/config`: optional `auth.signInUrl` in `runtime.json`: where users sign in (the shell's page), an absolute https URL in normal form (http only on a local host, in the local, dev and test environments), without user info or fragment. No default. For pages without a shell: a remote run standalone sends a signed-out user there instead of a URL fixed at build time (mfe-dashboard LLD §15 item 14). Set it in `runtime.json` only once the shell (or standalone page) runs this version: earlier versions refuse the unknown key.
- `initializeCore`, `loadRuntimeConfig` and `setRuntimeConfig` are documented for the host page: the shell, or a remote's own standalone page when no shell is present.

## [1.0.0-alpha.4] - 2026-11-05

### Added

- `/auth`: `IdentityProvider.dispose()` (optional) stops a provider without signing out: closes the cross-tab channel, clears timers and listeners, forgets the tokens. For hot module replacement and tests.
- `@bcbp-solutions-fzc-llc/webpack-preset`: `SdkVersionPlugin`, in every preset (webpack, `/rspack`, `/rsbuild`). A build fails when the SDK installed for the app is not the preset's own version: the preset's shared map and a remote's required range (`^<version>`) come from that SDK, so a mismatch declared one SDK and called another's exports. An app without the SDK installed is not checked.
- `/react`: `MFEErrorBoundary` takes `resetKeys`. The boundary clears its error when `mfe` or any reset key changes (say the route's id), as retry does; `RemoteBoundary` does so when `remote` or `module` changes. Before, a boundary that stayed mounted kept showing the previous tender's error after navigating to another.
- All three packages: `engines.node` `>=22` (the Node the build and the preset need), and a `README.md` in each tarball pointing to the repository's documentation. `publish:check` and `pack-packages.sh` refuse a tarball without either.

### Changed

- **Breaking:** `/metrics`: a Tier 3 metric (`getServiceMeter`) declares at most 8 labels besides `domain`, `service` and `environment` (`InvalidMetricError`, rule `label_vocabulary`). The reference gateway keeps that many per point; a point with more lost an arbitrary label there, merging series. **Upgrade:** split a metric with more labels, or drop the ones you do not query by; no opt-out.
- **Breaking:** `@bcbp-solutions-fzc-llc/eslint-plugin` `no-raw-storage` reports bare `localStorage` / `sessionStorage` when the project configures browser globals (`languageOptions.globals: globals.browser`, as nearly every browser project does); before, those references were resolved and passed. `no-unsafe-html` reports an unsanitized `parseFromString` of any type, XML included: under Trusted Types (`require-trusted-types-for 'script'`) every type needs TrustedHTML, and XML-parsed XHTML or SVG keeps its event handlers when adopted. **Opt-out:** none; use `storage()` and `sanitizeHtml`.
- **Breaking (deployment):** `/auth`'s global sign-out POSTs to the realm's end-session endpoint (a hidden form, removed once the page leaves) instead of navigating to it with the ID token in the query string, so the token (with the user's name and email) never lands in the browser history or an access log. **The shell's CSP `form-action` must allow the IdP origin**, or the browser blocks the POST and the SSO session stays alive (a `content security policy violation` warn is logged). `examples/cloudfront/csp.mjs` (`buildCsp({ idpOrigin })`), `response-headers-policy.json` and the design doc's header do. **Upgrade:** add the IdP origin to `form-action` before deploying the shell; there is no opt-out.
- **Breaking:** a remote's container global is `__platform_mfe_<name>` (`-` as `_`), not the bare name. Browsers expose every element `id` as a `window` property, and `loadRemote` skipped the entry script whenever the global existed, so a remote named like an element on the page (`<div id="dashboard">`, the example shell's `root`) or a browser global (`history`, `status`, `name`) failed as `incompatible`. The SDK's `loadRemote` and the preset's `containerName` change together, and `loadRemote` now also loads the entry when the global holds something other than a container. **Upgrade:** rebuild every remote with the new preset and deploy the shell with the new SDK at the same time (a remote built with an older preset defines the old global, which the new SDK does not read). There is no opt-out.
- **Breaking:** `/storage` keys are `@bcbp-solutions-fzc-llc/frontend-sdk:storage:<namespace>:<appId>:<key>`, the prefix the SDK's other keys use. `clearAllAppStorage()` (sign-out, workspace switch) removed every key shaped `<word>:<word>:…`, including keys other libraries wrote; it now removes only keys with this prefix. **Upgrade:** values saved under the old keys are not read; nothing is in production, so they are not migrated (a user sets the value again). There is no opt-out.
- **Breaking:** `@bcbp-solutions-fzc-llc/eslint-plugin` `no-unsafe-html` trusts, by default, only `sanitizeHtml` imported from `@bcbp-solutions-fzc-llc/frontend-sdk/security` (by name, as an alias, or as `security.sanitizeHtml` of a namespace import). Before, any function called `sanitizeHtml`, local or from another module, passed. **Opt-out:** list your own sanitizer in the `sanitizers` option, which trusts the names it lists (and replaces the default, as before).
- `/react`: `useBeforeAuthRedirect` also runs before the SDK reloads the page (a chunk-load error after a deploy, `useAppUpdate().reload`), so a draft survives those too.
- `/core`: the RUM session id lasts at most 24 hours; a browser that silent-restores day after day gets a new one.

### Fixed

- `/logging`, `/tracing`: URL stripping is linear (40 000 `/` characters took 1.5 s on the main thread) and runs after the 256-byte cut; it also strips queries after scheme-less hosts (`bucket.s3.amazonaws.com/k?X-Amz-Signature=…`) and relative paths, and leaves prose such as `/help?` alone. Span names are cleaned like attribute values.
- `/logging`: the ~8 KiB attribute cap counts serialised errors and keys, cuts long keys, and stops after one `[TRUNCATED]` marker (records of 853 KB and 433 KB got through).
- `/react`: a boundary whose `resetKeys` change in the same update that makes its child throw catches and logs the error once, not twice. `useApi` never returns the previous deps' data or error for new deps, not even for one render (a form could save tender 42's fields to tender 43); `reload()` still keeps the data. The default fallback takes focus. Global error capture is rate-limited (10 per signature and 60 per page a minute; the next line carries `suppressed`).
- `/auth`: while a refresh backs off, `getAccessToken` and a 401 join it and get its answer instead of failing at once; the retry must answer 5 s before the token expires. An expired or loading tab follows another tab's sign-out (anonymous, storage no longer the tenant's); a sign-in the loading tab was finishing is dropped. A step-up answer whose `auth_time` is older than `max_age` is reported (`step-up not performed by the identity provider`). Cached workspaces whose realm does not fit their slug are ignored.
- `/security`: `sanitizeHtml({ allowLinks: true })` removed `//evil` but kept `/\evil.example`, which browsers follow to another origin; links and images with a backslash, whitespace or control character are removed, and images and media (`src`, `poster`) only keep same-origin paths and `data:image/*` (as CSP `img-src 'self' data:` allows).
- `/http`: a 2xx body that is not the JSON it claims, or a redirect on a call that carries a token or correlation headers (no longer followed: they would go to the redirect's origin), is a synthetic 502 `ProblemError` instead of a raw `SyntaxError`; typed arrays and DataViews are sent as bytes (they were JSON-encoded), a `ReadableStream` body is refused (not replayable); `retry.attempts` is capped at 5.
- `/mfe`: a remote load's timeout covers the whole attempt (the entry, the share-scope `init` and the module's chunks), not only the entry script; `loadManifest` and the `/version.json` poll time out; `startVersionPolling` refuses an interval under 1 s. The container cache and the flag provider's subscription live on the runtime, so a second SDK copy of the major neither re-initialises containers nor leaks subscriptions.
- `/i18n`: a catalog that does not answer within 10 s counts as failed instead of holding `setLocale`; a failed catalog is retried (2 s, 4 s, 8 s) while its locale is shown; the Intl format caches are bounded.
- `/storage`: `clearAllAppStorage` also removes the unprefixed realm keys alpha.3 and earlier wrote, so they never outlive a sign-out on a shared device.
- `/react`: `useStepUp().needed` turns true when the MFA window lapses while the page stays open.
- `/auth`: a refresh the token endpoint refused without processing it (429, or 503 with `Retry-After`: Keycloak or its gateway shedding load) keeps the tokens and retries with backoff (2 s doubling to 30 s, with jitter, or `Retry-After`) while the access token stays valid; meanwhile `getAccessToken` and a 401 wait for the backoff instead of sending more. It restores the session (`prompt=none`) only when the token would expire first. Before, every tab dropped its tokens and redirected to the IdP at once. A 500, 502, 504 or bare 503 stays ambiguous (a gateway may answer it after Keycloak rotated the token, and resending the old one is refresh-token reuse) and restores as before. Logged as `token endpoint unavailable: retrying the refresh` (warn, essential).
- `/logging`: a record's attributes are capped at about 8 KiB (`[TRUNCATED]` past it); a record too big for the unload beacon on its own is skipped instead of cancelling the beacon for every record. Before, `logger.error('…', { ids: bigArray })` as the newest record meant nothing was sent on `pagehide`.
- `/logging`, `/tracing`: what is left after the hide or `pagehide` beacon goes through the OTLP exporter, which sends with `keepalive` while the browser allows; its estimated size now counts against the page's keepalive budget, so a later beacon is not refused by the browser (known browser bug 1, through the exporter).
- `/logging`, `/tracing`: withdrawing `telemetry` consent drops the spans and the info, debug and non-essential warning records already queued (counted in `droppedNoConsent`), before any send or beacon. Before, up to 2,048 spans and 1,000 records collected under consent were still sent.
- `/logging`, `/tracing`: URL query strings and fragments are removed from every logged string (message and attributes) and span attribute, not only from stacks, as LLD §7.2 states (an OIDC callback's `code` and `state`, a pre-signed URL's signature).
- Example shell: a production build without `PLATFORM_ENVIRONMENT` fails instead of building a `dev` shell; a development build still defaults to `dev`, and the repository's `pnpm build` passes `dev` when it is unset.
- Example shell: a session context (IAM P-35) that fails at boot with a network error, a timeout, 429 or 5xx is retried 3 times (after 1 s, 2 s, 4 s); on success the shell sets the authorization subject, the session flags and the workspace and re-renders. Before, one transient failure left the page deny-all until a reload. The shell's provider also reads the locale live, so `shell.locale` follows `setLocale`.
- Example CloudFront Function (`spa-rewrite.js`): a deep link whose last segment has a dot (`/users/john.doe`, `/tenders/RFQ-2026.01`) is rewritten to `/index.html`. Only a known static-asset extension (`.js`, `.css`, `.png`, `.woff2`, `.txt`, `.webmanifest`, …) skips the rewrite; before, any dot did and the link answered 403/404.
- Reference Collector gateway: label keys are bounded. A Tier 1 or Tier 2 metric keeps only the registry's and the Tier 1 proposal's keys; a Tier 3 metric keeps its own snake_case keys, never a prohibited one (`user_id`, `*_id`, …), and at most 8 besides `domain`, `service`, `environment`. `platform_web_*` names are only the proposal's. A `page_route` over 64 characters is recorded as `unknown`, and traces and logs keep only the SDK's four resource attributes (metrics none, below). Before, made-up names, keys and resource attributes passed, so anyone POSTing to `/otel` could create unbounded series in Mimir. `examples/collector/README.md` adds Mimir per-tenant series limits as the backstop.
- Example CloudFront README: a remote served from another origin sends CORS headers and `Cross-Origin-Resource-Policy: cross-origin` on all of its assets (scripts, styles, fonts, images), not only `.js`.
- `@bcbp-solutions-fzc-llc/webpack-preset`: `ChunkIntegrityPlugin` covers lazily loaded CSS. Each runtime chunk carries a second map, chunk id → sha384 of every lazily loaded CSS file, and the CSS loader sets `link.integrity` from it (`MISSING_INTEGRITY` for a chunk it lacks, so the load fails closed): mini-css-extract-plugin (`beforeTagInsert`) and native CSS (`experiments.css`) on webpack, `CssExtractRspackPlugin` and native CSS on Rspack and Rsbuild (`RuntimePlugin` `createLink`). A build with lazily loaded CSS whose loader sets no integrity (another loader, or mini-css-extract-plugin with `runtime: false`) fails. The build's HTML gets `integrity` + `crossorigin` on its `<link rel="stylesheet">`s as on its scripts. Before, a remote's CSS chunks loaded unchecked, though the README promised SRI on every lazily loaded chunk.
- `@bcbp-solutions-fzc-llc/eslint-plugin` `no-identity-headers`: also reports `h['x-user-id'] = v` (a computed assignment with a static name), `new Headers([['x-user-id', v]])` and `headers: [[…]]` (header pairs), ``h.set(`x-user-id`, v)`` (a template literal without expressions, as in `.append`), `init.headers = { … }` and `new globalThis.Headers(…)`. Before, each of these passed.
- `@bcbp-solutions-fzc-llc/eslint-plugin` `no-raw-storage`: follows aliases of the global object (`const w = window; w.localStorage`, a `let` never reassigned, `x as Window`), chains (`window.self.localStorage`) and destructuring (`const { localStorage } = window`). A local `window` (a parameter, say) is no longer taken for the global.
- `@bcbp-solutions-fzc-llc/eslint-plugin` `no-unsafe-html`: also covers `setHTMLUnsafe`, `Document.parseHTMLUnsafe`, `srcdoc` (assignment, `setAttribute('srcdoc', …)`, JSX `srcDoc`), `Range#createContextualFragment` and `DOMParser#parseFromString` of any type but `text/xml` / `application/xml`.
- `@bcbp-solutions-fzc-llc/eslint-plugin`: every rule's `meta.docs.url` is an absolute URL (LLD §13.2 on GitHub), not a repository-relative path editors could not open.
- `@bcbp-solutions-fzc-llc/webpack-preset`: the HTML pinning recognised only a double-quoted `integrity="…"`. On a tag that already had one unquoted (html-webpack-plugin's minifier drops quotes; another plugin may have set it) it added a second attribute, and the browser uses the first: the stale hash, so the script or stylesheet was refused. It now reads and replaces the attribute however it is quoted.
- `@bcbp-solutions-fzc-llc/webpack-preset`: the CSS integrity check failed valid builds whose CSS only loads at startup (`optimization.runtimeChunk: 'single'`, or mini-css-extract-plugin's "one CSS file" `cacheGroup`): it took every non-runtime chunk for a lazily loaded one. The CSS map now holds only chunks a runtime loads on demand; startup stylesheets are pinned by the HTML as before.
- `/config`: `loadRuntimeConfig` times out after 10 s (`timeoutMs`, combined with the caller's `signal`) with a `RuntimeConfigError`; a stalled `/config/runtime.json` left a blank page instead of the unavailable one.
- `/auth`: a sign-out (this tab's, or another's reaching this tab) and this tab's workspace switch also drop the UI authorization subject, the flag provider and the read-only mark, so a shell that does not unmount cannot show the previous user's permissions or flags. (A signed-in tab told of another tab's switch expires, as before; its next sign-in replaces them.)
- `/core`: a second SDK copy shares the page runtime only when its version is compatible: the same major, or for a pre-release the same version (`1.0.0-alpha.3` next to `alpha.4` each keep their own, as for two majors).
- `/testing`: `createTestPlatform`'s shell provides `signOut` (calls recorded in `signOuts`), so `useSignOut()` works in a remote's tests; a new platform stops the previous one (unload listeners, logging, tracing, metrics without exporting their last interval, identity provider) instead of leaving them across a test file, where they reached the next test's page.
- Reference Collector: metrics keep no resource attribute. `service.version` made old-build and new-build tabs two streams writing one Prometheus series after a deploy (read by `rate()` as counter resets), and `service.name` (the Prometheus `job` and `target_info`) let anyone POST new series. Traces and logs keep the SDK's four.
- Example shell: a sign-out during boot (another tab) no longer mounts the app for the signed-out user; the session-context retry's wait stops at once on an aborted signal and leaves no listener.
- Example remote: `EditTender` submits with `onSubmit` (React 19's `<form action>` reset the fields, erasing the user's edits next to a 422's errors), sends the `version` it read (a concurrent edit is a 409, now reachable), shows the saved tender after a save, saves once on a double click (a second PUT with the same version would be a 409), and still hands a save with no answer (timeout, network) to its error boundary.
- `/tracing`: `shutdownTracing` leaves the OTel globals alone when tracing was started again while it flushed; a second `createTestPlatform` in a test file recorded no spans after an await.
- `/config`: `loadRuntimeConfig` refuses a `timeoutMs` outside 1 to 2 147 483 647 (setTimeout would take it as about 1 ms).
- Integrated stack (`test/stack`): the remote deploys under its package version plus a content hash, and `deploy-web.sh` fails when a version is already deployed with different content (a floci bucket that outlived a run served the previous build's remote against the new manifest: an SRI failure on every load); `stack-up` force-recreates the Collectors, Envoy and the edge shim, which read their bind-mounted config only at start (a stack left running kept days-old config); the sign-out tests assert the form POST.


## [1.0.0-alpha.3] - 2026-11-04

### Fixed

- `/testing`: `createTestPlatform()` scopes `storage()` to its signed-in workspace, as a real sign-in does; before, every `set()` was dropped ("no workspace is signed in") and `get()` returned `undefined`. A trial workspace takes `user.tenantId`, else `context.tenantId`. The new option `storageNamespace: 'anon'` tests the signed-out case. Reported by mfe-dashboard.

## [1.0.0-alpha.2] - 2026-11-03

### Added

- **Rspack and Rsbuild** (`@bcbp-solutions-fzc-llc/webpack-preset`):
  - `@bcbp-solutions-fzc-llc/webpack-preset/rspack`: `platformRspackConfig(options)`, the webpack preset's settings for Rspack 2 (same mode, devtool, output, ids, shared map). Module Federation uses Rspack's `ModuleFederationPluginV1`, the webpack-compatible protocol, so Rspack and webpack shells and remotes load each other; Rspack's default `ModuleFederationPlugin` (the v2 runtime) does not interoperate. `ProvideSdkRspackPlugin` makes the shell provide every SDK subpath; `GlobalThisOnlyPlugin` removes Rspack's `Function('return this')` fallback, which CSP `script-src 'self'` forbids; `ChunkIntegrityPlugin` works unchanged (the script hook comes from Rspack's `RuntimePlugin`).
  - `@bcbp-solutions-fzc-llc/webpack-preset/rsbuild`: `pluginPlatform({ role, name?, exposes? })` for Rsbuild 2, with Rsbuild's mode. It refuses Rsbuild's own `moduleFederation` option.
  - Each entry point loads only its bundler: the main entry webpack, `/rspack` `@rspack/core`, `/rsbuild` `@rsbuild/core` (and the Rspack it bundles, so an Rsbuild app needs no `@rspack/core`). All three are optional peer dependencies; the tarball smoke test checks each entry's imports and types.
  - Tested with real Rspack and Rsbuild builds, a mixed estate in both directions, and the SRI browser tests on an Rspack-built remote in Chromium, Firefox and WebKit.

### Fixed

- LLD §13.1 said `crossOriginLoading: false`; the preset sets `'anonymous'` (since chunk integrity).

## [1.0.0-alpha.1] - 2026-11-03

> **First release.** Everything below is new. The SDK implements design-doc steps 0–14; the browser's Tier 1 metrics (step 15) wait for governance to ratify their names.

### Added

- `/react`: `useSignOut()` (global by default, see *Changed*; `{ global: false }` signs out of this browser only), backed by an optional `signOut` in `PlatformProvider`'s shell value. `/auth`: the `anonymous` reason `device-clock`.

- **Publication to GitHub Packages** (`VERSIONING.md`, *Consume a release* and *Publishing*):
  - `release.yml`'s `npm-publish` job publishes the gated tarballs, after every gate and before the GitHub Release, from the protected `npm` environment. It runs only after their `SHA256SUMS` check, attaches a build-provenance attestation per tarball, and is idempotent: a version is never overwritten, and the registry's integrity is checked after publishing;
  - `pnpm publish:check` (the `package` job in CI and at release) validates the packed manifests and derives the dist-tag (`alpha`, `rc`, `latest`);
  - the root `.npmrc` maps the scope to GitHub Packages.
- **Subresource Integrity for lazily loaded chunks** (`@bcbp-solutions-fzc-llc/webpack-preset`, production): `ChunkIntegrityPlugin` gives every chunk a shell or remote loads after its entry a sha384, which the browser enforces. A chunk without one fails closed, and the build fails if a shipped chunk differs from its recorded hash. `crossOriginLoading` is now `'anonymous'`. `pnpm examples:check` and `test/browser/integrity.spec.ts` check it: in Chromium, Firefox and WebKit a tampered chunk is refused and never runs.

- **Tier 1 metrics submitted for ratification** (`docs/observability/tier1-ratification.md`), as platform-events and platform-pgcommon did:
  - the seven `platform_web_*` metrics, four labels, the `web_vitals` preset and two amendments, as registry entries in gincommon's schema (`monitoring/registry/platform-web.proposal.json`, rendered as `tier1-proposal.md`), validated by gincommon's `metricslint` (`pnpm metrics:proposal`, CI *Validate / Contracts*);
  - `monitoring/`: a Grafana dashboard and Prometheus recording rules, alerts and SLOs (remote availability 99.9%, browser API success 99.5%, Core Web Vitals ≥ 75% good), all in `*.proposed` groups with `metric_status: proposed` until ratification; `promtool` unit tests and a PromQL gate (`pnpm run rules-check`, `dashboards-check`, CI *Validate / Quality*), and registry compliance in `test/unit/monitoring`;
  - the runbooks renamed to the alert names, and an assessment of what logs and traces show until the metrics ship, with four gaps.

**`@bcbp-solutions-fzc-llc/frontend-sdk` — Foundation**

- **`/core`:**
  - page identity (`initializeCore`), validated against the platform registry vocabulary, including the multi-domain shell's `portal` domain (platform-gincommon v2.3.0);
  - the `PlatformRuntime`, shared by every SDK copy on the page, with duplicate-copy detection;
  - correlation ids (`getSessionId`: one RUM session id per browser profile, shared by tabs; `newRequestId`);
  - consent (`setConsentProvider`, `hasConsent`);
  - log sanitizing with gincommon parity (`isSensitiveKey`, `sanitizeFields`, `sanitizeString`).
- **`/config`:**
  - the strict `RuntimeConfigSchema` (`zod/mini`, typed `z.ZodMiniType<RuntimeConfig>`): unknown keys rejected at every level, the design doc's defaults. Using `zod/mini` instead of classic Zod halves the SDK the shell loads (all subpaths, gzipped: 168.6 KB → 86.1 KB);
  - `loadRuntimeConfig`: no HTTP cache, and every failure a `RuntimeConfigError` with issue paths and SDK-worded messages (for example `unknown keys "typo"`, `must be ≥ 1000`);
  - `setRuntimeConfig` / `getConfig` / `tryGetConfig`: set once, deep-frozen;
  - validation never constructs code at runtime (CSP-safe).
- **`/problem`:**
  - the platform error-type registry (`PlatformProblemTypes`, `typeForStatus`, `defineProblemType` with gincommon's rules);
  - the error model (`ProblemError`, `TimeoutError`, `NetworkError`, `AbortedError`);
  - `parseProblemResponse`, which decodes as gincommon does, with synthetic problems for non-problem responses;
  - the gateway deny codes (`GATEWAY_DENY_CODES`, `gatewayDenyCode`).

**`@bcbp-solutions-fzc-llc/frontend-sdk` — Observability**

- **`/tracing`:**
  - OTLP/HTTP browser tracing with gincommon's resource attributes and sampler (`ParentBased`, Go's exact `TraceIDRatioBased`);
  - a bounded drop-oldest export queue gated on telemetry consent;
  - `withSpan`, `currentTraceId`, and `injectTraceHeaders` (page origin and an exact-origin allowlist only).
- **`/logging`:**
  - OTLP browser logs with gincommon's field names (`trace_id`, `span_id`, `request_id`, `session_id`, `mfe`, `page_route`);
  - redaction: sensitive keys, control characters, JWT and Bearer values, URL query strings;
  - consent gating: errors and essential warnings are always sent;
  - batching, with `sendBeacon` on page hide;
  - `setRouteTemplate`.
- **`/metrics`** (Tiers 2 and 3):
  - `getDomainMeter` and `getServiceMeter`, with gincommon's naming and label rules, checked against `metricslint`;
  - centrally injected `domain` / `service` / `environment`, and a remote's identity taken from its manifest owner domain;
  - cardinality bounds;
  - a delta OTLP exporter gated on telemetry consent.

**`@bcbp-solutions-fzc-llc/frontend-sdk` — Data access**

- **`/http`:** `createApiClient`.
  - **Requests:** route templates; identity headers refused; request id, trace context and session id on the page origin and allowlist; the token on the page origin only; an idempotency key on `POST`; a client deadline.
  - **Errors and retries:** the 401 path through the tab's single token refresh; retries with backoff and `Retry-After` for idempotent calls.
  - **Concurrency:** shared concurrent `GET`s; offline detection (`isOnline`, `subscribeOnline`).

**`@bcbp-solutions-fzc-llc/frontend-sdk` — Identity & access**

- **`/auth`:** `createOidcProvider`, Keycloak Authorization Code + PKCE S256, with tokens in memory only.
  - **Sign-in:** pending-login records; RFC 9207 `iss` and ID-token claim checks.
  - **Sessions:**
    - silent `prompt=none` restore, with a per-tab loop guard and a signed-out mark;
    - a single-flight refresh that never resends a replaced refresh token, and restores the session after an ambiguous failure;
    - a cross-tab idle timeout; local and global logout; `switchWorkspace`; step-up (`reauthenticate`, `needsStepUp`).
  - **Workspaces:** choosing and caching them (`slugFromPath`, `chooseWorkspace`, `cachedWorkspace`, `rememberWorkspace`, `isWrongWorkspace`).
  - **Also:** `signInAgain`, `initializeAuth`, `getSession`.
- **`/authz`:** UI permission hints (`hasPermission`, `roleMapAuthorizer`, `denyAll`, `setAuthorizer`, `setAuthzSubject`). Roles are re-parsed with gincommon's rule and fail closed.
- **`/storage`:** per-workspace, per-app JSON storage (`storage`, `workspaceNamespace`, `clearAllAppStorage`). It refuses credential-like keys (`ForbiddenStorageKeyError`) and writes nothing before sign-in.

**`@bcbp-solutions-fzc-llc/frontend-sdk` — Micro-frontend platform**

- **`/mfe`:**
  - `loadManifest`: per-remote validation of the entry origin, version, registry owner domain and SRI;
  - `loadRemote`: kill switch, per-attempt timeout, retries, shared-module setup, `RemoteDisabledError` / `RemoteLoadError`;
  - `isChunkLoadError` / `reloadOnceForChunkError`;
  - `/version.json` polling with `subscribeAppUpdate`.
- **`/flags`:** `getFlag` (typed by its fallback), `isRemoteKilled`, the runtime-config and session-context flag providers, `setFlagProvider`.
- **`/nav`:** `navigate` through the shell's router (`registerNavigator`), and `isSafeRedirect` for return-URL validation.

**`@bcbp-solutions-fzc-llc/frontend-sdk` — UI support**

- **`/i18n`:**
  - locale negotiation with `<html lang dir>` (RTL for Arabic);
  - per-remote message namespaces and ICU-lite messages (plural, select, offset; no `eval`);
  - `formatMoney`, `formatDate`, `formatNumber`;
  - `problemMessage`.
- **`/security`:** `sanitizeHtml` (DOMPurify; `TrustedHTML` where Trusted Types exist), `installTrustedTypesPolicy` (the CSP's `platform-sdk` policy) and `isAllowedOrigin`.

**`@bcbp-solutions-fzc-llc/frontend-sdk` — Developer surface**

- **`/react`:** `PlatformProvider` and its hooks.
  - **Session and workspace:** `useSession`, `useCurrentUser`, `useWorkspace`, `useSessionContext`, `useBeforeAuthRedirect`, `useStepUp`, `useSwitchWorkspace`.
  - **Access, flags and language:** `useReadOnly`, `useFeatureFlag`, `useHasPermission` / `Can`, `useLocale` / `useT`.
  - **Data and page state:** `useApi` / `useApiClient` (bound to the nearest MFE scope), `useRouteTemplate`, `useOnlineStatus`, `useAppUpdate`.
  - **Error handling:** `MFEErrorBoundary` and `RemoteBoundary`, and `installGlobalErrorHandlers` (errors, rejections, redacted CSP violations).
- **`/testing`:** `createTestPlatform` (a real SDK runtime with in-memory logs and spans, a signed-in session, permissions and flags), `mockApi` and `mockProblem` (gincommon-shaped problems), and `renderMetricInventory` for `metricslint check` in a remote's CI.

**`@bcbp-solutions-fzc-llc/webpack-preset`**

- **`platformShared`:** React, react-dom, `@opentelemetry/api` `~1.10.0` and every SDK subpath except `/testing`, all as strict singletons, with the SDK under `^1.0.0-0`.
- **`sharedFor('shell' | 'remote')`:** remotes never bundle the SDK.
- **`containerName`:** the SDK's container-global rule.
- **`platformWebpackConfig`:** Trusted Types policy `platform-webpack`, no `eval` devtools, hidden source maps, content hashes, `environment.globalThis`.

**`@bcbp-solutions-fzc-llc/eslint-plugin`**

- **Rules:** `no-sdk-root-import`, `no-sdk-deep-import`, `no-identity-headers` (the SDK's forbidden-header list), `no-raw-storage`, `no-unsafe-html`, `no-runtime-css-in-js` and `api-route-template`.
- **`configs.recommended`:** all seven, plus `no-eval`, `no-implied-eval` and `no-new-func`.

**Contracts, examples, CI and docs**

- **Generated contracts** from pinned backend commits:
  - gincommon v2.3.0: registry, problem types, headers, redaction, log fields;
  - fastapicommon;
  - platform-interop-tests: shared fixtures, and the pair 4 interop run;
  - IAM AuthZ Enrichment: deny codes, injected headers;
  - IAM org-membership: PUB-1 / P-35 cases checked against its swagger.
- **Examples:**
  - a reference shell (the design doc's bootstrap, the IAM ports, its own screens);
  - the tenders remote;
  - CloudFront/CSP snippets: response-headers policy, SPA rewrite, `/csp-report` Lambda.
- **CI and release modelled on platform-gincommon:**
  - tests with a coverage gate, quality, contracts, package tarballs, Trivy, smoke tests, interop, a PR summary;
  - a tag-triggered release to a GitHub Release with an SBOM and Cosign-signed checksums.
- **Docs:** `ARCHITECTURE.md`, the LLD, functional areas, observability, problem details, `README.md`, `SECURITY.md`, `VERSIONING.md`, `CONTRIBUTING.md` and this changelog; a `.githooks/pre-commit` with the fast gates.

### Security

Fixed before the first release, after a security and production-readiness review:

- `/http`: route param values `.` and `..` are refused; URL parsing resolved them as path steps, so the call (with the token) could reach another endpoint.
- `/logging`, `/tracing`: sensitive keys inside class instances are redacted, and span attributes and recorded errors are scrubbed of JWT and Bearer values like logs (`scrubSecrets` in `/core`).
- `/auth` on shared devices: after a local logout the next sign-in asks for credentials (`prompt=login`); a sign-in by a different user clears the previous user's app storage first (only a SHA-256 of realm and `sub` is kept).
- `/mfe`: remote names never resolve from `Object.prototype`; an already-aborted `loadRemote` injects no script.
- `/config`: `http://localhost` origins are accepted only when the page environment is `local`, `dev` or `test`.
- `examples/cloudfront`: `/csp-report` is a Lambda URL behind a CloudFront secret origin header (`x-origin-verify`, constant-time, rotation list, fails closed), not OAC, which refuses a browser's POST; the CSP adds `report-uri` as a fallback and takes the cross-origin remote and API origins.

### Changed

- **Breaking: signing out is global by default** (report Issue 10, with IAM's recommendation). `IdentityProvider.logout()`, the shell's `signOut` and `useSignOut()` now also end the Keycloak SSO session: after the local sign-out (tokens dropped, app storage cleared, other tabs told) the page goes to the realm's end-session endpoint and comes back to `<origin>/`. A local-only sign-out left that session alive, so on a shared device the next person's sign-in showed the previous user's re-login form with their username. **To keep the old behaviour**, pass `{ global: false }` (`signOut({ global: false })`, `logout({ global: false })`). Keycloak needs nothing: `tender-web` registers `<origin>/*` as an allowed post-logout redirect. The example shell relies on the default.

- **Breaking: React 19 only.** The peer range and the Module Federation shared range for `react` / `react-dom` are `^19.0.0` (was `^18.3.0 || ^19.0.0`). A page runs one React, the shell's, so a range spanning two majors let a remote built on one major run on a shell of the other and fail inside the page; now such a remote is refused at share negotiation. Nothing ran on React 18 (the reference shell and remote already used React 19 form actions). The new CI job `react-floor` (`pnpm run test-react-floor`) runs the typecheck, the unit suite, the build and the example checks on React 19.0.0; the policy for the next major is in VERSIONING.md, *Supported React versions*.

- **Breaking:** the packages are renamed from `@platform/*` to `@bcbp-solutions-fzc-llc/frontend-sdk`, `/webpack-preset` and `/eslint-plugin` (and the ESLint rules from `@platform/<rule>` to `@bcbp-solutions-fzc-llc/<rule>`). GitHub Packages requires the organisation's scope, and the `platform` scope on npmjs.com belongs to a third party, so any install that resolved `@platform/*` from the public registry could have received someone else's code. Imports, the shared-module keys, ESLint configs and SDK-owned storage keys change with the name.

- `@bcbp-solutions-fzc-llc/webpack-preset`: a remote requires `^<the SDK version it was built against>` (`sharedFor('remote')`); the shell keeps `^1.0.0-0`. A shell with an older SDK refuses the remote inside its `RemoteBoundary` instead of failing on a missing export. `react/jsx-runtime`, `react/jsx-dev-runtime` and `react-dom/client` are shared like `react`.
- `/config`: `telemetry.enabled` (default `true`) turns all trace, log and metric export off.
- `/flags`: `read_only` is true when the platform or the tenant says so.
- Release PRs run `pnpm run version-packages` (`changeset version` + `exports:sync`).
- The coverage gate is 98% of statements (as platform-gincommon); 1100+ tests.
- Tests live under `test/` as in platform-gincommon: `unit/<subpath>`, `integration`, `e2e` (the reference shell and remote booted end to end), `smoke` (the served builds, or a deployed shell with `SMOKE_BASE_URL`), `fixtures`, `testenv`, `browser` (Playwright in Chromium, Firefox and WebKit under the production CSP; CI job `browser`), and `stack` (the example shell in the three browsers against a production-like deployment: Keycloak, Envoy with the real IAM services, the distribution on floci and an OTel Collector; `pnpm run stack-up`, `test-stack`, `stack-down`; local only). The issues it found are in `docs/e2e/integrated-deployment-report.md`.

### Fixed

- Production-readiness review, round 4 (`docs/e2e/integrated-deployment-report.md`, `test/browser/README.md`):
  - **`/csp-report` Lambda** (Issue 11): it threw on every invocation, because the runtime calls `handler(event, context)` and `context` landed in `deps`. `handler(event)` is now the entry point and `handle(event, deps)` the logic.
  - **Integrity roots:**
    - the webpack preset pins the shell's entry in `index.html` (`integrity` and `crossorigin` on every `<script src>` the build's HTML loads), checked again before the build is reported;
    - `/mfe` drops a manifest entry without `integrity` outside local, dev and test.
  - **`/auth` device clock** (Issue 8): ID-token times are judged on the provider's clock (its `iat` at receipt), so a device a few minutes off signs in with short tokens. Beyond 10 minutes the session is `anonymous` with the new reason `device-clock`, which the example shell explains.
  - **Telemetry on tab close** (known browser bugs 1 and 2): one `pagehide` budget for the page (`src/internal/unload.ts`): logs first, then the newest spans that fit. Spans are sent inside the listener (`sendBeacon`, else `fetch` keepalive), no longer after the OTLP exporter's `await`.
  - **`sanitizeHtml`** (known browser bug 3): no CSP reports in Chromium for hostile input. A pre-pass removes handler and style attributes and `<style>` elements before DOMPurify parses.
  - **`/http`** (known browser bug 4): never the native `AbortSignal.any`, which loses aborts in WebKit. The by-hand combination releases its listeners when the call ends.
  - **`/auth`:** a restore deferred by a navigation away waits for the network if the page is offline by then.
  - **`/logging`** (Issue 18): logged errors carry `exception.cause`.
  - **Example shell** (Issues 6, 7): a Sign out control (`useSignOut`), and the signed-out screen after a sign-out here or in another tab, with the app unmounted rather than left under the dialog (a shared device).
  - **CloudFront deploy steps** (Issue 15): `--cache-control` on every upload.
  - **Release:** `npm-publish` refuses to publish unless publishing is gated: the `npm` environment requires reviewers, or (a private repository on GitHub Team, which has no reviewers there) it accepts only release tags and an active tag ruleset limits who may create, move or delete `v*` tags to admins and named teams.
  - **Contracts:** the `iam-org-membership` pin moves to `98cf517` (#47). The two interop fixtures are regenerated, because the scope rename had edited their copied comments.

- Production-readiness review, round 5:
  - **`/metrics` on page hide:** the interval is collected when the page is hidden or closing and sent by `sendBeacon`, which outlives a closing tab. Before, the hide flush went through the exporter's plain fetch, and a closing tab lost the last interval of Tier 2 and Tier 3 metrics.
  - **One keepalive budget for all three signals** (`src/internal/unload.ts`), in one priority order on hide and on `pagehide` (metrics' share, then logs, then spans), whatever order the signals were initialised in: the shell initialises tracing first, and on hide the spans took the budget and left the logs nothing.
  - The ledger itself: what the hidden phase sends is recorded, so `pagehide` hands out only what is left (it handed out a fresh 60 KiB). Logs and spans leave the metrics interval its share, sized from the last interval (1–8 KiB). On hide, the logs no longer send several beacons past the budget: the newest that fit go by beacon, the rest by fetch a task later.
  - **Reference Collector configuration** (`examples/collector`, two tiers):
    - the gateway allowlists metric names and label values from the metric registry, drops per-browser attributes, and routes each metric stream to one aggregator;
    - the aggregator converts delta to cumulative. One converter per stream, or replicas write conflicting totals for one series.
    - Points are re-stamped on arrival: with device timestamps, `delta_to_cumulative` silently dropped a slow clock's or a late beacon's points.
    - Tested in the Collector image with two gateways and two aggregators (`pnpm test-collector`, CI job `collector`), and used by the integrated stack.
  - **Nightly integrated-deployment run** (`.github/workflows/stack-nightly.yml`): the stack suite against the pinned backend commits, or every default branch on dispatch; a failing scheduled run opens an issue.

- `@bcbp-solutions-fzc-llc/webpack-preset`: `ProvideSdkPlugin` no longer runs in child compilations (HtmlWebpackPlugin's), which had emitted a second, unused copy of every provided SDK chunk into the shell's build (16 extra files, about 1.5 MB with maps, outside the integrity map).

- Operational failures are visible without telemetry consent (`docs/observability/tier1-ratification.md` §5): `/http` logs an essential warning `api call got no response` for timeouts and network failures (rate-limited, offline and aborts excluded), `/mfe` logs `chunk load failed: reloading` before the reload, and `/auth`'s sign-in, workspace-resolve, refresh-restore and live-session-ended warnings are essential.
- No remote could load in production (both found by the integrated E2E run, `docs/e2e/integrated-deployment-report.md`, Issues 1 and 2):
  - CSP: the shell's and every remote's webpack runtime create the `platform-webpack` Trusted Types policy, so `trusted-types` now carries `'allow-duplicates'` (`examples/cloudfront/csp.mjs`, `response-headers-policy.json`);
  - `@bcbp-solutions-fzc-llc/webpack-preset`: the shell provides every SDK subpath in the share scope (`ProvideSdkPlugin`, lazily), not only those it imports itself; a remote using one the shell never imports (such as `/problem`) failed with "Shared module … doesn't exist in shared scope". `pnpm examples:check` asserts it on the built shell.
- `/auth` (integrated E2E run, Issues 4 and 19):
  - a short-lived access token no longer causes a refresh storm: the refresh lead is at most a third of the token's lifetime (a 60 s token was refreshed many times a second; 300 s tokens are unchanged);
  - a refresh request cancelled because the page is navigating away no longer redirects that page to the IdP (its `prompt=none` restore replaced the user's navigation). The page restores only if it is still there 10 s later.
- `@bcbp-solutions-fzc-llc/webpack-preset`: the shell loads its scripts from `/` (`publicPath: '/'`, bundles under `assets/`); with `'auto'`, `index.html` served for a deep link or `/auth/callback` asked for its scripts under that route, so the shell never started there (found by the new `test/smoke`).
- `/http`: a deduplicated GET started inside `withSpan` continues the caller's trace (`/tracing` adds `bindTraceContext`); `/react`: `MFEErrorBoundary` logs an API error with its `request_id` (both found by the new `test/integration`).
- `/http` + `useApi`: a GET made right after every subscriber of a shared GET aborted no longer joins the dead request (`useApi` stayed `loading` under React StrictMode); failures while reading a body are `TimeoutError` / `AbortedError` / `NetworkError`; works without `AbortSignal.any` (Safari < 17.4); each subscriber of a deduplicated GET gets its own copy of `data`.
- `/auth`, `/react`: `getSession()` returns one stable `loading` object before `initializeAuth` (React looped); hooks keep stable subscriptions; `useSession` follows a provider installed after its first render; the first recorded sign-in keeps a draft saved before the redirect.
- `/tracing`: a hidden page sends the newest spans first in one keepalive request (a closing tab keeps them), then flushes the rest; `pagehide` sends what fits one keepalive request and counts the rest (`droppedOnUnload`); the sampler description matches Go's `%g`.
- `/metrics`: instruments created before `initializeCore` record once it has run.
- `/storage`: a write that fails (storage full) is read back for the rest of the page, and the last saved value stays for a reload.
- `/i18n`: a namespace registered during a locale change loads the new locale; `/logging`: `Map` and `Set` keep their contents.
- `@bcbp-solutions-fzc-llc/eslint-plugin`: `no-identity-headers` sees computed `['headers']`; the import rules see template-literal `require` / `import()`.

[Unreleased]: https://github.com/BCBP-SOLUTIONS-FZC-LLC/platform-reactcommon/compare/v1.0.0-alpha.12...HEAD
[1.0.0-alpha.12]: https://github.com/BCBP-SOLUTIONS-FZC-LLC/platform-reactcommon/compare/v1.0.0-alpha.11...v1.0.0-alpha.12
[1.0.0-alpha.11]: https://github.com/BCBP-SOLUTIONS-FZC-LLC/platform-reactcommon/compare/v1.0.0-alpha.10...v1.0.0-alpha.11
[1.0.0-alpha.10]: https://github.com/BCBP-SOLUTIONS-FZC-LLC/platform-reactcommon/compare/v1.0.0-alpha.9...v1.0.0-alpha.10
[1.0.0-alpha.9]: https://github.com/BCBP-SOLUTIONS-FZC-LLC/platform-reactcommon/compare/v1.0.0-alpha.8...v1.0.0-alpha.9
[1.0.0-alpha.8]: https://github.com/BCBP-SOLUTIONS-FZC-LLC/platform-reactcommon/compare/v1.0.0-alpha.7...v1.0.0-alpha.8
[1.0.0-alpha.7]: https://github.com/BCBP-SOLUTIONS-FZC-LLC/platform-reactcommon/compare/v1.0.0-alpha.6...v1.0.0-alpha.7
[1.0.0-alpha.6]: https://github.com/BCBP-SOLUTIONS-FZC-LLC/platform-reactcommon/compare/v1.0.0-alpha.5...v1.0.0-alpha.6
[1.0.0-alpha.5]: https://github.com/BCBP-SOLUTIONS-FZC-LLC/platform-reactcommon/compare/v1.0.0-alpha.4...v1.0.0-alpha.5
[1.0.0-alpha.4]: https://github.com/BCBP-SOLUTIONS-FZC-LLC/platform-reactcommon/compare/v1.0.0-alpha.3...v1.0.0-alpha.4
[1.0.0-alpha.3]: https://github.com/BCBP-SOLUTIONS-FZC-LLC/platform-reactcommon/compare/v1.0.0-alpha.2...v1.0.0-alpha.3
[1.0.0-alpha.2]: https://github.com/BCBP-SOLUTIONS-FZC-LLC/platform-reactcommon/compare/v1.0.0-alpha.1...v1.0.0-alpha.2
[1.0.0-alpha.1]: https://github.com/BCBP-SOLUTIONS-FZC-LLC/platform-reactcommon/releases/tag/v1.0.0-alpha.1
