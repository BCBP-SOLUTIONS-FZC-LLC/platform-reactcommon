// The Tier 1 platform_web_* binding: the instrument port /http, /mfe and /react record through, the names
// ratified in platform-gincommon v2.12.0 (design doc §D5, §D6 K).
import { AggregationTemporality, InMemoryMetricExporter, type PushMetricExporter } from '@opentelemetry/sdk-metrics';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { initializeCore, setConsentProvider } from '../../../packages/frontend-sdk/src/core/index.ts';
import { getRuntime, resetRuntimeForTests } from '../../../packages/frontend-sdk/src/internal/runtime.ts';
import { initializeMetrics, startWebVitals } from '../../../packages/frontend-sdk/src/metrics/index.ts';
import {
  metricsStats,
  setMetricsInternalsForTests,
  setWebVitalsLoaderForTests,
  shutdownMetrics,
} from '../../../packages/frontend-sdk/src/metrics/metrics.ts';

let exporter: InMemoryMetricExporter;

async function points(name: string) {
  await shutdownMetrics();
  return exporter
    .getMetrics()
    .flatMap((rm) => rm.scopeMetrics.flatMap((sm) => sm.metrics))
    .filter((m) => m.descriptor.name === name)
    .flatMap((m) => m.dataPoints.map((p) => ({ attributes: p.attributes, value: p.value })));
}

beforeEach(() => {
  resetRuntimeForTests();
  exporter = new InMemoryMetricExporter(AggregationTemporality.DELTA);
  setMetricsInternalsForTests({ exporter: () => exporter as PushMetricExporter });
  initializeCore({ serviceName: 'web-app', domain: 'portal', environment: 'dev', buildVersion: '1.0.0' });
  setConsentProvider({ has: () => true, subscribe: () => () => {} });
  getRuntime().remotes = { tenders: 'tender_management' };
  initializeMetrics({ otlpBaseUrl: '/otel', exportIntervalMs: 60_000 });
  vi.spyOn(console, 'warn').mockImplementation(() => {});
});

afterEach(async () => {
  await shutdownMetrics();
  setWebVitalsLoaderForTests(undefined);
  vi.restoreAllMocks();
});

const ident = { domain: 'portal', service: 'web-app', environment: 'dev' };

describe('the instrument port is bound by initializeMetrics', () => {
  it('records nothing before initializeMetrics and after shutdownMetrics', async () => {
    await shutdownMetrics();
    expect(() => getRuntime().instruments.webError({ source: 'boundary', mfe: 'shell' })).not.toThrow();
    expect(await points('platform_web_errors_total')).toEqual([]);
  });

  it('httpClient: one duration point, and a failure when the call had no HTTP status', async () => {
    const { instruments } = getRuntime();
    instruments.httpClient(0.2, { method: 'GET', route: '/items/:id', status_class: '2xx', error_class: 'success', mfe: 'shell' });
    instruments.httpClient(1.5, { method: 'GET', route: '/items/:id', status_class: '5xx', error_class: 'server_error', mfe: 'tenders', reason: 'timeout' });
    const durations = await points('platform_web_http_client_duration_seconds');
    expect(durations).toHaveLength(2);
    expect(durations[0]!.attributes).toEqual({ method: 'GET', route: '/items/:id', status_class: '2xx', error_class: 'success', mfe: 'shell', ...ident });
    const failures = await points('platform_web_http_client_failures_total');
    expect(failures.map((p) => p.attributes)).toEqual([{ route: '/items/:id', reason: 'timeout', mfe: 'tenders', ...ident }]);
  });

  it('httpStream maps the five SDK outcomes as the handoff table says', async () => {
    const { instruments } = getRuntime();
    const l = (outcome: 'complete' | 'aborted' | 'idle_timeout' | 'network' | 'limit') => ({ method: 'POST', route: '/drafts', outcome, mfe: 'shell' });
    instruments.httpStream!(12, l('complete'));
    instruments.httpStream!(46, l('idle_timeout'));
    instruments.httpStream!(3, l('network'));
    instruments.httpStream!(9, l('limit'));
    instruments.httpStream!(4, l('aborted'));
    const durations = await points('platform_web_http_stream_duration_seconds');
    const byOutcome = Object.fromEntries(durations.map((p) => [p.attributes.outcome, (p.value as { count: number }).count]));
    expect(byOutcome).toEqual({ success: 1, error: 3 }); // aborted has no duration
    const failures = await points('platform_web_http_stream_failures_total');
    expect(Object.fromEntries(failures.map((p) => [p.attributes.reason, p.value]))).toEqual({ idle_timeout: 1, network: 1, limit: 1, aborted: 1 });
    expect(failures[0]!.attributes).toEqual({ route: '/drafts', reason: expect.any(String), mfe: 'shell', ...ident });
    expect(durations.every((p) => !('method' in p.attributes))).toBe(true); // no method label on streams
  });

  it('remoteLoad and webError', async () => {
    const { instruments } = getRuntime();
    instruments.remoteLoad(0.4, { mfe: 'tenders', outcome: 'success' });
    instruments.remoteLoad(10, { mfe: 'tenders', outcome: 'error', reason: 'timeout' });
    instruments.webError({ source: 'chunk_load', mfe: 'shell' });
    expect(await points('platform_web_remote_load_seconds')).toHaveLength(2);
    expect((await points('platform_web_remote_load_failures_total')).map((p) => p.attributes.reason)).toEqual(['timeout']);
    expect((await points('platform_web_errors_total')).map((p) => p.attributes)).toEqual([{ source: 'chunk_load', mfe: 'shell', ...ident }]);
  });

  it('drops a point outside the registry vocabulary instead of exporting it', async () => {
    getRuntime().instruments.webError({ source: 'console' as never, mfe: 'shell' });
    getRuntime().instruments.webError({ source: 'boundary', mfe: 'not-in-the-manifest' });
    expect(await points('platform_web_errors_total')).toEqual([]);
    expect(metricsStats().droppedInvalid).toBe(2);
  });
});

describe('startWebVitals', () => {
  const fakeLibrary = () => {
    const handlers: Record<string, (m: { value: number; rating: string }) => void> = {};
    const on = (k: string) => (h: (m: { value: number; rating: string }) => void) => void (handlers[k] = h);
    setWebVitalsLoaderForTests(async () => ({ onLCP: on('lcp'), onINP: on('inp'), onCLS: on('cls'), onTTFB: on('ttfb'), onFCP: on('fcp') }) as never);
    return handlers;
  };

  it('records times in seconds and every vital by rating, on the registered page route', async () => {
    const handlers = fakeLibrary();
    startWebVitals();
    startWebVitals(); // idempotent
    await vi.waitFor(() => expect(Object.keys(handlers)).toHaveLength(5));
    getRuntime().pageRoute = '/t/:slug/tenders';
    getRuntime().routeTemplates.add('/t/:slug/tenders');
    handlers.lcp!({ value: 2400, rating: 'good' });
    handlers.cls!({ value: 0.3, rating: 'needs-improvement' });
    const times = await points('platform_web_vitals_seconds');
    expect(times.map((p) => p.attributes)).toEqual([{ vital: 'lcp', page_route: '/t/:slug/tenders', ...ident }]);
    expect((times[0]!.value as { sum: number }).sum).toBeCloseTo(2.4);
    const ratings = await points('platform_web_vital_ratings_total');
    expect(ratings.map((p) => `${p.attributes.vital}:${p.attributes.rating}`).sort()).toEqual(['cls:needs_improvement', 'lcp:good']);
  });

  it('may retry when the library fails to load', async () => {
    setWebVitalsLoaderForTests(() => Promise.reject(new Error('offline')));
    startWebVitals();
    await new Promise((r) => setTimeout(r, 0));
    const handlers = fakeLibrary();
    startWebVitals();
    await vi.waitFor(() => expect(Object.keys(handlers)).toHaveLength(5));
  });
});
