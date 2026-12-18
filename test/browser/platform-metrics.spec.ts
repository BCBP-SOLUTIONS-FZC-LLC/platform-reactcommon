// The Tier 1 platform_web_* metrics, end to end in real engines: the SDK in the browser, through the
// instrument port that initializeMetrics binds, out over OTLP/JSON when the page is hidden. What the test
// collector receives is what the Collector gateway would (the gateway's own handling of these names is in
// test/collector). Names, labels, units, buckets and temporality are the registry's.
import { METRIC_REGISTRY } from '../../packages/frontend-sdk/src/internal/generated/metric-registry.ts';
import { expect, test } from './fixtures.ts';
import { metricPoints, type MetricPoint } from './otlp.ts';
import type { CollectedRequest, RunLog } from './server.ts';

const IDENTITY = { domain: 'portal', service: 'browser-harness', environment: 'test' };
const metrics = (log: RunLog | null): CollectedRequest[] => (log?.requests ?? []).filter((r) => r.signal === 'metrics').sort((a, b) => a.seq - b.seq);
const entry = (name: string) => METRIC_REGISTRY.metrics.find((m) => m.name === name)! as { labels: readonly string[]; label_values?: Record<string, readonly string[]> };

/** All data points of `name` the run has sent so far, merged across requests. */
async function points(collected: () => Promise<RunLog>, name: string): Promise<MetricPoint[]> {
  return metrics(await collected()).flatMap((r) => metricPoints(r, name));
}
const sumBy = (ps: MetricPoint[], key: string) => {
  const out: Record<string, number> = {};
  for (const p of ps) out[p.attributes[key] ?? ''] = (out[p.attributes[key] ?? ''] ?? 0) + p.count;
  return out;
};

test.describe('platform_web_* metrics', () => {
  // The 400 problem call and the dropped stream make the engine log the failed load, as in http.spec.ts.
  test.use({ allowedErrors: /Failed to load resource|status of 400|Bad Request/ });

  test('HTTP client calls: duration by outcome, failures only for calls with no status', async ({ openHarness, collected }) => {
    const page = await openHarness();
    expect((await page.evaluate(() => window.harness.http('ok'))).ok).toBe(true);
    expect((await page.evaluate(() => window.harness.http('problem'))).ok).toBe(false);
    expect((await page.evaluate(() => window.harness.http('timeout'))).error).toBe('TimeoutError');
    await page.evaluate(() => window.harness.setVisibility('hidden'));

    const name = 'platform_web_http_client_duration_seconds';
    await expect.poll(async () => (await points(collected, name)).length, { timeout: 10_000 }).toBeGreaterThan(0);
    const durations = await points(collected, name);
    for (const p of durations) {
      expect(p.kind).toBe('histogram');
      expect(p.temporality, 'delta').toBe(1);
      expect(p.unit).toBe('s');
      expect(p.attributes).toMatchObject({ ...IDENTITY, method: expect.stringMatching(/^[A-Z]+$/), route: expect.stringMatching(/^\//), mfe: 'shell' });
      expect(Object.keys(p.attributes).sort()).toEqual([...entry(name).labels, 'domain', 'environment', 'service'].sort());
    }
    expect(sumBy(durations, 'error_class')).toMatchObject({ success: 1, server_error: expect.any(Number) });
    expect(durations[0]!.bounds).toEqual(METRIC_REGISTRY.bucketPresets.request_duration);

    const failures = await points(collected, 'platform_web_http_client_failures_total');
    expect(sumBy(failures, 'reason')).toEqual({ timeout: 1 });
    expect(failures[0]!.attributes).toMatchObject({ ...IDENTITY, mfe: 'shell' });
  });

  test('streams: complete = success, a dropped stream = error + failure, a caller abort = failure only', async ({ openHarness, collected }) => {
    const page = await openHarness();
    expect((await page.evaluate(() => window.harness.stream('ok'))).ended).toBe(true);
    expect((await page.evaluate(() => window.harness.stream('drop'))).ended).toBe(false);
    await page.evaluate(() => window.harness.stream('abort'));
    await page.evaluate(() => window.harness.setVisibility('hidden'));

    const dur = 'platform_web_http_stream_duration_seconds';
    await expect.poll(async () => (await points(collected, 'platform_web_http_stream_failures_total')).length, { timeout: 10_000 }).toBeGreaterThan(0);
    const durations = await points(collected, dur);
    expect(sumBy(durations, 'outcome')).toEqual({ success: 1, error: 1 });
    expect(durations[0]!.bounds).toEqual(METRIC_REGISTRY.bucketPresets.web_stream);
    expect(durations.every((p) => !('method' in p.attributes) && p.attributes.route === '/sse')).toBe(true);
    const failures = await points(collected, 'platform_web_http_stream_failures_total');
    const byReason = sumBy(failures, 'reason');
    expect(byReason.aborted).toBe(1);
    expect(Object.keys(byReason).every((r) => entry('platform_web_http_stream_failures_total').label_values!.reason!.includes(r))).toBe(true);
    expect(Object.values(byReason).reduce((a, b) => a + b, 0)).toBe(2); // the drop (network) and the abort
  });

  test('web errors are counted by capture point', async ({ openHarness, collected }) => {
    const page = await openHarness();
    await page.evaluate(() => {
      window.harness.webError('unhandled_error');
      window.harness.webError('boundary');
      window.harness.webError('boundary');
    });
    await page.evaluate(() => window.harness.setVisibility('hidden'));
    await expect.poll(async () => sumBy(await points(collected, 'platform_web_errors_total'), 'source'), { timeout: 10_000 }).toEqual({ unhandled_error: 1, boundary: 2 });
    expect((await points(collected, 'platform_web_errors_total'))[0]!.attributes).toMatchObject({ ...IDENTITY, mfe: 'shell' });
  });

  test('web vitals: the web-vitals library reports on hide, in seconds and by rating', async ({ openHarness, collected }) => {
    const page = await openHarness();
    await page.evaluate(() => window.harness.startVitals());
    await page.waitForTimeout(500); // the library registers its observers after a dynamic import
    await page.evaluate(() => window.harness.setVisibility('hidden'));
    const ratings = 'platform_web_vital_ratings_total';
    await expect.poll(async () => (await points(collected, ratings)).length, { timeout: 10_000 }).toBeGreaterThan(0);
    const rated = await points(collected, ratings);
    const vocab = METRIC_REGISTRY.labels.rating.values as readonly string[];
    for (const p of rated) {
      expect(vocab).toContain(p.attributes.rating);
      expect(entry(ratings).label_values!.vital).toContain(p.attributes.vital);
      expect(p.attributes.page_route).toBe('unknown'); // no route template registered in the harness
      expect(p.attributes).toMatchObject(IDENTITY);
    }
    for (const p of await points(collected, 'platform_web_vitals_seconds')) {
      expect(['lcp', 'inp', 'ttfb', 'fcp']).toContain(p.attributes.vital);
      expect(p.unit).toBe('s');
      expect(p.sum).toBeLessThan(60); // seconds, not milliseconds
    }
  });

  test('without telemetry consent nothing leaves the page', async ({ openHarness, collected }) => {
    const page = await openHarness({ boot: { consent: false } });
    await page.evaluate(() => window.harness.http('ok'));
    await page.evaluate(() => window.harness.setVisibility('hidden'));
    await page.waitForTimeout(1_000);
    expect(metrics(await collected()).flatMap((r) => metricPoints(r, 'platform_web_http_client_duration_seconds'))).toEqual([]);
  });
});
