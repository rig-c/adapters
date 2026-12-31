import { Container, type Matrix } from 'pixi.js';
import { Physics, type Spine } from '../tests/oracle/pixi-spine-bridge.ts';
import { createOfficialInstance, getCachedSpineOfficial } from './assets.ts';
import type { BenchArm, BenchSkeleton } from './bench-types.ts';
import type { getRenderer } from './gl.ts';
import { SKELETON_PLACEMENT, computePlacementGrid } from './placement.ts';
import { storePreparedStage, type PreparedStage } from './stages.ts';

type RenderContext = Awaited<ReturnType<typeof getRenderer>>;

export function validateStage(skeleton: BenchSkeleton, arm: BenchArm, instances: number, warmupFrames: number) {
  if (!Object.hasOwn(SKELETON_PLACEMENT, skeleton)) {
    throw new Error(`BENCH_SKELETON_UNKNOWN: ${skeleton}, expected spineboy or raptor`);
  }
  if (arm !== 'spine-pixi-v8' && arm !== 'rig-c-pixi' && arm !== 'rig-c-pixi-compare') {
    throw new Error(`BENCH_ARM_UNKNOWN: ${arm}, expected spine-pixi-v8, rig-c-pixi or rig-c-pixi-compare`);
  }
  for (const [name, value, minimum] of [['instances', instances, 1], ['warmupFrames', warmupFrames, 0]] as const) {
    if (!Number.isSafeInteger(value) || value < minimum) {
      throw new Error(`BENCH_WORKLOAD: ${name} found ${value}, needed integer >= ${minimum}`);
    }
  }
}

export function warmAndStore(prepared: PreparedStage, { renderer, counters }: RenderContext) {
  const { skeleton, arm, instances, warmupFrames, poseAll, drawAll } = prepared;
  const gl = renderer.gl;
  const dt = 1 / 60;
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
  storePreparedStage(prepared);
  return { skeleton, arm, instances, warmupFrames, drawCallsPerFrame, trianglesPerFrame };
}

export async function prepareOfficial(skeleton: BenchSkeleton, instances: number, warmupFrames: number,
  baseUrl: string, context: RenderContext) {
  const arm = 'spine-pixi-v8';
  const { renderer } = context;
  const placement = SKELETON_PLACEMENT[skeleton];
  const grid = computePlacementGrid(skeleton, instances);
  const stage = new Container();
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
  return warmAndStore(prepared, context);
}
