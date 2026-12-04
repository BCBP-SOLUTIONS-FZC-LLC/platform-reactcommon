// The runtime config schema (design doc §C1 /config): one /config/runtime.json per environment,
// validated strictly (unknown keys rejected at every level) so a typo fails the bootstrap instead
// of being silently ignored. Defaults exist only where the design doc names one.
import * as z from 'zod/mini';
import { ENVIRONMENTS, type Environment } from '../core/index.ts';

// zod/mini: the same validation core as zod, tree-shakable, without the method-chaining API and
// its default English messages (~90 KB gz → see the PR measuring it). Zod's fast path probes `new Function('')` on first parse. Under the CSP's script-src 'self' (design
// doc §C3) the probe throws (caught) but still fires a CSP violation and a /csp-report on every page
// load. Jitless validation needs no eval. It must be set before any schema below is built.
z.config({ jitless: true });

/** The page's runtime configuration, loaded once by the shell. */
export interface RuntimeConfig {
  /**
   * The deployment environment this file belongs to (registry vocabulary); no default. With it, one
   * build serves every environment: the host page loads the config first and passes this to
   * initializeCore. When the page identity is already set, the two must be equal.
   */
  readonly environment?: Environment | undefined;
  readonly api: {
    /** Same-origin path the API is served under, e.g. '/api'. */
    readonly baseUrl: string;
    /** Client deadline per call; default 35000 (above gincommon's 30 s server timeout). */
    readonly timeoutMs: number;
    /** Exact origins, besides the page's own, that receive trace propagation headers; default []. */
    readonly propagationAllowlist: readonly string[];
  };
  readonly telemetry: {
    /**
     * Off switch for the page's telemetry; default true. When false, tracing, logging and metrics
     * send nothing to the collector (their initialize calls are no-ops; loggers keep the console: every level in local/dev, warn and error elsewhere).
     */
    readonly enabled: boolean;
    /** Same-origin path of the OTLP/HTTP collector; default '/otel'. */
    readonly otlpBaseUrl: string;
    /** Trace sampling ratio in [0, 1]; default 0.1. */
    readonly sampleRatio: number;
    /** Minimum level sent; default 'info'. */
    readonly logLevel: 'debug' | 'info' | 'warn' | 'error';
    /** Send the RUM session id as x-session-id; default true (opt-out). */
    readonly sendSessionHeader: boolean;
  };
  readonly auth: {
    /** Keycloak origin; default 'https://auth.bcbpsolutions.com' (IAM HLD §8.2.4). The issuer is `${idpOrigin}/realms/${realm}`. */
    readonly idpOrigin: string;
    /** The shared trial realm; default 'trial'. */
    readonly trialRealm: string;
    /** A resolved paid realm must equal `${paidRealmPrefix}${slug}`; default 'tenant-'. */
    readonly paidRealmPrefix: string;
    /** Workspace URLs are `${workspacePathPrefix}<slug>/…`; default '/t/'. */
    readonly workspacePathPrefix: string;
    /** OIDC client; default 'tender-web'. */
    readonly clientId: string;
    /** OIDC scopes; must include 'openid'; default ['openid']. */
    readonly scopes: readonly string[];
    /** SDK idle timeout; at most 8 h, the refresh token's idle lifetime (HLD §11.3); default 30 min. */
    readonly idleTimeoutMs: number;
    /** Same-origin path Keycloak redirects back to; default '/auth/callback'. */
    readonly redirectPath: string;
    /**
     * Where users sign in: the shell's page, an absolute https URL (http only for localhost); no
     * default. For pages without a shell, e.g. a remote run standalone, to send a signed-out user there.
     */
    readonly signInUrl?: string | undefined;
    /**
     * Platform operator realm; no default. Set, this deployment is the operator one: every sign-in goes to this
     * realm (never a tenant's, never PUB-1, no slug, no cached workspace, no `/t/<slug>/` URL), and a tenant
     * Workspace is refused. Unset, operator mode is off and an operator Workspace is refused. It can never equal
     * `trialRealm` or start with `paidRealmPrefix`.
     */
    readonly operatorRealm?: string | undefined;
    /** OIDC client for the operator realm; default `clientId`. */
    readonly operatorClientId?: string | undefined;
    /**
     * The step-up window for an operator, in seconds (1 to 86400); no default. IAM's session context carries
     * `mfaFreshnessSeconds` for tenants only, so an operator has no step-up window unless this is set.
     */
    readonly operatorMfaFreshnessSeconds?: number | undefined;
  };
  /** Platform flags (kill switches, rollout). Names are opaque; default {}. */
  readonly flags: Readonly<Record<string, boolean | string | number>>;
  readonly remotes: {
    /** Remote names that must not load; default []. */
    readonly killSwitch: readonly string[];
    /** Per-attempt load timeout; 1 s to 2 min, default 10 s. */
    readonly loadTimeoutMs: number;
    /** Retries after the first attempt, 0 to 5; default 2. */
    readonly retries: number;
    /** Exact origins, besides the page's own, remote entries may come from; default []. */
    readonly allowedOrigins: readonly string[];
  };
  readonly i18n: {
    /** A canonical BCP 47 tag, e.g. 'en' or 'ar'. */
    readonly defaultLocale: string;
    /** Canonical BCP 47 tags; must include defaultLocale. */
    readonly supportedLocales: readonly string[];
  };
  readonly appUpdate: {
    /** How often /version.json is polled; at least 10 s; default 5 min. */
    readonly pollIntervalMs: number;
  };
}

const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]']);

/** An http origin on a local host: accepted only on a local, dev or test page (checked by setRuntimeConfig and loadRuntimeConfig). */
export function isLocalHttpOrigin(origin: string): boolean {
  try {
    const url = new URL(origin);
    return url.protocol === 'http:' && LOCAL_HOSTS.has(url.hostname);
  } catch {
    return false;
  }
}
const HOUR_MS = 3_600_000;

type Ctx = { addIssue(issue: { code: 'custom'; message: string; input?: unknown }): void };

/** A string with a custom check that reports `message(value)` when `ok(value)` is false. */
const checkedString = (ok: (v: string) => boolean, message: (v: string) => string) =>
  z.string().check(
    z.superRefine((value: string, ctx: Ctx) => {
      if (!ok(value)) ctx.addIssue({ code: 'custom', message: message(value), input: value });
    }),
  );

/**
 * An exact origin (scheme://host[:port], nothing else): https, or http on a local host only. The
 * schema cannot know the page's environment: http on a local host is refused outside local, dev and test
 * when the config is loaded or set (runtime-config.ts).
 */
const exactOrigin = checkedString(
  (value) => {
    let url: URL | undefined;
    try {
      url = new URL(value);
    } catch {
      url = undefined;
    }
    return url !== undefined && url.origin === value && (url.protocol === 'https:' || (url.protocol === 'http:' && LOCAL_HOSTS.has(url.hostname)));
  },
  (value) => `must be an exact https origin (http only for localhost), got ${JSON.stringify(value)}`,
);

/**
 * An absolute URL in normal form: https, or http on a local host only (refused outside local, dev
 * and test as for origins); no user info and no fragment.
 */
const absoluteUrl = checkedString(
  (value) => {
    let url: URL | undefined;
    try {
      url = new URL(value);
    } catch {
      url = undefined;
    }
    return (
      url !== undefined &&
      url.href === value &&
      url.username === '' &&
      url.password === '' &&
      url.hash === '' &&
      (url.protocol === 'https:' || (url.protocol === 'http:' && LOCAL_HOSTS.has(url.hostname)))
    );
  },
  (value) =>
    `must be an absolute https URL in normal form, without user info or fragment (http only for localhost), e.g. 'https://app.example.com/', got ${JSON.stringify(value)}`,
);

/** A same-origin absolute path: no scheme, no '//', no '\', no query or fragment, no dot segments. */
const isSameOriginPath = (value: string): boolean =>
  /^\/(?!\/)[^\s?#\\]*$/.test(value) && !value.split('/').some((segment) => segment === '.' || segment === '..') && !/[\p{Cc}]/u.test(value);
const sameOriginPath = checkedString(isSameOriginPath, (value) => `must be a same-origin path such as '/api', got ${JSON.stringify(value)}`);

const pattern = (re: RegExp, message: string) => z.string().check(z.regex(re, message));
const slug = pattern(/^[a-z][a-z0-9]*(-[a-z0-9]+)*$/, 'must be a lower-case kebab slug');
const mfeName = pattern(/^[a-z][a-z0-9_-]{0,62}$/, 'must match ^[a-z][a-z0-9_-]{0,62}$ (the mfe label)');
const scopeToken = pattern(/^[\x21\x23-\x5B\x5D-\x7E]+$/, 'must be an OAuth scope token (RFC 6749 §3.3)');
const intMs = (min: number, max: number) => z.int().check(z.gte(min), z.lte(max));

const canonicalLocale = z.string().check(
  z.superRefine((value: string, ctx: Ctx) => {
    let canonical: string | undefined;
    try {
      canonical = Intl.getCanonicalLocales(value)[0];
    } catch {
      canonical = undefined;
    }
    if (canonical !== value) {
      ctx.addIssue({
        code: 'custom',
        message: canonical ? `must be the canonical tag ${JSON.stringify(canonical)}` : `${JSON.stringify(value)} is not a BCP 47 language tag`,
        input: value,
      });
    }
  }),
);

const schema = z.strictObject({
  environment: z.optional(z.enum(ENVIRONMENTS as unknown as [Environment, ...Environment[]])),
  api: z.strictObject({
    baseUrl: sameOriginPath,
    timeoutMs: z._default(intMs(1_000, 300_000), 35_000),
    propagationAllowlist: z._default(z.array(exactOrigin), []),
  }),
  telemetry: z.strictObject({
    enabled: z._default(z.boolean(), true),
    otlpBaseUrl: z._default(sameOriginPath, '/otel'),
    sampleRatio: z._default(z.number().check(z.gte(0), z.lte(1)), 0.1),
    logLevel: z._default(z.enum(['debug', 'info', 'warn', 'error']), 'info'),
    sendSessionHeader: z._default(z.boolean(), true),
  }),
  // auth, remotes and appUpdate may be left out (a host page that never signs in, loads no remote or
  // polls no update): the block then takes its defaults, which are the ones the SDK already used.
  auth: z.prefault(
    z
    .strictObject({
      idpOrigin: z._default(exactOrigin, 'https://auth.bcbpsolutions.com'),
      trialRealm: z._default(slug, 'trial'),
      paidRealmPrefix: z._default(pattern(/^[a-z][a-z0-9-]*-$/, "must be a lower-case prefix ending in '-'"), 'tenant-'),
      workspacePathPrefix: z._default(
        checkedString(
          (v) => isSameOriginPath(v) && v.length > 1 && v.endsWith('/'),
          (v) => (isSameOriginPath(v) ? "must start and end with '/', e.g. '/t/'" : `must be a same-origin path such as '/api', got ${JSON.stringify(v)}`),
        ),
        '/t/',
      ),
      clientId: z._default(pattern(/^[A-Za-z0-9._-]{1,255}$/, 'must be an OIDC client id'), 'tender-web'),
      scopes: z._default(z.array(scopeToken).check(z.refine((s: string[]) => s.includes('openid'), "must include 'openid'")), ['openid']),
      idleTimeoutMs: z._default(intMs(60_000, 8 * HOUR_MS), 30 * 60_000),
      redirectPath: z._default(sameOriginPath, '/auth/callback'),
      signInUrl: z.optional(absoluteUrl),
      operatorRealm: z.optional(slug),
      operatorClientId: z.optional(pattern(/^[A-Za-z0-9._-]{1,255}$/, 'must be an OIDC client id')),
      operatorMfaFreshnessSeconds: z.optional(intMs(1, 86_400)),
    })
    .check(
      z.refine((a: { trialRealm: string; paidRealmPrefix: string }) => !a.trialRealm.startsWith(a.paidRealmPrefix), {
        message: 'trialRealm must not start with paidRealmPrefix, or a trial realm would look like a paid one',
        path: ['trialRealm'],
      }),
      z.refine(
        (a: { operatorRealm?: string | undefined; trialRealm: string; paidRealmPrefix: string }) =>
          a.operatorRealm === undefined ||
          (a.operatorRealm !== a.trialRealm && !a.operatorRealm.startsWith(a.paidRealmPrefix) && a.operatorRealm !== 'anon' && a.operatorRealm !== 'master'),
        {
          message:
            "operatorRealm must not equal trialRealm, start with paidRealmPrefix, or be 'anon' (the anonymous storage namespace) or 'master' (Keycloak's admin realm)",
          path: ['operatorRealm'],
        },
      ),
    ),
    {},
  ),
  flags: z._default(
    z.record(
      z.string().check(z.minLength(1)),
      z.union([z.boolean(), z.string(), z.number().check(z.refine((n: number) => Number.isFinite(n), 'must be finite'))]),
    ),
    {},
  ),
  remotes: z.prefault(
    z.strictObject({
      killSwitch: z._default(z.array(mfeName), []),
      loadTimeoutMs: z._default(intMs(1_000, 120_000), 10_000),
      retries: z._default(z.int().check(z.gte(0), z.lte(5)), 2),
      allowedOrigins: z._default(z.array(exactOrigin), []),
    }),
    {},
  ),
  i18n: z
    .strictObject({
      defaultLocale: canonicalLocale,
      supportedLocales: z.array(canonicalLocale).check(z.minLength(1)),
    })
    .check(
      z.refine((i: { defaultLocale: string; supportedLocales: string[] }) => i.supportedLocales.includes(i.defaultLocale), {
        message: 'must include defaultLocale',
        path: ['supportedLocales'],
      }),
    ),
  appUpdate: z.prefault(z.strictObject({ pollIntervalMs: z._default(intMs(10_000, 24 * HOUR_MS), 300_000) }), {}),
});

/** The schema of /config/runtime.json: strict (unknown keys rejected at every level), with defaults applied. */
export const RuntimeConfigSchema: z.ZodMiniType<RuntimeConfig> = schema;
