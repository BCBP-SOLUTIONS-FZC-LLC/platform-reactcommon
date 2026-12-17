// What the specs read back from the server's collector: the spans and log records inside the OTLP
// JSON bodies the SDK sent. Shared by the specs and global-setup.ts (no Playwright imports here).
import type { CollectedRequest } from './server.ts';

/** Run ids of the detector controls, which provoke a CSP violation on purpose. */
export const EXPECTED_VIOLATION_PREFIX = 'expected-violation-';

interface KeyValue {
  key: string;
  value: { stringValue?: string; intValue?: number | string; boolValue?: boolean; doubleValue?: number };
}

interface OtlpTraces {
  resourceSpans?: { scopeSpans?: { spans?: { name: string; attributes?: KeyValue[] }[] }[] }[];
}

interface OtlpLogs {
  resourceLogs?: { scopeLogs?: { logRecords?: { body?: { stringValue?: string }; attributes?: KeyValue[] }[] }[] }[];
}

function seqOf(attributes: KeyValue[] | undefined): number | undefined {
  const v = attributes?.find((a) => a.key === 'seq')?.value;
  const n = Number(v?.intValue ?? v?.doubleValue ?? v?.stringValue);
  return Number.isFinite(n) ? n : undefined;
}

/** The `seq` attribute of every harness span in one /otel/v1/traces request. */
export function spanSeqs(r: CollectedRequest): number[] {
  const body = r.json as OtlpTraces | undefined;
  return (body?.resourceSpans ?? [])
    .flatMap((rs) => rs.scopeSpans ?? [])
    .flatMap((ss) => ss.spans ?? [])
    .filter((s) => s.name.startsWith('span-'))
    .map((s) => seqOf(s.attributes))
    .filter((n): n is number => n !== undefined);
}

/** The `seq` attribute of every harness log record (log-<seq>) in one /otel/v1/logs request. */
export function logSeqs(r: CollectedRequest): number[] {
  const body = r.json as OtlpLogs | undefined;
  return (body?.resourceLogs ?? [])
    .flatMap((rl) => rl.scopeLogs ?? [])
    .flatMap((sl) => sl.logRecords ?? [])
    .filter((l) => l.body?.stringValue?.startsWith('log-'))
    .map((l) => seqOf(l.attributes))
    .filter((n): n is number => n !== undefined);
}

/** Distinct values, sorted. */
export const distinct = (xs: number[]): number[] => [...new Set(xs)].sort((a, b) => a - b);

interface OtlpMetrics {
  resourceMetrics?: { scopeMetrics?: { metrics?: { name: string; sum?: { dataPoints?: { asInt?: number | string; asDouble?: number }[] } }[] }[] }[];
}

/** The data-point values of counter `name` in one /otel/v1/metrics request. */
export function counterValues(r: CollectedRequest, name: string): number[] {
  const body = r.json as OtlpMetrics | undefined;
  return (body?.resourceMetrics ?? [])
    .flatMap((rm) => rm.scopeMetrics ?? [])
    .flatMap((sm) => sm.metrics ?? [])
    .filter((m) => m.name === name)
    .flatMap((m) => m.sum?.dataPoints ?? [])
    .map((p) => Number(p.asInt ?? p.asDouble));
}

interface OtlpDataPoint {
  attributes?: KeyValue[];
  asInt?: number | string;
  asDouble?: number;
  count?: number | string;
  sum?: number;
  explicitBounds?: number[];
  bucketCounts?: (number | string)[];
}
interface OtlpAnyMetrics {
  resourceMetrics?: { scopeMetrics?: { metrics?: { name: string; unit?: string; sum?: { aggregationTemporality?: number; dataPoints?: OtlpDataPoint[] }; histogram?: { aggregationTemporality?: number; dataPoints?: OtlpDataPoint[] } }[] }[] }[];
}

/** One counter or histogram data point of a metric in one /otel/v1/metrics request. */
export interface MetricPoint {
  kind: 'counter' | 'histogram';
  attributes: Record<string, string>;
  /** Counter: the value. Histogram: the observation count. */
  count: number;
  /** Histogram: the sum of the observations (seconds). */
  sum: number;
  bounds: number[];
  unit: string;
  temporality: number | undefined;
}

/** Every data point of metric `name` in one /otel/v1/metrics request, counters and histograms alike. */
export function metricPoints(r: CollectedRequest, name: string): MetricPoint[] {
  const body = r.json as OtlpAnyMetrics | undefined;
  return (body?.resourceMetrics ?? [])
    .flatMap((rm) => rm.scopeMetrics ?? [])
    .flatMap((sm) => sm.metrics ?? [])
    .filter((m) => m.name === name)
    .flatMap((m) => {
      const kind = m.histogram ? 'histogram' : 'counter';
      const group = m.histogram ?? m.sum;
      return (group?.dataPoints ?? []).map((p) => ({
        kind: kind as MetricPoint['kind'],
        attributes: Object.fromEntries((p.attributes ?? []).map((a) => [a.key, String(a.value.stringValue ?? a.value.intValue ?? '')])),
        count: Number(kind === 'histogram' ? p.count : (p.asInt ?? p.asDouble)),
        sum: p.sum ?? 0,
        bounds: p.explicitBounds ?? [],
        unit: m.unit ?? '',
        temporality: group?.aggregationTemporality,
      }));
    });
}
