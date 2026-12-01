---
'@bcbp-solutions-fzc-llc/frontend-sdk': minor
---

/config: `auth`, `remotes` and `appUpdate` may be left out of runtime.json (a host page that never signs in, loads no remote or polls no update), and `auth.idleTimeoutMs`, `auth.redirectPath`, `remotes.loadTimeoutMs`, `remotes.retries` and `appUpdate.pollIntervalMs` now default (30 min, `/auth/callback`, 10 s, 2, 5 min). `RuntimeConfig` is unchanged: it is always fully populated.
