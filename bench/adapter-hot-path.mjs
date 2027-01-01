import { chromium } from '@playwright/test';
import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, posix, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { createServer, normalizePath } from 'vite';

const baselineCommit = '6488a489864bfe2412975dba0c6aeda0838e3e66';
const root = fileURLToPath(new URL('../', import.meta.url));
const harness = resolve(root, 'bench/adapter-hot-path.ts');
const entries = {
  phaser: 'packages/phaser/src/phaser.ts',
  three: 'packages/three/src/renderer.ts',
};
const shared = 'packages/shared/src/index.ts';
const { values } = parseArgs({ options: {
  baseline: { type: 'string' },
  host: { type: 'string', default: 'both' },
  gpu: { type: 'string', default: 'default' },
  control: { type: 'string', default: 'none' },
  help: { type: 'boolean' },
} });
if (values.help) {
  console.log('bun bench/adapter-hot-path.mjs --baseline DIR [--host both|phaser|three] [--gpu default|swiftshader] [--control none|stale-generation]');
  process.exit(0);
}
if (!values.baseline || !['both', 'phaser', 'three'].includes(values.host) ||
    !['default', 'swiftshader'].includes(values.gpu) || !['none', 'stale-generation'].includes(values.control)) {
  throw new Error('ADAPTER_204_ARGS: expected --baseline DIR, --host both|phaser|three, --gpu default|swiftshader and --control none|stale-generation');
}

const baseline = normalizePath(realpathSync(values.baseline));
if (baseline === normalizePath(realpathSync(root))) throw new Error('ADAPTER_204_BASELINE: expected a separate source directory');
const baselineRevision = readFileSync(resolve(baseline, 'REVISION'), 'utf8').trim();
if (baselineRevision !== baselineCommit) {
  throw new Error(`ADAPTER_204_BASELINE: REVISION found ${baselineRevision}; expected ${baselineCommit}`);
}
const sourceHash = (bytes) => createHash('sha256').update(bytes).digest('hex');
function sourceReceipt(dir) {
  const files = {};
  function collect(path) {
    for (const entry of readdirSync(resolve(dir, path), { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
      const file = posix.join(path, entry.name);
      if (entry.isDirectory()) collect(file);
      else if (entry.isFile()) files[file] = sourceHash(readFileSync(resolve(dir, file)));
      else throw new Error(`ADAPTER_204_SOURCE: unexpected entry "${file}" (expected regular file or directory)`);
    }
  }
  for (const name of ['phaser', 'three', 'shared']) collect(`packages/${name}/src`);
  for (const path of [...Object.values(entries), shared]) {
    if (!Object.hasOwn(files, path)) throw new Error(`ADAPTER_204_SOURCE: missing "${path}"`);
  }
  return files;
}
const baselineFiles = sourceReceipt(baseline);
const candidateFiles = sourceReceipt(root);
const manifest = Object.keys(baselineFiles).sort().map((path) => `${baselineFiles[path]}  ${path}\n`).join('');
if (sourceHash(manifest) !== '0db48ab569746cca7523791b291717f0f1a21b61ae98b4c50b7376430759a566') {
  throw new Error('ADAPTER_204_BASELINE: staged sources differ from the pinned revision');
}
// Both arms use one Phaser TextureManager. Two module-local page registries
// would independently assign the same texture keys in that manager.
const registry = 'packages/phaser/src/pages.ts';
if (candidateFiles[registry] !== baselineFiles[registry]) {
  throw new Error('ADAPTER_204_REGISTRY: expected identical Phaser page registration code');
}
const lockfileSha256 = sourceHash(readFileSync(resolve(root, 'bun.lock')));
const dependencyVersions = Object.fromEntries(['@rig-c/play', 'phaser', 'three'].map((name) => [
  name, JSON.parse(readFileSync(resolve(root, 'node_modules', name, 'package.json'), 'utf8')).version,
]));

const cacheDir = mkdtempSync(join(tmpdir(), 'adapters-204-vite-'));
const commonImports = new Set(Object.keys(dependencyVersions));
const chromiumArgs = ['--enable-gpu', '--ignore-gpu-blocklist'];
if (values.gpu === 'swiftshader') chromiumArgs.push('--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader');
let browser, server;
try {
  server = await createServer({
    root, configFile: false, envFile: false, cacheDir, logLevel: 'error',
    optimizeDeps: { noDiscovery: true, include: [...commonImports] },
    server: {
      host: '127.0.0.1', hmr: false, watch: null,
      fs: { allow: [root, baseline, cacheDir] },
      headers: {
        'Cross-Origin-Opener-Policy': 'same-origin',
        'Cross-Origin-Embedder-Policy': 'require-corp',
      },
    },
    plugins: [{
      name: 'adapter-204-frozen-baseline',
      enforce: 'pre',
      resolveId(id, importer) {
        if (!importer?.startsWith(`${baseline}/packages/`)) return;
        if (id === './pages.ts' && importer === `${baseline}/${entries.phaser}`) return normalizePath(resolve(root, registry));
        if (id === '@rig-c/adapters-shared') return normalizePath(resolve(baseline, shared));
        if (commonImports.has(id)) return this.resolve(id, harness, { skipSelf: true });
      },
    }],
  });
  await server.listen();
  const address = server.httpServer?.address();
  if (!address || typeof address === 'string') throw new Error('ADAPTER_204_SERVER: missing loopback HTTP port');
  browser = await chromium.launch({ headless: true, args: chromiumArgs });
  const hosts = values.host === 'both' ? Object.keys(entries) : [values.host];
  const results = [];
  for (const host of hosts) {
    const page = await browser.newPage();
    const errors = [];
    page.on('pageerror', (error) => errors.push(error.message));
    page.on('crash', () => errors.push('browser page crashed'));
    try {
      await page.goto(`http://127.0.0.1:${address.port}/bench/adapter-hot-path.html`);
      await page.waitForFunction(() => typeof window.runAdapterHotPath === 'function', undefined, { timeout: 30_000 });
      const sourceUrl = posix.join('/@fs/', baseline, entries[host]);
      const baselineUrl = encodeURI(sourceUrl).replaceAll('#', '%23').replaceAll('?', '%3F');
      const result = await page.evaluate((options) => window.runAdapterHotPath(options), {
        host, baselineUrl, control: values.control,
      });
      if (errors.length) throw new Error(`ADAPTER_204_PAGE: ${errors.join(' | ')}`);
      results.push(result);
    } finally {
      await page.close();
    }
  }
  if (values.control !== 'none') throw new Error(`ADAPTER_204_CONTROL_SURVIVED: ${values.control}`);
  if (JSON.stringify(sourceReceipt(baseline)) !== JSON.stringify(baselineFiles) ||
      JSON.stringify(sourceReceipt(root)) !== JSON.stringify(candidateFiles) ||
      sourceHash(readFileSync(resolve(root, 'bun.lock'))) !== lockfileSha256) {
    throw new Error('ADAPTER_204_SOURCE_CHANGED: expected frozen baseline, candidate and lockfile');
  }
  console.log(JSON.stringify({
    schema: 'adapter-hot-path/1',
    baselineCommit, baselineFiles, candidateFiles, dependencyVersions, lockfileSha256,
    browserVersion: browser.version(), gpu: values.gpu, chromiumArgs, results,
  }, null, 2));
} finally {
  try {
    await browser?.close();
  } finally {
    try {
      await server?.close();
    } finally {
      rmSync(cacheDir, { recursive: true, force: true });
    }
  }
}
