import { DEFAULT_TIMING_PROTOCOL, parseTimingProtocol, type TimingProtocol } from './timing-protocol.ts';
import { splitPose } from './pose-split.ts';
import type { LiveFrame, PosedFrame } from '@rig-c/play';
import type { PixiRig } from '@rig-c/pixi';
import { Container, Matrix } from 'pixi.js';
import type { BenchSkeleton, BenchArm, FrameBatchResult } from './bench-types.ts';
import { CANVAS_WIDTH, CANVAS_HEIGHT, SKELETON_PLACEMENT, computePlacementGrid } from './placement.ts';
import { getRenderer, getGpuInfo } from './gl.ts';
import {
  useVerifiedFixtures,
  verifyAssets,
  useCompareAsPrimary,
  rigConstructor,
  registerCompareBundle,
  registerPrimaryBundle,
  getCachedRigPlayModel,
  createRigInstance,
} from './assets.ts';
import { checkHalves } from './shared-canvas.ts';
import { prepareOfficial, validateStage, warmAndStore } from './stage-setup.ts';
import { checkCorrectness, measureLoadToFirstFrame, checkDrawCallMutants } from './checks.ts';
import {
  type PreparedStage,
  activePreparedStage,
  getPreparedStage,
  beginPreparation,
  activatePreparedStage,
  disposePreparedStage,
} from './stages.ts';
import { quantile, summarizeFrameBatch, createPoseSplitRunner } from './frame-runner.ts';
import * as PixiNamespace from 'pixi.js';

export type {
  BenchSkeleton,
  BenchArm,
  CorrectnessSampleResult,
  CorrectnessResult,
  FrameBatchResult,
  DrawCallMutantResult,
  GpuInfo,
} from './bench-types.ts';
export { useVerifiedFixtures, verifyAssets, useCompareAsPrimary, registerCompareBundle, registerPrimaryBundle };
export { checkCorrectness, measureLoadToFirstFrame, checkDrawCallMutants };
export { activatePreparedStage, disposePreparedStage };

(window as Window & { __rigBenchPixi?: typeof PixiNamespace }).__rigBenchPixi = PixiNamespace;

// The browser controls mutate the timing boundaries in this entry module.
// The pose controls also inspect the snapshot workload here.
export async function prepareBenchmarkStage(
  skeleton: BenchSkeleton,
  arm: BenchArm,
  instances: number,
  warmupFrames = 60,
  baseUrl = '/bench',
  options: { keepPrepared?: boolean; snapshotOnly?: boolean } = {},
): Promise<{ skeleton: BenchSkeleton; arm: BenchArm; instances: number; warmupFrames: number; drawCallsPerFrame: number; trianglesPerFrame: number }> {
  validateStage(skeleton, arm, instances, warmupFrames);
  beginPreparation(arm, options.keepPrepared);
  const winWithGc = window as Window & { gc?: () => void };
  if (typeof winWithGc.gc === 'function') {
    winWithGc.gc();
  }
  const context = await getRenderer();
  if (arm === 'spine-pixi-v8') {
    return prepareOfficial(skeleton, instances, warmupFrames, baseUrl, context);
  }
  const { renderer } = context;
  const placement = SKELETON_PLACEMENT[skeleton];
  const grid = computePlacementGrid(skeleton, instances);
  const assets = await getCachedRigPlayModel(skeleton, baseUrl, arm);
  const rigs: PixiRig[] = [];
  const posedFrames: PosedFrame[] = new Array<PosedFrame>(grid.length);
  const liveFrames: LiveFrame[] = new Array<LiveFrame>(grid.length);
  const StageRig = rigConstructor(arm);
  const snapshotOnly = options.snapshotOnly || typeof StageRig.prototype.renderFrame !== 'function';
  const stage = new Container();
  const resetPhase = (): void => {
    for (let i = 0; i < rigs.length; i++) {
      const r = rigs[i];
      const phase = grid[i].phase;
      r.player.play(placement.animation, { loop: true });
      if (phase > 0) {
        r.player.advance(phase);
      }
      posedFrames[i] = r.player.posedFrame();
    }
  };
  const poseSnapshots = (stepDt: number): void => {
    for (let i = 0; i < rigs.length; i++) {
      const r = rigs[i];
      r.player.advance(stepDt);
      posedFrames[i] = r.player.posedFrame();
    }
  };
  const poseAll = (stepDt: number): void => {
    if (snapshotOnly) { poseSnapshots(stepDt); return; }
    for (let i = 0; i < rigs.length; i++) {
      const r = rigs[i];
      r.player.advance(stepDt);
      liveFrames[i] = r.player.liveFrame();
    }
  };
  const drawAll = (options: { clear?: boolean; transform?: Matrix } = {}): void => {
    for (let i = 0; i < rigs.length; i++) {
      if (snapshotOnly) rigs[i].renderer.render(posedFrames[i]);
      else rigs[i].renderFrame(liveFrames[i]);
    }
    renderer.render({ container: stage, ...options });
  };

  let disposed = false;
  const prepared: PreparedStage = {
    skeleton,
    arm,
    instances,
    warmupFrames,
    stage,
    resetPhase,
    poseAll,
    acquisitionPath: snapshotOnly ? 'snapshot' : 'live',
    splitPose: (stepDt) => splitPose(rigs, posedFrames, stepDt, () => performance.now()),
    poserCounts: () => {
      const counts: Record<string, number> = Object.create(null);
      for (const rig of rigs) counts[rig.player.poser] = (counts[rig.player.poser] ?? 0) + 1;
      return counts;
    },
    drawAll,
    dispose() {
      if (disposed) return;
      disposed = true;
      stage.removeChildren();
      for (const r of rigs) {
        r.destroy({ children: true });
      }
      stage.destroy({ children: true });
    },
  };
  // The registry owns the stage only after warmAndStore succeeds.
  try {
    for (let i = 0; i < grid.length; i++) {
      const slot = grid[i];
      const rig = createRigInstance(
        assets,
        placement.animation,
        slot.x,
        slot.y,
        slot.scale,
        slot.phase,
        false,
        arm,
      );
      rigs.push(rig);
      posedFrames[i] = rig.drawnFrame();
      stage.addChild(rig);
    }
    return warmAndStore(prepared, context);
  } catch (error) {
    prepared.dispose();
    throw error;
  }
}

export async function runPreparedFrames(
  measuredFrames = 300,
  protocol: TimingProtocol = DEFAULT_TIMING_PROTOCOL,
): Promise<FrameBatchResult> {
  const timingProtocol = parseTimingProtocol(protocol);
  if (!Number.isSafeInteger(measuredFrames) || measuredFrames < 1) {
    throw new Error(`BENCH_WORKLOAD: measuredFrames found ${measuredFrames}, needed integer >= 1`);
  }
  if (!activePreparedStage) {
    throw new Error('BENCH_STAGE_NOT_PREPARED: call prepareBenchmarkStage() before runPreparedFrames()');
  }
  const prepared = activePreparedStage;
  const { renderer, counters } = await getRenderer();
  const gl = renderer.gl;
  const dt = 1 / 60;
  const times: number[] = new Array<number>(measuredFrames);
  const poseTimes: number[] = new Array<number>(measuredFrames);
  const drawTimes: number[] = new Array<number>(measuredFrames);
  let totalDrawCalls = 0;
  let totalTriangles = 0;

  // Exclude pending warm-up/prior work from the first v2 sample.
  if (timingProtocol === 'gpu-complete-v2') {
    gl.finish();
  }
  for (let f = 0; f < measuredFrames; f++) {
    counters.reset();
    const t0 = performance.now();
    prepared.poseAll(dt);
    const t1 = performance.now();
    prepared.drawAll();
    if (timingProtocol === 'gpu-complete-v2') gl.finish();
    const t2 = performance.now();
    poseTimes[f] = t1 - t0;
    drawTimes[f] = t2 - t1;
    times[f] = t2 - t0;
    totalDrawCalls += counters.drawCalls;
    totalTriangles += counters.triangles;
  }

  return summarizeFrameBatch(prepared, times, poseTimes, drawTimes, totalDrawCalls, totalTriangles, timingProtocol);
}

export const runPreparedPoseSplit = createPoseSplitRunner(runPreparedFrames);

// The reproducibility controls extract these two function boundaries from this file.
export async function collectPreparedRuns(
  runs: number,
  measuredFrames: number,
  checkRepro: boolean,
  protocol: TimingProtocol = DEFAULT_TIMING_PROTOCOL,
  options: { skipPreWarmup?: boolean; settleFrames?: number } = {},
): Promise<{ set1: FrameBatchResult[]; set2: FrameBatchResult[] }> {
  const timingProtocol = parseTimingProtocol(protocol);
  for (const [name, value, minimum] of [['runs', runs, 1], ['measuredFrames', measuredFrames, 1],
    ['settleFrames', options.settleFrames ?? 0, 0]] as const) {
    if (!Number.isSafeInteger(value) || value < minimum) {
      throw new Error(`BENCH_WORKLOAD: ${name} found ${value}, needed integer >= ${minimum}`);
    }
  }
  if (!activePreparedStage) {
    throw new Error('BENCH_STAGE_NOT_PREPARED: call prepareBenchmarkStage() before collectPreparedRuns()');
  }
  const prepared = activePreparedStage;
  const { renderer } = await getRenderer();
  const gl = renderer.gl;
  const dt = 1 / 60;
  const set1: FrameBatchResult[] = [];
  const set2: FrameBatchResult[] = [];
  // Reproducibility compares complete passes, each with the same warm-up.
  for (const set of checkRepro ? [set1, set2] : [set1]) {
    if (!options.skipPreWarmup) {
      const winWithGc = window as Window & { gc?: () => void };
      if (typeof winWithGc.gc === 'function') {
        winWithGc.gc();
        winWithGc.gc();
      }
      // Keep CPU P-core frequency and GPU command queue in steady state right after GC
      for (let w = 0; w < 45; w++) {
        prepared.poseAll(dt);
        prepared.drawAll();
      }
    } else {
      const settleFrames = options.settleFrames ?? 0;
      for (let w = 0; w < settleFrames; w++) {
        prepared.poseAll(dt);
        prepared.drawAll();
      }
    }

    if (timingProtocol === 'gpu-complete-v2') {
      gl.finish();
    }
    for (let r = 0; r < runs; r++) {
      set.push(await runPreparedFrames(measuredFrames, timingProtocol));
    }
  }
  gl.finish();
  return { set1, set2 };
}

export async function runInterleavedArmBatch(
  arm: BenchArm,
  measuredFrames: number,
  checkRepro: boolean,
  protocol: TimingProtocol = DEFAULT_TIMING_PROTOCOL,
  settleFrames = 4,
): Promise<{ set1: FrameBatchResult[]; set2: FrameBatchResult[] }> {
  activatePreparedStage(arm);
  return collectPreparedRuns(1, measuredFrames, checkRepro, protocol, {
    skipPreWarmup: true,
    settleFrames,
  });
}

// Validate and copy both arms before releasing a caller's prepared stage.
function validatePair(
  code: 'BENCH_SAME_FRAME' | 'BENCH_ISOLATED',
  skeleton: BenchSkeleton, arms: [BenchArm, BenchArm], instances: number,
  warmupFrames: number, measuredFrames: number,
): [BenchArm, BenchArm] {
  if (typeof skeleton !== 'string' || !Object.hasOwn(SKELETON_PLACEMENT, skeleton)) {
    throw new Error(`${code}: skeleton found ${String(skeleton)}, expected spineboy or raptor`);
  }
  if (!Array.isArray(arms) || arms.length !== 2 || !Object.hasOwn(arms, 0) || !Object.hasOwn(arms, 1)) {
    const found = Array.isArray(arms) ? `array of length ${arms.length} with missing or extra entries` : String(arms);
    throw new Error(`${code}: expected two distinct known arms, found ${found}`);
  }
  const pair: [BenchArm, BenchArm] = [arms[0], arms[1]];
  if (pair[0] === pair[1] || !pair.every(a => ['spine-pixi-v8', 'rig-c-pixi', 'rig-c-pixi-compare'].includes(a))) {
    throw new Error(`${code}: expected two distinct known arms, found ${String(pair[0])}, ${String(pair[1])}`);
  }
  for (const [name, value, minimum] of [['instances', instances, 1], ['warmupFrames', warmupFrames, 0], ['measuredFrames', measuredFrames, 1]] as const) {
    if (!Number.isSafeInteger(value) || value < minimum) {
      throw new Error(`${code}: ${name} found ${String(value)}, needed safe integer >= ${minimum}`);
    }
  }
  return pair;
}

// This protocol shares one completion boundary. Arm samples are CPU submission,
// never a partition of the blocking whole-frame completion time.
export async function runSameFramePair(
  skeleton: BenchSkeleton,
  arms: [BenchArm, BenchArm],
  instances: number,
  options: { warmupFrames?: number; measuredFrames?: number; busyArm?: BenchArm; busyMs?: number } = {},
) {
  if (!options || typeof options !== 'object' || Array.isArray(options)) {
    throw new Error(`BENCH_SAME_FRAME: expected an options object, found ${String(options)}`);
  }
  const { warmupFrames: warmup = 60, measuredFrames: count = 76, busyArm, busyMs = 0 } = options;
  arms = validatePair('BENCH_SAME_FRAME', skeleton, arms, instances, warmup, count);
  if (busyArm !== undefined && !arms.includes(busyArm)) throw new Error(`BENCH_SAME_FRAME: busyArm ${String(busyArm)} absent from pair`);
  if (!Number.isFinite(busyMs) || busyMs < 0) throw new Error(`BENCH_SAME_FRAME: busyMs found ${String(busyMs)}, needed finite >= 0`);
  await disposePreparedStage();
  const { renderer, counters } = await getRenderer();
  const gl = renderer.gl;
  const scene = new Container();
  const prepared: PreparedStage[] = [];
  const pending: Array<{ query: WebGLQuery; frame: number; arm: number }> = [];
  let queryOpen = false;
  const gl2 = gl instanceof WebGL2RenderingContext ? gl : null;
  const ext = gl2?.getExtension('EXT_disjoint_timer_query_webgl2') as {
    TIME_ELAPSED_EXT: number; GPU_DISJOINT_EXT: number;
  } | null;
  let gpuStatus = ext ? 'available' : 'unavailable: EXT_disjoint_timer_query_webgl2 not exposed';
  const gpuSamples: Array<[number | null, number | null]> = [];
  const rows: Array<{
    frame: number; order: BenchArm[];
    arms: Array<{ arm: BenchArm; poseMs: number; submitMs: number; cpuMs: number; drawCalls: number }>;
    wholeFrameCompletionMs: number;
  }> = [];
  const offsets = [new Matrix(), new Matrix(1, 0, 0, 1, CANVAS_WIDTH, 0)];
  const drawArm = (index: number) => {
    // Scissor confines even oversized geometry to its half; both renders retain
    // the other half. Pixi resets GL state at the start of the next frame.
    gl.enable(gl.SCISSOR_TEST);
    try {
      gl.scissor(index * CANVAS_WIDTH, 0, CANVAS_WIDTH, CANVAS_HEIGHT);
      prepared[index].drawAll({ clear: false, transform: offsets[index] });
    } finally {
      gl.disable(gl.SCISSOR_TEST);
    }
  };
  const clear = () => {
    gl.disable(gl.SCISSOR_TEST);
    gl.clearColor(0, 0, 0, 0);
    gl.clear(gl.COLOR_BUFFER_BIT | gl.STENCIL_BUFFER_BIT);
  };
  try {
    for (const arm of arms) {
      await prepareBenchmarkStage(skeleton, arm, instances, 0, '/bench', { keepPrepared: true });
      const stage = getPreparedStage(arm)!;
      prepared.push(stage);
      scene.addChild(stage.stage);
    }
    renderer.resize(CANVAS_WIDTH * 2, CANVAS_HEIGHT);
    const halves = checkHalves(gl, prepared, arms, clear, drawArm);
    for (const stage of prepared) stage.resetPhase();
    for (let f = -warmup; f < count; f++) {
      const order = (f % 2 === 0) ? [0, 1] : [1, 0];
      if (f === 0) gl.finish();
      const frameStart = performance.now();
      clear();
      const samples = new Array<{ arm: BenchArm; poseMs: number; submitMs: number; cpuMs: number; drawCalls: number }>(2);
      for (const index of order) {
        counters.reset();
        const t0 = performance.now();
        prepared[index].poseAll(1 / 60);
        const t1 = performance.now();
        if (busyArm === arms[index]) {
          const until = performance.now() + busyMs;
          while (performance.now() < until) { /* deliberate per-arm CPU negative control */ }
        }
        if (f >= 0 && gl2 && ext) {
          const query = gl2.createQuery();
          if (!query) throw new Error('BENCH_SAME_FRAME_GPU: createQuery failed');
          pending.push({ query, frame: f, arm: index });
          gl2.beginQuery(ext.TIME_ELAPSED_EXT, query);
          queryOpen = true;
        }
        drawArm(index);
        if (queryOpen && gl2 && ext) {
          gl2.endQuery(ext.TIME_ELAPSED_EXT);
          queryOpen = false;
        }
        const t2 = performance.now();
        samples[index] = { arm: arms[index], poseMs: t1 - t0, submitMs: t2 - t1, cpuMs: t2 - t0, drawCalls: counters.drawCalls };
      }
      gl.finish();
      const end = performance.now();
      if (f >= 0) {
        rows.push({ frame: f, order: order.map(i => arms[i]), arms: samples, wholeFrameCompletionMs: end - frameStart });
        gpuSamples.push([null, null]);
      }
    }
    if (gl2 && ext) {
      // Query availability can change only after yielding back to the browser.
      const deadline = performance.now() + 5000;
      while (pending.length > 0) {
        await new Promise<void>(resolve => setTimeout(resolve, 0));
        if (gl2.getParameter(ext.GPU_DISJOINT_EXT)) {
          gpuStatus = 'unavailable: GPU disjoint; all arm GPU samples discarded';
          break;
        }
        for (let i = pending.length - 1; i >= 0; i--) {
          const entry = pending[i];
          if (!gl2.getQueryParameter(entry.query, gl2.QUERY_RESULT_AVAILABLE)) continue;
          gpuSamples[entry.frame][entry.arm] = Number(gl2.getQueryParameter(entry.query, gl2.QUERY_RESULT)) / 1e6;
          gl2.deleteQuery(entry.query); pending.splice(i, 1);
        }
        if (performance.now() > deadline) { gpuStatus = 'unavailable: query result timeout; all arm GPU samples discarded'; break; }
      }
      if (gpuStatus !== 'available') for (const sample of gpuSamples) sample.fill(null);
    }
    const deltas = rows.map(row => row.arms[1].cpuMs - row.arms[0].cpuMs);
    const summary = (values: number[]) => {
      const sorted = [...values].sort((a, b) => a - b);
      return { p50Ms: quantile(sorted, 0.5), p95Ms: quantile(sorted, 0.95), minMs: sorted[0], maxMs: sorted.at(-1), spreadMs: quantile(sorted, 0.95) - quantile(sorted, 0.05) };
    };
    return {
      mode: 'same-frame-ab-v1', skeleton, instances, arms, warmupFrames: warmup, measuredFrames: count,
      poserCounts: prepared.map(stage => stage.poserCounts?.() ?? null),
      acquisitionPaths: prepared.map(stage => stage.acquisitionPath ?? 'official'),
      gpuStatus, gpuSamplesMs: gpuSamples, halves, frames: rows,
      cpuPairedDifference: summary(deltas),
      gpuPairedDifference: gpuStatus === 'available' ? summary(gpuSamples.map(s => s[1]! - s[0]!)) : null,
      wholeFrameCompletion: summary(rows.map(row => row.wholeFrameCompletionMs)),
      drawCallsPass: rows.every(row => row.arms.every(a => a.drawCalls > 0 && a.drawCalls <= (skeleton === 'spineboy' ? 1 : 3))),
    };
  } finally {
    if (queryOpen && gl2 && ext) gl2.endQuery(ext.TIME_ELAPSED_EXT);
    for (const entry of pending) gl2?.deleteQuery(entry.query);
    scene.removeChildren(); scene.destroy();
    try {
      await disposePreparedStage();
    } finally {
      renderer.resize(CANVAS_WIDTH, CANVAS_HEIGHT);
    }
  }
}

/** Paired isolated frames: original viewport, one completion boundary per arm. */
export async function runIsolatedCompletionPair(
  skeleton: BenchSkeleton, arms: [BenchArm, BenchArm], instances: number,
  warmupFrames = 60, measuredFrames = 180,
) {
  arms = validatePair('BENCH_ISOLATED', skeleton, arms, instances, warmupFrames, measuredFrames);
  await disposePreparedStage();
  const { renderer, counters } = await getRenderer();
  renderer.resize(CANVAS_WIDTH, CANVAS_HEIGHT);
  const stages: PreparedStage[] = [];
  const frames: Array<{ frame: number; order: BenchArm[]; arms: Array<{
    arm: BenchArm; poseMs: number; submitMs: number; completionDrawMs: number; completedFrameMs: number; drawCalls: number;
  }> }> = [];
  try {
    for (const arm of arms) {
      await prepareBenchmarkStage(skeleton, arm, instances, 0, '/bench', { keepPrepared: true });
      stages.push(getPreparedStage(arm)!);
    }
    for (const stage of stages) stage.resetPhase();
    for (let f = -warmupFrames; f < measuredFrames; f++) {
      const order = f % 2 === 0 ? [0, 1] : [1, 0];
      if (f === 0) renderer.gl.finish();
      const samples = new Array<{ arm: BenchArm; poseMs: number; submitMs: number; completionDrawMs: number; completedFrameMs: number; drawCalls: number }>(2);
      for (const index of order) {
        counters.reset();
        const t0 = performance.now();
        stages[index].poseAll(1 / 60);
        const t1 = performance.now();
        stages[index].drawAll();
        const submitted = performance.now();
        renderer.gl.finish();
        const end = performance.now();
        samples[index] = { arm: arms[index], poseMs: t1-t0, submitMs: submitted-t1,
          completionDrawMs: end-t1, completedFrameMs: end-t0, drawCalls: counters.drawCalls };
      }
      if (f >= 0) frames.push({frame:f,order:order.map(i=>arms[i]),arms:samples});
    }
    if (!frames.every(row=>row.arms.every(a=>a.drawCalls>0 && a.drawCalls<=(skeleton==='spineboy'?1:3)))) {
      throw new Error('BENCH_ISOLATED_DRAW_CALLS: unchanged caps exceeded');
    }
    return { timingProtocol: 'gpu-complete-v2', mode: 'isolated-matched-frames-v1', skeleton, instances,
      warmupFrames, measuredFrames, viewport: {width:CANVAS_WIDTH,height:CANVAS_HEIGHT}, frames };
  } finally { await disposePreparedStage(); }
}

export interface RigBenchHarness {
  registerPrimaryBundle: typeof registerPrimaryBundle;
  runIsolatedCompletionPair: typeof runIsolatedCompletionPair;
  useVerifiedFixtures: typeof useVerifiedFixtures;
  runSameFramePair: typeof runSameFramePair;
  getGpuInfo: typeof getGpuInfo;
  verifyAssets: typeof verifyAssets;
  registerCompareBundle: typeof registerCompareBundle;
  useCompareAsPrimary: typeof useCompareAsPrimary;
  checkCorrectness: typeof checkCorrectness;
  measureLoadToFirstFrame: typeof measureLoadToFirstFrame;
  prepareBenchmarkStage: typeof prepareBenchmarkStage;
  activatePreparedStage: typeof activatePreparedStage;
  runPreparedFrames: typeof runPreparedFrames;
  runPreparedPoseSplit: typeof runPreparedPoseSplit;
  collectPreparedRuns: typeof collectPreparedRuns;
  runInterleavedArmBatch: typeof runInterleavedArmBatch;
  checkDrawCallMutants: typeof checkDrawCallMutants;
  disposePreparedStage: typeof disposePreparedStage;
}

declare global {
  interface Window {
    __rigBench: RigBenchHarness;
  }
}

window.__rigBench = {
  registerPrimaryBundle,
  runIsolatedCompletionPair,
  useVerifiedFixtures,
  runSameFramePair,
  getGpuInfo,
  verifyAssets,
  registerCompareBundle,
  useCompareAsPrimary,
  checkCorrectness,
  measureLoadToFirstFrame,
  prepareBenchmarkStage,
  activatePreparedStage,
  runPreparedFrames,
  runPreparedPoseSplit,
  collectPreparedRuns,
  runInterleavedArmBatch,
  checkDrawCallMutants,
  disposePreparedStage,
};
