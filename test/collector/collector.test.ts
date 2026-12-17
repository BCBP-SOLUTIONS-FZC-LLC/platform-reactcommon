// The reference Collector configuration for the browser's telemetry (examples/collector), both tiers in
// the real Collector image (the one docker-compose.yml pins), as deployed: two gateways behind /otel and
// two aggregators that share one DNS name (a headless service), each tier's exporters replaced by files
// (gateway.override.yaml, aggregator.override.yaml). What the SDK sends goes in over OTLP/HTTP; what the
// Collectors would hand to Mimir, Tempo and Loki comes out. Needs Docker: `pnpm test-collector` (CI job
// `collector`).
import { execFileSync, spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { JsonMetricsSerializer } from '@opentelemetry/otlp-transformer';
import { AggregationTemporality, InMemoryMetricExporter, type PushMetricExporter } from '@opentelemetry/sdk-metrics';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { initializeCore, setConsentProvider } from '../../packages/frontend-sdk/src/core/index.ts';
import { resetRuntimeForTests } from '../../packages/frontend-sdk/src/internal/runtime.ts';
import { getServiceMeter, initializeMetrics, startWebVitals } from '../../packages/frontend-sdk/src/metrics/index.ts';
import { getRuntime } from '../../packages/frontend-sdk/src/internal/runtime.ts';
import { setMetricsInternalsForTests, setWebVitalsLoaderForTests, shutdownMetrics } from '../../packages/frontend-sdk/src/metrics/metrics.ts';

const ROOT = join(import.meta.dirname, '..', '..');
const IMAGE = /otel-collector:\n\s+image: (\S+)/.exec(readFileSync(join(ROOT, 'docker-compose.yml'), 'utf8'))![1]!;
const ENVIRONMENT = 'prod';
const SECOND = 1_000_000_000n;
const RUN = `collector-test-${randomBytes(4).toString('hex')}`;

interface Node {
  container: string;
  out: string;
  /** Host URL of its OTLP/HTTP receiver (gateways only). */
  url: string;
  /** Host URL of its Prometheus exposition (aggregators only). */
  scrape: string;
}
const gateways: Node[] = [];
const aggregators: Node[] = [];
const docker = (...args: string[]) => execFileSync('docker', args, { encoding: 'utf8' }).trim();

function start(tier: 'gateway' | 'aggregator', i: number, extra: string[]): Node {
  const out = mkdtempSync(join(tmpdir(), `${tier}-`));
  chmodSync(out, 0o777); // the Collector runs as uid 10001
  const container = docker(
    'run', '-d', '--rm', '--name', `${RUN}-${tier}-${i}`, '--network', RUN, ...extra,
    '-p', '127.0.0.1::13133',
    ...(tier === 'aggregator' ? ['-p', '127.0.0.1::9464'] : []),
    '-v', `${join(ROOT, `examples/collector/${tier}.yaml`)}:/etc/otelcol/reference.yaml:ro`,
    '-v', `${join(import.meta.dirname, `${tier}.override.yaml`)}:/etc/otelcol/override.yaml:ro`,
    '-v', `${out}:/out`,
    IMAGE, '--config=/etc/otelcol/reference.yaml', '--config=/etc/otelcol/override.yaml',
  );
  const port = (p: number) => docker('port', container, `${p}/tcp`).split('\n')[0]!.split(':').pop();
  return { container, out, url: tier === 'gateway' ? `http://127.0.0.1:${port(4318)}` : '', scrape: tier === 'aggregator' ? `http://127.0.0.1:${port(9464)}/metrics` : '' };
}

async function healthy(node: Node): Promise<void> {
  const port = docker('port', node.container, '13133/tcp').split('\n')[0]!.split(':').pop();
  for (let i = 0; ; i++) {
    if ((await fetch(`http://127.0.0.1:${port}/`).catch(() => undefined))?.ok) return;
    if (i > 150) throw new Error(`${node.container} did not start:\n${docker('logs', node.container)}`);
    await new Promise((r) => setTimeout(r, 200));
  }
}

beforeAll(async () => {
  docker('network', 'create', RUN);
  for (const i of [1, 2]) {
    aggregators.push(start('aggregator', i, ['--network-alias', 'aggregator', '-e', 'METRICS_REMOTE_WRITE_URL=http://mimir.invalid/api/v1/push']));
  }
  for (const n of aggregators) await healthy(n);
  for (const i of [1, 2]) {
    gateways.push(start('gateway', i, [
      '-p', '127.0.0.1::4318',
      '-e', `PLATFORM_ENVIRONMENT=${ENVIRONMENT}`,
      '-e', 'TRACES_OTLP_ENDPOINT=http://tempo.invalid:4318',
      '-e', 'LOGS_OTLP_ENDPOINT=http://loki.invalid:3100/otlp',
      '-e', 'AGGREGATOR_HOSTNAME=aggregator',
      '-e', 'AGGREGATOR_TLS_INSECURE=true',
    ]));
  }
  for (const n of gateways) await healthy(n);
  // The gateways' DNS resolver has found both aggregators once points reach each.
  for (let i = 0; !aggregators.every((a) => lines(a, 'metrics').length > 0); i++) {
    if (i > 100) throw new Error(`the gateways never reached both aggregators:\n${docker('logs', gateways[0]!.container)}`);
    await post('metrics', delta('portal_web_app_warmup_total', tab('w'), 1, -1, 0, { ...LABELS, operation: `w${i}` }), i);
    await new Promise((r) => setTimeout(r, 200));
  }
}, 180_000);

afterAll(() => {
  for (const n of [...gateways, ...aggregators]) {
    execFileSync('docker', ['rm', '-f', n.container], { stdio: 'ignore' });
    rmSync(n.out, { recursive: true, force: true });
  }
  execFileSync('docker', ['network', 'rm', RUN], { stdio: 'ignore' });
});

// ── OTLP JSON in and out ───────────────────────────────────────────────────────────────────────

type Attrs = Record<string, string>;
interface KeyValue {
  key: string;
  value: { stringValue?: string };
}
const kv = (a: Attrs): KeyValue[] => Object.entries(a).map(([key, v]) => ({ key, value: { stringValue: v } }));
const flat = (a: KeyValue[] | undefined): Attrs => Object.fromEntries((a ?? []).map((x) => [x.key, x.value.stringValue ?? '']));

/** A browser tab's resource: what the SDK sets, plus per-browser attributes an instrumentation or a forger adds. */
function tab(id: string): Attrs {
  return {
    'service.name': 'web-app',
    // Tabs on two builds, as after a deploy: one series still (review 3: the version split the streams).
    'service.version': id.endsWith('1') ? '1.4.0' : '1.5.0',
    'service.namespace': 'portal',
    'deployment.environment.name': ENVIRONMENT,
    'service.instance.id': id,
    'browser.brands': 'Chromium 156',
    'user_agent.original': 'Mozilla/5.0',
    'x.forged': `series-bomb-${id}`, // any other key: a forger's (review 2)
  };
}
const LABELS: Attrs = { domain: 'portal', service: 'web_app', environment: ENVIRONMENT };

/** One delta counter point, as a tab's SDK exports it, with that device's own clock. */
function delta(name: string, resource: Attrs, value: number, startS: number, endS: number, labels: Attrs = LABELS) {
  const now = BigInt(Date.now()) * 1_000_000n;
  return {
    resourceMetrics: [{
      resource: { attributes: kv(resource) },
      scopeMetrics: [{
        scope: { name: '@bcbp-solutions-fzc-llc/frontend-sdk' },
        metrics: [{
          name,
          sum: {
            aggregationTemporality: 1, // delta
            isMonotonic: true,
            dataPoints: [{ startTimeUnixNano: String(now + BigInt(startS) * SECOND), timeUnixNano: String(now + BigInt(endS) * SECOND), asInt: String(value), attributes: kv(labels) }],
          },
        }],
      }],
    }],
  };
}

/** POSTs to gateway `gw` (requests from one page reach any gateway replica). */
async function post(signal: 'metrics' | 'traces' | 'logs', body: unknown, gw = 0): Promise<void> {
  const res = await fetch(`${gateways[gw % gateways.length]!.url}/otel/v1/${signal}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: typeof body === 'string' ? body : JSON.stringify(body) });
  expect(res.status, await res.text()).toBe(200);
  await new Promise((r) => setTimeout(r, 20)); // one request at a time, as tabs' requests arrive
}

/** A node's output so far; a line the Collector is still writing is left for the next read. */
function lines(node: Node, signal: string): Record<string, unknown>[] {
  const file = join(node.out, `${signal}.jsonl`);
  if (!existsSync(file)) return [];
  return readFileSync(file, 'utf8').split('\n').flatMap((l) => {
    try {
      return l ? [JSON.parse(l) as Record<string, unknown>] : [];
    } catch {
      return [];
    }
  });
}

interface OutPoint {
  aggregator: number;
  resource: Attrs;
  temporality: number;
  value: number;
  start: bigint;
  labels: Attrs;
}
type MetricsBody = { resourceMetrics: { resource: { attributes?: KeyValue[] }; scopeMetrics: { metrics: { name: string; sum?: { aggregationTemporality: number; dataPoints: { asInt?: string; asDouble?: number; startTimeUnixNano: string; attributes?: KeyValue[] }[] }; histogram?: { aggregationTemporality: number; dataPoints: { count: string; sum: number }[] } }[] }[] }[] };

/** Both aggregators' output points of metric `name`, in order per aggregator. */
function metricPoints(name: string): OutPoint[] {
  return aggregators.flatMap((node, aggregator) =>
    (lines(node, 'metrics') as unknown as MetricsBody[]).flatMap((b) =>
      b.resourceMetrics.flatMap((rm) =>
        rm.scopeMetrics.flatMap((sm) =>
          sm.metrics
            .filter((m) => m.name === name)
            .flatMap((m) =>
              (m.sum?.dataPoints ?? []).map((p) => ({
                aggregator,
                resource: flat(rm.resource.attributes),
                temporality: m.sum!.aggregationTemporality,
                value: Number(p.asInt ?? p.asDouble),
                start: BigInt(p.startTimeUnixNano),
                labels: flat(p.attributes),
              })),
            ),
        ),
      ),
    ),
  );
}

async function eventually<T>(fn: () => T | undefined, what: string, ms = 10_000, detail?: () => string): Promise<T> {
  const until = Date.now() + ms;
  for (;;) {
    const v = fn();
    if (v !== undefined) return v;
    if (Date.now() > until) throw new Error(`timed out waiting for ${what}${detail ? `\n${detail()}` : ''}`);
    await new Promise((r) => setTimeout(r, 100));
  }
}

/** The last lines of each Collector's log, for a timeout's message (a CI failure that doesn't reproduce locally). */
function collectorLogs(): string {
  return [...gateways, ...aggregators].map((n) => `── ${n.container.slice(0, 12)}\n${((r) => `${r.stdout}${r.stderr}`.trim())(spawnSync('docker', ['logs', '--tail', '40', n.container], { encoding: 'utf8' }))}`).join('\n');
}

/** Waits until `name` has `n` output points (the batch timeouts are 200 ms), and a little longer for strays. */
async function settled(name: string, n: number): Promise<OutPoint[]> {
  await eventually(() => (metricPoints(name).length >= n ? true : undefined), `${n} points of ${name}`, 10_000, () => {
    const seen = metricPoints(name).map((p) => `aggregator ${p.aggregator}: ${p.value} (start ${p.start})`);
    return `points seen (${seen.length}):\n${seen.join('\n')}\n${collectorLogs()}`;
  });
  await new Promise((r) => setTimeout(r, 700));
  return metricPoints(name);
}

// ── Metrics ────────────────────────────────────────────────────────────────────────────────────

describe('metrics: delta → cumulative, one series for every tab', () => {
  it('sums every tab into one cumulative series, whatever each device clock says and whichever gateway it reached', async () => {
    const name = 'portal_web_app_clicks_total';
    // Each tab exports every 60 s on its own phase and clock. In arrival order, over both gateways:
    await post('metrics', delta(name, tab('a'), 5, -60, -40), 0); // a: on time
    await post('metrics', delta(name, tab('b'), 4, -58, -48), 1); // b: its interval ended before a's (late beacon)
    await post('metrics', delta(name, tab('c'), 2, -3660, -3600), 0); // c: device clock an hour slow
    await post('metrics', delta(name, tab('d'), 3, 600, 660), 1); // d: device clock 10 minutes fast
    await post('metrics', delta(name, tab('e'), 7, 0, 0), 0); // e: a zero-length interval
    await post('metrics', delta(name, tab('a'), 1, -40, -30), 1); // a again

    const points = await settled(name, 6);
    // Nothing dropped: without the re-stamping (aggregator transform/receive-time), delta_to_cumulative
    // silently dropped b and d (a late beacon, a fast clock), and the sum was 15. The two gateways batch
    // independently, so the aggregator may see the deltas in another order; each is added exactly once.
    const values = points.map((p) => p.value);
    expect(values.at(-1)).toBe(22);
    expect(values.map((v, i) => v - (values[i - 1] ?? 0)).sort((x, y) => x - y)).toEqual([1, 2, 3, 4, 5, 7]);
    expect(new Set(points.map((p) => p.aggregator)).size).toBe(1); // one aggregator holds the stream
    expect(new Set(points.map((p) => p.temporality))).toEqual(new Set([2])); // cumulative
    expect(new Set(points.map((p) => p.start)).size).toBe(1); // one series, one start
    expect(points.map((p) => p.labels)).toEqual(points.map(() => LABELS));
  });

  it('routes each stream to one aggregator, so no two Collectors write different totals for one series', async () => {
    const name = 'portal_web_app_routed_total';
    const STREAMS = 24;
    for (let round = 1; round <= 3; round++) {
      for (let s = 0; s < STREAMS; s++) await post('metrics', delta(name, tab(`t${round}`), round, -1, 0, { ...LABELS, operation: `k${s}` }), s + round);
    }
    const points = await settled(name, STREAMS * 3);
    const byStream = new Map<string, OutPoint[]>();
    for (const p of points) byStream.set(p.labels.operation!, [...(byStream.get(p.labels.operation!) ?? []), p]);
    expect(byStream.size).toBe(STREAMS);
    for (const [kind, ps] of byStream) {
      expect(new Set(ps.map((p) => p.aggregator)).size, kind).toBe(1);
      expect(ps.map((p) => p.value), kind).toEqual([1, 3, 6]);
    }
    expect(new Set(points.map((p) => p.aggregator))).toEqual(new Set([0, 1])); // both aggregators share the load
  });

  it('keeps no resource attribute on metrics: no per-build, per-browser or forged series (review 3)', async () => {
    const [p] = await settled('portal_web_app_clicks_total', 6);
    expect(p!.resource).toEqual({});
  });

  it('allowlists label values: the platform vocabulary, the registered domains, this environment', async () => {
    const name = 'platform_web_vital_ratings_total';
    const ok = { ...LABELS, vital: 'lcp', rating: 'good', page_route: '/t/:tenant/tenders', mfe: 'tenders' };
    const rejected: Attrs[] = [
      { ...ok, rating: 'great' }, // rating outside the vocabulary
      { ...ok, vital: 'fid' }, // vital outside the vocabulary
      { ...ok, page_route: 'https://evil.example/?q=1' }, // a URL, not a route template
      { ...ok, mfe: 'Tenders' }, // mfe with upper case
      { ...ok, environment: 'dev' }, // another environment
      { ...ok, domain: 'acme' }, // a domain the registry does not know
      { service: 'web_app', environment: ENVIRONMENT }, // no domain
      { ...ok, service: 'web app' }, // service with a space
    ];
    for (const labels of rejected) await post('metrics', delta(name, tab('x'), 1, -1, 0, labels));
    await post('metrics', delta(name, tab('x'), 1, -1, 0, ok));
    const points = await settled(name, 1);
    expect(points.map((p) => p.labels)).toEqual([ok]);
  });

  it('allowlists metric names: platform_web_* or a registered <domain>_* matching the domain label, with a unit suffix', async () => {
    const minted: [string, Attrs][] = [
      ['evil_bomb_1_total', LABELS], // no registered domain
      ['acme_web_app_clicks_total', { ...LABELS, domain: 'acme' }], // an unregistered domain, consistently labelled
      ['iam_web_app_clicks_total', LABELS], // a registered domain other than its domain label
      ['portal_web_app_clicks', LABELS], // no unit suffix
      ['Portal-Bad-Name', LABELS], // not a metric name
      ['platform_other_clicks_total', LABELS], // platform_* outside the browser's platform_web_*
      ['platform_web_bomb_total', LABELS], // platform_web_* outside the Tier 1 registry entries (review 2)
    ];
    for (const [name, labels] of minted) await post('metrics', delta(name, tab('x'), 1, -1, 0, labels));
    await post('metrics', delta('tender_management_web_app_saves_total', tab('x'), 1, -1, 0, { ...LABELS, domain: 'tender_management' }));
    await settled('tender_management_web_app_saves_total', 1);
    for (const [name] of minted) expect(metricPoints(name), name).toEqual([]);
  });

  it('a registered metric keeps only the registry label keys (review 2)', async () => {
    const name = 'platform_web_vital_ratings_total';
    const ok = { ...LABELS, vital: 'inp', rating: 'needs_improvement', page_route: '/t/:tenant', mfe: 'shell' };
    await post('metrics', delta(name, tab('x'), 1, -1, 0, { ...ok, bomb_1: 'x' }));
    await post('metrics', delta(name, tab('y'), 2, -1, 0, { ...ok, bomb_2: 'y' }));
    await eventually(() => (metricPoints(name).filter((p) => p.labels.vital === 'inp').length >= 2 ? true : undefined), 'two inp points');
    const points = metricPoints(name).filter((p) => p.labels.vital === 'inp');
    expect(points.map((p) => p.labels)).toEqual([ok, ok]);
    expect(points.at(-1)!.value).toBe(3); // one series
  });

  it('a Tier 3 metric keeps its own snake_case keys, never a prohibited one, and at most 8 besides the const labels (review 2)', async () => {
    const name = 'portal_web_app_opens_total';
    await post('metrics', delta(name, tab('x'), 1, -1, 0, { ...LABELS, kind: 'draft', user_id: 'u-1', order_uuid: 'x', 'Bad-Key': 'y' }));
    const [p] = await settled(name, 1);
    expect(p!.labels).toEqual({ ...LABELS, kind: 'draft' });

    const wide = 'portal_web_app_wide_total';
    const extra = Object.fromEntries(Array.from({ length: 12 }, (_, i) => [`k${String(i).padStart(2, '0')}`, 'v']));
    await post('metrics', delta(wide, tab('x'), 1, -1, 0, { ...LABELS, ...extra }));
    const [w] = await settled(wide, 1);
    expect(Object.keys(w!.labels)).toHaveLength(3 + 8);
    expect(w!.labels).toMatchObject(LABELS);
  });

  it('records a page_route longer than 64 characters as unknown (review 2)', async () => {
    const name = 'platform_web_vital_ratings_total';
    const base = { ...LABELS, vital: 'cls', rating: 'poor', mfe: 'shell' };
    await post('metrics', delta(name, tab('x'), 1, -1, 0, { ...base, page_route: `/${'a'.repeat(100)}` }));
    await post('metrics', delta(name, tab('x'), 1, -1, 0, { ...base, page_route: `/${'b'.repeat(63)}` }));
    await eventually(() => (metricPoints(name).filter((p) => p.labels.vital === 'cls').length >= 2 ? true : undefined), 'two cls points');
    const routes = metricPoints(name).filter((p) => p.labels.vital === 'cls').map((p) => p.labels.page_route);
    expect(new Set(routes)).toEqual(new Set(['unknown', `/${'b'.repeat(63)}`]));
  });

  it('cuts any label value at 128 characters (a Tier 3 label with a runaway value)', async () => {
    const name = 'portal_web_app_searches_total';
    await post('metrics', delta(name, tab('x'), 1, -1, 0, { ...LABELS, outcome: 'x'.repeat(1000) }));
    const [p] = await settled(name, 1);
    expect(p!.labels.outcome).toBe('x'.repeat(128));
  });

  it('takes what the SDK itself serializes (delta counter and histogram, const labels injected)', async () => {
    resetRuntimeForTests();
    const exporter = new InMemoryMetricExporter(AggregationTemporality.DELTA);
    setMetricsInternalsForTests({ exporter: () => exporter as PushMetricExporter });
    initializeCore({ serviceName: 'web_app', domain: 'portal', environment: ENVIRONMENT, buildVersion: '1.0.0' });
    setConsentProvider({ has: () => true, subscribe: () => () => {} });
    initializeMetrics({ otlpBaseUrl: '/otel' });
    getServiceMeter().counter('portal_web_app_saves_total', 'Saves.', ['kind']).add(2, { kind: 'draft' });
    getServiceMeter().histogram('portal_web_app_render_seconds', 'Render.', []).record(0.25);
    await shutdownMetrics();
    for (const rm of exporter.getMetrics()) await post('metrics', new TextDecoder().decode(JsonMetricsSerializer.serializeRequest(rm)!));
    resetRuntimeForTests();

    const [saves] = await settled('portal_web_app_saves_total', 1);
    expect(saves).toMatchObject({ value: 2, temporality: 2, labels: { ...LABELS, kind: 'draft' } });
    const histogram = await eventually(
      () => aggregators.flatMap((a) => (lines(a, 'metrics') as unknown as MetricsBody[]).flatMap((b) => b.resourceMetrics.flatMap((rm) => rm.scopeMetrics.flatMap((sm) => sm.metrics)))).find((m) => m.name === 'portal_web_app_render_seconds')?.histogram,
      'the histogram',
    );
    expect(histogram.aggregationTemporality).toBe(2);
    expect(histogram.dataPoints[0]).toMatchObject({ count: '1', sum: 0.25 });
  });
});

// ── Tier 1: platform_web_* through both tiers ─────────────────────────────────────────────────────

describe('Tier 1 platform_web_* metrics: what the SDK records leaves both Collectors under their registry names', () => {
  const WEB = ['platform_web_vitals_seconds', 'platform_web_vital_ratings_total', 'platform_web_http_client_duration_seconds', 'platform_web_http_client_failures_total', 'platform_web_http_stream_duration_seconds', 'platform_web_http_stream_failures_total', 'platform_web_remote_load_seconds', 'platform_web_remote_load_failures_total', 'platform_web_errors_total'];

  /** Both aggregators' Prometheus exposition, as text. */
  const scrape = async () => (await Promise.all(aggregators.map(async (a) => (await fetch(a.scrape)).text()))).join('\n');
  /** The exposition's samples of series `name`: label set (as an object) and value. */
  const samples = (text: string, name: string) =>
    text.split('\n').flatMap((l) => {
      const m = new RegExp(`^${name}(?:\\{([^}]*)\\})? ([0-9.e+-]+)`).exec(l);
      return m ? [{ labels: Object.fromEntries([...(m[1] ?? '').matchAll(/(\w+)="([^"]*)"/g)].map((x) => [x[1]!, x[2]!])), value: Number(m[2]) }] : [];
    });

  it('the nine names cross the gateway allowlist and the aggregator, and Prometheus sees the same names', async () => {
    resetRuntimeForTests();
    const exporter = new InMemoryMetricExporter(AggregationTemporality.DELTA);
    setMetricsInternalsForTests({ exporter: () => exporter as PushMetricExporter });
    setWebVitalsLoaderForTests(async () => {
      const on = (h: (m: { value: number; rating: string }) => void) => void h({ value: 1800, rating: 'good' });
      return { onLCP: on, onINP: on, onCLS: on, onTTFB: on, onFCP: on } as never;
    });
    initializeCore({ serviceName: 'web-app', domain: 'portal', environment: ENVIRONMENT, buildVersion: '1.0.0' });
    setConsentProvider({ has: () => true, subscribe: () => () => {} });
    getRuntime().remotes = { tenders: 'tender_management' };
    getRuntime().routeTemplates.add('/t/:slug/tenders');
    getRuntime().pageRoute = '/t/:slug/tenders';
    initializeMetrics({ otlpBaseUrl: '/otel' });
    const { instruments } = getRuntime();
    instruments.httpClient(0.3, { method: 'GET', route: '/tenders/:id', status_class: '2xx', error_class: 'success', mfe: 'tenders' });
    instruments.httpClient(10, { method: 'POST', route: '/tenders/:id', status_class: '5xx', error_class: 'server_error', mfe: 'tenders', reason: 'timeout' });
    instruments.httpStream!(42, { method: 'POST', route: '/drafts', outcome: 'complete', mfe: 'shell' });
    instruments.httpStream!(46, { method: 'POST', route: '/drafts', outcome: 'idle_timeout', mfe: 'shell' });
    instruments.httpStream!(3, { method: 'POST', route: '/drafts', outcome: 'aborted', mfe: 'shell' });
    instruments.remoteLoad(0.8, { mfe: 'tenders', outcome: 'success' });
    instruments.remoteLoad(10, { mfe: 'tenders', outcome: 'error', reason: 'timeout' });
    instruments.webError({ source: 'chunk_load', mfe: 'tenders' });
    startWebVitals();
    await new Promise((r) => setTimeout(r, 200)); // the vitals' dynamic import
    await shutdownMetrics();
    setWebVitalsLoaderForTests(undefined);
    for (const rm of exporter.getMetrics()) await post('metrics', new TextDecoder().decode(JsonMetricsSerializer.serializeRequest(rm)!));
    resetRuntimeForTests();

    // Out of the aggregator as OTLP (the Mimir remote-write input): every name, cumulative, no point dropped.
    const out = await eventually(() => {
      const names = new Set(aggregators.flatMap((a) => (lines(a, 'metrics') as unknown as MetricsBody[]).flatMap((b) => b.resourceMetrics.flatMap((rm) => rm.scopeMetrics.flatMap((sm) => sm.metrics.map((m) => m.name))))));
      return WEB.every((n) => names.has(n)) ? names : undefined;
    }, 'all nine platform_web_* names at the aggregator', 15_000, collectorLogs);
    expect(WEB.filter((n) => !out.has(n))).toEqual([]);

    // And in Prometheus's naming: histograms as _bucket/_sum/_count, counters keep _total, units are not doubled.
    let prom = '';
    for (let i = 0; i < 60; i++) {
      prom = await scrape();
      if (WEB.every((n) => (n.endsWith('_total') ? samples(prom, n) : samples(prom, `${n}_count`)).length > 0)) break;
      await new Promise((r) => setTimeout(r, 250));
    }
    for (const n of WEB) {
      if (n.endsWith('_total')) expect(samples(prom, n).length, n).toBeGreaterThan(0);
      else for (const suffix of ['_bucket', '_sum', '_count']) expect(samples(prom, `${n}${suffix}`).length, `${n}${suffix}`).toBeGreaterThan(0);
    }
    expect(prom).not.toMatch(/platform_web_\w*_seconds_seconds|platform_web_\w*_total_total/);

    // Labels survive the gateway's key allowlist and carry the identity; page_route and mfe are kept.
    const client = samples(prom, 'platform_web_http_client_duration_seconds_count');
    expect(client.map((s) => s.labels)).toEqual(expect.arrayContaining([expect.objectContaining({ domain: 'portal', service: 'web-app', environment: ENVIRONMENT, method: 'GET', route: '/tenders/:id', status_class: '2xx', error_class: 'success', mfe: 'tenders' })]));
    expect(samples(prom, 'platform_web_http_stream_failures_total').map((s) => s.labels.reason).sort()).toEqual(['aborted', 'idle_timeout']);
    expect(samples(prom, 'platform_web_http_stream_duration_seconds_count').map((s) => `${s.labels.outcome}:${s.value}`).sort()).toEqual(['error:1', 'success:1']);
    expect(samples(prom, 'platform_web_vital_ratings_total').map((s) => s.labels.page_route)).toEqual(expect.arrayContaining(['/t/:slug/tenders']));
    expect(samples(prom, 'platform_web_errors_total')[0]!.labels).toMatchObject({ source: 'chunk_load', mfe: 'tenders' });
    // No per-browser resource attribute or target_info series is minted.
    expect(prom).not.toMatch(/target_info\{[^}]*platform_web|service_instance_id/);
  });
});

// ── Traces and logs ──────────────────────────────────────────────────────────────────────────

describe('traces and logs', () => {
  it('pass through the gateway on /otel/v1/*, without per-browser resource attributes', async () => {
    const traceId = '0af7651916cd43dd8448eb211c80319c';
    await post('traces', {
      resourceSpans: [{ resource: { attributes: kv(tab('t')) }, scopeSpans: [{ scope: { name: 'sdk' }, spans: [{ traceId, spanId: 'b7ad6b7169203331', name: 'GET /api/tenders', kind: 3, startTimeUnixNano: '1', endTimeUnixNano: '2' }] }] }],
    });
    await post('logs', {
      resourceLogs: [{ resource: { attributes: kv(tab('t')) }, scopeLogs: [{ scope: { name: 'sdk' }, logRecords: [{ timeUnixNano: '1', severityNumber: 17, severityText: 'ERROR', body: { stringValue: 'collector-test log' }, attributes: kv({ detail: 'y'.repeat(5000) }) }] }] }],
    });
    type Res = { resource: { attributes?: KeyValue[] } };
    const gw = gateways[0]!;
    const span = await eventually(() => (lines(gw, 'traces') as { resourceSpans: (Res & { scopeSpans: { spans: { traceId: string }[] }[] })[] }[]).flatMap((b) => b.resourceSpans).find((rs) => rs.scopeSpans.some((ss) => ss.spans.some((s) => s.traceId === traceId))), 'the span');
    // Traces and logs keep the build (service.version): unlike a metric series, a span is per request.
    expect(flat(span.resource.attributes)).toEqual({ 'service.name': 'web-app', 'service.version': '1.5.0', 'service.namespace': 'portal', 'deployment.environment.name': ENVIRONMENT });
    type LogBody = { resourceLogs: (Res & { scopeLogs: { logRecords: { body: { stringValue: string }; attributes?: KeyValue[] }[] }[] })[] };
    const logs = await eventually(() => (lines(gw, 'logs') as unknown as LogBody[]).flatMap((b) => b.resourceLogs).find((rl) => rl.scopeLogs.some((sl) => sl.logRecords.some((r) => r.body.stringValue === 'collector-test log'))), 'the log');
    expect(flat(logs.resource.attributes)).not.toHaveProperty('service.instance.id');
    expect(flat(logs.resource.attributes)).not.toHaveProperty('user_agent.original');
    expect(flat(logs.scopeLogs[0]!.logRecords[0]!.attributes).detail).toHaveLength(4096);
  });
});
