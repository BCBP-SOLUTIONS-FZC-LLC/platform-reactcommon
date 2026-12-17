# Handoff to platform-gincommon and observability governance: two Tier 1 metrics for streamed API responses

| | |
|---|---|
| From | `platform-reactcommon` (`@bcbp-solutions-fzc-llc/frontend-sdk`; `ApiClient.stream` shipped to `main` in PR #82, unreleased after `1.0.0-alpha.11`) |
| To | `platform-gincommon` (the registry, `internal/obsregistry/registry.json`; re-vendored by `platform-fastapicommon`), observability governance (Registry Ratification Requirement) |
| Date | 2026-12-18 |
| Extends | [`docs/observability/tier1-ratification.md`](../observability/tier1-ratification.md): the seven `platform_web_*` metrics already submitted become nine |
| Asks | Ratify two metrics, one bucket preset, and one wording change to an existing entry of ours. No server value and no existing metric of another service changes |
| Blocks | Binding `httpStream` in the SDK's `/metrics` (design doc step 15); nothing else here |

## Why

The browser SDK has a new call type, `ApiClient.stream`: a POST whose `text/event-stream` body is read frame by frame (Retrieval & Generation's AI answers and section drafts). It can stay open for minutes. The existing `platform_web_http_client_duration_seconds` ends when the **response headers** arrive, so it says nothing about how long a stream ran or how it ended, and a draft that dies halfway looks like a fast success. The SDK already records the end of every stream through an internal hook (`httpStream`) with five outcomes; the hook is a no-op until the names below are ratified. **We will not emit provisional names.**

## What we ask you to ratify

Both follow the pair we already proposed for ordinary calls (`…_duration_seconds` + `…_failures_total`), so dashboards and rules can treat them alike. Full entries, in your `registry.json` schema, are in [`monitoring/registry/platform-web.proposal.json`](../../monitoring/registry/platform-web.proposal.json); the readable form is [`tier1-proposal.md`](../observability/tier1-proposal.md) (generated).

### 1. `platform_web_http_stream_duration_seconds`

| | |
|---|---|
| Type, unit | histogram, seconds |
| Buckets | new preset `web_stream`: 1, 2, 5, 10, 20, 30, 45, 60, 90, 120, 180, 300 |
| Labels (after `domain`, `service`, `environment`) | `route`, `outcome`, `mfe` |
| `outcome` | the existing label, subset `success` and `error` |
| Meaning | Wall time of one streamed response from its first byte (the response headers) to the end of the body. `success`: the stream ended as the server finished it. `error`: it ended abnormally (idle timeout, dropped connection, a size limit). A stream the caller cancelled is **not** recorded here |
| Cardinality | `route` (streaming routes only, a handful) × `outcome` (2) × `mfe` (≤ 100); 12 buckets |
| Tier | `platform` (every domain's web shell streams the same way, as for the existing `platform_web_*`) |

### 2. `platform_web_http_stream_failures_total`

| | |
|---|---|
| Type | counter |
| Labels (after the required ones) | `route`, `reason`, `mfe` |
| `reason` | per-metric enum `aborted`, `idle_timeout`, `network`, `limit` (the existing `reason` label: fixed per-metric enum, snake_case) |
| Meaning | A streamed response that did not end as the server finished it. `aborted`: the caller cancelled it, or the user signed out or switched workspace. `idle_timeout`: nothing arrived for the SDK's idle limit (45 s by default; the server sends a `: heartbeat` every 15 s). `network`: the connection dropped below HTTP. `limit`: a frame over 1 MiB or a stream over 16 MiB |
| Cardinality | `route` × `reason` (4) × `mfe` (≤ 100), sparse |
| Rule of use | `aborted` is expected and excluded from error ratios, as for `platform_web_http_client_failures_total` |

### 3. The mapping the SDK will use

| SDK outcome (`httpStream`) | `…_duration_seconds` | `…_failures_total` |
|---|---|---|
| `complete` | `outcome="success"` | none |
| `idle_timeout`, `network`, `limit` | `outcome="error"` | `reason` = the same word |
| `aborted` | none | `reason="aborted"` |

A refusal **before** the first byte (a 4xx or 5xx problem) is an ordinary call and keeps its place in `platform_web_http_client_duration_seconds` and `…_failures_total`.

### 4. One wording change to our own entry

`platform_web_http_client_duration_seconds` now says that for a streamed response the measurement ends when the headers arrive and the body is measured by the new histogram. This is in our proposal entry (already submitted, `proposed`); nothing in the registry today changes.

### 5. Bucket preset `web_stream`

`request_duration` stops far below a draft's length and `dependency_request` is shaped for dependency loads. A draft streams for seconds to minutes (the SDK sets no total deadline; its idle limit is 45 s). `web_stream` (1 to 300 s) keeps the p95 of a normal draft and of a slow one in separate buckets. If you would rather widen an existing preset than add one, say so: the SDK does not depend on the bucket values.

## What we already checked

| Check | Result |
|---|---|
| `pnpm metrics:proposal`: the candidate registry (your `registry.json` at our pinned commit plus this proposal) with `metricslint registry` | 124 metrics, 30 labels, valid |
| `metricslint check -strict` over a sample scrape of every proposed metric with every allowed label value | passes (9 metrics) |
| `metricslint refs`: the dashboard and the rules reference only registered or proposed metrics | passes |
| Our own tests (`test/unit/monitoring`): every proposed metric is on a dashboard and in a rule; its per-metric enums equal the values the SDK's instrument port records; rules on proposed metrics sit in `*.proposed` groups | pass |

Added with this handoff: two dashboard panels ("Streams that did not end as the server finished them, by reason", "Stream length (p95)") and three recording rules (`platform_web:http_stream_failures:rate5m`, `…http_stream_error_ratio:rate5m`, `…http_stream_duration_seconds:p95_15m`) in `*.proposed` groups. The reference Collector (`examples/collector/gateway.yaml`) allowlists the two names; a deployed Collector's allowlist needs the same entry once the names are ratified. We propose **no alert** yet: there is no traffic to set a threshold from.

## What we ask of each of you

| Who | Action |
|---|---|
| Observability governance | Decide the names, the `web_stream` preset (or an existing one), and that `outcome` keeps its fixed three values with each metric declaring its subset (we use `success`, `error`) |
| `platform-gincommon` | Merge the two entries and the preset into `internal/obsregistry/registry.json` once ratified (the entries are in your schema and merge as-is); `platform-fastapicommon` re-vendors it |
| `platform-reactcommon` (us) | `pnpm contracts:sync --update-pins`, then bind `httpStream` in `/metrics` to the ratified names, test that it emits (the per-metric enums are already pinned to the port by a test) and move the entries' status as governance's process requires |

If governance renames a metric or changes an enum, the SDK change is confined to `/metrics`; the `httpStream` hook and its five outcomes stay.

## Not asked

- No `method` label: streams are POSTs in practice, and a `method` label would only multiply series.
- No bytes or frame-count metric: no consumer needs one yet.
- No alert or SLO. Once the first environment has stream traffic we will propose a stream-error-ratio SLO from the recorded data.

## Contact

Frontend platform (`platform-reactcommon`). Related: [`tier1-ratification.md`](../observability/tier1-ratification.md), [LLD §15](../lld/platform-reactcommon-lld.md#15-open-items), the `ApiClient.stream` entry in [`CHANGELOG.md`](../../CHANGELOG.md).
