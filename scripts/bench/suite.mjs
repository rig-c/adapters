import { parseTimingProtocol, timingProtocolDescription } from '../../bench/timing-protocol.ts';
import { spawn, spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { arch, cpus, platform, release, totalmem } from 'node:os';
import { resolve } from 'node:path';
import { root } from '../workspaces.mjs';
import { measureBundles, prepareCompareBundle } from './bundles.mjs';
import { verifyBenchDiskAssets, verifyRefusalMutantOnDisk } from './disk.mjs';
import { BENCH_CHROMIUM_ARGS, withBenchSession } from './session.mjs';
import { checkBrowser, checkDrawCalls } from './suite-checks.mjs';
import { collectFrames, collectLoads } from './sampling.mjs';

export { BENCH_CHROMIUM_ARGS };

function requireCount(name, value, minimum) {
  if (!Number.isSafeInteger(value) || value < minimum) {
    throw new Error(`BENCH_WORKLOAD: ${name} found ${value}, needed integer >= ${minimum}`);
  }
}

export async function runBenchmarkSuite(options = {}) {
  const timingProtocol = parseTimingProtocol(options.timingProtocol);
  const skeletons = options.skeletons ?? ['spineboy', 'raptor'];
  const instanceCounts = options.instanceCounts ?? [1, 10, 50, 100];
  const runs = options.runs ?? 5;
  const warmupFrames = options.warmupFrames ?? 60;
  const measuredFrames = options.measuredFrames ?? 300;
  requireCount('runs', runs, 1);
  requireCount('warmupFrames', warmupFrames, 0);
  requireCount('measuredFrames', measuredFrames, 1);
  if (!Array.isArray(instanceCounts) || !instanceCounts.length) {
    throw new Error(`BENCH_WORKLOAD: instanceCounts found ${instanceCounts}, needed nonempty array`);
  }
  for (const count of instanceCounts) requireCount('instanceCounts', count, 1);
  for (const skeleton of skeletons) {
    if (skeleton !== 'raptor' && skeleton !== 'spineboy') {
      throw new Error(`BENCH_SKELETON_UNKNOWN: ${skeleton}, expected spineboy or raptor`);
    }
  }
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
  return withBenchSession(async (browser, baseUrl) => {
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

    const { browserRefusalMutant, correctness } = await checkBrowser(page, skeletons, compareBundleInfo);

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

    const { frameRows, secondFrameRows, pairedFrameTable, secondPairedFrameTable } = await collectFrames(page, arms, {
      skeletons, instanceCounts, runs, warmupFrames, measuredFrames, timingProtocol, checkRepro: options.checkRepro,
    });
    const drawCallMutants = await checkDrawCalls(page, frameRows, skeletons);
    const loadResults = await collectLoads(page, arms, skeletons, runs);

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
  });
}
