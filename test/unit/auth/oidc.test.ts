import { createHash } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  createOidcProvider,
  getSession,
  initializeAuth,
  signInAgain,
  type IdentityProvider,
  type SessionState,
  type Workspace,
  type WorkspaceResolver,
} from '../../../packages/frontend-sdk/src/auth/index.ts';
import { ACTIVITY_KEY, LAST_USER_KEY, PENDING_PREFIX, RESTORE_MARK_KEY, SIGNED_OUT_KEY } from '../../../packages/frontend-sdk/src/auth/oidc.ts';
import { WORKSPACE_CACHE_KEY } from '../../../packages/frontend-sdk/src/auth/workspace.ts';
import { RuntimeConfigSchema, setRuntimeConfig, type RuntimeConfig } from '../../../packages/frontend-sdk/src/config/index.ts';
import { initializeCore } from '../../../packages/frontend-sdk/src/core/index.ts';
import { getRuntime, resetRuntimeForTests } from '../../../packages/frontend-sdk/src/internal/runtime.ts';
import { SESSION_ID_STORAGE_KEY } from '../../../packages/frontend-sdk/src/internal/session.ts';
import { storage } from '../../../packages/frontend-sdk/src/storage/index.ts';
import { CLIENT, FakeBroadcastChannel, FakeKeycloak, FakePage, IDP, ORIGIN, jwt } from '../../fixtures/keycloak.ts';

const TRIAL_TENANT = '0b7e4c1a-2d3f-4a5b-9c8d-7e6f5a4b3c2d';
const ACME: Workspace = { realm: 'tenant-acme', trial: false, slug: 'acme' };
const GLOBEX: Workspace = { realm: 'tenant-globex', trial: false, slug: 'globex' };
const BETA: Workspace = { realm: 'trial', trial: true, slug: 'beta-labs', tenantIdHint: TRIAL_TENANT };

let cfg: RuntimeConfig;
let kc: FakeKeycloak;
let resolver: WorkspaceResolver & { resolve: ReturnType<typeof vi.fn> };
let errors: ReturnType<typeof vi.spyOn>;
let warns: ReturnType<typeof vi.spyOn>;

// Timers are fake; WebCrypto (the PKCE challenge) settles on the real event loop, so a test that
// expects a redirect waits for it rather than for a fixed number of ticks.
const flush = async (until?: () => boolean) => {
  for (let i = 0; i < (until ? 500 : 5); i++) {
    await vi.advanceTimersByTimeAsync(0);
    await new Promise((r) => setImmediate(r));
    if (until?.()) return;
  }
};
const authorizeParams = (page: FakePage) => new URL(page.assigned.at(-1)!).searchParams;
const cache = (page: FakePage, entries: { slug: string; realm: string; trial: boolean }[]) =>
  page.local.setItem(WORKSPACE_CACHE_KEY, JSON.stringify(entries));

function provider(): IdentityProvider {
  return createOidcProvider(cfg.auth, resolver);
}

/** Interactive login in `page`, then the callback load: a fresh provider, as after Keycloak's redirect. */
async function signIn(page: FakePage, w: Workspace = ACME, o?: { claims?: Record<string, unknown>; returnUrl?: string }) {
  page.install();
  await provider().login({ workspace: w, returnUrl: o?.returnUrl ?? '/t/acme/tenders?tab=open' });
  page.url = new URL(kc.approve(page.assigned.at(-1)!, o?.claims ? { claims: o.claims } : undefined));
  const idp = provider();
  const state = await idp.init();
  return { idp, state };
}

beforeEach(() => {
  resetRuntimeForTests();
  FakeBroadcastChannel.reset();
  vi.useFakeTimers({ now: new Date('2026-10-30T10:00:00Z'), toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date'] });
  vi.stubGlobal('BroadcastChannel', FakeBroadcastChannel);
  kc = new FakeKeycloak();
  vi.stubGlobal('fetch', kc.fetch);
  vi.spyOn(Math, 'random').mockReturnValue(0.5); // no refresh jitter
  errors = vi.spyOn(console, 'error').mockImplementation(() => {});
  warns = vi.spyOn(console, 'warn').mockImplementation(() => {});
  vi.spyOn(console, 'info').mockImplementation(() => {});
  initializeCore({ serviceName: 'web-app', domain: 'iam', environment: 'dev', buildVersion: '1.0.0' });
  cfg = RuntimeConfigSchema.parse({
    api: { baseUrl: '/api' },
    telemetry: {},
    auth: { idpOrigin: IDP, idleTimeoutMs: 1_800_000, redirectPath: '/auth/callback' },
    remotes: { loadTimeoutMs: 10_000, retries: 0 },
    i18n: { defaultLocale: 'en', supportedLocales: ['en'] },
    appUpdate: { pollIntervalMs: 300_000 },
  });
  setRuntimeConfig(cfg);
  resolver = { resolve: vi.fn(async () => undefined) };
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('login', () => {
  it('redirects to the realm authorize endpoint with PKCE S256, and keeps a pending-login record', async () => {
    const page = new FakePage('/t/acme/tenders');
    page.install();
    const idp = provider();
    const reasons: string[] = [];
    idp.beforeRedirect((r) => reasons.push(r.reason));
    await idp.login({ workspace: ACME, returnUrl: '/t/acme/tenders?tab=open', loginHint: 'ada@example.com' });

    const url = new URL(page.assigned[0]!);
    expect(`${url.origin}${url.pathname}`).toBe(`${IDP}/realms/tenant-acme/protocol/openid-connect/auth`);
    const p = url.searchParams;
    expect(Object.fromEntries([...p].filter(([k]) => !['state', 'nonce', 'code_challenge'].includes(k)))).toEqual({
      response_type: 'code',
      client_id: CLIENT,
      redirect_uri: `${ORIGIN}/auth/callback`,
      scope: 'openid',
      code_challenge_method: 'S256',
      login_hint: 'ada@example.com',
    });
    expect(p.get('state')).toMatch(/^[A-Za-z0-9_-]{22}$/); // 128 bits
    expect(p.get('nonce')).toMatch(/^[A-Za-z0-9_-]{22}$/);
    expect(reasons).toEqual(['login']);

    const record = JSON.parse(page.session.getItem(`${PENDING_PREFIX}${p.get('state')}`)!);
    expect(record).toMatchObject({ state: p.get('state'), nonce: p.get('nonce'), workspace: ACME, returnUrl: '/t/acme/tenders?tab=open', reason: 'login' });
    expect(record.codeVerifier).toMatch(/^[A-Za-z0-9_-]{43}$/); // 32 bytes
    expect(createHash('sha256').update(record.codeVerifier).digest('base64url')).toBe(p.get('code_challenge'));
  });

  it('refuses a workspace whose realm could change the URL path', async () => {
    new FakePage('/').install();
    await expect(provider().login({ workspace: { realm: '../admin', trial: false } })).rejects.toThrow(TypeError);
  });

  it('cannot start without sessionStorage', async () => {
    const page = new FakePage('/');
    page.install();
    page.session.failWrites = true;
    await expect(provider().login({ workspace: ACME })).rejects.toThrow('sessionStorage');
    expect(page.assigned).toEqual([]);
  });

  it('stores an unsafe returnUrl as /', async () => {
    const page = new FakePage('/');
    page.install();
    await provider().login({ workspace: ACME, returnUrl: 'https://evil.example/x' });
    const state = authorizeParams(page).get('state');
    expect(JSON.parse(page.session.getItem(`${PENDING_PREFIX}${state}`)!).returnUrl).toBe('/');
  });
});

describe('callback', () => {
  it('exchanges the code, checks the ID token, and lands on the returnUrl', async () => {
    const page = new FakePage('/t/acme/tenders');
    page.local.setItem(SIGNED_OUT_KEY, '1');
    const { idp, state } = await signIn(page, ACME, { claims: { auth_time: 1_793_000_000 } });

    expect(state).toEqual({
      status: 'authenticated',
      user: { sub: 'user-1', name: 'Ada', email: 'ada@example.com', authTime: 1_793_000_000 },
      workspace: ACME,
      expiresAt: Date.now() + 300_000,
    });
    expect(idp.getState()).toBe(state);
    expect(page.url.href).toBe(`${ORIGIN}/t/acme/tenders?tab=open`);
    const exchange = kc.requests[0]!;
    expect(exchange.grant).toBe('authorization_code');
    expect(exchange.body.get('redirect_uri')).toBe(`${ORIGIN}/auth/callback`);
    expect(await idp.getAccessToken()).toMatch(/^at-/);
    expect(getRuntime().storageNamespace).toBe('tenant-acme');
    // The record is gone, both marks are cleared, and no token was ever stored.
    expect([...Array(page.session.length).keys()].map((i) => page.session.key(i))).not.toContainEqual(expect.stringContaining(PENDING_PREFIX));
    expect(page.local.getItem(SIGNED_OUT_KEY)).toBeNull();
    const stored = page.storedValues();
    expect(stored).not.toMatch(/at-|eyJ|refresh/);
  });

  it('uses trial:<tenant_id> as the storage namespace in the trial realm, and anon without a valid one', async () => {
    const page = new FakePage('/t/beta-labs/');
    const { state } = await signIn(page, BETA, { claims: { tenant_id: TRIAL_TENANT } });
    expect(state.status === 'authenticated' && state.user.tenantId).toBe(TRIAL_TENANT);
    expect(getRuntime().storageNamespace).toBe(`trial:${TRIAL_TENANT}`);

    const { state: s2 } = await signIn(new FakePage('/t/beta-labs/'), BETA, { claims: { tenant_id: 'not-a-uuid' } });
    expect(s2.status).toBe('authenticated'); // the gateway decides access
    expect(getRuntime().storageNamespace).toBe('anon');
    expect(errors).toHaveBeenCalledWith(expect.stringContaining('no valid tenant_id'), expect.anything());
  });

  it('never reports tenant_id outside the trial realm', async () => {
    const { state } = await signIn(new FakePage('/'), ACME, { claims: { tenant_id: TRIAL_TENANT } });
    expect(state.status === 'authenticated' && state.user.tenantId).toBeUndefined();
  });

  it('rejects a callback whose iss is missing or another realm, without exchanging the code', async () => {
    for (const iss of [null, kc.issuer('tenant-globex')]) {
      const page = new FakePage('/');
      page.install();
      await provider().login({ workspace: ACME, returnUrl: '/t/acme/' });
      page.url = new URL(kc.approve(page.assigned.at(-1)!, { iss }));
      expect(await provider().init()).toEqual({ status: 'anonymous', reason: 'none' });
      expect(page.url.pathname).toBe('/t/acme/');
    }
    expect(kc.requests).toEqual([]);
  });

  it.each([
    ['aud', { aud: 'other-client' }],
    ['azp', { azp: 'other-client' }],
    ['nonce', { nonce: 'replayed' }],
    ['exp', { exp: Math.floor(Date.parse('2026-10-30T09:58:00Z') / 1000) }],
    ['iat', { iat: 'yesterday' }],
    ['iss', { iss: `${IDP}/realms/tenant-globex` }],
  ])('rejects an ID token with a bad %s and keeps no token', async (_name, claims) => {
    const page = new FakePage('/');
    const { idp, state } = await signIn(page, ACME, { claims });
    expect(state).toEqual({ status: 'anonymous', reason: 'none' });
    expect(await idp.getAccessToken()).toBeUndefined();
    expect(getRuntime().storageNamespace).toBe('anon');
  });

  // docs/e2e report, Issue 8: token times are judged on the provider's clock (iat at receipt), so a
  // device clock a few minutes off no longer refuses a short-lived token; far off, the user is told.
  describe('the device clock (Issue 8)', () => {
    const at = (offsetS: number, lifetimeS: number) => {
      const iat = Math.floor(Date.now() / 1000) - offsetS; // the provider's clock: the device is offsetS ahead
      return { iat, exp: iat + lifetimeS };
    };

    it.each([
      ['3 minutes ahead, 60 s token', 180, 60],
      ['9 minutes behind, 60 s token', -540, 60],
      ['exact, 60 s token', 0, 60],
    ])('signs in with the device clock %s', async (_n, offset, lifetime) => {
      const { state } = await signIn(new FakePage('/'), ACME, { claims: at(offset, lifetime) });
      expect(state.status).toBe('authenticated');
    });

    it('more than 10 minutes off: anonymous with reason device-clock, an error log naming the offset, no token', async () => {
      const errors = vi.spyOn(console, 'error').mockImplementation(() => {});
      const { idp, state } = await signIn(new FakePage('/'), ACME, { claims: at(1_200, 300) });
      expect(state).toEqual({ status: 'anonymous', reason: 'device-clock' });
      expect(await idp.getAccessToken()).toBeUndefined();
      expect(errors).toHaveBeenCalledWith(expect.stringContaining('the device clock is off'), expect.objectContaining({ clock_offset_s: 1_200 }));
    });

    it('still refuses a token whose exp precedes its iat (beyond 60 s)', async () => {
      const iat = Math.floor(Date.now() / 1000);
      const { state } = await signIn(new FakePage('/'), ACME, { claims: { iat, exp: iat - 120 } });
      expect(state).toEqual({ status: 'anonymous', reason: 'none' });
    });

    it('step-up freshness (auth_time) is judged on the provider\'s clock too', async () => {
      // The device is 5 minutes ahead; the user authenticated 1 minute ago in the provider's time.
      const c = at(300, 300);
      const { idp } = await signIn(new FakePage('/'), ACME, { claims: { ...c, auth_time: c.iat - 60 } });
      expect(idp.needsStepUp(120)).toBe(false); // on the device clock alone it would be 6 minutes: true
      expect(idp.needsStepUp(30)).toBe(true);
    });
  });

  it('uses a code once: a replayed callback is ignored and its parameters stripped', async () => {
    const page = new FakePage('/');
    page.install();
    await provider().login({ workspace: ACME, returnUrl: '/t/acme/' });
    const callback = kc.approve(page.assigned.at(-1)!);
    page.url = new URL(callback);
    expect((await provider().init()).status).toBe('authenticated');
    page.url = new URL(callback);
    page.session.removeItem(RESTORE_MARK_KEY);
    page.local.setItem(SIGNED_OUT_KEY, '1'); // keep the restore path quiet
    expect(await provider().init()).toEqual({ status: 'anonymous', reason: 'signed-out' });
    expect(page.url.href).toBe(`${ORIGIN}/`);
    expect(kc.requests).toHaveLength(1);
    expect(warns).toHaveBeenCalledWith(expect.stringContaining('callback ignored'), expect.anything());
  });

  it('ignores a record older than 10 minutes', async () => {
    const page = new FakePage('/');
    page.install();
    await provider().login({ workspace: ACME });
    page.url = new URL(kc.approve(page.assigned.at(-1)!));
    vi.setSystemTime(Date.now() + 10 * 60_000 + 1);
    expect(await provider().init()).toEqual({ status: 'anonymous', reason: 'none' });
    expect(kc.requests).toEqual([]);
  });

  it('goes to / when the record returnUrl is not a safe redirect', async () => {
    const page = new FakePage('/');
    page.install();
    await provider().login({ workspace: ACME });
    const state = authorizeParams(page).get('state')!;
    const key = `${PENDING_PREFIX}${state}`;
    page.session.setItem(key, JSON.stringify({ ...JSON.parse(page.session.getItem(key)!), returnUrl: '//evil.example/' }));
    page.url = new URL(kc.approve(page.assigned.at(-1)!));
    await provider().init();
    expect(page.url.href).toBe(`${ORIGIN}/`);
  });

  it('a prompt=none answer of login_required is anonymous login-required for that workspace', async () => {
    const page = new FakePage('/t/acme/tenders');
    cache(page, [{ slug: 'acme', realm: 'tenant-acme', trial: false }]);
    page.install();
    void provider().init(); // silent restore
    await flush(() => page.assigned.length > 0);
    expect(authorizeParams(page).get('prompt')).toBe('none');
    page.url = new URL(kc.deny(page.assigned.at(-1)!, 'login_required'));
    expect(await provider().init()).toEqual({ status: 'anonymous', reason: 'login-required', workspace: { realm: 'tenant-acme', trial: false, slug: 'acme' } });
    expect(page.url.pathname).toBe('/t/acme/tenders');
  });

  // web-shell alpha.8 follow-up 1 (2026-11-25): a reverted conversion (RP-4) or an offboarding deletes
  // tenant-<slug>; the page-load restore would end on Keycloak's 404 page, so the saved paid realm is probed first.
  it('restore: a saved paid realm Keycloak still serves is restored without asking PUB-1', async () => {
    const page = new FakePage('/t/acme/tenders');
    cache(page, [{ slug: 'acme', realm: 'tenant-acme', trial: false }]);
    page.install();
    void provider().init();
    await flush(() => page.assigned.length > 0);
    expect(new URL(page.assigned.at(-1)!).pathname).toBe('/realms/tenant-acme/protocol/openid-connect/auth');
    expect(kc.discoveries).toEqual(['tenant-acme']);
    expect(resolver.resolve).not.toHaveBeenCalled();
  });

  it('restore: a saved paid realm that is gone and reverted to trial restores the trial realm and replaces the entry', async () => {
    const page = new FakePage('/t/acme/tenders');
    cache(page, [{ slug: 'acme', realm: 'tenant-acme', trial: false }]);
    page.install();
    kc.deletedRealms.add('tenant-acme');
    resolver.resolve.mockResolvedValue({ realm: 'trial', trial: true, tenantIdHint: 'tenant-1' });
    void provider().init();
    await flush(() => page.assigned.length > 0);
    expect(resolver.resolve).toHaveBeenCalledWith('acme', expect.any(AbortSignal));
    expect(new URL(page.assigned.at(-1)!).pathname).toBe('/realms/trial/protocol/openid-connect/auth');
    expect(authorizeParams(page).get('prompt')).toBe('none');
    expect(JSON.parse(page.local.getItem(WORKSPACE_CACHE_KEY)!)).toEqual([{ slug: 'acme', realm: 'trial', trial: true }]);
  });

  // Code review: login-required with no workspace (as after a trial re-check), so the shell asks under
  // /t/<slug> instead of running chooseWorkspace and a second, unbounded PUB-1 call.
  it('restore: a saved paid realm that is gone and unknown to PUB-1 is dropped: login-required with no workspace, no redirect', async () => {
    const page = new FakePage('/t/acme/tenders');
    cache(page, [{ slug: 'acme', realm: 'tenant-acme', trial: false }]);
    page.install();
    kc.deletedRealms.add('tenant-acme');
    expect(await provider().init()).toEqual({ status: 'anonymous', reason: 'login-required' });
    expect(resolver.resolve).toHaveBeenCalledOnce();
    expect(page.assigned).toEqual([]);
    expect(JSON.parse(page.local.getItem(WORKSPACE_CACHE_KEY) ?? '[]')).toEqual([]);
  });

  // Invariant review (2026-11-25): two probes (1.5 s each on the restore) and the PUB-1 re-check (5 s) can take up to 8 s.
  it.each([
    ['another tab signs out: signed-out, no restore', { type: 'logout' }, { status: 'anonymous', reason: 'signed-out', workspace: { realm: 'tenant-acme', trial: false, slug: 'acme' } }],
    ['another tab switches workspace: no restore of the stale entry', { type: 'workspace-switched' }, { status: 'anonymous', reason: 'none' }],
  ])('restore: %s during the paid-realm re-check', async (_n, message, expected) => {
    const page = new FakePage('/t/acme/tenders');
    cache(page, [{ slug: 'acme', realm: 'tenant-acme', trial: false }]);
    page.install();
    kc.deletedRealms.add('tenant-acme');
    let answer!: (w: Workspace | undefined) => void;
    resolver.resolve.mockImplementation(() => new Promise<Workspace | undefined>((r) => (answer = r)));
    const settled = provider().init();
    await flush(() => resolver.resolve.mock.calls.length > 0);
    new FakeBroadcastChannel('platform-auth').postMessage(message);
    if (message.type === 'logout') page.local.setItem(SIGNED_OUT_KEY, '1');
    answer({ realm: 'tenant-acme', trial: false });
    expect(await settled).toEqual(expected);
    expect(page.assigned).toEqual([]);
  });

  // Code review: a sign-out elsewhere while PUB-1 says "not found" must not name the deleted workspace.
  it('restore: another tab signs out while PUB-1 drops the saved paid workspace: signed-out with no workspace', async () => {
    const page = new FakePage('/t/acme/tenders');
    cache(page, [{ slug: 'acme', realm: 'tenant-acme', trial: false }]);
    page.install();
    kc.deletedRealms.add('tenant-acme');
    let answer!: (w: Workspace | undefined) => void;
    resolver.resolve.mockImplementation(() => new Promise<Workspace | undefined>((r) => (answer = r)));
    const settled = provider().init();
    await flush(() => resolver.resolve.mock.calls.length > 0);
    new FakeBroadcastChannel('platform-auth').postMessage({ type: 'logout' });
    answer(undefined);
    expect(await settled).toEqual({ status: 'anonymous', reason: 'signed-out' });
    expect(page.assigned).toEqual([]);
  });

  // Code review: every reload waits for the probe, so it is bounded at 1.5 s there (3 s elsewhere).
  it('restore: a probe Keycloak does not answer in 1.5 s keeps the saved realm and redirects', async () => {
    const page = new FakePage('/t/acme/tenders');
    cache(page, [{ slug: 'acme', realm: 'tenant-acme', trial: false }]);
    page.install();
    vi.stubGlobal('fetch', vi.fn((u: string, init?: RequestInit) =>
      String(u).includes('/.well-known/')
        ? new Promise<Response>((_, reject) => init?.signal?.addEventListener('abort', () => reject(init.signal!.reason)))
        : kc.fetch(u, init)));
    void provider().init();
    await vi.advanceTimersByTimeAsync(1_499);
    expect(page.assigned).toEqual([]);
    await vi.advanceTimersByTimeAsync(1);
    await flush(() => page.assigned.length > 0);
    expect(new URL(page.assigned.at(-1)!).pathname).toBe('/realms/tenant-acme/protocol/openid-connect/auth');
    expect(resolver.resolve).not.toHaveBeenCalled();
  });

  // Code review: PUB-1 answered this workspace just before the restore; a login_required answer must not ask again.
  it('restore: after a revert, login_required from the trial realm does not ask PUB-1 a second time', async () => {
    const page = new FakePage('/t/acme/tenders');
    cache(page, [{ slug: 'acme', realm: 'tenant-acme', trial: false }]);
    page.install();
    kc.deletedRealms.add('tenant-acme');
    resolver.resolve.mockResolvedValue({ realm: 'trial', trial: true, tenantIdHint: 'tenant-1' });
    void provider().init();
    await flush(() => page.assigned.length > 0);
    page.url = new URL(kc.deny(page.assigned.at(-1)!, 'login_required'));
    expect(await provider().init()).toEqual({
      status: 'anonymous', reason: 'login-required', workspace: { realm: 'trial', trial: true, slug: 'acme', tenantIdHint: 'tenant-1' },
    });
    expect(resolver.resolve).toHaveBeenCalledOnce();
  });

  it('restore: a saved paid realm that is gone with PUB-1 down still restores the saved realm', async () => {
    const page = new FakePage('/t/acme/tenders');
    cache(page, [{ slug: 'acme', realm: 'tenant-acme', trial: false }]);
    page.install();
    kc.deletedRealms.add('tenant-acme');
    resolver.resolve.mockRejectedValue(new TypeError('Failed to fetch'));
    void provider().init();
    await flush(() => page.assigned.length > 0);
    expect(new URL(page.assigned.at(-1)!).pathname).toBe('/realms/tenant-acme/protocol/openid-connect/auth');
  });

  // web-shell ask 1 (2026-11-24): after a trial → paid conversion the shell signs in to this workspace, so a
  // trial one is re-checked with PUB-1 before the interactive sign-in.
  it.each([
    ['converted: the new realm', async () => ({ realm: 'tenant-beta-labs', trial: false }), { realm: 'tenant-beta-labs', trial: false, slug: 'beta-labs' }],
    ['PUB-1 down: the saved trial workspace', async () => Promise.reject(new Error('503')), { realm: 'trial', trial: true, slug: 'beta-labs' }],
    ['not found: no workspace (the shell asks)', async () => undefined, undefined],
  ])('a trial login-required is re-checked with PUB-1 (%s)', async (_name, answer, expected) => {
    const page = new FakePage('/t/beta-labs/tenders');
    cache(page, [{ slug: 'beta-labs', realm: 'trial', trial: true }]);
    page.install();
    void provider().init();
    await flush(() => page.assigned.length > 0);
    expect(new URL(page.assigned.at(-1)!).pathname).toContain('/realms/trial/');
    page.url = new URL(kc.deny(page.assigned.at(-1)!, 'login_required'));
    resolver.resolve.mockImplementation(answer);
    expect(await provider().init()).toEqual({ status: 'anonymous', reason: 'login-required', ...(expected ? { workspace: expected } : {}) });
    expect(resolver.resolve).toHaveBeenCalledExactlyOnceWith('beta-labs', expect.any(AbortSignal));
  });

  // Code review (2026-11-24): init() must not wait on a slow PUB-1, and a malformed record slug never reaches it.
  it('a trial re-check slower than 5 s settles with the tried workspace', async () => {
    const page = new FakePage('/t/beta-labs/');
    cache(page, [{ slug: 'beta-labs', realm: 'trial', trial: true }]);
    page.install();
    void provider().init();
    await flush(() => page.assigned.length > 0);
    page.url = new URL(kc.deny(page.assigned.at(-1)!, 'login_required'));
    resolver.resolve.mockImplementation(() => new Promise(() => {})); // ignores the signal, never answers
    let settled: unknown;
    void provider().init().then((s) => (settled = s));
    await flush(() => resolver.resolve.mock.calls.length > 0); // the 5 s timer is set in the same synchronous step as the PUB-1 call
    expect(settled).toBeUndefined();
    await vi.advanceTimersByTimeAsync(5_000);
    await flush(() => settled !== undefined);
    expect(settled).toEqual({ status: 'anonymous', reason: 'login-required', workspace: { realm: 'trial', trial: true, slug: 'beta-labs' } });
    expect(resolver.resolve.mock.calls[0]![1]).toBeInstanceOf(AbortSignal);
    expect((resolver.resolve.mock.calls[0]![1] as AbortSignal).aborted).toBe(true);
  });

  it('a pending record without a usable slug is not re-checked: the trial realm cannot name the tenant (code review)', async () => {
    const page = new FakePage('/t/beta-labs/');
    cache(page, [{ slug: 'beta-labs', realm: 'trial', trial: true }]);
    page.install();
    void provider().init();
    await flush(() => page.assigned.length > 0);
    const state = authorizeParams(page).get('state')!;
    const record = JSON.parse(page.session.getItem(`${PENDING_PREFIX}${state}`)!);
    page.session.setItem(`${PENDING_PREFIX}${state}`, JSON.stringify({ ...record, workspace: { ...record.workspace, slug: null } }));
    page.url = new URL(kc.deny(page.assigned.at(-1)!, 'login_required'));
    await provider().init();
    expect(resolver.resolve).not.toHaveBeenCalled();
  });

  it('a sign-out in another tab during the re-check settles as signed out (code review)', async () => {
    const page = new FakePage('/t/beta-labs/');
    cache(page, [{ slug: 'beta-labs', realm: 'trial', trial: true }]);
    page.install();
    void provider().init();
    await flush(() => page.assigned.length > 0);
    page.url = new URL(kc.deny(page.assigned.at(-1)!, 'login_required'));
    resolver.resolve.mockImplementation(async () => {
      page.local.setItem(SIGNED_OUT_KEY, '1'); // tab B signed out meanwhile
      return { realm: 'trial', trial: true, slug: 'beta-labs' };
    });
    expect(await provider().init()).toEqual({ status: 'anonymous', workspace: { realm: 'trial', trial: true, slug: 'beta-labs' }, reason: 'signed-out' });
  });

  it('a workspace switch in another tab during the re-check settles without the stale workspace (code review)', async () => {
    const page = new FakePage('/t/beta-labs/');
    cache(page, [{ slug: 'beta-labs', realm: 'trial', trial: true }]);
    page.install();
    void provider().init();
    await flush(() => page.assigned.length > 0);
    page.url = new URL(kc.deny(page.assigned.at(-1)!, 'login_required'));
    resolver.resolve.mockImplementation(async () => {
      new FakeBroadcastChannel('platform-auth').postMessage({ type: 'workspace-switched' }); // tab B
      return { realm: 'trial', trial: true, slug: 'beta-labs' };
    });
    expect(await provider().init()).toEqual({ status: 'anonymous', reason: 'none' });
  });

  it('a sign-in finishing while another tab switched workspace is dropped (code review)', async () => {
    const page = new FakePage('/');
    page.install();
    await provider().login({ workspace: ACME, returnUrl: '/t/acme/' });
    page.url = new URL(kc.approve(page.assigned.at(-1)!));
    const idp = provider();
    const settled = idp.init();
    new FakeBroadcastChannel('platform-auth').postMessage({ type: 'workspace-switched' }); // tab B, during the exchange
    expect(await settled).toEqual({ status: 'anonymous', reason: 'none' });
    expect(await idp.getAccessToken()).toBeUndefined();
  });

  it('a paid login-required is not re-checked', async () => {
    const page = new FakePage('/t/acme/');
    cache(page, [{ slug: 'acme', realm: 'tenant-acme', trial: false }]);
    page.install();
    void provider().init();
    await flush(() => page.assigned.length > 0);
    page.url = new URL(kc.deny(page.assigned.at(-1)!, 'login_required'));
    await provider().init();
    expect(resolver.resolve).not.toHaveBeenCalled();
  });

  it('an error on an interactive login is anonymous none', async () => {
    const page = new FakePage('/');
    page.install();
    await provider().login({ workspace: ACME });
    page.url = new URL(kc.deny(page.assigned.at(-1)!, 'access_denied'));
    expect(await provider().init()).toEqual({ status: 'anonymous', reason: 'none' });
  });
});

describe('restoring a session on page load', () => {
  it('redirects once with prompt=none to the cached workspace of the URL slug, and never settles', async () => {
    const page = new FakePage('/t/acme/tenders/42?x=1');
    cache(page, [
      { slug: 'globex', realm: 'tenant-globex', trial: false },
      { slug: 'acme', realm: 'tenant-acme', trial: false },
    ]);
    page.install();
    let settled = false;
    void provider().init().then(() => (settled = true));
    await flush(() => page.assigned.length > 0);
    expect(settled).toBe(false);
    expect(new URL(page.assigned[0]!).pathname).toBe('/realms/tenant-acme/protocol/openid-connect/auth');
    const state = authorizeParams(page).get('state')!;
    expect(JSON.parse(page.session.getItem(`${PENDING_PREFIX}${state}`)!)).toMatchObject({ reason: 'restore', returnUrl: '/t/acme/tenders/42?x=1' });
    expect(page.session.getItem(RESTORE_MARK_KEY)).not.toBeNull();

    // Keycloak's SSO session signs the user in silently; the mark is cleared.
    page.url = new URL(kc.approve(page.assigned[0]!));
    expect((await provider().init()).status).toBe('authenticated');
    expect(page.session.getItem(RESTORE_MARK_KEY)).toBeNull();
    expect(page.url.pathname).toBe('/t/acme/tenders/42');
  });

  it('never falls back to another cached workspace for a slug it has no entry for', async () => {
    const page = new FakePage('/t/globex/');
    cache(page, [{ slug: 'acme', realm: 'tenant-acme', trial: false }]);
    page.install();
    expect(await provider().init()).toEqual({ status: 'anonymous', reason: 'none' });
    expect(page.assigned).toEqual([]);
  });

  it('uses the most recent cached workspace when the URL has no slug', async () => {
    const page = new FakePage('/');
    cache(page, [
      { slug: 'globex', realm: 'tenant-globex', trial: false },
      { slug: 'acme', realm: 'tenant-acme', trial: false },
    ]);
    page.install();
    void provider().init();
    await flush(() => page.assigned.length > 0);
    expect(new URL(page.assigned[0]!).pathname).toContain('/realms/tenant-globex/');
  });

  it('the loop guard allows one attempt per tab', async () => {
    const page = new FakePage('/t/acme/');
    cache(page, [{ slug: 'acme', realm: 'tenant-acme', trial: false }]);
    page.session.setItem(RESTORE_MARK_KEY, '1');
    page.install();
    expect(await provider().init()).toEqual({ status: 'anonymous', reason: 'none' });
    expect(page.assigned).toEqual([]);
  });

  it('the signed-out mark skips the restore', async () => {
    const page = new FakePage('/t/acme/');
    cache(page, [{ slug: 'acme', realm: 'tenant-acme', trial: false }]);
    page.local.setItem(SIGNED_OUT_KEY, '1');
    page.install();
    expect(await provider().init()).toEqual({ status: 'anonymous', reason: 'signed-out' });
    expect(page.assigned).toEqual([]);
  });

  it('no cache, no hint: anonymous none', async () => {
    new FakePage('/').install();
    expect(await provider().init()).toEqual({ status: 'anonymous', reason: 'none' });
  });
});

describe('refresh', () => {
  it('runs at exp − 60 s and rotates the refresh token', async () => {
    const page = new FakePage('/');
    const { idp } = await signIn(page);
    const first = await idp.getAccessToken();
    await vi.advanceTimersByTimeAsync(239_000);
    expect(kc.requests).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(1_000);
    expect(kc.requests.map((r) => r.grant)).toEqual(['authorization_code', 'refresh_token']);
    expect(await idp.getAccessToken()).not.toBe(first);
    // The timer keeps the session going, each time with the token the last refresh returned.
    await vi.advanceTimersByTimeAsync(240_000 * 4);
    expect(kc.requests.filter((r) => r.grant === 'refresh_token')).toHaveLength(5);
    expect(kc.reuseDetected).toBe(0);
    expect(idp.getState().status).toBe('authenticated');
  });

  it('is single-flight: concurrent callers share one request', async () => {
    const { idp } = await signIn(new FakePage('/'));
    const results = await Promise.all([idp.refresh(), idp.refresh(), idp.refresh(), idp.getAccessToken()]);
    expect(results.slice(0, 3)).toEqual([true, true, true]);
    expect(kc.requests.filter((r) => r.grant === 'refresh_token')).toHaveLength(1);
    await Promise.all([idp.refresh(), idp.refresh()]);
    expect(kc.requests.filter((r) => r.grant === 'refresh_token')).toHaveLength(2);
    expect(kc.reuseDetected).toBe(0);
  });

  it('gives each tab its own lineage: alternate refreshes never look like reuse', async () => {
    const shared = new FakePage('/').local;
    const a = new FakePage('/', shared);
    const b = new FakePage('/', shared);
    const { idp: tabA } = await signIn(a);
    const { idp: tabB } = await signIn(b);
    for (let round = 0; round < 5; round++) {
      a.install();
      expect(await tabA.refresh()).toBe(true);
      b.install();
      expect(await tabB.refresh()).toBe(true);
    }
    expect(kc.reuseDetected).toBe(0);
  });

  it('joins the refresh when the access token has expired', async () => {
    const { idp } = await signIn(new FakePage('/'));
    vi.setSystemTime(Date.now() + 299_000);
    const [t1, t2] = await Promise.all([idp.getAccessToken(), idp.getAccessToken()]);
    expect(t1).toBe(t2);
    expect(kc.requests.filter((r) => r.grant === 'refresh_token')).toHaveLength(1);
  });

  it('invalid_grant before the refresh token expiry is a server-ended session', async () => {
    const { idp } = await signIn(new FakePage('/'));
    const states: SessionState[] = [];
    idp.subscribe((s) => states.push(s));
    kc.sessionRevoked = true; // e.g. trial → paid conversion terminated the sessions
    expect(await idp.refresh()).toBe(false);
    expect(states.at(-1)).toEqual({ status: 'expired', workspace: ACME, serverEnded: true, idle: false });
    expect(await idp.getAccessToken()).toBeUndefined();
    expect(await idp.refresh()).toBe(false);
    expect(kc.requests.filter((r) => r.grant === 'refresh_token')).toHaveLength(1);
  });

  it('a refresh token past its own expiry ends the session naturally, without sending it', async () => {
    kc.refreshTtl = 600;
    const { idp } = await signIn(new FakePage('/'));
    vi.setSystemTime(Date.now() + 601_000);
    expect(await idp.refresh()).toBe(false);
    expect(idp.getState()).toEqual({ status: 'expired', workspace: ACME, serverEnded: false, idle: false });
    expect(kc.requests.filter((r) => r.grant === 'refresh_token')).toHaveLength(0);
  });

  it.each(['network-after-send', 'server-error', 'timeout-after-rotate', 'unavailable-after-rotate', 'bad-id-token'] as const)(
    'after an ambiguous failure (%s) drops the lineage and restores with prompt=none, never resending the token',
    async (failure) => {
      const page = new FakePage('/');
      const { idp } = await signIn(page, ACME, { returnUrl: '/t/acme/tenders/7' });
      const reasons: string[] = [];
      idp.beforeRedirect((r) => reasons.push(r.reason));
      page.assigned.length = 0;
      kc.failures = [failure];
      expect(await idp.refresh()).toBe(false);
      await flush(() => page.assigned.length > 0);
      expect(await idp.getAccessToken()).toBeUndefined();
      expect(reasons).toEqual(['restore']);
      const p = authorizeParams(page);
      expect(p.get('prompt')).toBe('none');
      expect(new URL(page.assigned[0]!).pathname).toContain('/realms/tenant-acme/');
      expect(JSON.parse(page.session.getItem(`${PENDING_PREFIX}${p.get('state')}`)!).returnUrl).toBe('/t/acme/tenders/7');
      expect(await idp.refresh()).toBe(false);
      expect(kc.requests.filter((r) => r.grant === 'refresh_token')).toHaveLength(1);
      expect(kc.reuseDetected).toBe(0);
    },
  );

  it('an ambiguous failure while offline waits for the online event before redirecting', async () => {
    const page = new FakePage('/');
    const { idp } = await signIn(page);
    page.assigned.length = 0;
    kc.failures = ['network-after-send'];
    kc.fetch.mockImplementationOnce(async () => {
      page.online = false;
      throw new TypeError('Failed to fetch');
    });
    await idp.refresh();
    await flush();
    expect(page.assigned).toEqual([]);
    page.goOnline();
    await flush(() => page.assigned.length > 0);
    expect(authorizeParams(page).get('prompt')).toBe('none');
  });

  it('a logout while the restore waits for the network: back online, nothing redirects', async () => {
    const page = new FakePage('/');
    const { idp } = await signIn(page);
    page.assigned.length = 0;
    kc.fetch.mockImplementationOnce(async () => {
      page.online = false;
      throw new TypeError('Failed to fetch');
    });
    await idp.refresh();
    await idp.logout({ global: false });
    page.goOnline();
    await flush();
    expect(page.assigned).toEqual([]); // the restore was abandoned by the logout
    expect(idp.getState()).toMatchObject({ status: 'anonymous', reason: 'signed-out' });
  });

  it('a restore that cannot start (sessionStorage refuses the PKCE record) is logged and expires the session', async () => {
    const page = new FakePage('/');
    const { idp } = await signIn(page);
    page.assigned.length = 0;
    kc.failures = ['network-after-send'];
    // The loop guard is set; only the PKCE record (the redirect's state) cannot be stored.
    const setItem = page.session.setItem.bind(page.session);
    vi.spyOn(page.session, 'setItem').mockImplementation((k: string, v: string) => {
      if (k.startsWith(PENDING_PREFIX)) throw new DOMException('quota', 'QuotaExceededError');
      setItem(k, v);
    });
    await idp.refresh();
    await flush(() => idp.getState().status !== 'authenticated');
    expect(errors).toHaveBeenCalledWith(expect.stringContaining('silent sign-in could not start'), expect.anything());
    expect(idp.getState().status).toBe('expired');
    expect(page.assigned).toEqual([]);
  });

  it('offline at the start keeps the token and refreshes once online', async () => {
    const page = new FakePage('/');
    const { idp } = await signIn(page);
    const token = await idp.getAccessToken();
    page.online = false;
    expect(await idp.refresh()).toBe(false);
    expect(kc.requests).toHaveLength(1);
    expect(await idp.getAccessToken()).toBe(token);
    page.goOnline();
    await flush();
    expect(kc.requests.map((r) => r.grant)).toEqual(['authorization_code', 'refresh_token']);
    expect(await idp.getAccessToken()).not.toBe(token);
    expect(page.assigned.filter((u) => u.includes('prompt=none'))).toEqual([]);
  });
});

describe('idle timeout', () => {
  it('expires every tab together after idleTimeoutMs without activity, and rotates the session id', async () => {
    const page = new FakePage('/');
    const { idp } = await signIn(page);
    const sid = page.local.getItem(SESSION_ID_STORAGE_KEY);
    await vi.advanceTimersByTimeAsync(1_800_000 + 15_000);
    expect(idp.getState()).toEqual({ status: 'expired', workspace: ACME, serverEnded: false, idle: true });
    expect(page.local.getItem(SESSION_ID_STORAGE_KEY)).not.toBe(sid);
    expect(await idp.getAccessToken()).toBeUndefined();
  });

  it('an expired tab follows another tab\'s sign-out: signed out, and its storage no longer the tenant\'s (review: cross-tab)', async () => {
    const page = new FakePage('/');
    const { idp } = await signIn(page);
    expect(getRuntime().storageNamespace).toBe('tenant-acme');
    await vi.advanceTimersByTimeAsync(1_800_000 + 15_000);
    expect(idp.getState().status).toBe('expired');
    new FakeBroadcastChannel('platform-auth').postMessage({ type: 'logout' }); // another tab signs out
    await flush(() => idp.getState().status === 'anonymous');
    expect(idp.getState()).toEqual({ status: 'anonymous', workspace: ACME, reason: 'signed-out' });
    expect(getRuntime().storageNamespace).toBe('anon');
  });

  it('a tab finishing its sign-in drops it when another tab signed out meanwhile (review: loading race)', async () => {
    const page = new FakePage('/');
    page.install();
    await provider().login({ workspace: ACME, returnUrl: '/t/acme/' });
    page.url = new URL(kc.approve(page.assigned.at(-1)!));
    let release!: () => void;
    const held = new Promise<void>((r) => (release = r));
    const real = kc.fetch.getMockImplementation()!;
    kc.fetch.mockImplementationOnce(async (input, init) => {
      await held; // the code exchange is slow
      return real(input, init);
    });
    const idp = provider();
    const settled = idp.init();
    await flush(() => kc.fetch.mock.calls.length > 0);
    new FakeBroadcastChannel('platform-auth').postMessage({ type: 'logout' });
    await flush();
    release();
    expect((await settled).status).toBe('anonymous');
    expect(getRuntime().storageNamespace).toBe('anon');
    expect(await idp.getAccessToken()).toBeUndefined();
  });

  it.each([
    ['this tab\'s logout', (idp: IdentityProvider) => idp.logout({ global: false })],
    ['this tab\'s workspace switch', (idp: IdentityProvider) => idp.switchWorkspace(GLOBEX)],
  ])('%s drops the permissions, flags and read-only mark too (review 3)', async (_name, act) => {
    const page = new FakePage('/');
    const { idp } = await signIn(page);
    const rt = getRuntime();
    let ended = false;
    rt.openStreams.add(() => (ended = true)); // an open ApiClient.stream
    Object.assign(rt, { authzSubject: { roles: ['admin'] }, flagProvider: { get: () => true }, readOnlyDenied: true });
    await act(idp);
    expect(ended).toBe(true);
    expect([rt.authzSubject, rt.flagProvider, rt.readOnlyDenied, rt.storageNamespace]).toEqual([undefined, undefined, false, 'anon']);
  });

  it('a sign-out in another tab also drops this tab\'s permissions, flags and read-only mark (review 3)', async () => {
    const page = new FakePage('/');
    const { idp } = await signIn(page);
    const rt = getRuntime();
    let stopped = false;
    Object.assign(rt, { authzSubject: { roles: ['admin'] }, flagProvider: { get: () => true }, readOnlyDenied: true, stopFlagWatching: () => (stopped = true) });
    new FakeBroadcastChannel('platform-auth').postMessage({ type: 'logout' });
    await flush(() => idp.getState().status === 'anonymous');
    expect([rt.authzSubject, rt.flagProvider, rt.readOnlyDenied, rt.storageNamespace]).toEqual([undefined, undefined, false, 'anon']);
    expect(stopped).toBe(true);
  });

  it('activity in any tab keeps the session alive', async () => {
    const page = new FakePage('/');
    const { idp } = await signIn(page);
    for (let i = 0; i < 4; i++) {
      await vi.advanceTimersByTimeAsync(1_000_000);
      if (i % 2) page.events.dispatchEvent(new Event('keydown'));
      else page.local.setItem(ACTIVITY_KEY, String(Date.now())); // another tab
    }
    expect(idp.getState().status).toBe('authenticated');
  });
});

describe('logout', () => {
  it('{ global: false } (local only): drops tokens, clears app storage, rotates the session id, marks signed-out, tells other tabs; sends no end-session request', async () => {
    const shared = new FakePage('/').local;
    const a = new FakePage('/', shared);
    const b = new FakePage('/', shared);
    const { idp: tabB } = await signIn(b);
    const { idp: tabA } = await signIn(a);
    storage('tenders').set('filter', 'open');
    const sid = shared.getItem(SESSION_ID_STORAGE_KEY);
    const cached = JSON.stringify([{ slug: 'acme', realm: 'tenant-acme', trial: false }]);
    shared.setItem(WORKSPACE_CACHE_KEY, cached);

    await tabA.logout({ global: false });
    expect(tabA.getState()).toEqual({ status: 'anonymous', workspace: ACME, reason: 'signed-out' });
    expect(await tabA.getAccessToken()).toBeUndefined();
    expect(shared.getItem('@bcbp-solutions-fzc-llc/frontend-sdk:storage:tenant-acme:tenders:filter')).toBeNull();
    expect(shared.getItem(WORKSPACE_CACHE_KEY)).toBe(cached); // the next login needs it
    expect(shared.getItem(SESSION_ID_STORAGE_KEY)).not.toBe(sid);
    expect(shared.getItem(SIGNED_OUT_KEY)).not.toBeNull();
    expect(FakeBroadcastChannel.sent).toEqual([{ type: 'logout' }]);
    expect(a.assigned.filter((u) => u.includes('/logout'))).toEqual([]);

    await flush();
    expect(tabB.getState()).toEqual({ status: 'anonymous', workspace: ACME, reason: 'signed-out' });
    expect(await tabB.getAccessToken()).toBeUndefined();

    // A reload does not undo it, although Keycloak's SSO session is still alive.
    a.url = new URL('/t/acme/', ORIGIN);
    a.install();
    expect(await provider().init()).toEqual({ status: 'anonymous', reason: 'signed-out' });
  });

  it('by default (report Issue 10): signs out locally as above, then ends the SSO session at the realm end-session endpoint', async () => {
    const page = new FakePage('/');
    const { idp } = await signIn(page);
    const before = page.assigned.length;
    await idp.logout();
    expect(idp.getState()).toEqual({ status: 'anonymous', workspace: ACME, reason: 'signed-out' });
    expect(await idp.getAccessToken()).toBeUndefined();
    expect(page.local.getItem(SIGNED_OUT_KEY)).not.toBeNull();
    expect(FakeBroadcastChannel.sent).toEqual([{ type: 'logout' }]);
    expect(page.assigned.slice(before)).toHaveLength(1); // exactly one navigation: the end-session request
    // A form POST (review: id_token_hint): the ID token is in the body, never in a URL or the history.
    const { url, fields } = page.posted.at(-1)!;
    expect(url).toBe(`${IDP}/realms/tenant-acme/protocol/openid-connect/logout`);
    expect(fields.client_id).toBe(CLIENT);
    expect(fields.post_logout_redirect_uri).toBe(`${ORIGIN}/`);
    expect(fields.id_token_hint!.split('.')).toHaveLength(3);
    expect(page.assigned.join(' ')).not.toMatch(/id_token_hint|eyJ/);
  });

  it('{ global: true } is the same as the default', async () => {
    const page = new FakePage('/');
    const { idp } = await signIn(page);
    await idp.logout({ global: true });
    const { url, fields } = page.posted.at(-1)!;
    expect(url).toBe(`${IDP}/realms/tenant-acme/protocol/openid-connect/logout`);
    expect(fields.client_id).toBe(CLIENT);
    expect(fields.post_logout_redirect_uri).toBe(`${ORIGIN}/`);
    expect(fields.id_token_hint!.split('.')).toHaveLength(3);
  });

  it('the channel never carries a token', async () => {
    const { idp } = await signIn(new FakePage('/'));
    await idp.switchWorkspace(GLOBEX);
    await idp.logout();
    expect(JSON.stringify(FakeBroadcastChannel.sent)).not.toMatch(/at-|eyJ/);
  });
});

describe('shared device', () => {
  it('after a local logout, Sign in asks for credentials (prompt=login) until a sign-in succeeds', async () => {
    const page = new FakePage('/');
    const { idp } = await signIn(page);
    await idp.logout();
    page.install();
    await provider().login({ workspace: ACME });
    expect(authorizeParams(page).get('prompt')).toBe('login');
    // An explicit prompt from the caller wins.
    await provider().login({ workspace: ACME, prompt: 'login' });
    expect(authorizeParams(page).get('prompt')).toBe('login');

    // The sign-in clears the mark; the next login uses the SSO session as usual.
    page.url = new URL(kc.approve(page.assigned.at(-1)!));
    expect((await provider().init()).status).toBe('authenticated');
    expect(page.local.getItem(SIGNED_OUT_KEY)).toBeNull();
    await provider().login({ workspace: ACME });
    expect(authorizeParams(page).get('prompt')).toBeNull();
  });

  it('a different user signing in to the same workspace never sees the previous user\'s app storage', async () => {
    const shared = new FakePage('/').local;
    await signIn(new FakePage('/', shared));
    storage('tenders').set('filter', 'mine');
    expect(shared.getItem(LAST_USER_KEY)).toMatch(/^[0-9a-f]{64}$/);

    // The same user again (e.g. after step-up) keeps it.
    await signIn(new FakePage('/', shared));
    expect(storage('tenders').get('filter')).toBe('mine');

    // Idle expiry, then someone else signs in with prompt=login in the same realm.
    const { state } = await signIn(new FakePage('/', shared), ACME, { claims: { sub: 'user-2', name: 'Bob' } });
    expect(state).toMatchObject({ status: 'authenticated', user: { sub: 'user-2' } });
    expect(shared.getItem('@bcbp-solutions-fzc-llc/frontend-sdk:storage:tenant-acme:tenders:filter')).toBeNull();
    expect(storage('tenders').get('filter')).toBeUndefined();
    // Only a hash is kept, never the sub.
    expect(shared.getItem(LAST_USER_KEY)).toMatch(/^[0-9a-f]{64}$/);
    expect(new FakePage('/', shared).storedValues()).not.toMatch(/user-1|user-2/);
  });

  it('the first recorded sign-in keeps a draft saved before the redirect; a different user afterwards still clears', async () => {
    // A browser with no user fingerprint yet (first sign-in, or the SDK was just upgraded) and a
    // draft saved by useBeforeAuthRedirect just before the login redirect.
    const page = new FakePage('/');
    page.install();
    getRuntime().storageNamespace = 'tenant-acme';
    storage('tenders', { area: 'session' }).set('draft:edit-1', { title: 'x' });
    storage('tenders').set('filter', 'mine');
    expect(page.local.getItem(LAST_USER_KEY)).toBeNull();

    expect((await signIn(page)).state.status).toBe('authenticated');
    expect(storage('tenders', { area: 'session' }).get('draft:edit-1')).toEqual({ title: 'x' });
    expect(storage('tenders').get('filter')).toBe('mine');
    expect(page.local.getItem(LAST_USER_KEY)).toMatch(/^[0-9a-f]{64}$/);

    // Someone else signs in on this browser: the first user's storage goes.
    await signIn(new FakePage('/', page.local), ACME, { claims: { sub: 'user-2', name: 'Bob' } });
    expect(page.local.getItem('@bcbp-solutions-fzc-llc/frontend-sdk:storage:tenant-acme:tenders:filter')).toBeNull();
    expect(storage('tenders').get('filter')).toBeUndefined();
  });

  it('an unreadable user fingerprint clears app storage (fail safe)', async () => {
    const shared = new FakePage('/').local;
    await signIn(new FakePage('/', shared));
    storage('tenders').set('filter', 'mine');
    const getItem = shared.getItem.bind(shared);
    vi.spyOn(shared, 'getItem').mockImplementation((k: string) => {
      if (k === LAST_USER_KEY) throw new DOMException('denied', 'SecurityError');
      return getItem(k);
    });
    await signIn(new FakePage('/', shared));
    expect(shared.getItem('@bcbp-solutions-fzc-llc/frontend-sdk:storage:tenant-acme:tenders:filter')).toBeNull();
  });
});

describe('switchWorkspace', () => {
  it('logs out of the current realm locally, then logs in to the new one', async () => {
    const shared = new FakePage('/').local;
    const b = new FakePage('/', shared);
    const a = new FakePage('/', shared);
    const { idp: tabB } = await signIn(b);
    const { idp: tabA } = await signIn(a);
    storage('tenders').set('filter', 'open');
    const reasons: string[] = [];
    tabA.beforeRedirect((r) => reasons.push(r.reason));
    await tabA.switchWorkspace(GLOBEX);
    expect(await tabA.getAccessToken()).toBeUndefined();
    expect(shared.getItem('@bcbp-solutions-fzc-llc/frontend-sdk:storage:tenant-acme:tenders:filter')).toBeNull();
    expect(shared.getItem(SIGNED_OUT_KEY)).toBeNull();
    expect(reasons).toEqual(['switch']);
    expect(new URL(a.assigned.at(-1)!).pathname).toContain('/realms/tenant-globex/');
    expect(FakeBroadcastChannel.sent).toEqual([{ type: 'workspace-switched' }]);
    await flush();
    expect(tabB.getState()).toEqual({ status: 'expired', workspace: ACME, serverEnded: false, idle: false });
  });

  // web-shell ask 3 (2026-11-24): from a refusal screen, a switch within the same realm must not ride the SSO session.
  it("passes prompt: 'login' through, and sends no prompt by default", async () => {
    const page = new FakePage('/');
    const { idp } = await signIn(page);
    await idp.switchWorkspace(BETA, { prompt: 'login' });
    expect(authorizeParams(page).get('prompt')).toBe('login');
    const { idp: again } = await signIn(page);
    await again.switchWorkspace(GLOBEX);
    expect(authorizeParams(page).get('prompt')).toBeNull();
  });

  // Code review (2026-11-24): a switch within the realm would ride the SSO session back to the same user.
  it('a switch within the current realm asks for credentials without the option', async () => {
    const page = new FakePage('/');
    const { idp } = await signIn(page);
    await idp.switchWorkspace(ACME);
    expect(authorizeParams(page).get('prompt')).toBe('login');
  });

  it('from an anonymous login-required state, a switch within its realm asks for credentials (code review)', async () => {
    const page = new FakePage('/t/acme/');
    cache(page, [{ slug: 'acme', realm: 'tenant-acme', trial: false }]);
    page.install();
    void provider().init();
    await flush(() => page.assigned.length > 0);
    page.url = new URL(kc.deny(page.assigned.at(-1)!, 'login_required'));
    const idp = provider();
    await idp.init();
    await idp.switchWorkspace(ACME);
    expect(authorizeParams(page).get('prompt')).toBe('login');
    await idp.switchWorkspace(GLOBEX); // another realm: no prompt
    expect(authorizeParams(page).get('prompt')).toBeNull();
  });

  it("after a sign-out, a switch asks for credentials as login() does (invariant review)", async () => {
    const page = new FakePage('/');
    const { idp } = await signIn(page);
    await idp.logout({ global: false });
    await idp.switchWorkspace(GLOBEX);
    expect(authorizeParams(page).get('prompt')).toBe('login');
  });
});

describe('step-up', () => {
  it('needsStepUp compares auth_time with the window; unknown is false', async () => {
    const now = Math.floor(Date.now() / 1000);
    const { idp } = await signIn(new FakePage('/'), ACME, { claims: { auth_time: now - 600 } });
    expect(idp.needsStepUp(300)).toBe(true);
    expect(idp.needsStepUp(900)).toBe(false);
    const { idp: noAuthTime } = await signIn(new FakePage('/'));
    expect(noAuthTime.needsStepUp(0)).toBe(false);
  });

  it('reauthenticate redirects with prompt=login and max_age after beforeRedirect', async () => {
    const page = new FakePage('/');
    const { idp } = await signIn(page);
    const reasons: string[] = [];
    idp.beforeRedirect(() => {
      throw new Error('listener bug'); // logged and ignored
    });
    idp.beforeRedirect((r) => reasons.push(r.reason));
    await idp.reauthenticate({ maxAgeSeconds: 300, returnUrl: '/t/acme/approvals/9' });
    const p = authorizeParams(page);
    expect([p.get('prompt'), p.get('max_age')]).toEqual(['login', '300']);
    expect(reasons).toEqual(['step-up']);
    expect(JSON.parse(page.session.getItem(`${PENDING_PREFIX}${p.get('state')}`)!)).toMatchObject({ reason: 'step-up', returnUrl: '/t/acme/approvals/9' });
  });

  it('a step-up answer whose auth_time is older than max_age is reported (review: auth_time)', async () => {
    const page = new FakePage('/');
    const { idp } = await signIn(page, ACME, { claims: { auth_time: Math.floor(Date.now() / 1000) } });
    await vi.advanceTimersByTimeAsync(600_000); // ten minutes later (inside the idle timeout)
    await idp.reauthenticate({ maxAgeSeconds: 300 });
    // An IdP that ignored prompt=login returns the old session: the same auth_time, ten minutes old.
    page.url = new URL(kc.approve(page.assigned.at(-1)!, { claims: { auth_time: Math.floor(Date.now() / 1000) - 600 } }));
    await provider().init();
    expect(warns).toHaveBeenCalledWith(expect.stringContaining('step-up not performed by the identity provider'), expect.objectContaining({ max_age: 300 }));
    warns.mockClear();
    await provider().reauthenticate({ maxAgeSeconds: 300 }).catch(() => {});
    page.url = new URL(kc.approve(page.assigned.at(-1)!, { claims: { auth_time: Math.floor(Date.now() / 1000) } }));
    await provider().init();
    expect(warns).not.toHaveBeenCalledWith(expect.stringContaining('step-up not performed'), expect.anything());
  });

  it('reauthenticate needs a session', async () => {
    new FakePage('/').install();
    await expect(provider().reauthenticate({ maxAgeSeconds: 300 })).rejects.toThrow('signed-in');
  });
});

describe('initializeAuth and getSession', () => {
  it('installs the provider and the TokenSource /http uses; onUnauthorized never redirects', async () => {
    expect(getSession()).toEqual({ status: 'loading' });
    const page = new FakePage('/');
    const { idp } = await signIn(page);
    page.assigned.length = 0;
    const source = initializeAuth(idp);
    expect(getRuntime().tokenSource).toBe(source);
    expect(getSession()).toBe(idp.getState());
    expect(await source.getAccessToken()).toBe(await idp.getAccessToken());
    expect(await source.refresh()).toBe(true);
    source.onUnauthorized();
    expect(page.assigned).toEqual([]);
    expect(getSession().status).toBe('authenticated');
  });
});

describe('signInAgain', () => {
  const expired = (o: { serverEnded: boolean; idle: boolean }) => ({ status: 'expired', workspace: ACME, ...o }) as const;

  it('after the idle timeout logs in with prompt=login to the cached workspace', async () => {
    const page = new FakePage('/t/acme/tenders?x=1');
    cache(page, [{ slug: 'acme', realm: 'tenant-acme', trial: false }]);
    page.install();
    const idp = provider();
    await signInAgain({ idp, state: expired({ serverEnded: false, idle: true }), resolver, cfg: cfg.auth, ask: vi.fn() });
    const p = authorizeParams(page);
    expect(p.get('prompt')).toBe('login');
    expect(resolver.resolve).not.toHaveBeenCalled();
    expect(JSON.parse(page.session.getItem(`${PENDING_PREFIX}${p.get('state')}`)!).returnUrl).toBe('/t/acme/tenders?x=1');
  });

  it('after a server-ended session resolves the slug again (trial → paid moved the realm)', async () => {
    const page = new FakePage('/t/beta-labs/');
    cache(page, [{ slug: 'beta-labs', realm: 'trial', trial: true }]);
    page.install();
    resolver.resolve.mockResolvedValue({ realm: 'tenant-beta-labs', trial: false });
    await signInAgain({ idp: provider(), state: expired({ serverEnded: true, idle: false }), resolver, cfg: cfg.auth, ask: vi.fn() });
    expect(resolver.resolve).toHaveBeenCalledWith('beta-labs', expect.any(AbortSignal));
    expect(new URL(page.assigned.at(-1)!).pathname).toContain('/realms/tenant-beta-labs/');
    expect(authorizeParams(page).get('prompt')).toBeNull();
  });

  // web-shell alpha.8 follow-up 3 (2026-11-25): the shell decides per chosen workspace (a trial one it cannot
  // check after sign-in asks for credentials); the idle timeout still forces them.
  it.each([
    ['the callback answers login', { idle: false, answer: 'login' as const }, 'login'],
    ['the callback answers undefined, not idle', { idle: false, answer: undefined }, null],
    ['idle: login whatever the callback answers', { idle: true, answer: undefined }, 'login'],
  ])('prompt callback: %s', async (_n, o, expected) => {
    const page = new FakePage('/t/acme/tenders');
    cache(page, [{ slug: 'acme', realm: 'tenant-acme', trial: false }]);
    page.install();
    const prompt = vi.fn((_w: Workspace) => o.answer);
    await signInAgain({ idp: provider(), state: expired({ serverEnded: false, idle: o.idle }), resolver, cfg: cfg.auth, ask: vi.fn(), prompt });
    expect(authorizeParams(page).get('prompt')).toBe(expected);
    if (!o.idle) expect(prompt).toHaveBeenCalledWith({ realm: 'tenant-acme', trial: false, slug: 'acme' });
  });

  it('falls back to ask() when no workspace can be chosen', async () => {
    const page = new FakePage('/');
    page.install();
    const ask = vi.fn(async () => GLOBEX);
    await signInAgain({ idp: provider(), state: expired({ serverEnded: false, idle: false }), resolver, cfg: cfg.auth, ask });
    expect(ask).toHaveBeenCalledOnce();
    expect(new URL(page.assigned.at(-1)!).pathname).toContain('/realms/tenant-globex/');
  });
});

it('jwt helper builds three-part tokens', () => {
  expect(jwt({ a: 1 }).split('.')).toHaveLength(3);
});
