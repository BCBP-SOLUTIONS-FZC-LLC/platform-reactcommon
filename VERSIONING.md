# Versioning and releases

This repository publishes three **npm packages** consumed by the platform's web shell and its remotes:
- `@bcbp-solutions-fzc-llc/frontend-sdk`;
- `@bcbp-solutions-fzc-llc/webpack-preset`;
- `@bcbp-solutions-fzc-llc/eslint-plugin`.

They always share **one version** (changesets `fixed` group). They're released with a **Git tag** `vX.Y.Z` and a GitHub Release carrying the package tarballs, and described in the root [CHANGELOG.md](CHANGELOG.md), one history for all three ([Keep a Changelog](https://keepachangelog.com/en/1.1.0/)). Changesets decide the version bump only; they don't write changelogs.

Nothing here is deployed: what's versioned is the packages and the contract they give the shell and remotes (API, `runtime.json`, wire behaviour, storage keys). This document follows the same SemVer / tag / maintainer-process layout as the platform services' `VERSIONING.md` (for example iam-org-membership's), adapted to npm packages.

## Semantic versioning (SemVer)

We use [SemVer 2.0.0](https://semver.org/): `MAJOR.MINOR.PATCH` (e.g. `1.2.3`). The bump is declared per change in a `.changeset/*.md` file (`pnpm changeset`). The release takes the largest bump among the pending changesets, and applies it to all three packages.

| Bump | When you change | Examples |
|------|------------------|----------|
| **MAJOR** | Breaking change in the **public** API or behaviour | Removed or renamed export from a subpath; changed function signature or type; removed subpath; a `runtime.json` key that becomes required or stricter; changed wire behaviour consumers rely on (headers sent, error classes thrown); a stricter lint rule in `configs.recommended`; a narrower `platformShared` version range |
| **MINOR** | New backward-compatible capability | New subpath or export; new optional `runtime.json` key with a default; new hook; new lint rule outside `configs.recommended`; new `RequestOptions` field |
| **PATCH** | Backward-compatible fix | Bug fix, performance, a contract re-sync that changes no public type, docs-only correction of published behaviour |

### What counts as public API

| In scope (SemVer applies) | Out of scope (may change without MAJOR) |
|---------------------------|----------------------------------------|
| Every export of the 17 SDK subpaths, as recorded in [`packages/frontend-sdk/api/*.api.md`](packages/frontend-sdk/api/) (api-extractor; CI fails on an unreviewed change) | `src/internal/*` and anything not exported from a subpath's `index.ts` |
| The subpath list itself (the exports map) and the package root throwing | Test seams (`set*InternalsForTests`, `resetRuntimeForTests`) |
| The `runtime.json` schema (keys, defaults, validation), see [LLD §12.1](docs/lld/platform-reactcommon-lld.md#121-runtimejson) | The `PlatformRuntime` object's shape on `globalThis` (shared only between compatible copies: the same major, or for a pre-release the same version) |
| Wire behaviour: headers sent and withheld, the RFC 9457 parsing, the reserved browser-storage keys | `contracts/` and `src/internal/generated/` files (generated; their **effects** on public behaviour are in scope) |
| `@bcbp-solutions-fzc-llc/webpack-preset` exports and the `platformShared` map | `examples/`, `scripts/`, `.github/` |
| `@bcbp-solutions-fzc-llc/eslint-plugin` rule names, options and `configs.recommended` | Log message wording (the catalogue in the LLD is informative) |
| Telemetry field names and the metric names the SDK emits once ratified | `/testing` internals (its exports are in scope: `createTestPlatform`, `mockApi`, `mockProblem`, `renderMetricInventory`) |

Import **subpaths** only (`@bcbp-solutions-fzc-llc/frontend-sdk/http`). The root and deep paths are not API (`@bcbp-solutions-fzc-llc/eslint-plugin` reports both).

**Retired names are never reused.** A name the SDK stopped using keeps meaning "old", so a new feature never takes it over:

| Retired | Since | Why it stays retired |
|---|---|---|
| A remote's bare container global (`<name>`) | `1.0.0-alpha.4` (now `__platform_mfe_<name>`) | An older remote still defines it; reusing it would let the new SDK read an old container |
| Unprefixed `/storage` keys (`<realm>:<appId>:<key>`, `trial:<uuid>:<appId>:<key>`) | `1.0.0-alpha.4` (now under `@bcbp-solutions-fzc-llc/frontend-sdk:storage:`) | `clearAllAppStorage()` still removes them on sign-out, so a value from before the upgrade never outlives it |
| The `@platform/*` package scope | Before `1.0.0-alpha.1` | Owned by a third party on npmjs.com (see *Why this scope*) |

### Module Federation and versions

The shell provides the SDK to every remote as a **strict singleton** shared under `^<MAJOR>.0.0-0` (`@bcbp-solutions-fzc-llc/webpack-preset`). So:
- **Across majors:** a remote built for another major fails share negotiation. The failure stays in its `RemoteBoundary`, never breaking the shell. A MAJOR therefore means rebuilding the shell and every remote together.
- **Within a major:** remotes run against **the shell's** SDK version. A remote requires `^<the SDK version it was built against>` (`sharedFor('remote')`), so a remote built on `1.4.0` is refused by a shell on `1.3.x`: the failure stays in its `RemoteBoundary` at share negotiation, never a missing export at run time. Rules: **upgrade the shell first**, then the remotes; **roll the shell back** only to an SDK at or above the newest one any deployed remote was built against.
- **React and the OTel API** are shared the same way, with the ranges in `platformShared` (`react`/`react-dom` `^19.0.0`, `@opentelemetry/api` `~1.10.0`). Narrowing any of them is a MAJOR.

### Supported React versions

**One React major: React 19** (`^19.0.0`, peer and shared range alike).

- **Why one major.** A page runs exactly one React: the shell's, shared to every remote as a strict singleton. A range spanning two majors would let a remote built and tested on one major run on a shell of the other, where it fails inside the page: React 19 removed `ReactDOM.render`, string refs, legacy context and `defaultProps` on function components, and form actions, `use()` and ref-as-a-prop don't exist in React 18. With one major, a remote on the wrong major is refused at share negotiation and shows its `RemoteBoundary` fallback (`reason=incompatible`).
- **Tested at both ends.** CI runs everything on the lockfile's newest 19.x, and the `react-floor` job reruns the typecheck, the unit suite, the build and the example checks on **React 19.0.0** and `@types/react` 19.0.0 (`pnpm run test-react-floor`). The floor of the range is a tested claim.
- **Moving to a new major (policy).** Support the next major alongside the current one only for a stated, dated window:
  1. A minor release widens the range to both majors. Remotes build and test against both (the floor job gains a leg for each).
  2. The shell upgrades once every deployed remote passes on the new major.
  3. A MAJOR release narrows the range to the new major and drops the old one.
- **History.** Until `1.0.0-alpha.1` the range was `^18.3.0 || ^19.0.0`, but nothing ran on React 18, and the reference shell and remote already needed 19 (form actions). It was narrowed during the alpha, when narrowing costs nothing: no frontend is deployed, and the only one in development is on 19.

**ESLint:** `@bcbp-solutions-fzc-llc/eslint-plugin`'s peer range is `^9.0.0 || ^10.0.0`. CI runs ESLint 10 (the lockfile's), and the `eslint-9` job reruns the plugin's tests on ESLint 9 (`pnpm run test-eslint-9`).

### Guarantees

- **Pre-release `1.0.0-alpha.N` (current).** The repository is in changesets pre mode (`alpha`), so every release is `1.0.0-alpha.N`, whatever the bump:
  - a breaking change bumps `N` and is listed in the CHANGELOG;
  - nothing is deployed, and the shell and remotes upgrade together;
  - the shell shares the SDK under `^1.0.0-0`, and each remote requires `^<the SDK version it was built against>` (for example `^1.0.0-alpha.4`, which accepts later alphas and every `1.x`);
  - two SDK copies on one page share the `PlatformRuntime` only when they are the same alpha (`1.0.0-alpha.3` next to `alpha.4` each keep their own, as two majors would): a remote that bundled the SDK by mistake does not see the shell's identity or session;
  - **`1.0.0-alpha.4`** (released 2026-11-05) has breaking changes that need the shell and every remote rebuilt and deployed **together**: a remote's container global is `__platform_mfe_<name>` (an alpha.3 remote defines the bare name, which the alpha.4 SDK does not read), `/storage` keys move under the SDK's prefix, the shell's CSP `form-action` must allow the IdP origin (sign-out is a form POST), a Tier 3 metric takes at most 8 labels, and `no-raw-storage` / `no-unsafe-html` report more. Each entry in the CHANGELOG says how to upgrade.
  - **`1.0.0-alpha.5`** (released 2026-11-05) adds the optional `auth.signInUrl` to `runtime.json`; not breaking. The shell upgrades first, since a remote built against it requires `^1.0.0-alpha.5`.
  - **`1.0.0-alpha.6`** (released 2026-11-05) adds the optional `runtime.json` `environment` (one shell build for every environment), `formatDate` calendar dates, `warn` / `error` on the console while logging is off; not breaking. The shell upgrades first; a deployed `runtime.json` sets `environment` only once its page runs `alpha.6`.
  - **`1.0.0-alpha.7`** (released 2026-11-24) is **breaking**: `x-auth-time` is a forbidden request header, `GATEWAY_DENY_CODES` follows AuthZ Enrichment's order and adds `DENY_MEMBER_SUSPENDED`, and `anonymous { login-required }` can come without a workspace. It also re-checks a saved trial workspace with PUB-1 before each sign-in and adds `switchWorkspace(w, { prompt: 'login' })`. The shell upgrades first.
  - **`1.0.0-alpha.8`** (released 2026-11-25): a shell's `WorkspaceResolver` must throw on anything that is not a PUB-1 resolve response (the reference shell does); not breaking. The shell upgrades first.
  - **`1.0.0-alpha.9`** (released 2026-11-25): a saved paid workspace whose realm was deleted is re-checked with PUB-1 after a Keycloak probe; `signInAgain({ prompt })`; `/testing`'s `mockApi` answers realm discovery documents; not breaking. The shell upgrades first.
  - **`1.0.0-alpha.10`** (released 2026-11-25): `useRefreshSessionContext` and the shell's optional `refreshContext`, `<Writable>`, and the `navigate()` contract (a shell's navigator routes by the path); not breaking. The shell upgrades first.
  - **`1.0.0-alpha.11`** (released 2026-12-04): the operator workspace (`auth.operatorRealm`, `useIsOperator`), `openEventStream`, an anonymous `ApiClient`, `ProblemError.retryAfterSeconds`, optional `auth` / `remotes` / `appUpdate` blocks in `runtime.json`; not breaking for a tenant deployment. An older SDK refuses the new config keys, so the shell upgrades first.
  - **`1.0.0-alpha.12`** (released 2026-12-18): `ApiClient.stream` (a POST `text/event-stream` response read frame by frame; no retry after the first byte, an idle timeout, sign-out ends it), `parseProblemBody`, `mockSse`, the Tier 1 `platform_web_*` metrics bound by `initializeMetrics` with `startWebVitals`, and the `llm` and `commercial` domains; not breaking. The shell upgrades first, then mfe-drafting; a deployed Collector's metric allowlist needs the two stream names.
  - **`[Unreleased]`:** tests and docs only so far.
- **MAJOR `1` (from `1.0.0`, cut with the first end-to-end environment):** we avoid breaking changes within `1.x`. When one is required, we release `2.0.0` and document the migration in the CHANGELOG.
- **MINOR:** safe to upgrade without code changes unless you opt into new features (shell first, see above).
- **PATCH:** drop-in replacement; upgrade recommended for security fixes.
- **No `0.x`:** the packages start at `1.0.0-alpha.0`, never `0.y.z`. A caret range on `0.x` pins the minor, which under `strictVersion` would break every remote on each minor release (design doc §C3 "Versioning").

### Recorded exceptions

None. During the alpha, breaking changes are expected and recorded in the CHANGELOG. For example, `RuntimeConfigSchema`'s type became `z.ZodMiniType` in the change that moved the config schema to `zod/mini`. Exceptions start being recorded here from `1.0.0`.

## Supported releases

| Version | Status | Supported until |
|---------|--------|-----------------|
| `1.0.0-alpha.N` | **Current** pre-release line: latest release `1.0.0-alpha.12` (2026-12-18) (first tag: `v1.0.0-alpha.1`; `1.0.0-alpha.0` was never released) | Until `1.0.0` |
| `[Unreleased]` | What the next release contains: [CHANGELOG.md § Unreleased](CHANGELOG.md#unreleased) | — |
| `1.x` | Planned, from `1.0.0` | Active once released |

| Release | Dist-tag | Released |
|---|---|---|
| `v1.0.0-alpha.1` · `alpha.2` | `alpha` | 2026-11-03 |
| `v1.0.0-alpha.3` | `alpha` | 2026-11-04 |
| `v1.0.0-alpha.4` (breaking) · `alpha.5` · `alpha.6` | `alpha` | 2026-11-05 |
| `v1.0.0-alpha.7` (breaking) | `alpha` | 2026-11-24 |
| `v1.0.0-alpha.8` · `alpha.9` · `alpha.10` | `alpha` | 2026-11-25 |
| `v1.0.0-alpha.11` | `alpha` | 2026-12-04 |
| `v1.0.0-alpha.12` | `alpha` | 2026-12-18 |

**`1.0.0` is not cut yet, by design.** It waits for the first end-to-end environment. Before it:
- staging validation on real AWS and Keycloak (the integrated stack emulates AWS);
- the gateway issues 3, 9 and 14 and the cold-start P-35 503 (integrated report Issue 12) settled with Platform and IAM;
- `pnpm changeset pre exit`.

LLD §15 tracks each of them.

When a new **MAJOR** line ships, the previous major receives **security fixes only** for six months after the new major's release ([SECURITY.md](SECURITY.md)).

## Consume a release

### Install

The packages are published to **GitHub Packages** (the npm registry at `npm.pkg.github.com`), under the organisation's scope:

| Package | For |
|---|---|
| `@bcbp-solutions-fzc-llc/frontend-sdk` | the shell and every remote |
| `@bcbp-solutions-fzc-llc/webpack-preset` | their builds (dev dependency): webpack 5, or Rspack 2 / Rsbuild 2 through its `/rspack` and `/rsbuild` entry points |
| `@bcbp-solutions-fzc-llc/eslint-plugin` | their lint (dev dependency) |

**Why this scope.** GitHub Packages accepts only packages scoped to the GitHub organisation that owns the repository. The earlier `@platform` name couldn't be used anywhere: on npmjs.com the `platform` organisation belongs to a third party (it publishes `@platform/ts`, `@platform/cli`, …). Any install that resolved `@platform/*` from the public registry could therefore have received someone else's code.

**Setup in a consuming repository.** Add an `.npmrc` that maps the scope, so these packages never resolve from the public registry, and authenticate with a token that has `read:packages`:

```ini
@bcbp-solutions-fzc-llc:registry=https://npm.pkg.github.com
//npm.pkg.github.com/:_authToken=${NODE_AUTH_TOKEN}
```

- **Developers:** a classic personal access token with `read:packages` (and SSO-authorised for the organisation), exported as `NODE_AUTH_TOKEN`. Alternatively, `gh auth token` after `gh auth refresh -s read:packages`.
- **GitHub Actions:** `NODE_AUTH_TOKEN: ${{ secrets.GITHUB_TOKEN }}` with `permissions: packages: read`. On each package's settings page (*Manage Actions access*), give the consuming repository read access once.

```bash
pnpm add @bcbp-solutions-fzc-llc/frontend-sdk@1.0.0-alpha.12
pnpm add -D @bcbp-solutions-fzc-llc/webpack-preset@1.0.0-alpha.12 @bcbp-solutions-fzc-llc/eslint-plugin@1.0.0-alpha.12
```

| Pin style | Use when |
|-----------|----------|
| Exact `X.Y.Z-alpha.N` | During the alpha: breaking changes bump `N` |
| `^X.Y.Z` | From `1.0.0` (strict SemVer) |
| The same version for all three packages | Always: they're released together, and `@bcbp-solutions-fzc-llc/webpack-preset` / `@bcbp-solutions-fzc-llc/eslint-plugin` embed facts about the SDK of the same version (its subpaths, the share range, the forbidden headers); the preset's `SdkVersionPlugin` fails a build whose installed SDK differs |

### Tag scheme

| Git tag | npm version | Dist-tag | GitHub Release |
|---|---|---|---|
| `v1.0.0-alpha.N` | `1.0.0-alpha.N` | `alpha` | Pre-release |
| `v1.0.0-rc.N` | `1.0.0-rc.N` | `rc` | Pre-release |
| `vX.Y.Z` | `X.Y.Z` | `latest` | Release |

`publish:check` derives the dist-tag from the version, so `pnpm add @bcbp-solutions-fzc-llc/frontend-sdk` never installs a pre-release by accident. There are no floating tags (`v1`, `v1.2`): pin an exact version (below) and let the lockfile hold it. A published version is never overwritten.

### Verify what you install

**Provenance.** Each tarball has a GitHub build-provenance attestation from the release workflow:

```bash
npm pack @bcbp-solutions-fzc-llc/frontend-sdk@1.0.0-alpha.12
gh attestation verify bcbp-solutions-fzc-llc-frontend-sdk-1.0.0-alpha.12.tgz --repo BCBP-SOLUTIONS-FZC-LLC/platform-reactcommon
```

The same tarballs are attached to the GitHub Release, with Cosign-signed `checksums.txt` (see *Verifying a release* in the [README](README.md#cutting-a-release)).

### Upgrade a shell and its remotes

1. Read the version's CHANGELOG section: a **Breaking** entry says what to change and whether the shell and remotes must upgrade together.
2. Upgrade all three packages to the same version in each app (`SdkVersionPlugin` fails a build that mixes them).
3. **Shell first:** deploy the shell on the new SDK, then the remotes built against it. A remote built on a newer SDK than the shell's is refused at share negotiation and shows its boundary fallback.
4. **Configuration last:** set a new `runtime.json` key only once the pages run the version that knows it (an older SDK refuses the unknown key).
5. **Roll back** the shell only to an SDK at or above the newest one any deployed remote was built against.

Per-version steps: README § [Upgrading between alpha versions](README.md#11-upgrading-between-alpha-versions).

## Publishing

`release.yml`'s `npm-publish` job publishes, after every gate has passed on the tag:

1. **What ships:** the tarballs the `package` job packed once, which `smoke` tested and `publish:check` validated (scope, registry, repository link, `engines.node` `>=22`, a `README.md` in each tarball, one version, no `workspace:` specifiers). `SHA256SUMS`, written when they were packed, is checked before anything is published.
2. **Provenance:** GitHub Packages has no npm provenance, so the job attaches a build-provenance attestation per tarball (`actions/attest-build-provenance`, Sigstore).
3. **Publish:** `npm publish` per tarball with the job's `GITHUB_TOKEN` (`packages: write`) under the dist-tag `publish:check` derived. A version already in the registry is skipped if its integrity equals the tarball's (a re-run after a later failure) and refused otherwise: versions are never overwritten. Afterwards the registry's integrity must equal the tarball's.
4. **Then the GitHub Release** (`publish`), as before. The irreversible registry step comes first, as platform-fastapicommon's PyPI publish does.

**One-time setup** (repository admin):
- Gate the **`npm`** environment (*Settings → Environments*). `npm-publish` refuses to publish unless one of two gates is in place (`.github/scripts/check-npm-environment.sh`): a job that names a missing environment gets an unprotected one created on the spot, so without that check the gate would silently disappear.
  - **Required reviewers** (an approval per release). GitHub offers them for public repositories, and for private ones only on GitHub Enterprise.
  - **The tag gate** (this repository: private, on GitHub Team). The environment accepts only release tags, and a tag ruleset decides who may push them: who may push a `vX.Y.Z` tag is who may publish. There is no separate approval click.
    ```sh
    REPO=BCBP-SOLUTIONS-FZC-LLC/platform-reactcommon
    # 1. npm accepts only release tags
    gh api -X PUT "repos/$REPO/environments/npm" --input - <<'EOF'
    { "deployment_branch_policy": { "protected_branches": false, "custom_branch_policies": true } }
    EOF
    gh api -X POST "repos/$REPO/environments/npm/deployment-branch-policies" -f name='v*.*.*' -f type=tag
    # 2. only repository admins may create, move or delete v* tags
    gh api -X POST "repos/$REPO/rulesets" --input - <<'EOF'
    { "name": "release tags", "target": "tag", "enforcement": "active",
      "conditions": { "ref_name": { "include": ["refs/tags/v*"], "exclude": [] } },
      "rules": [{ "type": "creation" }, { "type": "update" }, { "type": "deletion" }],
      "bypass_actors": [{ "actor_type": "RepositoryRole", "actor_id": 5, "bypass_mode": "always" }] }
    EOF
    # 3. what release.yml checks
    REPO=$REPO bash .github/scripts/check-npm-environment.sh
    ```
    `actor_id` 5 is the repository *Admin* role; list a team (`"actor_type": "Team"`) instead to name the releasers. Under this gate a `workflow_dispatch` from `main` cannot reach `npm` (the environment admits tags only): publish from the tag push, or re-run that run.
- After the first publish, on each package's page (*Package settings*), check that it is linked to this repository (from `repository` in `package.json`), and grant *Actions access* to the repositories that consume it.
- Packages linked to a repository inherit its visibility. **This repository is private, so the packages are private**: installing them needs a token with `read:packages` from someone who can read them, and a consuming repository's workflows need *Actions access* on the package (above). `license` stays `UNLICENSED` while they are private; choose one (platform-fastapicommon publishes as Apache-2.0) before making the repository public. Deleting a version is possible in the UI, but never reuse its number.

Run locally: `pnpm build && bash .github/scripts/pack-packages.sh && pnpm publish:check`. `.github/scripts/npm-publish.sh` takes `DRY_RUN=1`, or `NPM_REGISTRY=<a local registry>` (it was exercised against Verdaccio: a first publish, an idempotent re-run, and a refused different tarball under the same version).

## Maintainer release process

The release workflow (`.github/workflows/release.yml`) automates verification, every CI gate at the tag, signing and the GitHub Release. Your job is to prepare the version commit and push the tag.

1. **Merge** all changes for the release to `main`. Each change to a published package carries a `.changeset/*.md` and a `CHANGELOG.md` entry under `[Unreleased]` (the *Changelog check* workflow enforces both).

2. **Open a release PR** that runs `pnpm run version-packages`:
   ```bash
   pnpm run version-packages   # changeset version (bumps all three, consumes the changesets) + exports:sync
   # exports:sync writes the version into the generated SDK facts (the share range remotes require);
   # without it the release PR fails exports:check
   # CHANGELOG.md: rename [Unreleased] to [X.Y.Z] - YYYY-MM-DD, add an empty [Unreleased] and the compare links
   pnpm install             # if the lockfile changed
   pnpm verify
   ```
   Merge it as `chore(release): vX.Y.Z`.

3. **Create and push an annotated tag on the merge commit.** This triggers the release workflow:
   ```bash
   git tag -a v1.0.0-alpha.1 -m "v1.0.0-alpha.1"
   git push origin v1.0.0-alpha.1
   ```

4. **The release workflow** (triggered by the tag) will:
   - **Verify:**
     - the tag is reachable from `origin/main` (a manual dispatch must start from `main` or the tag);
     - all three package versions equal the tag;
     - `CHANGELOG.md` has the tag's section (`## [1.0.0-alpha.1]`, or the base `## [1.0.0]` for a pre-release tag).
   - **Re-run every CI gate at the tag:** tests with the coverage gate, quality, contracts, package, Trivy, smoke, interop, React floor, ESLint 9 (not `browser` or `collector`).
   - **Publish:** sign `checksums.txt` (tarballs + SBOM) with Cosign, then create the **[GitHub Release](https://github.com/BCBP-SOLUTIONS-FZC-LLC/platform-reactcommon/releases)** with that CHANGELOG section as the release notes. A tag with a pre-release part is marked as a pre-release.

5. **Notify consumers** (the shell and remote teams) with upgrade notes. For a MINOR or MAJOR, say which order to upgrade in (shell first).

**If a release fails:**

| What happened | What to do |
|---|---|
| `Verify`: the package version differs from the tag | The tag was pushed before the release PR merged (or on the wrong commit). Nothing was published: delete the tag (`git push origin :refs/tags/vX.Y.Z`, then locally) and tag the release merge commit |
| A gate fails at the tag | A flaky test: re-run the failed jobs. A real failure, with nothing published yet: fix it on `main`, delete the tag, and tag the commit that contains the fix (the version was never used). Once anything is published, never move or reuse the tag: release a new version |
| `npm-publish` fails after some packages published | Re-run it: a version already in the registry with the same integrity is skipped; a different tarball under that version is refused |
| `publish` (GitHub Release) fails after the registry publish | Re-run the failed jobs: `npm-publish` already succeeded and is not run again (and would skip identical versions if it were) |

**Leaving the alpha (`1.0.0`):**
1. `pnpm changeset pre exit`.
2. `pnpm run version-packages`, which sets `1.0.0`, and the `## [1.0.0]` CHANGELOG section.
3. The release PR and the tag `v1.0.0`, as above.

From then on, releases follow plain SemVer.

### Pre-release tags

| Tag pattern | Meaning |
|-------------|---------|
| `v1.0.0-alpha.N` | The current line: integration with the backends, nothing deployed |
| `v1.0.0-rc.N` | Release candidate for `1.0.0` (enter with `pnpm changeset pre enter rc`); not for production unless approved |

## Compatibility matrix

| platform-reactcommon | React / react-dom | `@opentelemetry/api` | Bundler (preset peers, each optional) | ESLint | Node (build) | TypeScript (types built with) |
|--------------------|-------------------|----------------------|---------------------------------------|--------|--------------|-------------------------------|
| `1.0.0-alpha.N` | `^19.0.0` (tested at 19.0.0 and the newest 19.x) | `~1.10.0` (OTel JS 3) | webpack `^5.100.0` · `@rspack/core` `^2.2.0` · `@rsbuild/core` `^2.2.0` | `^9 \|\| ^10` | `≥ 22` | `6.0` |

The SDK targets evergreen browsers (ES2022), with Trusted Types where the browser supports them. CI runs the browser suite in Chromium, Firefox and WebKit (Playwright `1.64.1`); engine-specific limits are recorded in `test/browser/engine-notes.ts`.

**Tested against** (the integrated stack, `docker-compose.yml`): Keycloak `26.8.1`, Envoy `v1.40.2`, the OTel Collector contrib `0.164.0`, and the IAM services at the pinned commits below. A consumer's own versions of these are not pinned by the packages; these are the versions each release was run against.

**Backend contracts.** Each release is built against backend commits pinned in [`packages/frontend-sdk/contracts/sources.json`](packages/frontend-sdk/contracts/sources.json). When a pin moves, the release notes say so. Currently:

| Source | Pinned at |
|---|---|
| platform-gincommon | `fbf57c5` (v2.3.0, adds the `portal` domain) |
| platform-fastapicommon | `b0fcdfd` (after #50) |
| platform-interop-tests | `194da88` (#11; #10: go-probe `/echo` reports `x-auth-time`) |
| platform-events · platform-pgcommon | `d85f6c8` · `9daebf8` (to build go-probe) |
| iam-authz-enrichment · iam-org-membership | `5404641` (v0.2.0, #46: `api/deny-codes.json`, `DENY_MEMBER_SUSPENDED`, `x-auth-time`) · `98cf517` |

A backend change that alters a contract (a new problem type, deny code, registry domain or metric) reaches the SDK only through a reviewed pin move (`pnpm contracts:sync --update-pins`) and a release.

## Related files

| File | Purpose |
|------|---------|
| [CHANGELOG.md](CHANGELOG.md) | User-facing history per version, for all three packages |
| [`.changeset/`](.changeset/) | Pending changes (`*.md`), `config.json` (the `fixed` group), `pre.json` (alpha pre mode) |
| [README.md](README.md#releases) | Release artefacts, cutting and verifying a release |
| [SECURITY.md](SECURITY.md) | Supported versions for security fixes |
| [`.github/workflows/release.yml`](.github/workflows/release.yml) | Automated release pipeline |
| [`packages/frontend-sdk/package.json`](packages/frontend-sdk/package.json) | Version, exports map, peer ranges |
| [`packages/webpack-preset/package.json`](packages/webpack-preset/package.json) | `platformShared` pins (React, OTel API) |
| [`packages/frontend-sdk/api/`](packages/frontend-sdk/api/) | The public API per subpath (api-extractor): what SemVer applies to |
| [`packages/frontend-sdk/contracts/sources.json`](packages/frontend-sdk/contracts/sources.json) | The backend commits a release is built against |
| [CONTRIBUTING.md](CONTRIBUTING.md) | Changesets, the documentation checklist, branch and commit conventions |
| [ARCHITECTURE.md](ARCHITECTURE.md#schema-lifecycle) | Schema lifecycle: how `runtime.json`, the manifest and the API change |
| [LLD §14](docs/lld/platform-reactcommon-lld.md#14-release-distribution-and-testing) | Release, compatibility per alpha, testing |
| [`.claude/skills/release/SKILL.md`](.claude/skills/release/SKILL.md) | The `/release` steps, including the checks run before the release PR |
