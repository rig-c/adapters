import { DEFAULT_TIMING_PROTOCOL, parseTimingProtocol, type TimingProtocol } from './timing-protocol.ts';
import { splitPose } from './pose-split.ts';
import type { LiveFrame, PosedFrame } from '@rig-c/play';
import type { PixiRig } from '@rig-c/pixi';
import { Container, Matrix } from 'pixi.js';
import { Physics, Spine } from '../tests/oracle/pixi-spine-bridge.ts';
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
  getCachedSpineOfficial,
  getCachedRigPlayModel,
  createOfficialInstance,
  createRigInstance,
} from './assets.ts';
import {
  WHOLE_CANVAS_MAE_LIMIT,
  CONTENT_UNION_MAE_LIMIT,
  BAD_RATIO_LIMIT,
  CONTENT_MISMATCH_LIMIT,
  readPixelsTopDown,
  comparePixelBuffers,
} from './pixels.ts';
import { checkCorrectness, measureLoadToFirstFrame, checkDrawCallMutants } from './checks.ts';
import {
  type PreparedStage,
  activePreparedStage,
  getPreparedStage,
  beginPreparation,
  storePreparedStage,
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
  beginPreparation(arm, options.keepPrepared);
  const winWithGc = window as Window & { gc?: () => void };
  if (typeof winWithGc.gc === 'function') {
    winWithGc.gc();
  }
  const { renderer, counters } = await getRenderer();
  const gl = renderer.gl;
  const placement = SKELETON_PLACEMENT[skeleton];
  const grid = computePlacementGrid(skeleton, instances);
  const dt = 1 / 60;
  const stage = new Container();

  if (arm === 'spine-pixi-v8') {
    const official = await getCachedSpineOfficial(skeleton, baseUrl);
    const spines: Spine[] = [];
    for (const slot of grid) {
      const spine = createOfficialInstance(
        official.skeletonData,
        placement.animation,
        slot.x,
        slot.y,
        slot.scale,
        slot.phase,
      );
      spines.push(spine);
      stage.addChild(spine);
    }
    const resetPhase = (): void => {
      for (let i = 0; i < spines.length; i++) {
        const s = spines[i];
        const phase = grid[i].phase;
        s.skeleton.setupPose();
        s.state.setAnimation(0, placement.animation, true);
        s.update(0);
        s.skeleton.updateWorldTransform(Physics.reset);
        if (phase > 0) {
          s.update(phase);
        }
      }
    };
    const poseAll = (stepDt: number): void => {
      for (let i = 0; i < spines.length; i++) {
        spines[i].update(stepDt);
      }
    };
    const drawAll = (options: { clear?: boolean; transform?: Matrix } = {}): void => {
      renderer.render({ container: stage, ...options });
    };
    for (let f = 0; f < warmupFrames; f++) {
      poseAll(dt);
      drawAll();
    }
    gl.finish();
    counters.reset();
    poseAll(dt);
    drawAll();
    gl.finish();
    const drawCallsPerFrame = counters.drawCalls;
    const trianglesPerFrame = counters.triangles;

    let disposed = false;
    const prepared: PreparedStage = {
      skeleton,
      arm,
      instances,
      warmupFrames,
      stage,
      resetPhase,
      poseAll,
      drawAll,
      dispose() {
        if (disposed) return;
        disposed = true;
        stage.removeChildren();
        for (const s of spines) {
          s.destroy({ children: true });
        }
        stage.destroy({ children: true });
      },
    };
    storePreparedStage(prepared);
    return { skeleton, arm, instances, warmupFrames, drawCallsPerFrame, trianglesPerFrame };
  }

  const assets = await getCachedRigPlayModel(skeleton, baseUrl, arm);
  const rigs: PixiRig[] = [];
  const posedFrames: PosedFrame[] = new Array<PosedFrame>(grid.length);
  const liveFrames: LiveFrame[] = new Array<LiveFrame>(grid.length);
  const StageRig = rigConstructor(arm);
  const snapshotOnly = options.snapshotOnly || typeof StageRig.prototype.renderFrame !== 'function';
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
  for (let f = 0; f < warmupFrames; f++) {
    poseAll(dt);
    drawAll();
  }
  gl.finish();
  counters.reset();
  poseAll(dt);
  drawAll();
  gl.finish();
  const drawCallsPerFrame = counters.drawCalls;
  const trianglesPerFrame = counters.triangles;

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
      const counts: Record<string, number> = {};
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
  storePreparedStage(prepared);
  return { skeleton, arm, instances, warmupFrames, drawCallsPerFrame, trianglesPerFrame };
}

export async function runPreparedFrames(
  measuredFrames = 300,
  protocol: TimingProtocol = DEFAULT_TIMING_PROTOCOL,
): Promise<FrameBatchResult> {
  const timingProtocol = parseTimingProtocol(protocol);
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

// This protocol shares one completion boundary. Arm samples are CPU submission,
// never a partition of the blocking whole-frame completion time.
export async function runSameFramePair(
  skeleton: BenchSkeleton,
  arms: [BenchArm, BenchArm],
  instances: number,
  options: { warmupFrames?: number; measuredFrames?: number; busyArm?: BenchArm; busyMs?: number } = {},
) {
  const warmup = options.warmupFrames ?? 60;
  const count = options.measuredFrames ?? 76;
  if (arms[0] === arms[1] || !arms.every(a => ['spine-pixi-v8', 'rig-c-pixi', 'rig-c-pixi-compare'].includes(a))) {
    throw new Error(`BENCH_SAME_FRAME: expected two distinct known arms, found ${arms}`);
  }
  for (const [name, value, minimum] of [['instances', instances, 1], ['warmupFrames', warmup, 0], ['measuredFrames', count, 1]] as const) {
    if (!Number.isInteger(value) || value < minimum) throw new Error(`BENCH_SAME_FRAME: ${name} found ${value}, needed integer >= ${minimum}`);
  }
  if (options.busyArm && !arms.includes(options.busyArm)) throw new Error(`BENCH_SAME_FRAME: busyArm ${options.busyArm} absent from pair`);
  const busyMs = options.busyMs ?? 0;
  if (!Number.isFinite(busyMs) || busyMs < 0) throw new Error(`BENCH_SAME_FRAME: busyMs found ${busyMs}, needed finite >= 0`);
  await disposePreparedStage();
  const { renderer, counters } = await getRenderer();
  const gl = renderer.gl;
  const scene = new Container();
  const prepared: PreparedStage[] = [];
  const pending: Array<{ query: WebGLQuery; frame: number; arm: number }> = [];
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
    gl.scissor(index * CANVAS_WIDTH, 0, CANVAS_WIDTH, CANVAS_HEIGHT);
    prepared[index].drawAll({ clear: false, transform: offsets[index] });
    gl.disable(gl.SCISSOR_TEST);
  };
  const clear = () => {
    gl.disable(gl.SCISSOR_TEST);
    gl.clearColor(0, 0, 0, 0);
    gl.clear(gl.COLOR_BUFFER_BIT | gl.STENCIL_BUFFER_BIT);
  };
  const halves: Array<{ time: number; arm: BenchArm; pass: boolean; wholeCanvasMae: number; contentUnionMae: number; badRatio: number; contentMismatch: number }> = [];
  try {
    for (const arm of arms) {
      await prepareBenchmarkStage(skeleton, arm, instances, 0, '/bench', { keepPrepared: true });
      const stage = getPreparedStage(arm)!;
      prepared.push(stage);
      scene.addChild(stage.stage);
    }
    renderer.resize(CANVAS_WIDTH * 2, CANVAS_HEIGHT);
    // Compare each shared half to its isolated arm at the same phase and
    // placement. The existing cross-runtime oracle also runs before CLI sampling.
    for (const time of [0, 0.35, 0.7]) {
      for (const stage of prepared) { stage.resetPhase(); stage.poseAll(time); }
      clear();
      drawArm(0); drawArm(1); gl.finish();
      const combined = readPixelsTopDown(gl, CANVAS_WIDTH * 2, CANVAS_HEIGHT);
      for (let i = 0; i < 2; i++) {
        const half = new Uint8Array(CANVAS_WIDTH * CANVAS_HEIGHT * 4);
        for (let y = 0; y < CANVAS_HEIGHT; y++) {
          const start = (y * CANVAS_WIDTH * 2 + i * CANVAS_WIDTH) * 4;
          half.set(combined.subarray(start, start + CANVAS_WIDTH * 4), y * CANVAS_WIDTH * 4);
        }
        clear(); drawArm(i); gl.finish();
        const isolated = readPixelsTopDown(gl, CANVAS_WIDTH * 2, CANVAS_HEIGHT);
        const reference = new Uint8Array(half.length);
        for (let y = 0; y < CANVAS_HEIGHT; y++) {
          const start = (y * CANVAS_WIDTH * 2 + i * CANVAS_WIDTH) * 4;
          reference.set(isolated.subarray(start, start + CANVAS_WIDTH * 4), y * CANVAS_WIDTH * 4);
        }
        const diff = comparePixelBuffers(half, reference, CANVAS_WIDTH, CANVAS_HEIGHT);
        const pass = diff.contentUnion > 0 && diff.wholeCanvasMae <= WHOLE_CANVAS_MAE_LIMIT &&
          diff.contentUnionMae <= CONTENT_UNION_MAE_LIMIT && diff.badRatio <= BAD_RATIO_LIMIT && diff.contentMismatch <= CONTENT_MISMATCH_LIMIT;
        halves.push({ time, arm: arms[i], pass, wholeCanvasMae: diff.wholeCanvasMae, contentUnionMae: diff.contentUnionMae, badRatio: diff.badRatio, contentMismatch: diff.contentMismatch });
      }
    }
    if (!halves.every(h => h.pass)) throw new Error(`BENCH_SAME_FRAME_PIXELS: ${JSON.stringify(halves)}`);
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
        if (options.busyArm === arms[index]) {
          const until = performance.now() + busyMs;
          while (performance.now() < until) { /* deliberate per-arm CPU negative control */ }
        }
        let query: WebGLQuery | null = null;
        if (f >= 0 && gl2 && ext) {
          query = gl2.createQuery();
          if (!query) throw new Error('BENCH_SAME_FRAME_GPU: createQuery failed');
          gl2.beginQuery(ext.TIME_ELAPSED_EXT, query);
        }
        drawArm(index);
        if (query && gl2 && ext) {
          gl2.endQuery(ext.TIME_ELAPSED_EXT);
          pending.push({ query, frame: f, arm: index });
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
    for (const entry of pending) gl2?.deleteQuery(entry.query);
    scene.removeChildren(); scene.destroy();
    await disposePreparedStage();
    renderer.resize(CANVAS_WIDTH, CANVAS_HEIGHT);
  }
}

/** Paired isolated frames: original viewport, one completion boundary per arm. */
export async function runIsolatedCompletionPair(
  skeleton: BenchSkeleton, arms: [BenchArm, BenchArm], instances: number,
  warmupFrames = 60, measuredFrames = 180,
) {
  if (arms[0] === arms[1] || !Number.isInteger(instances) || instances < 1 ||
      !Number.isInteger(warmupFrames) || warmupFrames < 0 || !Number.isInteger(measuredFrames) || measuredFrames < 1) {
    throw new Error('BENCH_ISOLATED: distinct arms and positive integral workload required');
  }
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
