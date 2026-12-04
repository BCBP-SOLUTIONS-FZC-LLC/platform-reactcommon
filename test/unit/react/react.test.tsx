// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { initializeAuth, type IdentityProvider, type SessionState } from '../../../packages/frontend-sdk/src/auth/index.ts';
import { roleMapAuthorizer, setAuthorizer, setAuthzSubject } from '../../../packages/frontend-sdk/src/authz/index.ts';
import { setFlagProvider } from '../../../packages/frontend-sdk/src/flags/index.ts';
import { initializeI18n, registerNamespace, setLocale } from '../../../packages/frontend-sdk/src/i18n/index.ts';
import { getRuntime } from '../../../packages/frontend-sdk/src/internal/runtime.ts';
import { resetContainersForTests } from '../../../packages/frontend-sdk/src/mfe/remote.ts';
import { AbortedError, NetworkError, PlatformProblemTypes, type ApiError } from '../../../packages/frontend-sdk/src/problem/index.ts';
import { StrictMode, useState } from 'react';
import { renderToString } from 'react-dom/server';
import {
  Can,
  MFEErrorBoundary,
  PlatformProvider,
  RemoteBoundary,
  installGlobalErrorHandlers,
  useApi,
  useAppUpdate,
  useBeforeAuthRedirect,
  useCurrentUser,
  useFeatureFlag,
  useHasPermission,
  useIsOperator,
  useLocale,
  useOnlineStatus,
  useReadOnly,
  useRefreshSessionContext,
  useRouteTemplate,
  useSession,
  useSessionContext,
  useStepUp,
  useSignOut,
  useSwitchWorkspace,
  useT,
  useWorkspace,
  Writable,
  type ShellContextValue,
} from '../../../packages/frontend-sdk/src/react/index.ts';
import { createTestPlatform, mockApi, mockProblem } from '../../../packages/frontend-sdk/src/testing/index.ts';
import { reloadOnceForChunkError } from '../../../packages/frontend-sdk/src/mfe/index.ts';
import { cleanup, render, settle } from '../../fixtures/render.tsx';

let platform: ReturnType<typeof createTestPlatform>;
const webErrors: { source: string; mfe: string }[] = [];

beforeEach(() => {
  platform = createTestPlatform({ permissions: ['read:tender'], flags: { 'ai.drafting': true } });
  webErrors.length = 0;
  getRuntime().instruments = { ...getRuntime().instruments, webError: (l) => void webErrors.push(l) };
  vi.spyOn(console, 'error').mockImplementation(() => {});
  vi.spyOn(console, 'warn').mockImplementation(() => {});
});

afterEach(async () => {
  await cleanup();
  platform.reset();
  resetContainersForTests();
  vi.restoreAllMocks();
});

/** An IdentityProvider whose state the test drives. */
function controllableIdp(initial: SessionState) {
  let state = initial;
  const listeners = new Set<(s: SessionState) => void>();
  const redirectListeners = new Set<(r: { reason: 'step-up' | 'restore' | 'login' | 'switch' }) => void>();
  const idp = {
    init: vi.fn(),
    login: vi.fn(async () => {}),
    logout: vi.fn(async () => {}),
    getAccessToken: vi.fn(async () => 't'),
    refresh: vi.fn(async () => true),
    switchWorkspace: vi.fn(async () => {}),
    reauthenticate: vi.fn(async () => {}),
    needsStepUp: vi.fn((max: number) => state.status === 'authenticated' && (state.user.authTime ?? Infinity) < Date.now() / 1000 - max),
    subscribe: (l: (s: SessionState) => void) => {
      listeners.add(l);
      return () => listeners.delete(l);
    },
    beforeRedirect: (l: (r: { reason: 'step-up' | 'restore' | 'login' | 'switch' }) => void) => {
      redirectListeners.add(l);
      return () => redirectListeners.delete(l);
    },
    getState: () => state,
  };
  return {
    idp: idp as unknown as IdentityProvider & typeof idp,
    set(s: SessionState) {
      state = s;
      for (const l of [...listeners]) l(s);
    },
    redirect(reason: 'step-up' | 'restore' | 'login' | 'switch') {
      for (const l of [...redirectListeners]) l({ reason });
    },
    redirectListeners,
  };
}

const ACME = { realm: 'tenant-acme', trial: false, slug: 'acme' } as const;

describe('session hooks', () => {
  it('useSession, useCurrentUser and useWorkspace follow the identity provider', async () => {
    const c = controllableIdp({ status: 'loading' });
    initializeAuth(c.idp);
    function View() {
      const s = useSession();
      const user = useCurrentUser();
      const w = useWorkspace();
      return <p>{`${s.status}|${user?.name ?? '-'}|${w?.slug ?? '-'}`}</p>;
    }
    const { container } = await render(<View />);
    expect(container.textContent).toBe('loading|-|-');
    await settle(() => c.set({ status: 'authenticated', user: { sub: 'u', name: 'Ada' }, workspace: ACME, expiresAt: 0 }));
    expect(container.textContent).toBe('authenticated|Ada|acme');
    await settle(() => c.set({ status: 'expired', workspace: ACME, serverEnded: false, idle: true }));
    expect(container.textContent).toBe('expired|-|-');
  });

  it('useCurrentUser().sub is the IAM user ID, passed through unchanged (the gateway sends the same value as x-user-id)', async () => {
    const iamUserId = '3fa85f64-5717-4562-b3fc-2c963f66afa6';
    const c = controllableIdp({ status: 'authenticated', user: { sub: iamUserId }, workspace: ACME, expiresAt: 0 });
    initializeAuth(c.idp);
    function View() {
      return <p>{useCurrentUser()?.sub}</p>;
    }
    const { container } = await render(<View />);
    expect(container.textContent).toBe(iamUserId);
    const other = '7c9e6679-7425-40de-944b-e07fc1f90ae7';
    await settle(() => c.set({ status: 'authenticated', user: { sub: other }, workspace: ACME, expiresAt: 0 }));
    expect(container.textContent).toBe(other);
  });

  it('PlatformProvider supplies the shell user, workspace and session context', async () => {
    const c = controllableIdp({ status: 'loading' });
    initializeAuth(c.idp);
    const shell: ShellContextValue = {
      user: { sub: 'u', name: 'Shell User' },
      workspace: ACME,
      context: { tenantId: 't', slug: 'acme', roles: ['member'], departments: [], featureFlags: [], readOnly: false, plan: 'starter' },
      locale: 'en',
      switchWorkspace: vi.fn(async () => {}),
    };
    let switchTo: ((id: string) => Promise<void>) | undefined;
    function View() {
      switchTo = useSwitchWorkspace();
      return <p>{`${useCurrentUser()?.name}|${useWorkspace()?.slug}|${useSessionContext()?.plan}`}</p>;
    }
    const { container } = await render(
      <PlatformProvider shell={shell}>
        <View />
      </PlatformProvider>,
    );
    expect(container.textContent).toBe('Shell User|acme|starter');
    await switchTo!('globex');
    expect(shell.switchWorkspace).toHaveBeenCalledWith('globex');
  });

  const minimalShell: ShellContextValue = { locale: 'en', switchWorkspace: async () => {} };

  it('useSignOut calls the shell\'s signOut with no options by default (the provider\'s default: global), and passes { global: false } through', async () => {
    const signOut = vi.fn(async () => {});
    let out!: ReturnType<typeof useSignOut>;
    function P() {
      out = useSignOut();
      return null;
    }
    await render(<PlatformProvider shell={{ ...minimalShell, signOut }}><P /></PlatformProvider>);
    await out();
    await out({ global: false });
    await out({ global: true });
    expect(signOut.mock.calls).toEqual([[undefined], [{ global: false }], [{ global: true }]]);
  });

  it('useSignOut rejects without a shell, or with one that provides no signOut', async () => {
    let out!: ReturnType<typeof useSignOut>;
    function P() {
      out = useSignOut();
      return null;
    }
    await render(<P />);
    await expect(out()).rejects.toThrow('useSignOut needs a shell that provides signOut');
    await render(<PlatformProvider shell={minimalShell}><P /></PlatformProvider>);
    await expect(out()).rejects.toThrow('useSignOut needs a shell that provides signOut');
  });

  it('useSwitchWorkspace without a shell rejects', async () => {
    let switchTo: ((id: string) => Promise<void>) | undefined;
    function View() {
      switchTo = useSwitchWorkspace();
      return null;
    }
    await render(<View />);
    await expect(switchTo!('x')).rejects.toThrow('PlatformProvider');
  });

  it('useBeforeAuthRedirect calls the latest save and unsubscribes on unmount', async () => {
    const c = controllableIdp({ status: 'loading' });
    initializeAuth(c.idp);
    const saved: string[] = [];
    function Form({ draft }: { draft: string }) {
      useBeforeAuthRedirect(() => saved.push(draft));
      return null;
    }
    const r = await render(<Form draft="v1" />);
    await r.rerender(<Form draft="v2" />);
    c.redirect('step-up');
    expect(saved).toEqual(['v2']);
    await r.unmount();
    expect(c.redirectListeners.size).toBe(0);
  });

  it('useStepUp compares auth_time with the tenant window and redirects back here', async () => {
    const c = controllableIdp({ status: 'authenticated', user: { sub: 'u', authTime: Math.floor(Date.now() / 1000) - 900 }, workspace: ACME, expiresAt: 0 });
    initializeAuth(c.idp);
    const shell: ShellContextValue = {
      context: { tenantId: 't', slug: 'acme', roles: ['member'], departments: [], featureFlags: [], readOnly: false, mfaFreshnessSeconds: 300 },
      locale: 'en',
      switchWorkspace: async () => {},
    };
    let stepUp: ReturnType<typeof useStepUp> | undefined;
    function View() {
      stepUp = useStepUp();
      return null;
    }
    await render(
      <PlatformProvider shell={shell}>
        <View />
      </PlatformProvider>,
    );
    expect(stepUp!.needed).toBe(true);
    await stepUp!.reauthenticate();
    expect(c.idp.reauthenticate).toHaveBeenCalledWith({ maxAgeSeconds: 300, returnUrl: `${location.pathname}${location.search}${location.hash}` });
  });

  it('useStepUp is not needed without a window', async () => {
    let needed: boolean | undefined;
    function View() {
      needed = useStepUp().needed;
      return null;
    }
    await render(<View />);
    expect(needed).toBe(false);
  });

  describe('operator workspace', () => {
    const OPERATOR = { realm: 'platform', trial: false, operator: true } as const;
    const operatorPlatform = () => {
      platform.reset();
      platform = createTestPlatform({ config: { auth: { operatorRealm: 'platform', operatorMfaFreshnessSeconds: 600 } as never } });
    };

    it('useIsOperator is true only for the operator workspace of an operator deployment', async () => {
      operatorPlatform();
      const c = controllableIdp({ status: 'authenticated', user: { sub: 'op' }, workspace: OPERATOR, expiresAt: 0 });
      initializeAuth(c.idp);
      let seen: boolean | undefined;
      function View() {
        seen = useIsOperator();
        return null;
      }
      await render(<View />);
      expect(seen).toBe(true);
      // The flag alone is not enough: the realm must be the configured one.
      c.set({ status: 'authenticated', user: { sub: 'op' }, workspace: { realm: 'tenant-acme', trial: false, operator: true }, expiresAt: 0 });
      await settle();
      expect(seen).toBe(false);
      c.set({ status: 'authenticated', user: { sub: 'u' }, workspace: ACME, expiresAt: 0 });
      await settle();
      expect(seen).toBe(false);
    });

    it("useIsOperator follows the shell's workspace while the session is not authenticated", async () => {
      operatorPlatform();
      initializeAuth(controllableIdp({ status: 'loading' }).idp);
      let seen: boolean | undefined;
      function View() {
        seen = useIsOperator();
        return null;
      }
      await render(
        <PlatformProvider shell={{ workspace: OPERATOR, locale: 'en', switchWorkspace: async () => {} }}>
          <View />
        </PlatformProvider>,
      );
      expect(seen).toBe(true);
    });

    it('useIsOperator is false when no operator realm is configured', async () => {
      const c = controllableIdp({ status: 'authenticated', user: { sub: 'op' }, workspace: OPERATOR, expiresAt: 0 });
      initializeAuth(c.idp);
      let seen: boolean | undefined;
      function View() {
        seen = useIsOperator();
        return null;
      }
      await render(<View />);
      expect(seen).toBe(false);
    });

    it('an operator has no session context: useStepUp takes the configured window', async () => {
      operatorPlatform();
      const c = controllableIdp({ status: 'authenticated', user: { sub: 'op', authTime: Math.floor(Date.now() / 1000) - 900 }, workspace: OPERATOR, expiresAt: 0 });
      initializeAuth(c.idp);
      let stepUp: ReturnType<typeof useStepUp> | undefined;
      let ctx: unknown = 'unset';
      function View() {
        stepUp = useStepUp();
        ctx = useSessionContext();
        return null;
      }
      await render(<View />);
      expect(ctx).toBeUndefined(); // by design, not a failure
      expect(stepUp!.needed).toBe(true);
      await stepUp!.reauthenticate();
      expect(c.idp.reauthenticate).toHaveBeenCalledWith(expect.objectContaining({ maxAgeSeconds: 600 }));
    });
  });
});

describe('read-only, flags, permissions, locale', () => {
  it('useReadOnly: the session context, or a DENY_TENANT_READ_ONLY answer seen later', async () => {
    function View() {
      return <p>{String(useReadOnly())}</p>;
    }
    const { container } = await render(
      <platform.Wrapper>
        <View />
      </platform.Wrapper>,
    );
    expect(container.textContent).toBe('false');
    mockApi({ 'PUT /tenders/:id': mockProblem(PlatformProblemTypes.Forbidden, { errorCode: 'DENY_TENANT_READ_ONLY' }) });
    const { createApiClient } = await import('../../../packages/frontend-sdk/src/http/index.ts');
    await settle(() => createApiClient().put('/tenders/:id', { params: { id: '1' } }).catch(() => {}));
    expect(container.textContent).toBe('true');

    const ro = createTestPlatform({ context: { readOnly: true } });
    const r2 = await render(
      <ro.Wrapper>
        <View />
      </ro.Wrapper>,
    );
    expect(r2.container.textContent).toBe('true');
  });

  it('Writable: children while writable; fallback under P-35 read_only, or after a DENY_TENANT_READ_ONLY seen on the page without a new context; nothing without a fallback', async () => {
    function View() {
      return (
        <p>
          <Writable fallback="disabled">enabled</Writable>|<Writable>only-writable</Writable>
          <Can action="read" resource="tender"><Writable fallback="|read-only-reader">|writable-reader</Writable></Can>
        </p>
      );
    }
    const { container } = await render(<platform.Wrapper><View /></platform.Wrapper>);
    expect(container.textContent).toBe('enabled|only-writable|writable-reader');
    mockApi({ 'PUT /tenders/:id': mockProblem(PlatformProblemTypes.Forbidden, { errorCode: 'DENY_TENANT_READ_ONLY' }) });
    const { createApiClient } = await import('../../../packages/frontend-sdk/src/http/index.ts');
    await settle(() => createApiClient().put('/tenders/:id', { params: { id: '1' } }).catch(() => {}));
    expect(container.textContent).toBe('disabled||read-only-reader');

    const ro = createTestPlatform({ context: { readOnly: true } });
    const r2 = await render(<ro.Wrapper><View /></ro.Wrapper>);
    expect(r2.container.textContent).toBe('disabled|');
  });

  it('useFeatureFlag re-renders when the provider or its values change', async () => {
    function View() {
      return <p>{`${useFeatureFlag('ai.drafting', false)}|${useFeatureFlag('limit', 5)}`}</p>;
    }
    const { container } = await render(<View />);
    expect(container.textContent).toBe('true|5');
    let notify: () => void = () => {};
    const values: Record<string, number | boolean> = { limit: 10 };
    await settle(() =>
      setFlagProvider({
        get: (k) => values[k],
        subscribe: (l) => {
          notify = l;
          return () => {};
        },
      }),
    );
    expect(container.textContent).toBe('false|10');
    values.limit = 20;
    await settle(() => notify());
    expect(container.textContent).toBe('false|20');
  });

  it('useHasPermission and Can follow the authorizer', async () => {
    function View() {
      return (
        <p>
          {String(useHasPermission('update', 'tender'))}
          <Can action="read" resource="tender">
            |read
          </Can>
          <Can action="update" resource="tender" fallback="|no-update">
            |update
          </Can>
        </p>
      );
    }
    const { container } = await render(<View />);
    expect(container.textContent).toBe('false|read|no-update');
    await settle(() => setAuthorizer(roleMapAuthorizer({ 'test-role': ['update:tender'] })));
    expect(container.textContent).toBe('true|update');
  });

  it('useLocale and useT follow setLocale and catalog loads', async () => {
    registerNamespace('tenders', async (locale) => (locale === 'ar' ? { save: 'حفظ' } : { save: 'Save' }));
    await initializeI18n({ defaultLocale: 'en', supported: ['en', 'ar'], detect: () => 'en' });
    function View() {
      const { locale, dir } = useLocale();
      const t = useT('tenders');
      return <p>{`${locale}|${dir}|${t('save')}`}</p>;
    }
    const { container } = await render(<View />);
    await settle();
    expect(container.textContent).toBe('en|ltr|Save');
    await settle(() => setLocale('ar'));
    expect(container.textContent).toBe('ar|rtl|حفظ');
  });

  it('useRouteTemplate registers the page template', async () => {
    function Page() {
      useRouteTemplate('/tenders/:id/edit');
      return null;
    }
    await render(<Page />);
    expect(getRuntime().pageRoute).toBe('/tenders/:id/edit');
  });

  it('useOnlineStatus follows the online and offline events', async () => {
    const online = vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(true);
    function View() {
      return <p>{String(useOnlineStatus())}</p>;
    }
    const { container } = await render(<View />);
    expect(container.textContent).toBe('true');
    online.mockReturnValue(false);
    await settle(() => window.dispatchEvent(new Event('offline')));
    expect(container.textContent).toBe('false');
  });

  it('useAppUpdate reports a newer deployment', async () => {
    let update: ReturnType<typeof useAppUpdate> | undefined;
    function View() {
      update = useAppUpdate();
      return null;
    }
    await render(<View />);
    expect(update!.available).toBe(false);
    await settle(() => {
      const s = getRuntime().appUpdate as { available?: string; listeners: Set<(u: { current: string; available: string }) => void> };
      s.available = '1.1.0';
      for (const l of s.listeners) l({ current: '1.0.0', available: '1.1.0' });
    });
    expect(update!.available).toBe(true);
  });
});

describe('useApi and useApiClient', () => {
  it('loads under StrictMode, whose remount aborts the first request and asks again at once', async () => {
    mockApi({ 'GET /tenders/:id': (req) => Response.json({ id: req.url.split('/').pop() }) });
    function View() {
      const r = useApi((c, signal) => c.get<{ id: string }>('/tenders/:id', { params: { id: '7' }, signal }).then((x) => x.data), []);
      return <p>{r.loading ? 'loading' : (r.data?.id ?? 'none')}</p>;
    }
    const r = await render(
      <StrictMode>
        <MFEErrorBoundary mfe="tenders">
          <View />
        </MFEErrorBoundary>
      </StrictMode>,
    );
    await settle();
    expect(r.container.textContent).toBe('7');
  });

  it('loads, reloads, aborts on deps change, and records the MFE scope', async () => {
    let calls = 0;
    mockApi({ 'GET /tenders/:id': (req) => Response.json({ id: req.url.split('/').pop(), n: ++calls }) });
    const labels: string[] = [];
    getRuntime().instruments = { ...getRuntime().instruments, httpClient: (_s, l) => void labels.push(l.mfe) };
    let reload: () => void = () => {};
    function View({ id }: { id: string }) {
      const r = useApi((c, signal) => c.get<{ id: string; n: number }>('/tenders/:id', { params: { id }, signal }).then((x) => x.data), [id]);
      reload = r.reload;
      return <p>{r.loading ? 'loading' : `${r.data?.id}:${r.data?.n}`}</p>;
    }
    const r = await render(
      <MFEErrorBoundary mfe="tenders">
        <View id="1" />
      </MFEErrorBoundary>,
    );
    await settle();
    expect(r.container.textContent).toBe('1:1');
    await settle(() => reload());
    expect(r.container.textContent).toBe('1:2');
    await r.rerender(
      <MFEErrorBoundary mfe="tenders">
        <View id="2" />
      </MFEErrorBoundary>,
    );
    await settle();
    expect(r.container.textContent).toBe('2:3');
    expect(new Set(labels)).toEqual(new Set(['tenders']));
  });

  it('returns an ApiError as error, and throws anything else to the boundary', async () => {
    mockApi({ 'GET /tenders/:id': mockProblem(PlatformProblemTypes.NotFound, { traceId: '4bf92f3577b34da6a3ce929d0e0e4736' }) });
    let seen: ApiError | undefined;
    function View() {
      const r = useApi((c, signal) => c.get('/tenders/:id', { params: { id: '9' }, signal, retry: false }), []);
      seen = r.error;
      return <p>{r.loading ? 'loading' : 'done'}</p>;
    }
    await render(<View />);
    await settle();
    expect(seen?.name).toBe('ProblemError');

    function Broken() {
      useApi(async () => {
        throw new TypeError('bug in fn');
      }, []);
      return <p>ok</p>;
    }
    const r = await render(
      <MFEErrorBoundary mfe="tenders">
        <Broken />
      </MFEErrorBoundary>,
    );
    await settle();
    expect(r.container.textContent).toContain('Something went wrong.');
  });

  it('aborts the request on unmount', async () => {
    let signal: AbortSignal | undefined;
    function View() {
      useApi((_c, s) => {
        signal = s;
        return new Promise(() => {});
      }, []);
      return null;
    }
    const r = await render(<View />);
    await r.unmount();
    expect(signal?.aborted).toBe(true);
  });
});

describe('MFEErrorBoundary', () => {
  it('logs with the mfe scope, counts the error, shows trace and request ids, and retries', async () => {
    const { ProblemError } = await import('../../../packages/frontend-sdk/src/problem/index.ts');
    const { parseProblemResponse } = await import('../../../packages/frontend-sdk/src/problem/index.ts');
    const problem = await parseProblemResponse(mockProblem(PlatformProblemTypes.Conflict, { traceId: '4bf92f3577b34da6a3ce929d0e0e4736' }), {
      requestId: 'req-1',
    });
    expect(problem).toBeInstanceOf(ProblemError);
    let fail = true;
    function Child() {
      if (fail) throw problem;
      return <p>recovered</p>;
    }
    const r = await render(
      <MFEErrorBoundary mfe="tenders">
        <Child />
      </MFEErrorBoundary>,
    );
    await settle();
    expect(r.container.querySelector('[role=alert]')).not.toBeNull();
    expect(r.container.textContent).toContain('4bf92f3577b34da6a3ce929d0e0e4736');
    expect(webErrors).toEqual([{ source: 'boundary', mfe: 'tenders' }]);
    expect(platform.logs.find((l) => l.body === 'remote showed an error')?.attributes.mfe).toBe('tenders');
    fail = false;
    await settle(() => r.container.querySelector('button')!.click());
    expect(r.container.textContent).toBe('recovered');
  });

  it('renders a custom fallback with the view; a render bug is an error log', async () => {
    function Child(): never {
      throw new Error('boom');
    }
    const r = await render(
      <MFEErrorBoundary mfe="iam_admin" fallback={(v) => <p>{`custom:${v.message}`}</p>}>
        <Child />
      </MFEErrorBoundary>,
    );
    await settle();
    expect(r.container.textContent).toBe('custom:Something went wrong.');
    const log = platform.logs.find((l) => l.body === 'remote failed to render');
    expect(log?.level).toBe('error');
    expect(log?.attributes['exception.message']).toBe('boom');
  });

  it('an offline network error says so', async () => {
    function Child(): never {
      throw new NetworkError(true, 'req-2');
    }
    const r = await render(
      <MFEErrorBoundary mfe="tenders">
        <Child />
      </MFEErrorBoundary>,
    );
    await settle();
    expect(r.container.textContent).toContain('You are offline.');
    expect(r.container.textContent).toContain('req-2');
  });

  it('uses the shell\'s platform catalog, and shows no reference for a problem without ids', async () => {
    registerNamespace('platform', async () => ({ 'error.unexpected': 'Unerwarteter Fehler', 'error.retry': 'Nochmal' }));
    await initializeI18n({ defaultLocale: 'de', supported: ['de'], detect: () => 'de' });
    const { parseProblemResponse } = await import('../../../packages/frontend-sdk/src/problem/index.ts');
    const problem = await parseProblemResponse(mockProblem(PlatformProblemTypes.Conflict, {}));
    expect([problem.traceId, problem.requestId]).toEqual([undefined, undefined]);
    function Bug(): never {
      throw new Error('boom');
    }
    function Answer(): never {
      throw problem;
    }
    const r = await render(
      <>
        <MFEErrorBoundary mfe="tenders">
          <Bug />
        </MFEErrorBoundary>
        <MFEErrorBoundary mfe="bids">
          <Answer />
        </MFEErrorBoundary>
      </>,
    );
    await settle();
    const [bug, answer] = [...r.container.querySelectorAll('[role=alert]')];
    expect(bug!.querySelector('p')!.textContent).toBe('Unerwarteter Fehler');
    expect(bug!.querySelector('button')!.textContent).toBe('Nochmal');
    expect(answer!.querySelector('code')).toBeNull();
  });

  it('clears the error when a reset key changes, as for another tender on the same route (review: boundary reset)', async () => {
    function Tender({ id }: { id: string }) {
      if (id === '1') throw new Error('tender 1 is broken');
      return <p>{`tender ${id}`}</p>;
    }
    const view = (id: string) => (
      <MFEErrorBoundary mfe="tenders" resetKeys={[id]}>
        <Tender id={id} />
      </MFEErrorBoundary>
    );
    const r = await render(view('1'));
    await settle();
    expect(r.container.querySelector('[role=alert]')).not.toBeNull();
    await r.rerender(view('2'));
    await settle();
    expect(r.container.textContent).toBe('tender 2');
  });

  it('a reset key change whose new content throws is caught and logged once, not reset into a second catch (review 2)', async () => {
    let renders = 0;
    function Tender({ id }: { id: string }) {
      if (id === '9') {
        renders++;
        throw new Error('tender 9 is broken');
      }
      return <p>{`tender ${id}`}</p>;
    }
    const view = (id: string) => (
      <MFEErrorBoundary mfe="tenders" resetKeys={[id]}>
        <Tender id={id} />
      </MFEErrorBoundary>
    );
    const r = await render(view('1'));
    await settle();
    await r.rerender(view('9'));
    await settle();
    expect(r.container.querySelector('[role=alert]')).not.toBeNull();
    expect(platform.logs.filter((l) => l.body === 'remote failed to render')).toHaveLength(1);
    const once = renders;
    await r.rerender(view('8'));
    await settle();
    expect(r.container.textContent).toBe('tender 8');
    expect(renders).toBe(once);
  });

  it('treats added, removed or changed reset keys as a change', async () => {
    let fail = true;
    function Child() {
      if (fail) throw new Error('boom');
      return <p>ok</p>;
    }
    const view = (keys?: unknown[]) => (
      <MFEErrorBoundary mfe="tenders" {...(keys ? { resetKeys: keys } : {})}>
        <Child />
      </MFEErrorBoundary>
    );
    const r = await render(view());
    await settle();
    fail = false;
    await r.rerender(view(['a'])); // none → some
    await settle();
    expect(r.container.textContent).toBe('ok');
    fail = true;
    await r.rerender(view(['a', 'b']));
    await settle();
    fail = false;
    await r.rerender(view(['a', 'c'])); // same length, another value
    await settle();
    expect(r.container.textContent).toBe('ok');
  });

  it('keeps the error while the reset keys stay the same, and clears it for another mfe', async () => {
    let fail = true;
    function Child() {
      if (fail) throw new Error('boom');
      return <p>ok</p>;
    }
    const view = (mfe: string) => (
      <MFEErrorBoundary mfe={mfe} resetKeys={['same']}>
        <Child />
      </MFEErrorBoundary>
    );
    const r = await render(view('tenders'));
    await settle();
    fail = false;
    await r.rerender(view('tenders'));
    await settle();
    expect(r.container.querySelector('[role=alert]')).not.toBeNull(); // nothing changed: retry is the user's
    await r.rerender(view('bids'));
    await settle();
    expect(r.container.textContent).toBe('ok');
  });

  it('moves focus to the fallback, so keyboard users are not left on <body> (review 2)', async () => {
    function Child(): never {
      throw new Error('boom');
    }
    const r = await render(
      <MFEErrorBoundary mfe="tenders">
        <Child />
      </MFEErrorBoundary>,
    );
    await settle();
    expect(document.activeElement).toBe(r.container.querySelector('[role=alert]'));
  });

  it('a chunk-load error reloads the page once', async () => {
    const reload = vi.fn();
    vi.spyOn(window, 'location', 'get').mockReturnValue({ ...window.location, reload } as Location);
    function Child(): never {
      throw Object.assign(new Error('Loading chunk 42 failed'), { name: 'ChunkLoadError' });
    }
    await render(
      <MFEErrorBoundary mfe="tenders">
        <Child />
      </MFEErrorBoundary>,
    );
    await settle();
    expect(reload).toHaveBeenCalledOnce();
    expect(webErrors).toEqual([{ source: 'chunk_load', mfe: 'tenders' }]);
  });
});

describe('RemoteBoundary', () => {
  function installRemote(get: (m: string) => Promise<() => unknown>) {
    getRuntime().manifest = { tenders: { entry: '/remotes/tenders/1.0.0/remoteEntry.js', version: '1.0.0', ownerDomain: 'tender_management' } };
    (globalThis as Record<string, unknown>).__platform_mfe_tenders = { init: async () => {}, get };
  }
  afterEach(() => {
    delete (globalThis as Record<string, unknown>).__platform_mfe_tenders;
  });

  it('loads the remote module lazily and renders its default export with props', async () => {
    installRemote(async () => () => ({ default: ({ id }: { id: string }) => <p>{`tender ${id}`}</p> }));
    const r = await render(<RemoteBoundary remote="tenders" module="./EditTender" fallback={<p>loading</p>} props={{ id: '42' }} />);
    await settle();
    expect(r.container.textContent).toBe('tender 42');
  });

  it('a failed load shows the fallback, and retry loads again', async () => {
    let ok = false;
    installRemote(async () => {
      if (!ok) throw new Error('module missing');
      return () => ({ default: () => <p>loaded</p> });
    });
    const r = await render(<RemoteBoundary remote="tenders" module="./EditTender" />);
    await settle();
    expect(r.container.querySelector('[role=alert]')).not.toBeNull();
    ok = true;
    await settle(() => r.container.querySelector('button')!.click());
    await settle();
    expect(r.container.textContent).toBe('loaded');
  });

  it('a failed module is replaced when the boundary is given another module (review: boundary reset)', async () => {
    installRemote(async (m) => {
      if (m === './Broken') throw new Error('module missing');
      return () => ({ default: () => <p>{`loaded ${m}`}</p> });
    });
    const r = await render(<RemoteBoundary remote="tenders" module="./Broken" />);
    await settle();
    expect(r.container.querySelector('[role=alert]')).not.toBeNull();
    await r.rerender(<RemoteBoundary remote="tenders" module="./EditTender" />);
    await settle();
    await settle();
    expect(r.container.textContent).toBe('loaded ./EditTender');
  });

  it('a killed remote says it is unavailable', async () => {
    createTestPlatform({ config: { remotes: { killSwitch: ['tenders'], loadTimeoutMs: 10_000, retries: 0, allowedOrigins: [] } } });
    installRemote(async () => () => ({ default: () => <p>never</p> }));
    const r = await render(<RemoteBoundary remote="tenders" module="./EditTender" />);
    await settle();
    expect(r.container.textContent).toContain('unavailable');
  });
});

describe('installGlobalErrorHandlers', () => {
  it('logs uncaught errors and rejections, and CSP violations with the blocked origin only', async () => {
    const off = installGlobalErrorHandlers();
    window.dispatchEvent(new ErrorEvent('error', { error: new Error('uncaught'), message: 'uncaught' }));
    const rejection = new Event('unhandledrejection') as Event & { reason?: unknown };
    rejection.reason = new Error('rejected');
    window.dispatchEvent(rejection);
    const csp = new Event('securitypolicyviolation') as Event & Record<string, unknown>;
    Object.assign(csp, { violatedDirective: 'script-src-elem', blockedURI: 'https://evil.example/x.js?token=secret', disposition: 'enforce' });
    window.dispatchEvent(csp);
    off();
    window.dispatchEvent(new ErrorEvent('error', { error: new Error('after off') }));
    await settle();

    expect(platform.logs.map((l) => [l.level, l.body])).toEqual([
      ['error', 'uncaught error'],
      ['error', 'unhandled promise rejection'],
      ['warn', 'content security policy violation'],
    ]);
    const v = platform.logs[2]!.attributes;
    expect([v.violated_directive, v.blocked_uri, v.disposition]).toEqual(['script-src-elem', 'https://evil.example', 'enforce']);
    expect(JSON.stringify(platform.logs)).not.toContain('secret');
    expect(webErrors).toEqual([
      { source: 'unhandled_error', mfe: 'shell' },
      { source: 'unhandled_rejection', mfe: 'shell' },
    ]);
  });

  it('rate-limits repeated CSP violations too', async () => {
    const off = installGlobalErrorHandlers();
    for (let i = 0; i < 30; i++) {
      const csp = new Event('securitypolicyviolation') as Event & Record<string, unknown>;
      Object.assign(csp, { violatedDirective: 'img-src', blockedURI: 'https://tracker.example/p.gif', disposition: 'enforce' });
      window.dispatchEvent(csp);
    }
    off();
    await settle();
    expect(platform.logs.filter((l) => l.body === 'content security policy violation')).toHaveLength(10);
  });

  it('useStepUp().needed turns true when the MFA window lapses while the page stays open (review 2)', async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
    try {
      let lapsed = false;
      const c = controllableIdp({ status: 'authenticated', user: { sub: 'u' }, workspace: ACME, expiresAt: 0 });
      c.idp.needsStepUp.mockImplementation(() => lapsed);
      initializeAuth(c.idp);
      const shell: ShellContextValue = {
        context: { tenantId: 't', slug: 'acme', roles: [], departments: [], featureFlags: [], readOnly: false, mfaFreshnessSeconds: 300 },
        locale: 'en',
        switchWorkspace: async () => {},
      };
      let needed: boolean | undefined;
      function View() {
        needed = useStepUp().needed;
        return null;
      }
      await render(
        <PlatformProvider shell={shell}>
          <View />
        </PlatformProvider>,
      );
      expect(needed).toBe(false);
      lapsed = true;
      await settle(() => vi.advanceTimersByTime(15_000));
      expect(needed).toBe(true);
    } finally {
      vi.useRealTimers();
    }
  });

  it('rate-limits a storm of the same error, counts what it dropped, and still counts every one in the metric (review 2)', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    try {
      const off = installGlobalErrorHandlers();
      const boom = () => {
        const e = new Error('raf loop broke');
        e.stack = 'Error: raf loop broke\n    at tick (https://app.example/assets/main.js:1:2)';
        window.dispatchEvent(new ErrorEvent('error', { error: e, message: e.message }));
      };
      for (let i = 0; i < 500; i++) boom();
      window.dispatchEvent(new ErrorEvent('error', { error: new Error('another bug'), message: 'another bug' }));
      vi.setSystemTime(Date.now() + 60_000);
      boom();
      off();
      await settle();
      const uncaught = platform.logs.filter((l) => l.body === 'uncaught error');
      expect(uncaught).toHaveLength(12); // 10 of the storm, the other bug, then one more a minute later
      expect(uncaught.at(-1)!.attributes.suppressed).toBe(490);
      expect(webErrors).toHaveLength(502);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('without an identity provider', () => {
  it('useBeforeAuthRedirect is a no-op', async () => {
    getRuntime().identityProvider = undefined;
    const save = vi.fn();
    function Form() {
      useBeforeAuthRedirect(save);
      return <p>form</p>;
    }
    const r = await render(<Form />);
    expect(r.container.textContent).toBe('form');
    await r.unmount();
    expect(save).not.toHaveBeenCalled();
  });

  it('useStepUp.reauthenticate rejects when the identity provider is gone', async () => {
    let stepUp: ReturnType<typeof useStepUp> | undefined;
    function View() {
      stepUp = useStepUp();
      return null;
    }
    await render(
      <platform.Wrapper>
        <View />
      </platform.Wrapper>,
    );
    getRuntime().identityProvider = undefined;
    await expect(stepUp!.reauthenticate()).rejects.toThrow('no identity provider (initializeAuth has not run)');
  });

  // Regression: getSession() must return one stable `loading` object, or useSyncExternalStore sees a
  // new snapshot on every read and React aborts with "Maximum update depth exceeded".
  it('useSession renders "loading" before initializeAuth', async () => {
    getRuntime().identityProvider = undefined;
    function View() {
      return <p>{useSession().status}</p>;
    }
    const r = await render(<View />);
    expect(r.container.textContent).toBe('loading');
  });

  // Regression: the hook subscribed to a no-op before initializeAuth and stayed `loading` until
  // something else re-rendered it.
  it('useSession follows a provider that initializeAuth installs after the first render', async () => {
    getRuntime().identityProvider = undefined;
    function View() {
      return <p>{useSession().status}</p>;
    }
    const r = await render(<View />);
    expect(r.container.textContent).toBe('loading');
    const c = controllableIdp({ status: 'anonymous', reason: 'none' });
    const subscribe = vi.spyOn(c.idp, 'subscribe');
    await settle(() => initializeAuth(c.idp));
    expect(r.container.textContent).toBe('anonymous');
    await settle(() => c.set({ status: 'authenticated', user: { sub: 'u' }, workspace: ACME, expiresAt: 0 }));
    expect(r.container.textContent).toBe('authenticated');
    expect(subscribe).toHaveBeenCalledOnce();
  });
});

describe('subscriptions', () => {
  // Regression: inline subscribe functions made useSyncExternalStore unsubscribe and resubscribe on every render.
  it('re-rendering keeps the same subscriptions', async () => {
    const c = controllableIdp({ status: 'loading' });
    const subscribe = vi.spyOn(c.idp, 'subscribe');
    initializeAuth(c.idp);
    function View({ n }: { n: number }) {
      useSession();
      useReadOnly();
      useLocale();
      useFeatureFlag('ai.drafting', false);
      useHasPermission('read', 'tender');
      return <p>{n}</p>;
    }
    const r = await render(<View n={0} />);
    expect(subscribe).toHaveBeenCalledOnce();
    const topics = [...getRuntime().events.values()].map((set) => vi.spyOn(set, 'add'));
    expect(topics.length).toBeGreaterThanOrEqual(5);
    for (let n = 1; n <= 3; n++) await r.rerender(<View n={n} />);
    expect(r.container.textContent).toBe('3');
    expect(subscribe).toHaveBeenCalledOnce();
    for (const add of topics) expect(add).not.toHaveBeenCalled();
  });
});

describe('hooks: edge cases', () => {
  it('useStepUp returns to "/" when there is no location', async () => {
    const c = controllableIdp({ status: 'authenticated', user: { sub: 'u' }, workspace: ACME, expiresAt: 0 });
    initializeAuth(c.idp);
    let stepUp: ReturnType<typeof useStepUp> | undefined;
    function View() {
      stepUp = useStepUp();
      return null;
    }
    await render(<View />);
    vi.spyOn(window, 'location', 'get').mockReturnValue(undefined as never);
    await stepUp!.reauthenticate();
    expect(c.idp.reauthenticate).toHaveBeenCalledWith({ maxAgeSeconds: 0, returnUrl: '/' });
  });

  it('server rendering reads the runtime snapshots and assumes online', () => {
    vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false);
    getRuntime().readOnlyDenied = true;
    setAuthorizer(roleMapAuthorizer({ 'test-role': ['update:tender'] }));
    function View() {
      const { locale, dir } = useLocale();
      return <p>{[useReadOnly(), locale, dir, useFeatureFlag('ai.drafting', false), useHasPermission('update', 'tender'), useOnlineStatus()].join('|')}</p>;
    }
    expect(renderToString(<View />)).toBe('<p>true|en|ltr|true|true|true</p>');
  });

  it('useApi ends the load quietly on an AbortedError it did not cause (never stuck loading)', async () => {
    let state: { loading: boolean; error?: ApiError; data?: unknown } | undefined;
    function View() {
      state = useApi(async () => {
        throw new AbortedError();
      }, []);
      return null;
    }
    await render(
      <MFEErrorBoundary mfe="tenders">
        <View />
      </MFEErrorBoundary>,
    );
    await settle();
    expect(state).toMatchObject({ loading: false });
    expect(state!.error).toBeUndefined();
    expect(platform.logs.filter((l) => l.level === 'error')).toEqual([]);
  });

  it('useApi drops a result that arrives after its deps changed', async () => {
    const pending: Record<string, (v: string) => void> = {};
    function View({ id }: { id: string }) {
      const r = useApi(() => new Promise<string>((resolve) => (pending[id] = resolve)), [id]);
      return <p>{r.loading ? `loading:${r.data ?? '-'}` : r.data}</p>;
    }
    const r = await render(<View id="1" />);
    await r.rerender(<View id="2" />);
    await settle(() => pending['2']!('second'));
    expect(r.container.textContent).toBe('second');
    await settle(() => pending['1']!('stale'));
    expect(r.container.textContent).toBe('second');
  });

  it('useApi never shows the previous deps\' data or error for new deps, not even for one render (review 2)', async () => {
    const seen: string[] = [];
    const pending: Record<string, (v: string) => void> = {};
    function View({ id }: { id: string }) {
      const r = useApi(() => new Promise<string>((resolve) => (pending[id] = resolve)), [id]);
      seen.push(`${id}:${r.loading}:${r.data ?? '-'}`);
      return <p>{r.loading ? 'loading' : r.data}</p>;
    }
    const r = await render(<View id="42" />);
    await settle(() => pending['42']!('tender 42'));
    expect(r.container.textContent).toBe('tender 42');
    seen.length = 0;
    await r.rerender(<View id="43" />);
    await settle();
    expect(seen.filter((x) => x.startsWith('43:')).every((x) => x === '43:true:-')).toBe(true);
    expect(r.container.textContent).toBe('loading');
    await settle(() => pending['43']!('tender 43'));
    expect(r.container.textContent).toBe('tender 43');
  });

  it('useApi keeps the previous data while reloading', async () => {
    let n = 0;
    let resolveNext: ((v: number) => void) | undefined;
    let reload: () => void = () => {};
    function View() {
      const r = useApi(() => (++n === 1 ? Promise.resolve(n) : new Promise<number>((res) => (resolveNext = res))), []);
      reload = r.reload;
      return <p>{`${r.loading}:${r.data}`}</p>;
    }
    const r = await render(<View />);
    await settle();
    expect(r.container.textContent).toBe('false:1');
    await settle(() => reload());
    expect(r.container.textContent).toBe('true:1');
    await settle(() => resolveNext!(2));
    expect(r.container.textContent).toBe('false:2');
  });

  it('useAppUpdate.reload reloads the page', async () => {
    const reloadPage = vi.fn();
    vi.spyOn(window, 'location', 'get').mockReturnValue({ ...window.location, reload: reloadPage } as Location);
    let update: ReturnType<typeof useAppUpdate> | undefined;
    function View() {
      update = useAppUpdate();
      return null;
    }
    await render(<View />);
    update!.reload();
    expect(reloadPage).toHaveBeenCalledOnce();
  });

  it('useBeforeAuthRedirect saves before an SDK reload too: app update and chunk error (review 2)', async () => {
    const order: string[] = [];
    vi.spyOn(window, 'location', 'get').mockReturnValue({ ...window.location, reload: () => order.push('reload') } as Location);
    let update: ReturnType<typeof useAppUpdate> | undefined;
    function Editor() {
      useBeforeAuthRedirect(() => order.push('save'));
      update = useAppUpdate();
      return null;
    }
    const r = await render(<Editor />);
    update!.reload();
    expect(order).toEqual(['save', 'reload']);
    order.length = 0;
    sessionStorage.clear(); // the once-per-version guard an earlier test set
    expect(reloadOnceForChunkError(Object.assign(new Error('Loading chunk 7 failed'), { name: 'ChunkLoadError' }))).toBe(true);
    expect(order).toEqual(['save', 'reload']);
    order.length = 0;
    await r.unmount();
    update!.reload();
    expect(order).toEqual(['reload']); // unsubscribed on unmount
  });
});

describe('RemoteBoundary: module shapes', () => {
  function installRemote(factory: () => unknown) {
    getRuntime().manifest = { tenders: { entry: '/remotes/tenders/1.0.0/remoteEntry.js', version: '1.0.0', ownerDomain: 'tender_management' } };
    (globalThis as Record<string, unknown>).__platform_mfe_tenders = { init: async () => {}, get: async () => factory };
  }
  afterEach(() => {
    delete (globalThis as Record<string, unknown>).__platform_mfe_tenders;
  });

  it('renders a module that is itself the component', async () => {
    installRemote(() => ({ id }: { id: string }) => <p>{`bare ${id}`}</p>);
    const r = await render(<RemoteBoundary remote="tenders" module="./EditTender" props={{ id: '7' }} />);
    await settle();
    expect(r.container.textContent).toBe('bare 7');
  });

  it.each([
    ['a number', { default: 42 }],
    ['null', null],
    ['a string', 'EditTender'],
  ])('refuses %s as the component and isolates the failure', async (_label, mod) => {
    installRemote(() => mod);
    const r = await render(<RemoteBoundary remote="tenders" module="./EditTender" />);
    await settle();
    expect(r.container.querySelector('[role=alert]')).not.toBeNull();
    expect(JSON.stringify(platform.logs)).toContain('module ./EditTender is not a component');
  });
});

describe('installGlobalErrorHandlers: edge cases', () => {
  function cspEvent(fields: Record<string, unknown>): Event {
    return Object.assign(new Event('securitypolicyviolation'), fields);
  }

  beforeEach(() => sessionStorage.clear());

  it('an error event without an error object logs its message and only the origin of the script', async () => {
    const off = installGlobalErrorHandlers();
    window.dispatchEvent(new ErrorEvent('error', { message: 'Script error.', filename: 'https://cdn.example/app.js?sig=secret#x' }));
    off();
    await settle();
    expect(platform.logs.map((l) => l.body)).toEqual(['uncaught error']);
    expect(platform.logs[0]!.attributes.source).toBe('https://cdn.example');
    expect(JSON.stringify(platform.logs)).not.toContain('secret');
  });

  it('a chunk-load error or rejection reloads once instead of logging', async () => {
    const reload = vi.fn();
    vi.spyOn(window, 'location', 'get').mockReturnValue({ ...window.location, reload } as Location);
    const chunkError = () => Object.assign(new Error('Loading chunk 7 failed'), { name: 'ChunkLoadError' });
    const off = installGlobalErrorHandlers();
    window.dispatchEvent(new ErrorEvent('error', { error: chunkError() }));
    expect(reload).toHaveBeenCalledOnce();
    sessionStorage.clear();
    window.dispatchEvent(Object.assign(new Event('unhandledrejection'), { reason: chunkError() }));
    expect(reload).toHaveBeenCalledTimes(2);
    off();
    await settle();
    expect(platform.logs.filter((l) => l.level === 'error')).toEqual([]);
    expect(webErrors).toEqual([
      { source: 'chunk_load', mfe: 'shell' },
      { source: 'chunk_load', mfe: 'shell' },
    ]);
  });

  it('redacts CSP reports to a keyword, scheme or origin, and keeps report-only disposition', async () => {
    const off = installGlobalErrorHandlers();
    window.dispatchEvent(cspEvent({ effectiveDirective: 'script-src', blockedURI: 'inline', disposition: 'report' }));
    window.dispatchEvent(cspEvent({ violatedDirective: 'img-src', blockedURI: 'data:image/png;base64,c2VjcmV0' }));
    window.dispatchEvent(cspEvent({ violatedDirective: 'connect-src', blockedURI: 'not a url /with?token=secret' }));
    window.dispatchEvent(cspEvent({}));
    off();
    await settle();
    const rows = platform.logs.map((l) => [l.attributes.violated_directive, l.attributes.blocked_uri, l.attributes.disposition]);
    expect(rows).toEqual([
      ['script-src', 'inline', 'report'],
      ['img-src', 'data', 'enforce'],
      ['connect-src', 'other', 'enforce'],
      ['', '', 'enforce'],
    ]);
    expect(platform.logs.map((l) => l.level)).toEqual(['warn', 'warn', 'warn', 'warn']);
    expect(JSON.stringify(platform.logs)).not.toMatch(/secret|c2VjcmV0/);
  });

  it('is a no-op without addEventListener (non-browser runtimes)', () => {
    vi.stubGlobal('addEventListener', undefined);
    try {
      const off = installGlobalErrorHandlers();
      expect(off).toBeTypeOf('function');
      expect(() => off()).not.toThrow();
    } finally {
      vi.unstubAllGlobals();
    }
  });
});

describe('useRefreshSessionContext (web-shell\'s session-context refresh ask)', () => {
  const ctx = (roles: string[]) => ({ tenantId: 't', slug: 'acme', roles, departments: [], featureFlags: [], readOnly: false });

  /** A deferred the test settles: the shell's P-35 load in flight. */
  function deferred() {
    let resolve!: (v: boolean) => void;
    let reject!: (e: unknown) => void;
    const promise = new Promise<boolean>((res, rej) => ((resolve = res), (reject = rej)));
    return { promise, resolve, reject };
  }

  /** Renders the hook under a shell with `refreshContext`; returns every function the hook gave. */
  async function hookUnder(refreshContext: ShellContextValue['refreshContext'], count = 1) {
    const fns: (() => Promise<boolean>)[][] = Array.from({ length: count }, () => []);
    function P({ i }: { i: number }) {
      fns[i]!.push(useRefreshSessionContext());
      return null;
    }
    const shell: ShellContextValue = { locale: 'en', switchWorkspace: async () => {}, refreshContext };
    const ui = (s: ShellContextValue) => (
      <PlatformProvider shell={s}>{Array.from({ length: count }, (_, i) => <P key={i} i={i} />)}</PlatformProvider>
    );
    const r = await render(ui(shell));
    return { fns, rerender: (s: ShellContextValue) => r.rerender(ui(s)), shell };
  }

  it('a remote re-renders with the roles the shell applied: useHasPermission flips and <Can> shows', async () => {
    setAuthorizer(roleMapAuthorizer({ member: ['read:tender'], tenant_admin: ['manage:members'] }));
    setAuthzSubject({ roles: ['member'], tenantId: 't' });
    let refresh!: () => Promise<boolean>;
    function Remote() {
      refresh = useRefreshSessionContext();
      const roles = useSessionContext()?.roles.join(',') ?? '-';
      return <p>{`${roles}|${useHasPermission('manage', 'members')}|`}<Can action="manage" resource="members">Members</Can></p>;
    }
    function Shell() {
      const [context, setContext] = useState(ctx(['member']));
      const shell: ShellContextValue = {
        locale: 'en', switchWorkspace: async () => {}, context,
        refreshContext: async () => {
          const next = ctx(['tenant_admin']);
          setAuthzSubject({ roles: next.roles, tenantId: next.tenantId });
          setContext(next);
          return true;
        },
      };
      return <PlatformProvider shell={shell}><Remote /></PlatformProvider>;
    }
    const { container } = await render(<Shell />);
    expect(container.textContent).toBe('member|false|');
    let applied: boolean | undefined;
    await settle(async () => void (applied = await refresh()));
    expect(applied).toBe(true);
    expect(container.textContent).toBe('tenant_admin|true|Members');
  });

  it('calls in the same tick, from two components, share one refreshContext call and its result', async () => {
    const d = deferred();
    const refreshContext = vi.fn(() => d.promise);
    const { fns } = await hookUnder(refreshContext, 2);
    const a = fns[0]!.at(-1)!();
    const b = fns[1]!.at(-1)!();
    await Promise.resolve();
    expect(refreshContext).toHaveBeenCalledTimes(1);
    d.resolve(true);
    expect(await Promise.all([a, b])).toEqual([true, true]);
    expect(refreshContext).toHaveBeenCalledTimes(1);
  });

  it('a call while one is in flight gets the next refresh, which starts after it (it may have read P-35 before a role change); calls meanwhile share it', async () => {
    const loads = [deferred(), deferred()];
    let n = 0;
    const refreshContext = vi.fn(() => loads[n++]!.promise);
    const { fns } = await hookUnder(refreshContext);
    const refresh = fns[0]!.at(-1)!;
    const first = refresh();
    await Promise.resolve();
    expect(refreshContext).toHaveBeenCalledTimes(1);
    const second = refresh();
    const third = refresh();
    await settle();
    expect(refreshContext).toHaveBeenCalledTimes(1); // the queued one waits for the first
    loads[0]!.resolve(false);
    expect(await first).toBe(false);
    await settle();
    expect(refreshContext).toHaveBeenCalledTimes(2);
    loads[1]!.resolve(true);
    expect(await Promise.all([second, third])).toEqual([true, true]);
  });

  it('a call after a refresh settles starts a new one', async () => {
    const refreshContext = vi.fn(async () => true);
    const { fns } = await hookUnder(refreshContext);
    const refresh = fns[0]!.at(-1)!;
    expect(await refresh()).toBe(true);
    expect(await refresh()).toBe(true);
    expect(refreshContext).toHaveBeenCalledTimes(2);
  });

  it('a rejecting or throwing refreshContext resolves false with one warning; the old context stays', async () => {
    const before = ctx(['member']);
    for (const refreshContext of [vi.fn(async () => Promise.reject(new Error('P-35 down'))), vi.fn((): Promise<boolean> => { throw new Error('boom'); })]) {
      platform.reset();
      let refresh!: () => Promise<boolean>;
      function View() {
        refresh = useRefreshSessionContext();
        return <p>{useSessionContext()?.roles.join(',')}</p>;
      }
      const { container } = await render(
        <PlatformProvider shell={{ locale: 'en', switchWorkspace: async () => {}, context: before, refreshContext }}><View /></PlatformProvider>,
      );
      let applied: boolean | undefined;
      await settle(async () => void (applied = await refresh()));
      expect(applied).toBe(false);
      expect(refreshContext).toHaveBeenCalledTimes(1);
      expect(platform.logs.filter((l) => l.body === 'session context refresh failed')).toHaveLength(1);
      expect(container.textContent).toBe('member');
      // The page can refresh again afterwards: the failed one is not left in flight.
      await settle(async () => void (await refresh()));
      expect(refreshContext).toHaveBeenCalledTimes(2);
    }
  });

  it('anything but true from the shell counts as not applied', async () => {
    const { fns } = await hookUnder(async () => 'yes' as unknown as boolean);
    expect(await fns[0]!.at(-1)!()).toBe(false);
  });

  it('without refreshContext (an older shell) or without a shell (a standalone remote): false at once, no warning, nothing shared', async () => {
    const { fns } = await hookUnder(undefined);
    expect(await fns[0]!.at(-1)!()).toBe(false);
    let alone!: () => Promise<boolean>;
    function P() {
      alone = useRefreshSessionContext();
      return null;
    }
    await render(<P />);
    expect(await alone()).toBe(false);
    expect(platform.logs.filter((l) => l.body === 'session context refresh failed')).toHaveLength(0);
    expect(getRuntime().contextRefresh).toBeUndefined();
  });

  it('keeps its identity across renders and a new shell value, and calls the latest shell\'s refreshContext', async () => {
    const old = vi.fn(async () => true);
    const { fns, rerender, shell } = await hookUnder(old);
    const latest = vi.fn(async () => true);
    await rerender({ ...shell, context: ctx(['tenant_admin']), refreshContext: latest });
    const seen = fns[0]!;
    expect(seen.length).toBeGreaterThan(1);
    expect(new Set(seen).size).toBe(1);
    expect(await seen[0]!()).toBe(true);
    expect(latest).toHaveBeenCalledTimes(1);
    expect(old).not.toHaveBeenCalled();
  });

  it('createTestPlatform: refreshContext reaches the shell value and each call is counted; none by default', async () => {
    let refresh!: () => Promise<boolean>;
    function P() {
      refresh = useRefreshSessionContext();
      return null;
    }
    await render(<platform.Wrapper><P /></platform.Wrapper>);
    expect(await refresh()).toBe(false);
    expect(platform.contextRefreshes).toBe(0);

    const p = createTestPlatform({ refreshContext: async () => true });
    await render(<p.Wrapper><P /></p.Wrapper>);
    expect(await Promise.all([refresh(), refresh()])).toEqual([true, true]);
    expect(p.contextRefreshes).toBe(1);
    expect(await refresh()).toBe(true);
    expect(p.contextRefreshes).toBe(2);
    p.reset();
    expect(p.contextRefreshes).toBe(0);
  });
});
