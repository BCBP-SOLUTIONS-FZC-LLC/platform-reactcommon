// Judges the SDK's Tier 1 platform_web_* metrics with platform-gincommon's own metricslint, against the
// registry at the pinned commit (the entries are approved there since v2.12.0):
//
//   pnpm metrics:tier1
//
// 1. The pinned registry.json is a valid registry document (`metricslint registry`).
// 2. A sample scrape of every platform_web_* metric (every allowed label value, the injected domain,
//    service and environment) passes `metricslint check -strict`, with no proposed-owner allowance: an
//    entry that is not approved fails here.
// 3. Every metric the dashboards and rules under monitoring/ reference is registered (`metricslint refs`).
// Needs `go` and the gincommon checkout under PLATFORM_ROOT (as metrics:parity does).
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { REPO_ROOT, SDK_DIR } from './lib/subpaths.ts';

(globalThis as { __SDK_VERSION__?: string }).__SDK_VERSION__ = (
  JSON.parse(readFileSync(join(SDK_DIR, 'package.json'), 'utf8')) as { version: string }
).version;
const { renderFamily } = await import('../packages/frontend-sdk/src/metrics/inventory.ts');

const MONITORING = join(REPO_ROOT, 'monitoring');
const IDENTITY = { domain: 'portal', service: 'web-app', environment: 'prod' };

interface Registry {
  bucket_presets: Record<string, number[]>;
  labels: Record<string, { values?: string[] }>;
  metrics: { name: string; type: string; buckets?: string; status: string; owner?: string; labels: string[]; label_values?: Record<string, string[]> }[];
}

/** Sample values for labels that are patterns, not enums. */
const SAMPLE_VALUES: Record<string, string[]> = {
  page_route: ['/t/:slug/tenders/:id/edit', 'unknown'],
  mfe: ['shell', 'tenders'],
  route: ['/tenders/:id', 'unknown'],
};

function sampleValues(reg: Registry, metric: Registry['metrics'][number], label: string): string[] {
  const values = metric.label_values?.[label] ?? reg.labels[label]?.values ?? SAMPLE_VALUES[label];
  if (!values) throw new Error(`no sample values for label ${label}: add it to SAMPLE_VALUES`);
  return values;
}

/** One series per value of each label, the others at their first value: every value is checked once. */
function sampleLabelSets(reg: Registry, metric: Registry['metrics'][number]): Record<string, string>[] {
  const first = Object.fromEntries(metric.labels.map((l) => [l, sampleValues(reg, metric, l)[0]!]));
  const sets = [first];
  for (const l of metric.labels) for (const v of sampleValues(reg, metric, l).slice(1)) sets.push({ ...first, [l]: v });
  return sets;
}

function gincommon(): { dir: string; sha: string } {
  const sources = JSON.parse(readFileSync(join(SDK_DIR, 'contracts/sources.json'), 'utf8')) as { platform: Record<string, { path: string; sha: string }> };
  const pin = sources.platform['platform-gincommon']!;
  return { dir: join(resolve(process.env.PLATFORM_ROOT ?? join(REPO_ROOT, '../..')), pin.path), sha: pin.sha };
}

function run(bin: string, args: string[], input?: string): { code: number; output: string } {
  const r = spawnSync(bin, args, { input, encoding: 'utf8' });
  if (r.status === null || r.status > 1) throw new Error(`metricslint ${args[0]} failed (${r.status}): ${r.stderr}`);
  return { code: r.status, output: `${r.stdout}${r.stderr}`.trim() };
}

const indent = (s: string) => s.replace(/\n/g, '\n    ');

function main(): void {
  const g = gincommon();
  const registryJson = execFileSync('git', ['-C', g.dir, 'show', `${g.sha}:internal/obsregistry/registry.json`], { encoding: 'utf8' });
  const registry = JSON.parse(registryJson) as Registry;
  const web = registry.metrics.filter((m) => m.name.startsWith('platform_web_'));
  const failures: string[] = [];
  if (web.length === 0) failures.push('the pinned registry has no platform_web_* entries');
  for (const m of web) if (m.status !== 'approved' || m.owner !== 'platform-reactcommon') failures.push(`${m.name} is ${m.status}, owner ${m.owner}: expected approved, platform-reactcommon`);

  const dir = mkdtempSync(join(tmpdir(), 'sdk-tier1-'));
  try {
    const bin = join(dir, 'metricslint');
    execFileSync('go', ['build', '-o', bin, './cmd/metricslint'], { cwd: g.dir, env: { ...process.env, GOTOOLCHAIN: 'local' }, stdio: ['ignore', 'ignore', 'inherit'] });
    const registryPath = join(dir, 'registry.json');
    writeFileSync(registryPath, registryJson);

    const doc = run(bin, ['registry', '-registry', registryPath]);
    if (doc.code !== 0) failures.push(`the pinned registry is invalid:\n    ${indent(doc.output)}`);
    else console.log(`metrics tier1: pinned registry valid (${doc.output.replace(/^registry OK: /, '')})`);

    const families = web.flatMap((m) =>
      renderFamily({
        name: m.name,
        type: m.type as 'counter' | 'histogram',
        help: 'Tier 1 sample.',
        buckets: m.buckets ? registry.bucket_presets[m.buckets] : undefined,
        labelSets: sampleLabelSets(registry, m).map((l) => ({ ...l, ...IDENTITY })),
      }),
    );
    const checked = run(bin, ['check', '-registry', registryPath, '-strict'], `${families.join('\n')}\n`);
    if (checked.code !== 0) failures.push(`the sample scrape fails metricslint check -strict:\n    ${indent(checked.output)}`);
    else console.log(`metrics tier1: sample scrape of ${web.length} metrics passes metricslint check -strict`);

    const refs = run(bin, ['refs', '-registry', registryPath, MONITORING]);
    if (refs.code !== 0) failures.push(`monitoring/ references metrics outside the registry:\n    ${indent(refs.output)}`);
    else console.log('metrics tier1: monitoring/ references only registered metrics (metricslint refs)');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
  if (failures.length > 0) {
    console.error(`metrics tier1 failed:\n  ${failures.join('\n  ')}`);
    process.exit(1);
  }
}

main();
