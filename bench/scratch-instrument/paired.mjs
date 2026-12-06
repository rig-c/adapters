// Driver for a page exposing setup, run, fingerprint and counters benchmark methods.
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdir, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { loadavg } from 'node:os';
import { dirname, resolve } from 'node:path';

const modes = ['legacy', 'gc', 'reverse-setup', 'reverse-run', 'fresh', 'repeat', 'rebuild'];
const [mode, entry, output, root = '.', api = '__bench'] = process.argv.slice(2);
if (!modes.includes(mode) || !entry?.startsWith('/') || !output) {
  throw new Error('Usage: paired.mjs <mode> <page path> <output file> [vite root] [page API key]');
}
const staged = ['off', 'ours', 'off-staged', 'ours-staged'];
const duplicates = ['ours#1', 'ours#2', 'off#1', 'off#2'];
const port = Number(process.env.TEST_PORT ?? 44713);
const url = 'http://127.0.0.1:' + port + entry;
const cwd = resolve(root);
const { chromium } = createRequire(resolve(cwd, 'package.json'))('@playwright/test');
const server = spawn('bunx', ['--no-install', 'vite', '--host', '127.0.0.1', '--port', String(port), '--strictPort'], {
  cwd, stdio: ['ignore', 'pipe', 'inherit'], env: { ...process.env, RIG_BENCH: '1' },
});

async function readyServer() {
  const deadline = Date.now() + 30000;
  let ready = false;
  server.stdout.on('data', data => { ready ||= String(data).includes(':' + port + '/'); });
  while (!ready && Date.now() < deadline && server.exitCode === null) {
    await new Promise(resolve => setTimeout(resolve, 100));
  }
  if (!ready) throw new Error('Vite did not report a listener on port ' + port);
}

async function openPage(browser) {
  const page = await browser.newPage({ viewport: { width: 1000, height: 760 } });
  page.on('pageerror', error => console.error(error));
  await page.goto(url);
  await page.waitForFunction(key => window[key]?.ready === true, api, { timeout: 30000 });
  await page.waitForTimeout(1500); // Allow Vite dependency re-optimization to settle.
  await page.waitForFunction(key => window[key]?.ready === true, api, { timeout: 30000 });
  return page;
}

function call(page, method, ...args) {
  return page.evaluate(([key, fn, values]) => window[key][fn](...values), [api, method, args]);
}

// Time a fixed serial integer workload. Its return value keeps the work observable.
function probe(page) {
  return page.evaluate(() => {
    function work(seed) {
      let state = seed;
      for (let i = 0; i < 1200000; i++) state = (Math.imul(state, 1664525) + 1013904223) | 0;
      return state;
    }
    let state = 451;
    for (let i = 0; i < 12; i++) state = work(state);
    const samples = [];
    for (let i = 0; i < 9; i++) {
      const start = performance.now();
      state = work(state);
      samples.push(performance.now() - start);
    }
    return { samples, checksum: state, heap: performance.memory?.usedJSHeapSize ?? null };
  });
}

async function section(page, names, warmup, finish = true) {
  const before = await probe(page);
  const loadBefore = loadavg();
  const frames = await call(page, 'run', names, 240, warmup, finish);
  return { ...frames, before, after: await probe(page), loadBefore, loadAfter: loadavg() };
}

let browser;
try {
  await readyServer();
  browser = await chromium.launch({
    headless: true,
    args: ['--enable-gpu', '--ignore-gpu-blocklist', '--js-flags=--expose-gc --allow-natives-syntax',
      '--enable-precise-memory-info', '--disable-renderer-backgrounding',
      '--disable-background-timer-throttling', '--disable-backgrounding-occluded-windows'],
  });
  let page = await openPage(browser);
  const machine = await page.evaluate(() => {
    const gl = document.createElement('canvas').getContext('webgl2');
    if (!gl || !crossOriginIsolated) throw new Error('Hardware and clock probe require WebGL2 and cross-origin isolation');
    const ext = gl.getExtension('WEBGL_debug_renderer_info');
    const renderer = ext ? gl.getParameter(ext.UNMASKED_RENDERER_WEBGL) : null;
    gl.getExtension('WEBGL_lose_context')?.loseContext();
    return { renderer, ua: navigator.userAgent, isolated: crossOriginIsolated };
  });
  const result = { mode, machine, started: new Date().toISOString(), loadBefore: loadavg(), skeletons: {} };
  const sameComposition = mode === 'repeat' || mode === 'rebuild';
  for (const rig of ['spineboy', 'raptor']) {
    if (sameComposition && rig === 'raptor') {
      await page.close();
      page = await openPage(browser);
    }
    const record = {};
    if (sameComposition) {
      await call(page, 'setup', rig, 100, duplicates);
      record.pair = await section(page, duplicates, 90);
      if (mode === 'rebuild') await call(page, 'setup', rig, 100, duplicates);
      record.aa = await section(page, [...duplicates].reverse(), 90);
    } else {
      await call(page, 'setup', rig, 100, staged);
      record.pair = await section(page, staged, 90);
      for (const arm of staged) await call(page, 'fingerprint', arm);
      record.pairNoFinish = await section(page, ['off', 'ours'], 30, false);
      for (const arm of ['off', 'ours']) await call(page, 'counters', arm);
      if (mode === 'fresh') {
        await page.close();
        page = await openPage(browser);
      }
      const buildOrder = mode === 'reverse-setup' ? [...duplicates].reverse() : duplicates;
      const runOrder = mode === 'reverse-run' ? [...duplicates].reverse() : duplicates;
      await call(page, 'setup', rig, 100, buildOrder);
      if (mode === 'gc') {
        record.gcBefore = await probe(page);
        await page.evaluate(() => {
          if (typeof window.gc !== 'function') throw new Error('GC control requires exposed gc');
          window.gc();
          window.gc();
        });
        record.gcAfter = await probe(page);
      }
      record.aa = await section(page, runOrder, 90);
    }
    result.skeletons[rig] = record;
  }
  result.loadAfter = loadavg();
  result.finished = new Date().toISOString();
  await mkdir(dirname(resolve(output)), { recursive: true });
  await writeFile(output, JSON.stringify(result), { flag: 'wx' });
  console.log(mode, 'wrote', output);
} finally {
  await browser?.close();
  if (server.exitCode === null && server.signalCode === null) {
    const closed = once(server, 'exit');
    server.kill('SIGTERM');
    await closed;
  }
}
