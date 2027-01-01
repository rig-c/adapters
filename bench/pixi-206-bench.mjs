// bun bench/pixi-206-bench.mjs --baseline DIR --revision SHA --rigs public/bench
// DIR is the extracted repository. Each arm gets a fresh page and the same installed dependencies.
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, readdirSync, realpathSync } from 'node:fs';
import { resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { chromium } from '@playwright/test';
import { root } from '../scripts/workspaces.mjs';
import { BENCH_CHROMIUM_ARGS } from '../scripts/bench/session.mjs';
import { summarize } from '../scripts/submit-components.mjs';

const revision = '6488a489864bfe2412975dba0c6aeda0838e3e66';
const pinned = '9974464085e58c5dd5d66e963c8e6904ed11a7ca0e41e0617a39552e0e131f6f';
const protocol = { instances: 100, warmup: 60, frames: 181, animation: 'walk', dt: 1 / 60 };
const { values } = parseArgs({ options: {
  baseline: { type: 'string' }, revision: { type: 'string' }, rigs: { type: 'string', default: 'public/bench' },
} });
const sha = bytes => createHash('sha256').update(bytes).digest('hex');
const report = data => console.log(JSON.stringify(data));
function skip(reason, name = 'all') {
  report({ status: 'SKIP', reason, name });
  process.exitCode = 2;
}

// Hash the sorted shasum -a 256 listing, with repository-relative paths and LF.
function sources(dir) {
  const path = 'packages/pixi/src';
  const files = readdirSync(resolve(dir, path), { recursive: true }).filter(file => file.endsWith('.ts'))
    .map(file => path + '/' + file.replaceAll('\\', '/')).sort();
  return sha(files.map(file => sha(readFileSync(resolve(dir, file))) + '  ' + file + '\n').join(''));
}

async function bundle(dir) {
  const entries = {
    'pixi-206-adapter': resolve(dir, 'packages/pixi/src/index.ts'),
    '@rig-c/adapters-shared': resolve(root, 'packages/shared/src/index.ts'),
    '@rig-c/play': resolve(root, 'node_modules/@rig-c/play/dist/index.js'),
    // Resolve Pixi's imports beside its isolated dependencies in both arms.
    'pixi.js': realpathSync(resolve(root, 'node_modules/pixi.js/lib/index.mjs')),
  };
  const result = await Bun.build({
    entrypoints: [resolve(root, 'bench/pixi-206-bench-browser.mjs')], target: 'browser', format: 'esm', minify: true,
    plugins: [{ name: 'one-dependency-tree', setup(build) {
      build.onResolve({ filter: /^(pixi-206-adapter|pixi\.js|@rig-c\/(play|adapters-shared))$/ },
        ({ path }) => ({ path: entries[path] }));
    } }],
  });
  if (!result.success || result.outputs.length !== 1) throw Error('BUNDLE: ' + result.logs.join('\n'));
  return Buffer.from(await result.outputs[0].arrayBuffer());
}

async function sample(browser, name, script, assets) {
  const page = await browser.newPage();
  try {
    const origin = 'https://bench.invalid';
    await page.route('**/*', route => {
      const url = route.request().url();
      if (url === origin + '/') return route.fulfill({ contentType: 'text/html', body: '<!doctype html>', headers: {
        'Cross-Origin-Opener-Policy': 'same-origin', 'Cross-Origin-Embedder-Policy': 'require-corp',
      } });
      if (url === origin + '/arm.js') return route.fulfill({ contentType: 'text/javascript', body: script });
      const body = assets.get(url.slice(origin.length + 1));
      if (!url.startsWith(origin + '/') || !body) return route.abort();
      return route.fulfill({ body, contentType: url.endsWith('.png') ? 'image/png' : 'application/json' });
    });
    await page.goto(origin + '/');
    const result = await page.evaluate(async ({ url, options }) => (await import(url)).measure(options),
      { url: origin + '/arm.js', options: { name, ...protocol } });
    if (result.rows.length !== protocol.frames) throw Error('FRAME_COUNT: ' + result.rows.length);
    for (const [i, row] of result.rows.entries()) {
      if (row.frame !== i || ['render', 'read', 'release', 'capture'].some(k => row.counts[k] !== protocol.instances)) {
        throw Error('LIVE_PATH: expected 100 calls per method at frame ' + i + ', got ' + JSON.stringify(row.counts));
      }
    }
    const metrics = {};
    for (const key of ['rendererOwnMs', 'metadataMs', 'captureMs', 'batchMs', 'hostMs']) {
      const data = result.rows.map(row => row[key]);
      if (data.some(v => v < 0)) throw Error('NEGATIVE_TIME: ' + key);
      metrics[key] = summarize(data);
    }
    const samples = result.rows.map(row => row.rendererOwnMs);
    if (!metrics.rendererOwnMs.p50Ms) throw Error('CLOCK: zero rendererOwnMs median');
    return { gpu: result.gpu, staleGenerationControl: result.staleGenerationControl, metrics, samples };
  } finally {
    await page.close();
  }
}

function compare(name, arms) {
  const [A1, A2, B] = arms.map(arm => arm.metrics.rendererOwnMs.p50Ms);
  const aaSpreadMs = Math.abs(A1 - A2);
  const deltaMs = B - (A1 + A2) / 2;
  // One triplet is descriptive only. Require movement beyond both controls by more than their gap.
  const verdict = B < Math.min(A1, A2) - aaSpreadMs ? 'lower outside A/A spread'
    : B > Math.max(A1, A2) + aaSpreadMs ? 'higher outside A/A spread' : 'unresolved';
  report({ name, metric: 'rendererOwnMs', medians: { A1, A2, B }, aaSpreadMs, deltaMs, verdict });
}

async function main() {
  if (!values.baseline || !existsSync(resolve(values.baseline, 'packages/pixi/src/index.ts'))) {
    return skip('BASELINE_MISSING: --baseline needs an extracted repository');
  }
  const marker = resolve(values.baseline, 'REVISION');
  const revisions = [values.revision, existsSync(marker) ? readFileSync(marker, 'utf8').trim() : undefined]
    .filter(v => v !== undefined);
  if (!revisions.length) return skip('REVISION_MISSING: provide --revision or DIR/REVISION');
  if (revisions.some(v => v !== revision)) throw Error('REVISION: got ' + revisions.join(',') + ', needed ' + revision);
  const baseline = sources(values.baseline);
  if (baseline !== pinned) throw Error('BASELINE_SOURCE: got ' + baseline + ', needed ' + pinned);
  const workloads = new Map();
  const manifest = resolve(values.rigs, 'manifest.json');
  const fixtures = existsSync(manifest) ? JSON.parse(readFileSync(manifest, 'utf8')) : null;
  for (const name of ['raptor', 'spineboy']) {
    const files = [name + '/skeleton.model.json', name + '/' + name + '.png'];
    const missing = files.filter(file => !existsSync(resolve(values.rigs, file)));
    if (missing.length) { skip('FIXTURE_MISSING: ' + missing.join(', '), name); continue; }
    const assets = new Map(files.map(file => [file, readFileSync(resolve(values.rigs, file))]));
    if (fixtures) {
      for (const [index, role] of ['builtModel', 'atlasPng'].entries()) {
        const expected = fixtures.skeletons?.[name]?.files?.[role]?.sha256;
        const actual = sha(assets.get(files[index]));
        if (actual !== expected) throw Error('FIXTURE_HASH: ' + files[index] + ' got ' + actual + ', expected ' + expected);
      }
    }
    workloads.set(name, assets);
  }
  if (!workloads.size) return;
  const A = await bundle(values.baseline), B = await bundle(root);
  let browser;
  try {
    browser = await chromium.launch({ headless: true, args: [...BENCH_CHROMIUM_ARGS] });
  } catch (error) {
    if (String(error).includes("Executable doesn't exist")) return skip('CHROMIUM_MISSING: install Playwright Chromium');
    throw error;
  }
  try {
    report({ protocol, revision, sources: { baseline, candidate: sources(root) }, bundles: { A: sha(A), B: sha(B) },
      chromium: browser.version(), bun: Bun.version, dependencies: Object.fromEntries(['pixi.js', '@rig-c/play'].map(
        pkg => [pkg, JSON.parse(readFileSync(resolve(root, 'node_modules', pkg, 'package.json'), 'utf8')).version])) });
    for (const [name, assets] of workloads) {
      report({ name, fixtures: Object.fromEntries([...assets].map(([file, bytes]) => [file, sha(bytes)])) });
      const arms = [];
      for (const [arm, script] of Object.entries({ A1: A, A2: A, B })) {
        const row = await sample(browser, name, script, assets);
        report({ name, arm, ...row });
        for (const key of ['gpu', 'staleGenerationControl']) {
          if (arms.length && JSON.stringify(row[key]) !== JSON.stringify(arms[0][key])) {
            throw Error(name + ' ' + arm + ': ' + key + ' differs from A1');
          }
        }
        arms.push(row);
      }
      compare(name, arms);
    }
  } finally {
    await browser.close();
  }
}

await main();
