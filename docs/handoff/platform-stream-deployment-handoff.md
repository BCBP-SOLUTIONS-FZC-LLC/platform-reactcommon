# Handoff to Platform: deploying streamed responses (`ApiClient.stream`)

From: platform-reactcommon (the browser SDK) · To: Platform (gateway, CloudFront/WAF) and Platform observability (the Tier 1 Collector) · Status: **to be used at deployment**, in every environment that serves the new SDK (first release: `1.0.0-alpha.12`).

Nothing in the SDK repository can test a real CloudFront, WAF, gateway or Collector, so this is a checklist for the people who run them. Two things must be true before mfe-drafting ships on the new SDK: the **streaming path** works (Part A) and the **Collector keeps the two new metrics** (Part B). Part C is the order.

## What changed in the browser

`ApiClient.stream` reads a POST `text/event-stream` response frame by frame: Retrieval & Generation's answers and section drafts (`POST /api/v1/answers`, `/sections/drafts`, `/artefacts/{id}/sections/{ref}/regenerate`). A response can stay open for minutes.

| Fact | Value |
|---|---|
| Request | POST with the user's bearer token to the page origin's `/api/*`; `Accept: text/event-stream, application/problem+json`. No identity headers (the gateway injects them). |
| Before the first byte | The same pipeline as any call: token, 401 refresh, deadline (`firstByteTimeoutMs`, default `api.timeoutMs`, 35 s), retries only if the caller opts in for POST. |
| After the first byte | No retry, no total deadline. |
| Idle limit | **45 s with no bytes** ends the stream with a `TimeoutError`. The server must send a heartbeat comment (`: heartbeat`) at least every 15 s. R&G does. |
| Bounds | A frame over 1 MiB or a stream over 16 MiB ends the stream with a synthetic 502. |
| Refusals | A non-2xx answer is a normal `application/problem+json` body (401, 403, 429, 5xx); the gateway's own denials stay problem+json. |

## Part A: the streaming path (Platform, per environment)

Verify each hop. These are requirements, not facts about any environment.

| Hop | Requirement |
|---|---|
| CloudFront `/api/*` | `CachingDisabled`, so no compression or caching touches the body. No Lambda@Edge or CloudFront Function that reads the response body. Origin response timeout above the 15 s heartbeat gap (it is per packet, not for the whole response). |
| WAF | Does not inspect or buffer response bodies. Request body limit fits the longest `user_prompt` plus `review_context`. |
| Gateway (Envoy) | On these routes: `timeout: 0s` (no total cut-off) and an `idle_timeout` above 45 s. No response buffering or compression filter on `text/event-stream`. `jwt_authn` and `ext_authz` run before the first byte, as for any route. |
| Draft routes (R-3, A-6) | CloudFront and the gateway must not cut these two routes before **50 s** to the first byte: the client waits 45 s (`firstByteTimeoutMs: 45_000`, because R&G's deadline on them is 40 s). R-2's deadline is 12 s; it uses the 35 s default. The gateway's `timeout: 0s` above already satisfies this; do not set a shorter route timeout. Figures are R&G's (reply to Frontend, 2026-12-18); its own request timeout is 120 s. |
| Service | `Cache-Control: no-cache`, `X-Accel-Buffering: no`, heartbeat at least every 15 s (R&G does all three). |

### The check

Run it from a terminal against the environment's public origin (CloudFront), not against the service directly, so every hop is on the path. Use a test token from your own sign-in; do not paste it into tickets or logs.

```bash
curl -N -sS -i \
  -H 'accept: text/event-stream' \
  -H 'content-type: application/json' \
  -H "authorization: Bearer $TOKEN" \
  -d '{…R&G request body…}' \
  https://<environment origin>/api/v1/answers
```

| You see | Meaning | Action |
|---|---|---|
| Headers, then `event:` / `data:` lines printing as they are produced, `: heartbeat` about every 15 s | Pass | Record the date and environment below |
| Nothing for a long time, then everything at once | A hop buffers the body | Find it: CloudFront behaviour (compression, a function), WAF, then Envoy filters |
| The stream ends at a fixed time (30 s, 60 s, …) | A total or idle timeout on a hop | Raise it on that hop (Envoy route `timeout`, CloudFront origin response timeout) |
| 502/504 as HTML | A hop answered with its own page | Check the CloudFront custom error responses: `/api/*` must not map errors to `index.html` |
| 401/403 `application/problem+json` | Token or entitlement, not the path | Use a valid test token |

Also check one refusal (an expired token) returns `application/problem+json`, not HTML, on the same path.

Pass record (fill in at deployment):

| Environment | Date | By | Result |
|---|---|---|---|
| | | | |

## Part B: the Collector allowlist (Platform observability)

The SDK sends two new metrics in the same OTLP batch as the other `platform_web_*` metrics. They are ratified (platform-gincommon v2.12.0, platform-fastapicommon #110):

| Metric | Type | Labels |
|---|---|---|
| `platform_web_http_stream_duration_seconds` | histogram (`web_stream` buckets, 1 to 300 s) | `route`, `outcome` (`success`, `error`), `mfe` |
| `platform_web_http_stream_failures_total` | counter | `route`, `reason` (`aborted`, `idle_timeout`, `network`, `limit`), `mfe` |

The browser's `/otel` is unauthenticated, so the Tier 1 gateway Collector **drops every `platform_web_*` name it does not list**. If the deployed copy was built before these names, the browser still sends them and nothing reaches Mimir, with no error on the browser side.

1. Open the deployed gateway configuration and find every place that lists the `platform_web_*` names. The reference file has five (`examples/collector/gateway.yaml`: the metric-name filter and the four statements that keep, clean and limit attributes, each with the same alternation).
2. Add `platform_web_http_stream_duration_seconds` and `platform_web_http_stream_failures_total` to each alternation. Easiest: diff your configuration against `examples/collector/gateway.yaml` at the SDK release you deploy, and take the whole file's metric rules.
3. Confirm the registry's labels (`route`, `outcome`, `reason`, `mfe`) are in the label allowlist. They are, if your copy already carries the other seven names.
4. Reload the gateway Collectors. The aggregator needs no change (the routing key is the stream, not the name).

Verify after the release is live and a real draft has run in a browser (the `curl` check does not emit browser metrics):

```promql
sum by (outcome) (rate(platform_web_http_stream_duration_seconds_count[15m]))
sum by (reason)  (rate(platform_web_http_stream_failures_total[15m]))
```

Both should return series with `mfe` set. No data after a draft ran means the allowlist (step 2) or the aggregator is dropping them: check the gateway Collector's own logs and refused/dropped-point metrics.

The dashboard row and recording rules are in the SDK repository (`monitoring/grafana/platform-web.json`, `monitoring/prometheus/platform-web.rules.yml`); import them with the other `platform_web` rules. The SDK ships no alert for streams.

## Part C: order

1. Part B first (the Collector keeps the names), in every environment. Harmless before the SDK ships.
2. Part A in each environment that will serve mfe-drafting.
3. Release `1.0.0-alpha.12`. web-shell upgrades first, then mfe-drafting (an older shell has no `stream`).
4. After the first real drafts: the two PromQL checks in Part B.

## Contacts and sources

| What | Where |
|---|---|
| Wire behaviour, bounds | `docs/lld/platform-reactcommon-lld.md` §5.4.1, §8.1 |
| CloudFront and gateway requirements (the source of Part A) | `examples/cloudfront/README.md`, "Streaming responses on `/api/*`" |
| Reference Collector | `examples/collector/gateway.yaml`, `examples/collector/README.md` |
| Why the two metrics and their names | `docs/handoff/gincommon-stream-metrics-handoff.md` |
