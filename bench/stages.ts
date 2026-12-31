import type { PoseSplitTiming } from './pose-split.ts';
import { Container, Matrix } from 'pixi.js';
import type { BenchSkeleton, BenchArm } from './bench-types.ts';
import { getRenderer } from './gl.ts';

export interface PreparedStage {
  acquisitionPath?: 'snapshot' | 'live';
  skeleton: BenchSkeleton;
  arm: BenchArm;
  instances: number;
  warmupFrames: number;
  stage: Container;
  resetPhase(): void;
  poseAll(dt: number): void;
  splitPose?(dt: number): PoseSplitTiming;
  poserCounts?(): Record<string, number>;
  drawAll(options?: { clear?: boolean; transform?: Matrix }): void;
  dispose(): void;
}

export let activePreparedStage: PreparedStage | null = null;
const preparedStages = new Map<BenchArm, PreparedStage>();

export function getPreparedStage(arm: BenchArm): PreparedStage | undefined {
  return preparedStages.get(arm);
}

export function beginPreparation(arm: BenchArm, keepPrepared?: boolean): void {
  if (!keepPrepared) {
    for (const existing of preparedStages.values()) {
      existing.dispose();
    }
    preparedStages.clear();
    if (activePreparedStage) {
      activePreparedStage = null;
    }
  } else {
    const existingForArm = preparedStages.get(arm);
    if (existingForArm) {
      existingForArm.dispose();
      preparedStages.delete(arm);
      if (activePreparedStage === existingForArm) activePreparedStage = null;
    }
  }
}

export function storePreparedStage(prepared: PreparedStage): void {
  preparedStages.set(prepared.arm, prepared);
  activePreparedStage = prepared;
}

export function activatePreparedStage(arm: BenchArm): { arm: BenchArm; skeleton: BenchSkeleton; instances: number } {
  const prepared = preparedStages.get(arm);
  if (!prepared) {
    throw new Error(`BENCH_STAGE_NOT_PREPARED: arm "${arm}" is not prepared; call prepareBenchmarkStage() first`);
  }
  activePreparedStage = prepared;
  return { arm: prepared.arm, skeleton: prepared.skeleton, instances: prepared.instances };
}

export async function disposePreparedStage(): Promise<void> {
  for (const existing of preparedStages.values()) {
    existing.dispose();
  }
  preparedStages.clear();
  if (activePreparedStage) {
    activePreparedStage.dispose();
    activePreparedStage = null;
  }
  const { renderer } = await getRenderer();
  const empty = new Container();
  renderer.render({ container: empty });
  renderer.gl.finish();
  empty.destroy();
}
