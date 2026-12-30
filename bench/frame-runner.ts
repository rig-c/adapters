import { DEFAULT_TIMING_PROTOCOL, parseTimingProtocol, type TimingProtocol } from './timing-protocol.ts';
import { splitClockControl, snapshotShare, premiseVerdict } from './pose-split.ts';
import type { BenchArm, FrameBatchResult } from './bench-types.ts';
import { getRenderer } from './gl.ts';
import { type PreparedStage, activePreparedStage, activatePreparedStage } from './stages.ts';

export function quantile(sorted: number[], q: number): number {
  if (sorted.length === 0) return 0;
  const pos = (sorted.length - 1) * q;
  const base = Math.floor(pos);
  const rest = pos - base;
  if (base + 1 < sorted.length) {
    return sorted[base] + rest * (sorted[base + 1] - sorted[base]);
  }
  return sorted[base];
}

export function summarizeFrameBatch(
  prepared: PreparedStage,
  times: number[],
  poseTimes: number[],
  drawTimes: number[],
  totalDrawCalls: number,
  totalTriangles: number,
  timingProtocol: TimingProtocol,
): FrameBatchResult {
  const measuredFrames = times.length;
  const sorted = [...times].sort((a, b) => a - b);
  const sortedPose = [...poseTimes].sort((a, b) => a - b);
  const sortedDraw = [...drawTimes].sort((a, b) => a - b);
  const sum = times.reduce((acc, v) => acc + v, 0);
  return {
    timingProtocol,
    skeleton: prepared.skeleton,
    arm: prepared.arm,
    instances: prepared.instances,
    warmupFrames: prepared.warmupFrames,
    measuredFrames,
    dtSeconds: 1 / 60,
    p50Ms: Number(quantile(sorted, 0.5).toFixed(3)),
    p95Ms: Number(quantile(sorted, 0.95).toFixed(3)),
    meanMs: Number((sum / measuredFrames).toFixed(3)),
    minMs: Number(sorted[0].toFixed(3)),
    maxMs: Number(sorted[sorted.length - 1].toFixed(3)),
    poseP50Ms: Number(quantile(sortedPose, 0.5).toFixed(3)),
    drawP50Ms: Number(quantile(sortedDraw, 0.5).toFixed(3)),
    drawCallsPerFrame: Math.round(totalDrawCalls / measuredFrames),
    trianglesPerFrame: Math.round(totalTriangles / measuredFrames),
  };
}

export function createFrameRunner(runPreparedFrames: (
  measuredFrames: number, protocol: TimingProtocol,
) => Promise<FrameBatchResult>) {
  /** Split the existing pose workload; no adapter performance path is changed. */
  async function runPreparedPoseSplit(measuredFrames = 76, splitFirst = false) {
    if (!activePreparedStage?.splitPose || !activePreparedStage.poserCounts) {
      throw new Error('BENCH_POSE_SPLIT: prepare a rig-c-pixi stage before splitting its pose column');
    }
    if (!Number.isInteger(measuredFrames) || measuredFrames <= 0) {
      throw new Error(`BENCH_POSE_SPLIT: measuredFrames=${measuredFrames}; expected positive integer`);
    }
    const prepared = activePreparedStage;
    const split = prepared.splitPose!;
    const { renderer, counters } = await getRenderer();
    const gl = renderer.gl;
    const frames: Array<{
      frame: number; advanceMs: number; snapshotMs: number; poseMs: number;
      drawMs: number; frameMs: number; clockControlMs: number;
      drawCalls: number; triangles: number;
    }> = [];
    let baseline: FrameBatchResult | null = null;
    for (const mode of splitFirst ? ['split', 'baseline'] : ['baseline', 'split']) {
      prepared.resetPhase();
      if (mode === 'baseline') {
        baseline = await runPreparedFrames(measuredFrames, 'gpu-complete-v2');
        continue;
      }
      gl.finish();
      for (let frame = 0; frame < measuredFrames; frame++) {
        // Report all three clock reads per instance as a separate control.
        const controlStart = performance.now();
        splitClockControl(prepared.instances, () => performance.now());
        const clockControlMs = performance.now() - controlStart;
        counters.reset();
        const t0 = performance.now();
        const parts = split(1 / 60);
        const t1 = performance.now();
        prepared.drawAll();
        gl.finish();
        const t2 = performance.now();
        frames.push({ frame, ...parts, poseMs: t1 - t0, drawMs: t2 - t1, frameMs: t2 - t0,
          clockControlMs, drawCalls: counters.drawCalls, triangles: counters.triangles });
      }
    }
    const sum = (field: 'advanceMs' | 'snapshotMs' | 'poseMs' | 'clockControlMs'): number =>
      frames.reduce((total, frame) => total + frame[field], 0);
    const advanceMs = sum('advanceMs');
    const snapshotMs = sum('snapshotMs');
    const poseMs = sum('poseMs');
    const clockControlMs = sum('clockControlMs');
    return {
      skeleton: prepared.skeleton, arm: prepared.arm, instances: prepared.instances,
      timingProtocol: 'gpu-complete-v2', measuredFrames, splitFirst,
      poserCounts: prepared.poserCounts!(), baseline, frames,
      totals: { advanceMs, snapshotMs, poseMs, clockControlMs },
      snapshotShare: snapshotShare(snapshotMs, poseMs),
      verdict: premiseVerdict(snapshotMs, poseMs),
      // Sensitivity report only: no overhead-corrected performance claim.
      shareAfterWholeClockControl: Math.max(0, snapshotMs - clockControlMs) / poseMs,
      overhead: 'Three timer reads per instance; no costs subtracted from raw figures. Compare baseline poseP50Ms with split pose samples; clock control is a sensitivity estimate, not a proven overhead bound.',
    };
  }

  async function collectPreparedRuns(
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

  async function runInterleavedArmBatch(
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

  return { runPreparedPoseSplit, collectPreparedRuns, runInterleavedArmBatch };
}
