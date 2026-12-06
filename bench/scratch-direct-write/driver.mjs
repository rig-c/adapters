// Run from the instrument root. PA_PLAY is passed through to the Vite alias unchanged.
import { spawn } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { loadavg, uptime } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { chromium } from '@playwright/test';
import {
  BAD_RATIO_LIMIT, CHANNEL_TOLERANCE, CONTENT_MISMATCH_LIMIT, diffBase64InPage,
} from '../../packages/shared/tests/pixelDiff.ts';

const OUT = process.env.PA_OUT;
if (!OUT) throw new Error('PA_OUT_REQUIRED');
const MODE = process.argv[2] ?? 'all';
const N = Number(process.env.PA_N ?? 100);
const FRAMES = Number(process.env.PA_FRAMES ?? 240);
const WARMUP = 90;
const CONTROL = process.env.PA_CONTROL ?? 'none';
const DIRECT_PLAIN = process.env.PA_DIRECT_PLAIN === '1';
const NAMES = ['off', 'off-staged', 'ours', 'ours-plain', 'direct'];
const AA = ['ours#1', 'ours#2', 'off#1', 'off#2', 'off-staged#1', 'off-staged#2'];
const BARS = { spineboy: 3, raptor: 1.25 };
const PIXEL_LIMITS = { channel: CHANNEL_TOLERANCE, badRatio: BAD_RATIO_LIMIT, contentMismatch: CONTENT_MISMATCH_LIMIT };
const require = createRequire(import.meta.url);

if (!['all', 'pair', 'correctness'].includes(MODE)) throw new Error(`PA_UNKNOWN_MODE: ${MODE}`);
if (!['none', 'drop-view', 'shift-views'].includes(CONTROL)) throw new Error(`PA_UNKNOWN_CONTROL: ${CONTROL}`);
if (![N, FRAMES].every(value => Number.isSafeInteger(value) && value > 0)) throw new Error('PA_BAD_SAMPLE_COUNT');
if (DIRECT_PLAIN) NAMES.push('direct-plain');
const timed = MODE !== 'correctness' && CONTROL === 'none';

function manifestFor(entry, name) {
  for (let dir = dirname(entry); ; dir = dirname(dir)) {
    const file = join(dir, 'package.json');
    if (existsSync(file)) {
      const manifest = JSON.parse(readFileSync(file, 'utf8'));
      if (manifest.name === name) return manifest;
    }
    if (dir === dirname(dir)) return null;
  }
}

function playProvenance() {
  const pin = process.env.PA_PLAY;
  const entry = pin ? resolve(pin) : fileURLToPath(import.meta.resolve('@rig-c/play'));
  return {
    source: pin ? 'pinned' : 'published',
    version: manifestFor(entry, '@rig-c/play')?.version ?? null,
    entrySha256: createHash('sha256').update(readFileSync(entry)).digest('hex'),
  };
}

function officialVersion() {
  const entry = require.resolve('@esotericsoftware/spine-pixi-v8', { paths: [resolve('tests/oracle')] });
  return manifestFor(entry, '@esotericsoftware/spine-pixi-v8')?.version ?? null;
}

function median(values) {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const m = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[m] : (sorted[m - 1] + sorted[m]) / 2;
}

function armOf(run, name) {
  const arm = run.per[run.names.indexOf(name)];
  if (!arm) throw new Error(`PA_MISSING_TIMING_ARM: ${name}`);
  return arm;
}

function stageTotals(arm, ...stages) {
  const columns = stages.map(name => arm.stages.indexOf(name));
  if (columns.includes(-1)) throw new Error(`PA_MISSING_TIMING_STAGE: ${stages.join(', ')}`);
  return arm.rows.map(row => columns.reduce((sum, column) => sum + row[column], 0));
}

function pairedRatios(numerator, denominator) {
  if (numerator.length !== denominator.length) throw new Error('PA_UNPAIRED_TIMING_LENGTHS');
  const ratios = numerator.map((n, i) => denominator[i] > 0 ? n / denominator[i] : null);
  const valid = ratios.filter(value => value !== null && Number.isFinite(value));
  return { ratios, median: median(valid), samples: valid.length, invalid: ratios.length - valid.length };
}

function summary(run) {
  const off = armOf(run, 'off');
  const reference = armOf(run, 'off-staged');
  const current = armOf(run, 'ours');
  const denominator = stageTotals(reference, 'pixi.render');
  const arms = {};
  for (const name of run.names) {
    const arm = armOf(run, name);
    const postPose = arm.stages.filter(stage => stage === 'liveFrame' || stage.startsWith('adapter.') || stage === 'pixi.render');
    arms[name] = {
      medianMs: {
        stages: Object.fromEntries(arm.stages.map((stage, i) => [stage, median(arm.rows.map(row => row[i]))])),
        hostWithFinish: median(stageTotals(arm, 'pixi.render', 'gl.finish')),
        frameWithFinish: median(arm.total),
      },
      afterPoseOverStagedOfficialHost: name === 'off' ? null : pairedRatios(stageTotals(arm, ...postPose), denominator),
      frameWithFinishOverFullOfficial: pairedRatios(arm.total, off.total),
      frameWithFinishOverCurrent: pairedRatios(arm.total, current.total),
    };
  }
  return arms;
}

function aaSummary(run) {
  return Object.fromEntries(['ours', 'off', 'off-staged'].map(name => {
    const a = armOf(run, `${name}#1`);
    const b = armOf(run, `${name}#2`);
    return [name, {
      pixiRender: pairedRatios(stageTotals(a, 'pixi.render'), stageTotals(b, 'pixi.render')),
      frameWithFinish: pairedRatios(a.total, b.total),
    }];
  }));
}

async function comparePixels(page, pngs) {
  const results = {};
  for (const name of NAMES.filter(name => name === 'direct' || name === 'direct-plain')) {
    if (!pngs.ours || !pngs[name]) throw new Error(`PA_MISSING_SNAPSHOT: ours / ${name}`);
    const diff = await diffBase64InPage(page, pngs.ours, pngs[name], { tolerance: CHANNEL_TOLERANCE });
    const badRatio = diff.bad / Math.max(1, diff.contentUnion);
    const contentMismatch = Math.abs(diff.contentA - diff.contentB) / Math.max(1, diff.contentA, diff.contentB);
    results[name] = {
      diff, badRatio, contentMismatch, pass: diff.contentA > 0 && diff.contentB > 0 &&
        badRatio <= BAD_RATIO_LIMIT && contentMismatch <= CONTENT_MISMATCH_LIMIT,
    };
  }
  return results;
}

mkdirSync(OUT, { recursive: true });
const output = join(OUT, `${MODE}-${CONTROL}-${Date.now()}-${randomUUID()}.json`);
const result = {
  mode: MODE, control: CONTROL, n: N, frames: FRAMES, warmup: WARMUP, dt: 1 / 60,
  armNames: NAMES, aaNames: AA, killBar: BARS, pixelLimits: PIXEL_LIMITS,
  diagnostic: !timed || DIRECT_PLAIN || N !== 100 || FRAMES !== 240,
  loadBefore: loadavg(), uptimeBeforeSec: uptime(), started: new Date().toISOString(), skeletons: {},
};
const port = 44000 + Math.floor(Math.random() * 900);
const url = `http://127.0.0.1:${port}/bench/scratch-direct-write/index.html`;
let vite;
let browser;
try {
  result.play = playProvenance();
  result.officialVersion = officialVersion();
  let viteError;
  vite = spawn('bunx', ['--no-install', 'vite', '--config', 'bench/scratch-direct-write/vite.config.ts', '--host', '127.0.0.1', '--port', String(port), '--strictPort'], {
    stdio: 'inherit', env: { ...process.env, RIG_BENCH: '1' },
  });
  vite.on('error', error => { viteError = error; });
  const deadline = Date.now() + 30000;
  for (;;) {
    if (viteError || vite.exitCode !== null) throw new Error(`PA_VITE_EXIT: ${viteError ?? vite.exitCode}`);
    let up = false;
    try { up = (await fetch(url)).ok; } catch { /* Vite is starting. */ }
    if (up) break;
    if (Date.now() > deadline) throw new Error('PA_VITE_TIMEOUT');
    await delay(200);
  }
  browser = await chromium.launch({
    headless: true,
    args: ['--enable-gpu', '--ignore-gpu-blocklist', '--js-flags=--expose-gc --allow-natives-syntax',
      '--enable-precise-memory-info', '--disable-renderer-backgrounding', '--disable-background-timer-throttling',
      '--disable-backgrounding-occluded-windows'],
  });
  const page = await browser.newPage({ viewport: { width: 1000, height: 760 } });
  page.on('console', message => { if (message.type() === 'error') console.error('[page]', message.text()); });
  page.on('pageerror', error => console.error('[pageerror]', error.message));
  await page.goto(url);
  const waitReady = () => page.waitForFunction(() => window.__pa?.ready === true, null, { timeout: 60000 });
  await waitReady();
  // First-load dependency optimization can reload the page.
  await delay(1500);
  await waitReady();
  result.gpu = await page.evaluate(() => window.__pa.environment());
  const setup = (skel, names) => page.evaluate(([s, n, arms]) => window.__pa.setup(s, n, arms), [skel, N, names]);
  const run = names => page.evaluate(([arms, frames, warmup]) => window.__pa.run(arms, frames, warmup), [names, FRAMES, WARMUP]);

  if (timed) {
    for (const skel of Object.keys(BARS)) {
      const r = result.skeletons[skel] = { loadBefore: loadavg() };
      r.info = await setup(skel, NAMES);
      r.pair = await run(NAMES);
      await setup(skel, AA);
      r.aa = await run(AA);
      r.loadAfter = loadavg();
      r.pairSummary = summary(r.pair);
      r.aaSummary = aaSummary(r.aa);
      const bar = r.pairSummary.direct.afterPoseOverStagedOfficialHost;
      r.kill = {
        limit: BARS[skel], median: bar.median,
        withinLimit: bar.invalid === 0 && bar.median !== null ? bar.median <= BARS[skel] : null,
      };
    }
  }

  result.loadAfterTiming = timed ? loadavg() : null;
  for (const skel of Object.keys(BARS)) {
    const r = result.skeletons[skel] ??= {};
    try {
      const { pngs, ...positions } = await page.evaluate(
        ([s, n, names, frames, warmup, control]) => window.__pa.correctness(s, n, names, frames, warmup, control),
        [skel, N, NAMES, FRAMES, WARMUP, CONTROL],
      );
      r.positions = positions;
      r.snapshotPngBase64 = pngs;
      r.pixels = await comparePixels(page, pngs);
      const geometryPass = positions.samples.length === FRAMES && positions.samples.every(
        sample => Object.values(sample.comparisons).every(comparison => comparison.pass),
      );
      const pixelPass = Object.values(r.pixels).every(comparison => comparison.pass);
      r.parity = { geometryPass, pixelPass, pass: geometryPass && pixelPass };
      if (timed) {
        await setup(skel, NAMES);
        r.counters = {};
        for (const name of NAMES) {
          r.counters[name] = await page.evaluate(arm => window.__pa.counters(arm), name);
        }
      }
    } catch (error) {
      r.diagnosticError = error.message;
    }
    console.log(skel, JSON.stringify({ kill: r.kill, parity: r.parity, diagnosticError: r.diagnosticError }));
  }

  const rigs = Object.values(result.skeletons);
  result.rejectionReasons = [];
  if (result.diagnostic) result.rejectionReasons.push('PA_DIAGNOSTIC_LAUNCH');
  if (!result.play.version || !result.officialVersion) result.rejectionReasons.push('PA_PACKAGE_VERSION_UNRESOLVED');
  if (rigs.some(r => !r.parity?.pass)) result.rejectionReasons.push('PA_DRAWING_PARITY');
  if (rigs.some(r => r.diagnosticError || (timed && Object.keys(r.counters ?? {}).length !== NAMES.length))) {
    result.rejectionReasons.push('PA_DIAGNOSTIC_INCOMPLETE');
  }
  if (timed && rigs.some(r => r.kill.withinLimit === null)) result.rejectionReasons.push('PA_KILL_RATIO_UNMEASURED');
  result.admitted = result.rejectionReasons.length === 0;
  if (CONTROL !== 'none') {
    result.expectedFailureObserved = rigs.every(r =>
      r.parity?.geometryPass === false && (CONTROL === 'drop-view' || r.parity?.pixelPass === false),
    );
  }
  if (CONTROL !== 'none' || (timed && !result.diagnostic && !result.admitted) ||
      rigs.some(r => !r.parity?.pass || r.diagnosticError)) {
    process.exitCode = 1;
  }
} catch (error) {
  result.admitted = false;
  result.rejectionReasons = ['PA_LAUNCH_ERROR'];
  result.error = error.message;
  console.error(error);
  process.exitCode = 1;
} finally {
  result.loadAfter = loadavg();
  result.uptimeAfterSec = uptime();
  result.finished = new Date().toISOString();
  try {
    writeFileSync(output, JSON.stringify(result), { flag: 'wx' });
    console.log('wrote', output);
  } finally {
    await browser?.close().catch(() => {});
    vite?.kill('SIGTERM');
  }
}
