---
'@bcbp-solutions-fzc-llc/frontend-sdk': minor
---

/metrics: `initializeMetrics` binds the instrument port to the Tier 1 `platform_web_*` metrics ratified in platform-gincommon v2.12.0 (HTTP client and stream durations and failures, remote loads, errors), and `startWebVitals()` reports the Core Web Vitals through the new `web-vitals` dependency. Nothing is recorded before `initializeMetrics`, after `shutdownMetrics`, or without telemetry consent. /core: `DOMAINS` (and the `Domain` type) gain `llm` and `commercial`, the registry domains the contracts sync now carries.
