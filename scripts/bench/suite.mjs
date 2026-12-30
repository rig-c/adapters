import { parseTimingProtocol, assertTimingProtocolRows, timingProtocolDescription } from '../../bench/timing-protocol.ts';
import { spawn, spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { arch, cpus, platform, release, totalmem } from 'node:os';
import { resolve } from 'node:path';
import { chromium } from '@playwright/test';
import { root } from '../workspaces.mjs';
import { measureBundles, prepareCompareBundle } from './bundles.mjs';
import { verifyBenchDiskAssets, verifyRefusalMutantOnDisk } from './disk.mjs';
import { computePairedFrameTable, evaluateBar1DrawCalls, median, quantile } from './statistics.mjs';

export const BENCH_CHROMIUM_ARGS = Object.freeze([
  '--enable-gpu',
  '--ignore-gpu-blocklist',
  '--js-flags=--expose-gc',
  '--enable-precise-memory-info',
  '--disable-renderer-backgrounding',
  '--disable-background-timer-throttling',
  '--disable-backgrounding-occluded-windows',
]);

async function allocatePort() {
  const srv = createServer();
  await new Promise((res) => srv.listen(0, '127.0.0.1', res));
  const addr = srv.address();
  if (!addr || typeof addr === 'string') throw new Error('BENCH_PORT: failed to allocate TCP port');
  const port = addr.port;
  await new Promise((res) => srv.close(() => res()));
  return port;
}

async function startViteServer(port) {
  const child = spawn(
    'bunx',
    ['--no-install', 'vite', '--host', '127.0.0.1', '--port', String(port), '--strictPort'],
    { cwd: root, stdio: 'ignore', env: { ...process.env, RIG_BENCH: '1' } },
  );
  const url = `http://127.0.0.1:${port}/bench/index.html`;
  const deadline = Date.now() + 20_000;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(url);
      if (res.ok) return { child, baseUrl: `http://127.0.0.1:${port}` };
    } catch {
      // wait for server
    }
    await new Promise((r) => setTimeout(r, 150));
  }
  child.kill('SIGTERM');
  throw new Error(`BENCH_SERVER_TIMEOUT: Vite server did not start on port ${port}`);
}

export async function runBenchmarkSuite(options = {}) {
  const timingProtocol = parseTimingProtocol(options.timingProtocol);
  const skeletons = options.skeletons ?? ['spineboy', 'raptor'];
  const instanceCounts = options.instanceCounts ?? [1, 10, 50, 100];
  const runs = options.runs ?? 5;
  const warmupFrames = options.warmupFrames ?? 60;
  const measuredFrames = options.measuredFrames ?? 300;
  const compareBundleInput = options.compareBundle ?? null;
  const compareBundleInfo = compareBundleInput
    ? await prepareCompareBundle(compareBundleInput)
    : null;
  const arms = options.officialControl
    ? ['spine-pixi-v8', 'rig-c-pixi-compare']
    : compareBundleInfo
    ? ['rig-c-pixi', 'rig-c-pixi-compare']
    : ['spine-pixi-v8', 'rig-c-pixi'];

  const benchDir = resolve(root, 'public/bench');
  const manifest = verifyBenchDiskAssets(benchDir, skeletons);
  const diskRefusalMutant = verifyRefusalMutantOnDisk();

  const buildLib = spawnSync('bun', [resolve(root, 'scripts/build-packages.mjs')], {
    cwd: root,
    stdio: 'pipe',
  });
  if (buildLib.status !== 0) {
    throw new Error(`BENCH_BUILD_FAILED: ${buildLib.stderr.toString('utf8')}`);
  }

  const gitCheck = spawn('git', ['ls-files', 'public/bench'], { cwd: root });
  const trackedBenchFiles = await new Promise((res) => {
    let out = '';
    gitCheck.stdout.on('data', (d) => { out += String(d); });
    gitCheck.on('close', () => res(out.trim()));
  });
  if (trackedBenchFiles.length > 0) {
    throw new Error(`BENCH_HYGIENE_VIOLATION: public/bench files are tracked in git:\n${trackedBenchFiles}`);
  }

  const bundles = options.poseSplit ? null : await measureBundles();
  if (compareBundleInfo) {
    bundles['rig-c-pixi-compare'] = {
      adapterAndRuntime: compareBundleInfo.adapterAndRuntime,
      includingPixiHost: compareBundleInfo.includingPixiHost,
    };
  }
  const port = await allocatePort();
  const { child: server, baseUrl } = await startViteServer(port);

  const browser = await chromium.launch({
    headless: true,
    args: [...BENCH_CHROMIUM_ARGS],
  });

  try {
    const context = await browser.newContext({
      viewport: { width: 900, height: 640 },
      deviceScaleFactor: 1,
    });
    const page = await context.newPage();
    const cdp = await context.newCDPSession(page);
    await cdp.send('Performance.enable');

    const readJsHeapBytes = async () => {
      await cdp.send('HeapProfiler.collectGarbage');
      await page.evaluate(() => new Promise((r) => setTimeout(r, 20)));
      await cdp.send('HeapProfiler.collectGarbage');
      const { metrics } = await cdp.send('Performance.getMetrics');
      const entry = metrics.find((m) => m.name === 'JSHeapUsedSize');
      return entry ? Math.round(entry.value) : 0;
    };

    await page.goto(`${baseUrl}/bench/index.html`);
    await page.waitForFunction(() => Boolean(window.__rigBench));

    if (compareBundleInfo) {
      await page.evaluate(
        ({ code, label }) =>
          window.__rigBench.registerCompareBundle({ moduleCode: code, label }),
        { code: compareBundleInfo.browserCode, label: compareBundleInfo.sourcePath },
      );
    }
    if (options.compareControl) await page.evaluate(() => window.__rigBench.useCompareAsPrimary(true));

    const gpu = await page.evaluate(() => window.__rigBench.getGpuInfo());

    // Bar 3 browser-level missing asset mutant
    const browserRefusalMutant = await page.evaluate(async () => {
      try {
        await window.__rigBench.verifyAssets('spineboy', '/bench-missing-dir');
        return { pass: false, message: 'did not throw' };
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        return {
          pass: message.includes('BENCH_ASSET_MISSING: spineboy'),
          message,
        };
      }
    });
    if (!browserRefusalMutant.pass) {
      throw new Error(
        `BENCH_MUTANT_SURVIVED: browser verifyAssets mutant did not refuse by name (${browserRefusalMutant.message})`,
      );
    }

    // Bar 1: Correctness check first + negative control mutant
    const correctness = {};
    for (const skeleton of skeletons) {
      const positive = await page.evaluate(
        (s) => window.__rigBench.checkCorrectness(s, { times: [0, 0.35, 0.7], mutant: 'none', arm: 'rig-c-pixi' }),
        skeleton,
      );
      if (!positive.pass) {
        throw new Error(
          `BENCH_CORRECTNESS_FAILED: ${skeleton} failed Bar 1 correctness check before benchmark: ${JSON.stringify(positive)}`,
        );
      }
      const mutant = await page.evaluate(
        (s) => window.__rigBench.checkCorrectness(s, { times: [0, 0.35, 0.7], mutant: 'time-offset', arm: 'rig-c-pixi' }),
        skeleton,
      );
      if (mutant.pass) {
        throw new Error(
          `BENCH_MUTANT_SURVIVED: ${skeleton} time-offset mutant passed Bar 1 correctness check: ${JSON.stringify(mutant)}`,
        );
      }
      let comparePositive = null;
      if (compareBundleInfo) {
        comparePositive = await page.evaluate(
          (s) =>
            window.__rigBench.checkCorrectness(s, {
              times: [0, 0.35, 0.7],
              mutant: 'none',
              arm: 'rig-c-pixi-compare',
            }),
          skeleton,
        );
        if (!comparePositive.pass) {
          throw new Error(
            `BENCH_CORRECTNESS_FAILED: ${skeleton} (rig-c-pixi-compare) failed Bar 1 correctness check before benchmark: ${JSON.stringify(comparePositive)}`,
          );
        }
      }
      correctness[skeleton] = comparePositive
        ? { positive, mutant, comparePositive }
        : { positive, mutant };
    }

    if (options.poseSplit) {
      const drawCallMutants = await page.evaluate(() => window.__rigBench.checkDrawCallMutants());
      if (!drawCallMutants.pass) throw new Error('BENCH_MUTANT_SURVIVED: draw-call controls');
      const rows = [];
      for (const skeleton of skeletons) for (const instances of instanceCounts) {
        for (let run = 0; run < runs; run++) {
          await page.evaluate(
            ({ skeleton, instances, warmupFrames }) => window.__rigBench.prepareBenchmarkStage(skeleton, 'rig-c-pixi', instances, warmupFrames, '/bench', { snapshotOnly: true }),
            { skeleton, instances, warmupFrames },
          );
          const row = await page.evaluate(
            ({ measuredFrames, run }) => window.__rigBench.runPreparedPoseSplit(measuredFrames, run % 2 === 1),
            { measuredFrames, run },
          );
          rows.push({ run, ...row });
          await page.evaluate(() => window.__rigBench.disposePreparedStage());
        }
      }
      return {
        mode: 'pose-split-v1', rows, correctness, drawCallMutants,
        machine: { platform: platform(), release: release(), arch: arch(), browser: browser.version(), ...gpu, chromiumArgs: [...BENCH_CHROMIUM_ARGS] },
        assets: manifest.skeletons, rigcVersion: manifest.rigcTag, spineRuntimesRef: manifest.spineRuntimesRef,
        playVersion: JSON.parse(readFileSync(resolve(root, 'node_modules/@rig-c/play/package.json'), 'utf8')).version,
        hygiene: { diskRefusalMutant, browserRefusalMutant },
        threshold: 0.1,
      };
    }

    if (options.sameFrame) {
      const drawCallMutants = await page.evaluate(() => window.__rigBench.checkDrawCallMutants());
      if (!drawCallMutants.pass) throw new Error('BENCH_MUTANT_SURVIVED: draw-call controls');
      const rows = [];
      for (const skeleton of skeletons) for (const instances of instanceCounts) {
        for (let run = 0; run < runs; run++) {
          const row = await page.evaluate(
            ({ skeleton, arms, instances, warmupFrames, measuredFrames }) =>
              window.__rigBench.runSameFramePair(skeleton, arms, instances, { warmupFrames, measuredFrames }),
            { skeleton, arms, instances, warmupFrames, measuredFrames },
          );
          if (!row.drawCallsPass) throw new Error(`BENCH_SAME_FRAME_DRAW_CALLS: ${skeleton} ${instances}x`);
          rows.push({ run, ...row });
        }
      }
      return {
        mode: 'same-frame-ab-v1', arms, rows, correctness, drawCallMutants,
        liveFrameChecks: arms.includes('rig-c-pixi') && !options.compareControl ? false : null,
        framePaths: Object.fromEntries(arms.map(arm => [arm, arm === 'spine-pixi-v8' ? 'official'
          : arm === 'rig-c-pixi-compare' || options.compareControl ? 'snapshot' : 'live'])),
        compareAsPrimary: Boolean(options.compareControl),
        officialControl: Boolean(options.officialControl),
        machine: { platform: platform(), release: release(), arch: arch(), browser: browser.version(), ...gpu, chromiumArgs: [...BENCH_CHROMIUM_ARGS] },
        assets: manifest.skeletons, rigcVersion: manifest.rigcTag, spineRuntimesRef: manifest.spineRuntimesRef,
        pixiVersion: JSON.parse(readFileSync(resolve(root, 'node_modules/pixi.js/package.json'), 'utf8')).version,
        playVersion: JSON.parse(readFileSync(resolve(root, 'node_modules/@rig-c/play/package.json'), 'utf8')).version,
        compareBundle: compareBundleInfo ? { sourcePath: compareBundleInfo.sourcePath, sha256: compareBundleInfo.sha256, mode: compareBundleInfo.mode } : null,
        hygiene: { diskRefusalMutant, browserRefusalMutant },
        repeatability: 'not measured: compare two independent invocations; no within-command substitute',
      };
    }

    // Pre-warm V8 TurboFan JIT and WebGL batcher buffer pools up to max instance count
    const maxWarmInstances = Math.max(...instanceCounts);
    for (const skeleton of skeletons) {
      for (const arm of arms) {
        await page.evaluate(
          ({ s, a, maxCount }) => window.__rigBench.prepareBenchmarkStage(s, a, maxCount, 90),
          { s: skeleton, a: arm, maxCount: maxWarmInstances },
        );
        await page.evaluate((protocol) => window.__rigBench.runPreparedFrames(90, protocol), timingProtocol);
        await page.evaluate(() => window.__rigBench.disposePreparedStage());
      }
    }

    const toRowSummary = (
      skeleton,
      arm,
      instances,
      runP50s,
      runP95s,
      runMeans,
      runPoseP50s,
      runDrawP50s,
      drawCallsPerFrame,
      trianglesPerFrame,
    ) => ({
      timingProtocol,
      interleaving: 'ABAB',
      skeleton,
      arm,
      instances,
      runs,
      warmupFrames,
      measuredFrames,
      durationSeconds: Number((measuredFrames / 60).toFixed(2)),
      p50Ms: median(runP50s),
      p95Ms: median(runP95s),
      meanMs: median(runMeans),
      poseP50Ms: median(runPoseP50s),
      drawP50Ms: median(runDrawP50s),
      runP50sMs: runP50s,
      runP95sMs: runP95s,
      drawCallsPerFrame,
      trianglesPerFrame,
      heapUsedBytes: 0,
      heapDeltaBytes: 0,
    });

    // Pass 1: Frame time & draw calls across instance counts (ABAB interleaved per skeleton x instance row)
    const frameRows = [];
    const secondFrameRows = options.checkRepro ? [] : null;
    for (const skeleton of skeletons) {
      for (const instances of instanceCounts) {
        const collectedByArm = new Map(
          arms.map((arm) => [arm, { set1: [], set2: [] }]),
        );
        for (const arm of arms) {
          await page.evaluate(
            ({ s, a, count, warmup }) =>
              window.__rigBench.prepareBenchmarkStage(s, a, count, warmup, '/bench', {
                keepPrepared: true,
              }),
            { s: skeleton, a: arm, count: instances, warmup: warmupFrames },
          );
        }
        for (let r = 0; r < runs; r++) {
          for (const arm of arms) {
            const { set1, set2 } = await page.evaluate(
              ({ a, frames, repro, protocol }) =>
                window.__rigBench.runInterleavedArmBatch(a, frames, repro, protocol),
              {
                a: arm,
                frames: measuredFrames,
                repro: Boolean(secondFrameRows),
                protocol: timingProtocol,
              },
            );
            assertTimingProtocolRows(timingProtocol, set1);
            if (secondFrameRows) assertTimingProtocolRows(timingProtocol, set2);
            const bucket = collectedByArm.get(arm);
            bucket.set1.push(...set1);
            if (secondFrameRows) bucket.set2.push(...set2);
          }
        }
        await page.evaluate(() => window.__rigBench.disposePreparedStage());

        for (const arm of arms) {
          const { set1, set2 } = collectedByArm.get(arm);
          const run1P50s = set1.map((b) => b.p50Ms);
          const run1P95s = set1.map((b) => b.p95Ms);
          const run1Means = set1.map((b) => b.meanMs);
          const run1PoseP50s = set1.map((b) => b.poseP50Ms);
          const run1DrawP50s = set1.map((b) => b.drawP50Ms);
          const drawCallsPerFrame = set1[0]?.drawCallsPerFrame ?? 0;
          const trianglesPerFrame = set1[0]?.trianglesPerFrame ?? 0;

          frameRows.push(
            toRowSummary(
              skeleton,
              arm,
              instances,
              run1P50s,
              run1P95s,
              run1Means,
              run1PoseP50s,
              run1DrawP50s,
              drawCallsPerFrame,
              trianglesPerFrame,
            ),
          );
          if (secondFrameRows) {
            const run2P50s = set2.map((b) => b.p50Ms);
            const run2P95s = set2.map((b) => b.p95Ms);
            const run2Means = set2.map((b) => b.meanMs);
            const run2PoseP50s = set2.map((b) => b.poseP50Ms);
            const run2DrawP50s = set2.map((b) => b.drawP50Ms);
            secondFrameRows.push(
              toRowSummary(
                skeleton,
                arm,
                instances,
                run2P50s,
                run2P95s,
                run2Means,
                run2PoseP50s,
                run2DrawP50s,
                drawCallsPerFrame,
                trianglesPerFrame,
              ),
            );
          }
        }
      }
    }

    const pairedFrameTable = computePairedFrameTable(frameRows, arms);
    const secondPairedFrameTable = secondFrameRows
      ? computePairedFrameTable(secondFrameRows, arms)
      : null;

    // Issue #41 Bar 1: Assert unmutated rig-c-pixi draw calls first (spineboy === 1, raptor <= 3)
    const bar1DrawCalls = evaluateBar1DrawCalls(frameRows, skeletons);
    if (!bar1DrawCalls.pass) {
      throw new Error(
        `BENCH_BAR1_DRAW_CALLS_FAILED: unmutated rig-c-pixi exceeded Bar 1 draw-call limits: ${bar1DrawCalls.violations.join('; ')}`,
      );
    }
    const bar1SyntheticMutant = evaluateBar1DrawCalls(
      frameRows.map((r) =>
        r.arm === 'rig-c-pixi' || r.arm === 'rig-c-pixi-compare'
          ? { ...r, drawCallsPerFrame: r.drawCallsPerFrame + 10 } : r,
      ),
      skeletons,
    );
    if (bar1SyntheticMutant.pass) {
      throw new Error(
        'BENCH_MUTANT_SURVIVED: evaluateBar1DrawCalls passed when +10 draw calls were injected into rig-c-pixi rows',
      );
    }

    // Negative control mutants for Issue #41 Bar 1 (per-instance RenderGroup & MeshGeometry batchMode 'auto')
    const drawCallMutants = await page.evaluate(() => window.__rigBench.checkDrawCallMutants());
    if (!drawCallMutants.pass) {
      throw new Error(
        `BENCH_MUTANT_SURVIVED: draw-call mutants did not break batching as expected: ${JSON.stringify(drawCallMutants)}`,
      );
    }

    // Pass 2: Load time to first frame (cold network + PNG decode + WebGL upload, interleaved ABAB)
    const loadResults = [];
    for (const skeleton of skeletons) {
      const loadByArm = new Map(
        arms.map((arm) => [arm, { samples: [], drawCalls: 0 }]),
      );
      for (let r = 0; r < runs; r++) {
        for (const arm of arms) {
          const res = await page.evaluate(
            ({ s, a, idx }) => window.__rigBench.measureLoadToFirstFrame(s, a, idx),
            { s: skeleton, a: arm, idx: r },
          );
          const entry = loadByArm.get(arm);
          entry.samples.push(res.loadMs);
          entry.drawCalls = res.drawCalls;
        }
      }
      for (const arm of arms) {
        const entry = loadByArm.get(arm);
        loadResults.push({
          skeleton,
          arm,
          runs,
          p50Ms: median(entry.samples),
          p95Ms: quantile(entry.samples, 0.95),
          samplesMs: entry.samples,
          firstFrameDrawCalls: entry.drawCalls,
        });
      }
    }

    // Pass 3: JS heap after warm-up via CDP HeapProfiler.collectGarbage + Performance.getMetrics
    await page.evaluate(() => window.__rigBench.disposePreparedStage());
    const baselineHeapBytes = await readJsHeapBytes();
    for (const row of frameRows) {
      await page.evaluate(
        ({ s, a, count, warmup }) =>
          window.__rigBench.prepareBenchmarkStage(s, a, count, warmup),
        { s: row.skeleton, a: row.arm, count: row.instances, warmup: warmupFrames },
      );
      row.heapUsedBytes = await readJsHeapBytes();
      row.heapDeltaBytes = Math.max(0, row.heapUsedBytes - baselineHeapBytes);
      await page.evaluate(() => window.__rigBench.disposePreparedStage());
    }

    const cpuList = cpus();
    const machine = {
      platform: `${platform()} ${release()} (${arch()})`,
      cpuModel: cpuList[0]?.model ?? 'unknown',
      cpuCores: cpuList.length,
      totalMemoryGiB: Number((totalmem() / (1024 ** 3)).toFixed(1)),
      gpuVendor: gpu.vendor,
      gpuRenderer: gpu.renderer,
      webglVersion: gpu.webglVersion,
      chromiumArgs: [...BENCH_CHROMIUM_ARGS],
    };

    const headSha = spawnSync('git', ['rev-parse', '--short', 'HEAD'], {
      cwd: root,
      stdio: 'pipe',
    })
      .stdout.toString('utf8')
      .trim();

    const report = {
      timingProtocol,
      timingDescription: timingProtocolDescription(timingProtocol),
      interleaving: 'ABAB',
      arms,
      host: 'pixi',
      compareAsPrimary: Boolean(options.compareControl),
      officialControl: Boolean(options.officialControl),
      liveFrameChecks: arms.includes('rig-c-pixi') && !options.compareControl ? false : null,
      framePaths: Object.fromEntries(arms.map(arm => [arm, arm === 'spine-pixi-v8' ? 'official'
        : arm === 'rig-c-pixi-compare' || options.compareControl ? 'snapshot' : 'live'])),
      measuredCommit: headSha || 'unknown',
      pixiVersion: JSON.parse(readFileSync(resolve(root, 'node_modules/pixi.js/package.json'), 'utf8')).version,
      playVersion: JSON.parse(readFileSync(resolve(root, 'node_modules/@rig-c/play/package.json'), 'utf8')).version,
      rigcVersion: manifest.rigcTag,
      spineRuntimesRef: manifest.spineRuntimesRef,
      spinePixiVersion: '4.3.13',
      ...(compareBundleInfo
        ? {
            compareBundle: {
              sourcePath: compareBundleInfo.sourcePath,
              mode: compareBundleInfo.mode,
              sha256: compareBundleInfo.sha256,
              adapterAndRuntime: compareBundleInfo.adapterAndRuntime,
              includingPixiHost: compareBundleInfo.includingPixiHost,
            },
          }
        : {}),
      machine,
      hygiene: {
        trackedBenchFiles: '(empty)',
        diskRefusalMutant,
        browserRefusalMutant,
      },
      drawCallMutants,
      bundles,
      assets: manifest.skeletons,
      correctness,
      loadToFirstFrame: loadResults,
      frameTable: frameRows,
      pairedFrameTable,
      secondFrameTable: secondFrameRows,
      secondPairedFrameTable,
    };
    return report;
  } finally {
    await browser.close();
    server.kill('SIGTERM');
  }
}
