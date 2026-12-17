// The PlatformRuntime: the one place SDK modules share state (design doc §C1 "Dependency rules").
// It lives on globalThis under a registered symbol, so every copy of the SDK on a page finds the
// same object. A second copy (a remote that bundled the SDK instead of sharing it through Module
// Federation) is detected: it logs one error and binds to the existing runtime when the major
// version matches, so the page still has one identity, one session and one consent state.
import { NOOP_INSTRUMENTS, type PlatformInstruments } from './instruments.ts';

/** Identity as /core validated it. Plain strings here: /core owns the branded types. */
export interface RuntimeIdentity {
  readonly serviceName: string;
  readonly domain: string;
  readonly environment: string;
  readonly buildVersion: string;
}

/** Consent as the runtime stores it; /core's ConsentProvider is assignable to it. */
export interface RuntimeConsent {
  has(category: string): boolean;
  subscribe(listener: () => void): () => void;
}

export interface PlatformRuntime {
  /** Version of the SDK copy that created the runtime. */
  readonly sdkVersion: string;
  /** Opaque marker of the module copy that created the runtime (duplicate-copy detection). */
  readonly owner: object;
  identity: RuntimeIdentity | undefined;
  consent: RuntimeConsent;
  instruments: PlatformInstruments;
  /** Session id used when localStorage is unavailable (private mode, blocked storage). */
  memorySessionId: string | undefined;
  /** The deep-frozen runtime config, set once by the shell (/config owns its type). */
  config: unknown;
  /** Tracing state once initializeTracing has run (/tracing owns its type). */
  tracing: unknown;
  /** Logging state once initializeLogging has run (/logging owns its type). */
  logging: unknown;
  /** The current page's router template (/logging sets it; logs and vitals read it). */
  pageRoute: string | undefined;
  /** Every page-route template registered so far (/logging adds; /metrics bounds page_route by it). */
  routeTemplates: Set<string>;
  /** Remote name → owning registry domain, from the manifest (/mfe publishes; /metrics reads). */
  remotes: Readonly<Record<string, string>>;
  /** Metric instruments and exporter state (/metrics owns its type). */
  metrics: unknown;
  /** The UI authorizer and subject (/authz owns their types); undefined means deny all. */
  authorizer: unknown;
  authzSubject: unknown;
  /** The /storage namespace of the signed-in workspace (/auth sets it at login); 'anon' when none. */
  storageNamespace: string;
  /** The Trusted Types policy 'platform-sdk', once installed (/security). */
  trustedTypesPolicy: unknown;
  /** The flag provider (/flags owns its type); undefined means runtime-config flags. */
  flagProvider: unknown;
  /** Stops the flag provider's subscription (internal/flag-provider.ts). */
  stopFlagWatching?: (() => void) | undefined;
  /** The shell's router navigation function (/nav owns its type). */
  navigator: unknown;
  /** Locale, namespaces and catalogs (/i18n owns its type). */
  i18n: unknown;
  /** Where /http gets access tokens (/auth provides it; /http owns the type). */
  tokenSource: unknown;
  /** Run synchronously before the SDK reloads the page (internal/reload.ts): a chunk error, an app update. */
  beforeReload: Set<() => void>;
  /** Ends every open ApiClient.stream (/http registers; /auth calls them when the user is forgotten: sign-out, workspace switch). */
  openStreams: Set<() => void>;
  /** The shell's IdentityProvider once initializeAuth has run (/auth owns the type). */
  identityProvider: unknown;
  /** The validated remote manifest (/mfe owns its type). */
  manifest: unknown;
  /** Running and available app versions, and update listeners (/mfe owns the type). */
  appUpdate: unknown;
  /** Change listeners per topic (src/internal/events.ts). */
  events: Map<string, Set<() => void>>;
  /** A DENY_TENANT_READ_ONLY answer was seen on this page (/http sets it; /react reads it). */
  readOnlyDenied: boolean;
  /** The page's pagehide senders and their shared keepalive budget (src/internal/unload.ts). */
  unload: unknown;
  /** The session-context refresh in flight and the one queued after it (/react owns the type). */
  contextRefresh?: unknown;
}

export const RUNTIME_KEY = Symbol.for('@bcbp-solutions-fzc-llc/frontend-sdk');

/** Grants essential only: the default until the shell installs its consent provider. */
export const ESSENTIAL_ONLY_CONSENT: RuntimeConsent = {
  has: (category) => category === 'essential',
  subscribe: () => () => {},
};

const OWNER: object = Object.freeze({ sdkVersion: __SDK_VERSION__ });
let bound: PlatformRuntime | undefined;

/**
 * What two SDK copies must share to share a runtime: the major, and for a 0.x or pre-release version the
 * whole version (in the alpha every breaking change bumps N of 1.0.0-alpha.N, so alpha.3 and alpha.4 are as
 * different as two majors: the runtime's shape changed between them).
 */
function compatibilityOf(version: string): string {
  const [core = version, pre] = version.split('-', 2);
  const major = core.split('.')[0] ?? core;
  return pre !== undefined || major === '0' ? version : major;
}

function createRuntime(): PlatformRuntime {
  return {
    sdkVersion: __SDK_VERSION__,
    owner: OWNER,
    identity: undefined,
    consent: ESSENTIAL_ONLY_CONSENT,
    instruments: NOOP_INSTRUMENTS,
    memorySessionId: undefined,
    config: undefined,
    tracing: undefined,
    logging: undefined,
    pageRoute: undefined,
    routeTemplates: new Set(),
    remotes: Object.freeze({}),
    metrics: undefined,
    authorizer: undefined,
    authzSubject: undefined,
    storageNamespace: 'anon',
    trustedTypesPolicy: undefined,
    flagProvider: undefined,
    navigator: undefined,
    beforeReload: new Set(),
    openStreams: new Set(),
    i18n: undefined,
    tokenSource: undefined,
    identityProvider: undefined,
    manifest: undefined,
    appUpdate: undefined,
    events: new Map(),
    readOnlyDenied: false,
    unload: undefined,
  };
}

/** The page's runtime, created on first use. */
export function getRuntime(): PlatformRuntime {
  if (bound) return bound;
  const slot = globalThis as { [RUNTIME_KEY]?: PlatformRuntime };
  const existing = slot[RUNTIME_KEY];
  if (!existing) {
    bound = createRuntime();
    slot[RUNTIME_KEY] = bound;
    return bound;
  }
  if (existing.owner !== OWNER) {
    const shared = compatibilityOf(existing.sdkVersion) === compatibilityOf(__SDK_VERSION__);
    console.error(
      `@bcbp-solutions-fzc-llc/frontend-sdk: a second copy (${__SDK_VERSION__}) was loaded next to ${existing.sdkVersion}. ` +
        'Remotes must take the SDK from the shell through Module Federation (import: false), never bundle it. ' +
        (shared
          ? 'This copy uses the existing runtime.'
          : 'Major (or pre-release) versions differ, so this copy keeps its own runtime: its identity, session and consent are not shared.'),
    );
    bound = shared ? existing : createRuntime();
    return bound;
  }
  bound = existing;
  return bound;
}

/** Test only: forget the runtime, as if the page had just loaded. */
export function resetRuntimeForTests(): void {
  bound = undefined;
  delete (globalThis as { [RUNTIME_KEY]?: PlatformRuntime })[RUNTIME_KEY];
}
