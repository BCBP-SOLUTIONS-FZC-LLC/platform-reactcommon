// mfe-signup handoff item 3 (LLD §16 #10): `role: 'shell'` with no remotes is the supported setup for a
// standalone page (an anonymous host that is not web-shell). The build emits no federation container
// (no remoteEntry.js, no __platform_mfe_* global) and keeps the preset's protections: hashed assets
// under /assets/, sha384 on every lazy chunk, hidden source maps.
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createRsbuild } from '@rsbuild/core';
import { rspack, type RspackOptions } from '@rspack/core';
import webpack from 'webpack';
import { afterAll, describe, expect, it } from 'vitest';
import { platformWebpackConfig } from '../../../packages/webpack-preset/src/index.ts';
import { pluginPlatform } from '../../../packages/webpack-preset/src/rsbuild.ts';
import { platformRspackConfig } from '../../../packages/webpack-preset/src/rspack.ts';
import { SDK_SUBPATHS, SDK_VERSION } from '../../../packages/webpack-preset/src/generated/sdk.ts';

const dir = mkdtempSync(join(tmpdir(), 'preset-standalone-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

type Done = (err: Error | null, stats?: { hasErrors(): boolean; toString(o: object): string }) => void;
const run = (start: (done: Done) => void): Promise<void> =>
  new Promise((resolve, reject) =>
    start((err, stats) => {
      if (err) return reject(err);
      if (stats?.hasErrors()) return reject(new Error(stats.toString({ all: false, errors: true })));
      resolve();
    }),
  );

/** A page with an entry and one lazy chunk, and the SDK installed where the preset looks for it. */
function page(prefix: string): string {
  const root = mkdtempSync(join(dir, prefix));
  const pkgDir = join(root, 'node_modules', '@bcbp-solutions-fzc-llc', 'frontend-sdk');
  mkdirSync(pkgDir, { recursive: true });
  const subpaths = SDK_SUBPATHS.filter((s) => s !== 'testing');
  writeFileSync(
    join(pkgDir, 'package.json'),
    JSON.stringify({
      name: '@bcbp-solutions-fzc-llc/frontend-sdk',
      version: SDK_VERSION,
      type: 'module',
      sideEffects: true,
      exports: Object.fromEntries(subpaths.map((s) => [`./${s}`, { import: `./${s}.js` }])),
    }),
  );
  for (const s of subpaths) writeFileSync(join(pkgDir, `${s}.js`), `export const subpath = '${s}';\n`);
  writeFileSync(join(root, 'index.js'), "import('./lazy.js').then((m) => console.log(m.ready));\n");
  writeFileSync(join(root, 'lazy.js'), 'export const ready = 1;\n');
  return root;
}

const all = (out: string) => readdirSync(out, { recursive: true }).map(String);

function expectStandalone(out: string): void {
  const names = all(out);
  expect(names.filter((f) => f.includes('remoteEntry')), names.join()).toEqual([]);
  const js = names.filter((f) => f.endsWith('.js'));
  expect(js.length).toBeGreaterThanOrEqual(2); // the entry and the lazy chunk
  for (const f of js) {
    expect(f.startsWith('assets/'), f).toBe(true);
    expect(readFileSync(join(out, f), 'utf8'), f).not.toContain('__platform_mfe_');
  }
  // Every lazy chunk is pinned: the entry's runtime carries the sha384 map.
  const entryJs = js.map((f) => readFileSync(join(out, f), 'utf8')).join('\n');
  expect(entryJs).toMatch(/sha384-/);
}

describe("role: 'shell' without remotes (a standalone page)", () => {
  it('webpack: no federation container, assets under /assets/, lazy chunks pinned', async () => {
    const root = page('webpack-');
    const preset = platformWebpackConfig({ role: 'shell', mode: 'production' });
    await run((done) =>
      webpack({ ...preset, context: root, entry: { main: './index.js' }, output: { ...preset.output, path: join(root, 'dist') } }, done as never),
    );
    expectStandalone(join(root, 'dist'));
    expect(all(join(root, 'dist')).some((f) => f.endsWith('.map'))).toBe(true); // hidden source maps are emitted
  });

  it('Rspack: the same', async () => {
    const root = page('rspack-');
    const preset = platformRspackConfig({ role: 'shell', mode: 'production' });
    await run((done) =>
      rspack({ ...preset, context: root, entry: { main: './index.js' }, output: { ...preset.output, path: join(root, 'dist') } } as RspackOptions, done as never),
    );
    expectStandalone(join(root, 'dist'));
  });

  it('Rsbuild (what mfe-signup uses): the same', async () => {
    const root = page('rsbuild-');
    const rsbuild = await createRsbuild({
      cwd: root,
      rsbuildConfig: {
        mode: 'production',
        plugins: [pluginPlatform({ role: 'shell' })],
        source: { entry: { index: './index.js' } },
        output: { distPath: { root: 'dist' }, minify: true },
        logLevel: 'silent',
      },
    });
    await rsbuild.build();
    expectStandalone(join(root, 'dist'));
  });
});
