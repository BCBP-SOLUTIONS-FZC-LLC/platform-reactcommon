---
'@bcbp-solutions-fzc-llc/frontend-sdk': minor
---

/http: `ApiClient.stream()` reads a `text/event-stream` response frame by frame (a POST such as R&G's `/v1/sections/drafts`): the `post()` pipeline up to the first byte, then no retry, no total deadline and an idle timeout. /problem: `parseProblemBody`. /testing: `mockSse`.
