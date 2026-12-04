// Operator workspace: the platform realm as a sign-in target (auth.operatorRealm), kept apart from tenants.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { chooseWorkspace, createOidcProvider, rememberWorkspace, type Workspace, type WorkspaceResolver } from '../../../packages/frontend-sdk/src/auth/index.ts';
import { PENDING_PREFIX } from '../../../packages/frontend-sdk/src/auth/oidc.ts';
import { WORKSPACE_CACHE_KEY, workspaceFitsMode } from '../../../packages/frontend-sdk/src/auth/workspace.ts';
import { RuntimeConfigSchema, setRuntimeConfig, type RuntimeConfig } from '../../../packages/frontend-sdk/src/config/index.ts';
import { initializeCore } from '../../../packages/frontend-sdk/src/core/index.ts';
import { getRuntime, resetRuntimeForTests } from '../../../packages/frontend-sdk/src/internal/runtime.ts';
import { FakeBroadcastChannel, FakeKeycloak, FakePage, IDP, ORIGIN } from '../../fixtures/keycloak.ts';

const OPERATOR: Workspace = { realm: 'platform', trial: false, operator: true };
const ACME: Workspace = { realm: 'tenant-acme', trial: false, slug: 'acme' };
const OP_CLIENT = 'platform-web';

const base = {
  api: { baseUrl: '/api' },
  telemetry: {},
  remotes: { loadTimeoutMs: 10_000, retries: 0 },
  i18n: { defaultLocale: 'en', supportedLocales: ['en'] },
  appUpdate: { pollIntervalMs: 300_000 },
};
const parse = (auth: Record<string, unknown>) => RuntimeConfigSchema.parse({ ...base, auth: { idpOrigin: IDP, ...auth } });

let kc: FakeKeycloak;
let resolver: WorkspaceResolver & { resolve: ReturnType<typeof vi.fn> };
let errors: ReturnType<typeof vi.spyOn>;

const flush = async (until: () => boolean) => {
  for (let i = 0; i < 500; i++) {
    await vi.advanceTimersByTimeAsync(0);
    await new Promise((r) => setImmediate(r));
    if (until()) return;
  }
};

function use(auth: Record<string, unknown>): RuntimeConfig {
  const cfg = parse(auth);
  setRuntimeConfig(cfg);
  return cfg;
}
const provider = (cfg: RuntimeConfig) => createOidcProvider(cfg.auth, resolver);

async function signInOperator(cfg: RuntimeConfig, page: FakePage, claims?: Record<string, unknown>) {
  page.install();
  await provider(cfg).login({ workspace: OPERATOR, returnUrl: '/operator/tenants' });
  page.url = new URL(kc.approve(page.assigned.at(-1)!, claims ? { claims } : undefined));
  const idp = provider(cfg);
  return { idp, state: await idp.init() };
}

beforeEach(() => {
  resetRuntimeForTests();
  FakeBroadcastChannel.reset();
  vi.useFakeTimers({ now: new Date('2026-10-30T10:00:00Z'), toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date'] });
  vi.stubGlobal('BroadcastChannel', FakeBroadcastChannel);
  kc = new FakeKeycloak();
  kc.clientByRealm.set('platform', OP_CLIENT);
  vi.stubGlobal('fetch', kc.fetch);
  vi.spyOn(Math, 'random').mockReturnValue(0.5);
  errors = vi.spyOn(console, 'error').mockImplementation(() => {});
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  vi.spyOn(console, 'info').mockImplementation(() => {});
  initializeCore({ serviceName: 'web-app', domain: 'iam', environment: 'dev', buildVersion: '1.0.0' });
  resolver = { resolve: vi.fn(async () => undefined) };
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('auth.operatorRealm in the config', () => {
  it('is optional: without it nothing changes', () => {
    const a = parse({}).auth;
    expect(a.operatorRealm).toBeUndefined();
    expect(a.operatorClientId).toBeUndefined();
    expect(a.operatorMfaFreshnessSeconds).toBeUndefined();
  });

  it('accepts a slug-shaped realm, a client id and a step-up window', () => {
    const a = parse({ operatorRealm: 'platform', operatorClientId: OP_CLIENT, operatorMfaFreshnessSeconds: 900 }).auth;
    expect([a.operatorRealm, a.operatorClientId, a.operatorMfaFreshnessSeconds]).toEqual(['platform', OP_CLIENT, 900]);
  });

  it.each([
    ['the trial realm', { operatorRealm: 'trial' }],
    ['a realm that starts with paidRealmPrefix', { operatorRealm: 'tenant-ops' }],
    ['a realm that starts with a custom paidRealmPrefix', { paidRealmPrefix: 'org-', operatorRealm: 'org-platform' }],
    ["the anonymous storage namespace", { operatorRealm: 'anon' }],
    ["Keycloak's admin realm", { operatorRealm: 'master' }],
    ['an operator client id that is not an OIDC client id', { operatorRealm: 'platform', operatorClientId: 'bad id!' }],
    ['a window above 24 hours', { operatorRealm: 'platform', operatorMfaFreshnessSeconds: 86_401 }],
    ['a realm that is not slug-shaped', { operatorRealm: '../x' }],
    ['a window of 0 seconds', { operatorRealm: 'platform', operatorMfaFreshnessSeconds: 0 }],
  ])('refuses %s', (_name, auth) => {
    expect(() => parse(auth)).toThrow();
  });
});

describe('workspaceFitsMode', () => {
  it('an operator deployment takes only the operator workspace, any other deployment never takes it', () => {
    const op = parse({ operatorRealm: 'platform' }).auth;
    const tenant = parse({}).auth;
    expect(workspaceFitsMode(OPERATOR, op)).toBe(true);
    expect(workspaceFitsMode(ACME, op)).toBe(false);
    expect(workspaceFitsMode({ realm: 'platform' }, op)).toBe(false); // the realm alone is not enough
    expect(workspaceFitsMode({ realm: 'tenant-acme', operator: true }, op)).toBe(false);
    expect(workspaceFitsMode(OPERATOR, tenant)).toBe(false);
    expect(workspaceFitsMode(ACME, tenant)).toBe(true);
  });
});

describe('sign-in to the operator realm', () => {
  it('reaches authenticated with no PUB-1, no slug, no cache, no URL change and no tenant_id error', async () => {
    const cfg = use({ operatorRealm: 'platform', operatorClientId: OP_CLIENT });
    const page = new FakePage('/');
    page.install();
    await provider(cfg).login({ workspace: OPERATOR, returnUrl: '/operator/tenants' });
    const authorize = new URL(page.assigned.at(-1)!);
    expect(authorize.pathname).toBe('/realms/platform/protocol/openid-connect/auth');
    expect(authorize.searchParams.get('client_id')).toBe(OP_CLIENT);
    page.url = new URL(kc.approve(authorize.href, { claims: { tenant_id: 'ignored' } }));
    const state = await provider(cfg).init();

    expect(state).toMatchObject({ status: 'authenticated', workspace: OPERATOR });
    expect(state.status === 'authenticated' && state.user.tenantId).toBeUndefined(); // tenant_id is trial-only
    expect(page.url.href).toBe(`${ORIGIN}/operator/tenants`);
    expect(page.local.getItem(WORKSPACE_CACHE_KEY)).toBeNull();
    expect(resolver.resolve).not.toHaveBeenCalled();
    expect(errors).not.toHaveBeenCalled();
    expect(getRuntime().storageNamespace).toBe('platform'); // its own namespace, never a tenant's
  });

  it('falls back to clientId when operatorClientId is not set', async () => {
    const cfg = use({ operatorRealm: 'platform' });
    const page = new FakePage('/');
    page.install();
    await provider(cfg).login({ workspace: OPERATOR });
    expect(new URL(page.assigned.at(-1)!).searchParams.get('client_id')).toBe('tender-web');
  });

  it('checks iss and aud against the operator realm and client', async () => {
    const cfg = use({ operatorRealm: 'platform', operatorClientId: OP_CLIENT });
    const page = new FakePage('/');
    page.install();
    await provider(cfg).login({ workspace: OPERATOR });
    page.url = new URL(kc.approve(page.assigned.at(-1)!, { iss: `${IDP}/realms/tenant-acme` }));
    const state = await provider(cfg).init();
    expect(state).toMatchObject({ status: 'anonymous', reason: 'none' });
    expect(kc.requests).toHaveLength(0); // the code was never exchanged
  });

  it('rejects an ID token whose aud is not the operator client', async () => {
    const cfg = use({ operatorRealm: 'platform', operatorClientId: OP_CLIENT });
    const page = new FakePage('/');
    page.install();
    await provider(cfg).login({ workspace: OPERATOR });
    page.url = new URL(kc.approve(page.assigned.at(-1)!, { claims: { aud: 'tender-web', azp: 'tender-web' } }));
    expect(await provider(cfg).init()).toMatchObject({ status: 'anonymous', reason: 'none' });
  });

  it('a silent restore answered login_required names the operator workspace, never a tenant one', async () => {
    const cfg = use({ operatorRealm: 'platform', operatorClientId: OP_CLIENT });
    const page = new FakePage('/');
    page.install();
    void provider(cfg).init();
    await flush(() => page.assigned.length > 0);
    page.url = new URL(kc.deny(page.assigned.at(-1)!, 'login_required'));
    expect(await provider(cfg).init()).toEqual({ status: 'anonymous', reason: 'login-required', workspace: OPERATOR });
    expect(resolver.resolve).not.toHaveBeenCalled();
  });

  it('a session the server ended expires with the operator workspace, as for a tenant', async () => {
    const cfg = use({ operatorRealm: 'platform', operatorClientId: OP_CLIENT });
    const { idp } = await signInOperator(cfg, new FakePage('/'));
    kc.sessionRevoked = true;
    expect(await idp.refresh()).toBe(false);
    expect(idp.getState()).toEqual({ status: 'expired', workspace: OPERATOR, serverEnded: true, idle: false });
  });

  it('the idle timeout expires an operator session', async () => {
    const cfg = use({ operatorRealm: 'platform', operatorClientId: OP_CLIENT });
    const { idp } = await signInOperator(cfg, new FakePage('/'));
    await vi.advanceTimersByTimeAsync(1_800_000 + 15_000);
    expect(idp.getState()).toEqual({ status: 'expired', workspace: OPERATOR, serverEnded: false, idle: true });
  });

  it('signs out of the operator realm with the operator client', async () => {
    const cfg = use({ operatorRealm: 'platform', operatorClientId: OP_CLIENT });
    const page = new FakePage('/');
    const { idp } = await signInOperator(cfg, page);
    await idp.logout();
    expect(page.posted).toHaveLength(1);
    expect(page.posted[0]!.url).toBe(`${IDP}/realms/platform/protocol/openid-connect/logout`);
    expect(page.posted[0]!.fields.client_id).toBe(OP_CLIENT);
  });

  it('refreshes with the operator client', async () => {
    const cfg = use({ operatorRealm: 'platform', operatorClientId: OP_CLIENT });
    const { idp } = await signInOperator(cfg, new FakePage('/'));
    expect(await idp.refresh()).toBe(true);
    expect(kc.requests.at(-1)!.body.get('client_id')).toBe(OP_CLIENT);
  });

  it('step-up keeps prompt=login and max_age in the operator realm', async () => {
    const cfg = use({ operatorRealm: 'platform', operatorClientId: OP_CLIENT });
    const page = new FakePage('/');
    const { idp } = await signInOperator(cfg, page);
    await idp.reauthenticate({ maxAgeSeconds: 300 });
    await flush(() => page.assigned.length > 1);
    const p = new URL(page.assigned.at(-1)!);
    expect(p.pathname).toContain('/realms/platform/');
    expect([p.searchParams.get('prompt'), p.searchParams.get('max_age')]).toEqual(['login', '300']);
  });
});

describe('operator and tenant sessions stay apart', () => {
  it('an operator deployment refuses a tenant workspace', async () => {
    const cfg = use({ operatorRealm: 'platform', operatorClientId: OP_CLIENT });
    const page = new FakePage('/');
    page.install();
    await expect(provider(cfg).login({ workspace: ACME })).rejects.toThrow(/operator deployment/);
    expect(page.assigned).toEqual([]);
  });

  it('another deployment refuses an operator workspace', async () => {
    const cfg = use({});
    const page = new FakePage('/');
    page.install();
    await expect(provider(cfg).login({ workspace: OPERATOR })).rejects.toThrow(/operatorRealm/);
    expect(page.assigned).toEqual([]);
  });

  it('switchWorkspace to a tenant is refused before the operator session is dropped', async () => {
    const cfg = use({ operatorRealm: 'platform', operatorClientId: OP_CLIENT });
    const { idp } = await signInOperator(cfg, new FakePage('/'));
    await expect(idp.switchWorkspace(ACME)).rejects.toThrow(/operator deployment/);
    expect(idp.getState().status).toBe('authenticated');
    expect(await idp.getAccessToken()).toMatch(/^at-/);
  });

  it('a callback whose record names the operator realm is rejected on a tenant deployment', async () => {
    const cfg = use({ operatorRealm: 'platform', operatorClientId: OP_CLIENT });
    const page = new FakePage('/');
    page.install();
    await provider(cfg).login({ workspace: OPERATOR });
    const authorizeUrl = page.assigned.at(-1)!;
    // The same record is read by a deployment with operator mode off (a config change between the two loads).
    const tenantCfg = parse({});
    page.url = new URL(kc.approve(authorizeUrl));
    const state = await provider(tenantCfg).init();
    expect(state).toMatchObject({ status: 'anonymous', reason: 'none' });
    expect(kc.requests).toHaveLength(0);
    expect([...Array(page.session.length).keys()].some((i) => page.session.key(i)?.startsWith(PENDING_PREFIX))).toBe(false);
  });

  it('a callback whose record names a tenant workspace is rejected on an operator deployment', async () => {
    const tenantCfg = parse({});
    const cfg = use({ operatorRealm: 'platform', operatorClientId: OP_CLIENT });
    const page = new FakePage('/');
    page.install();
    await provider(tenantCfg).login({ workspace: ACME });
    page.url = new URL(kc.approve(page.assigned.at(-1)!));
    const state = await provider(cfg).init();
    expect(state).toMatchObject({ status: 'anonymous', reason: 'none' });
    expect(kc.requests).toHaveLength(0);
  });

  it('a record flagged operator but naming another realm is rejected on an operator deployment', async () => {
    const cfg = use({ operatorRealm: 'platform', operatorClientId: OP_CLIENT });
    const page = new FakePage('/');
    page.install();
    await provider(cfg).login({ workspace: OPERATOR });
    const authorizeUrl = page.assigned.at(-1)!;
    for (let i = 0; i < page.session.length; i++) {
      const key = page.session.key(i)!;
      if (!key.startsWith(PENDING_PREFIX)) continue;
      const record = JSON.parse(page.session.getItem(key)!) as { workspace: { realm: string } };
      record.workspace.realm = 'tenant-acme'; // operator: true stays
      page.session.setItem(key, JSON.stringify(record));
    }
    page.url = new URL(kc.approve(authorizeUrl));
    expect(await provider(cfg).init()).toMatchObject({ status: 'anonymous', reason: 'none' });
    expect(errors).toHaveBeenCalledWith(expect.stringContaining('does not fit this deployment'), expect.anything());
    expect(kc.requests).toHaveLength(0);
  });

  it('restores the operator realm only: a cached tenant workspace is never used', async () => {
    const cfg = use({ operatorRealm: 'platform', operatorClientId: OP_CLIENT });
    const page = new FakePage('/t/acme/');
    page.local.setItem(WORKSPACE_CACHE_KEY, JSON.stringify([{ slug: 'acme', realm: 'tenant-acme', trial: false }]));
    page.install();
    const pending = provider(cfg).init();
    await flush(() => page.assigned.length > 0);
    const p = new URL(page.assigned.at(-1)!);
    expect(p.pathname).toBe('/realms/platform/protocol/openid-connect/auth');
    expect(p.searchParams.get('prompt')).toBe('none');
    expect(resolver.resolve).not.toHaveBeenCalled();
    expect(kc.discoveries).toEqual([]); // no confirmPaid probe of a tenant realm
    void pending;
  });

  it('chooseWorkspace gives the operator workspace, whatever the URL and cache say', async () => {
    const cfg = use({ operatorRealm: 'platform', operatorClientId: OP_CLIENT });
    const page = new FakePage('/t/acme/');
    page.local.setItem(WORKSPACE_CACHE_KEY, JSON.stringify([{ slug: 'acme', realm: 'tenant-acme', trial: false }]));
    page.install();
    expect(await chooseWorkspace({ pathname: '/t/acme/', resolver, cfg: cfg.auth })).toEqual(OPERATOR);
    expect(resolver.resolve).not.toHaveBeenCalled();
  });

  it('rememberWorkspace does nothing for an operator workspace, nor for a tenant on an operator deployment', () => {
    use({ operatorRealm: 'platform', operatorClientId: OP_CLIENT });
    const page = new FakePage('/operator');
    page.install();
    rememberWorkspace(OPERATOR as Workspace & { operator: true });
    rememberWorkspace(ACME as Workspace & { slug: string });
    expect(page.local.getItem(WORKSPACE_CACHE_KEY)).toBeNull();
    expect(page.url.pathname).toBe('/operator');
  });

  it('another tab\'s logout message signs the operator tab out; it never switches it to a tenant', async () => {
    const cfg = use({ operatorRealm: 'platform', operatorClientId: OP_CLIENT });
    const { idp } = await signInOperator(cfg, new FakePage('/'));
    new FakeBroadcastChannel('platform-auth').postMessage({ type: 'workspace-switched' });
    await flush(() => idp.getState().status !== 'authenticated');
    expect(idp.getState()).toMatchObject({ status: 'expired', workspace: OPERATOR }); // as for a tenant tab: sign in again, here
  });
});
