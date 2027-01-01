import { PixiRig } from '@rig-c/pixi';
import { Container } from 'pixi.js';
import type {
  BenchSkeleton,
  BenchArm,
  CorrectnessSampleResult,
  CorrectnessResult,
  DrawCallMutantResult,
} from './bench-types.ts';
import { CANVAS_WIDTH, CANVAS_HEIGHT, SKELETON_PLACEMENT, computePlacementGrid } from './placement.ts';
import { getRenderer } from './gl.ts';
import {
  verifyAssets,
  loadSpineOfficial,
  loadRigPlayModel,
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

function requireDrawCalls(label: string, value: number): number {
  if (!Number.isSafeInteger(value) || value < 1) {
    throw new Error(`BENCH_METRIC: ${label} drawCalls found ${value}, expected a positive integer`);
  }
  return value;
}

const pixelMetrics = [
  'wholeCanvasMae', 'contentUnionMae', 'badRatio', 'contentMismatch',
  'maxDelta', 'bad', 'rawBad', 'contentA', 'contentB', 'contentUnion',
] as const;

export async function checkCorrectness(
  skeleton: BenchSkeleton,
  options: {
    times?: number[];
    mutant?: 'none' | 'time-offset';
    baseUrl?: string;
    arm?: 'rig-c-pixi' | 'rig-c-pixi-compare';
  } = {},
): Promise<CorrectnessResult> {
  if (!options || typeof options !== 'object' || Array.isArray(options)) {
    throw new Error(`BENCH_WORKLOAD: options found ${String(options)}, expected a correctness options object`);
  }
  const { baseUrl = '/bench', arm: candidateArm = 'rig-c-pixi', mutant = 'none', times: requested = [0, 0.35, 0.7] } = options;
  if (candidateArm !== 'rig-c-pixi' && candidateArm !== 'rig-c-pixi-compare') {
    throw new Error(`BENCH_ARM_UNKNOWN: ${candidateArm}, expected rig-c-pixi or rig-c-pixi-compare`);
  }
  if (mutant !== 'none' && mutant !== 'time-offset') {
    throw new Error(`BENCH_WORKLOAD: mutant found ${mutant}, expected none or time-offset`);
  }
  if (!Array.isArray(requested) || !requested.length) {
    throw new Error('BENCH_WORKLOAD: times expected a nonempty array');
  }
  // Snapshot the request before the first await, including holes in sparse arrays.
  const times = [...requested];
  for (const [index, time] of times.entries()) {
    if (!Number.isFinite(time) || time < 0) {
      throw new Error(`BENCH_WORKLOAD: times[${index}] found ${time}, expected finite >= 0`);
    }
    if (mutant === 'time-offset' && time + 0.15 === time) {
      throw new Error(`BENCH_WORKLOAD: times[${index}] found ${time}, time-offset must advance the pose`);
    }
  }
  await verifyAssets(skeleton, baseUrl);
  const { renderer } = await getRenderer();
  const gl = renderer.gl;
  const placement = SKELETON_PLACEMENT[skeleton];

  const [official, rigAssets] = await Promise.all([
    loadSpineOfficial(skeleton, baseUrl),
    loadRigPlayModel(skeleton, baseUrl, '', candidateArm),
  ]);

  const samples: CorrectnessSampleResult[] = [];
  try {
    for (const time of times) {
      const stageA = new Container();
      const spine = createOfficialInstance(
        official.skeletonData,
        placement.animation,
        placement.x,
        placement.y,
        placement.scale,
        time,
      );
      stageA.addChild(spine);
      renderer.render({ container: stageA });
      gl.finish();
      const pixelsA = readPixelsTopDown(gl, CANVAS_WIDTH, CANVAS_HEIGHT);
      stageA.removeChildren();
      spine.destroy({ children: true });
      stageA.destroy({ children: true });

      const stageB = new Container();
      const rigTime = mutant === 'time-offset' ? time + 0.15 : time;
      const rig = createRigInstance(
        rigAssets,
        placement.animation,
        placement.x,
        placement.y,
        placement.scale,
        rigTime,
        true,
        candidateArm,
      );
      stageB.addChild(rig);
      renderer.render({ container: stageB });
      gl.finish();
      const pixelsB = readPixelsTopDown(gl, CANVAS_WIDTH, CANVAS_HEIGHT);
      stageB.removeChildren();
      rig.destroy({ children: true });
      stageB.destroy({ children: true });

      const diff = comparePixelBuffers(pixelsA, pixelsB, CANVAS_WIDTH, CANVAS_HEIGHT);
      // A failed read or invalid metric must not count as a killed time-offset mutant.
      for (const name of pixelMetrics) {
        const value = diff[name];
        if (!Number.isFinite(value) || value < 0) {
          throw new Error(`BENCH_METRIC: ${skeleton} at ${time} ${name} found ${value}, expected finite >= 0`);
        }
      }
      if (mutant === 'time-offset' && (!diff.contentA || !diff.contentB)) {
        throw new Error(`BENCH_METRIC: ${skeleton} at ${time} time-offset content ${diff.contentA}/${diff.contentB}, expected both frames nonempty`);
      }
      const samplePass =
        diff.contentUnion > 5000 &&
        diff.wholeCanvasMae <= WHOLE_CANVAS_MAE_LIMIT &&
        diff.contentUnionMae <= CONTENT_UNION_MAE_LIMIT &&
        diff.badRatio <= BAD_RATIO_LIMIT &&
        diff.contentMismatch <= CONTENT_MISMATCH_LIMIT;
      samples.push({
        time,
        ...diff,
        pass: samplePass,
      });
    }
  } finally {
    official.dispose();
  }

  const maxWholeCanvasMae = Math.max(...samples.map((s) => s.wholeCanvasMae));
  const maxContentUnionMae = Math.max(...samples.map((s) => s.contentUnionMae));
  const maxBadRatio = Math.max(...samples.map((s) => s.badRatio));
  const maxContentMismatch = Math.max(...samples.map((s) => s.contentMismatch));
  const pass = samples.every((s) => s.pass);

  return {
    skeleton,
    animation: placement.animation,
    canvasWidth: CANVAS_WIDTH,
    canvasHeight: CANVAS_HEIGHT,
    mutant,
    samples,
    maxWholeCanvasMae,
    maxContentUnionMae,
    maxBadRatio,
    maxContentMismatch,
    pass,
  };
}

function firstFrameMetrics(arm: BenchArm, elapsed: number, draws: number) {
  if (!Number.isFinite(elapsed) || elapsed < 0) {
    throw new Error(`BENCH_METRIC: ${arm} loadMs found ${elapsed}, expected finite >= 0`);
  }
  return { loadMs: Number(elapsed.toFixed(3)), drawCalls: requireDrawCalls(arm, draws) };
}

export async function measureLoadToFirstFrame(
  skeleton: BenchSkeleton,
  arm: BenchArm,
  runIndex = 0,
  baseUrl = '/bench',
): Promise<{ skeleton: BenchSkeleton; arm: BenchArm; loadMs: number; drawCalls: number }> {
  if (skeleton !== 'spineboy' && skeleton !== 'raptor') {
    throw new Error(`BENCH_SKELETON_UNKNOWN: ${skeleton}, expected spineboy or raptor`);
  }
  if (arm !== 'spine-pixi-v8' && arm !== 'rig-c-pixi' && arm !== 'rig-c-pixi-compare') {
    throw new Error(`BENCH_ARM_UNKNOWN: ${arm}, expected spine-pixi-v8, rig-c-pixi or rig-c-pixi-compare`);
  }
  if (!Number.isSafeInteger(runIndex) || runIndex < 0) {
    throw new Error(`BENCH_WORKLOAD: runIndex found ${runIndex}, expected a nonnegative integer`);
  }
  const { renderer, counters } = await getRenderer();
  const gl = renderer.gl;
  const placement = SKELETON_PLACEMENT[skeleton];
  const cb = `load-${skeleton}-${arm}-${runIndex}-${ Math.random().toString(36).slice(2) }`;

  const stage = new Container();
  renderer.render({ container: stage });
  gl.finish();

  const t0 = performance.now();

  if (arm === 'spine-pixi-v8') {
    const official = await loadSpineOfficial(skeleton, baseUrl, cb, 'no-store');
    const spine = createOfficialInstance(
      official.skeletonData,
      placement.animation,
      placement.x,
      placement.y,
      placement.scale,
      0,
    );
    stage.addChild(spine);
    counters.reset();
    renderer.render({ container: stage });
    gl.finish();
    const elapsed = performance.now() - t0;
    const drawCalls = counters.drawCalls;
    stage.removeChildren();
    spine.destroy({ children: true });
    stage.destroy({ children: true });
    official.dispose();
    return { skeleton, arm, ...firstFrameMetrics(arm, elapsed, drawCalls) };
  }

  const assets = await loadRigPlayModel(skeleton, baseUrl, cb, arm);
  const rig = createRigInstance(
    assets,
    placement.animation,
    placement.x,
    placement.y,
    placement.scale,
    0,
    true,
    arm,
  );
  stage.addChild(rig);
  counters.reset();
  renderer.render({ container: stage });
  gl.finish();
  const elapsed = performance.now() - t0;
  const drawCalls = counters.drawCalls;
  stage.removeChildren();
  rig.destroy({ children: true });
  stage.destroy({ children: true });
  return { skeleton, arm, ...firstFrameMetrics(arm, elapsed, drawCalls) };
}

export async function checkDrawCallMutants(baseUrl = '/bench'): Promise<DrawCallMutantResult> {
  const { renderer, counters } = await getRenderer();
  const gl = renderer.gl;

  // Mutant 1: enable per-instance RenderGroup (`renderGroup: true`) on 100 spineboy instances
  const spineboyAssets = await getCachedRigPlayModel('spineboy', baseUrl);
  const spineboyGrid = computePlacementGrid('spineboy', 100);
  const spineboyPlacement = SKELETON_PLACEMENT.spineboy;
  const stage1 = new Container();
  const rigs1: PixiRig[] = [];
  for (const slot of spineboyGrid) {
    const rig = new PixiRig(spineboyAssets, {
      ticker: null,
      autoUpdate: false,
      renderGroup: true,
    });
    rig.position.set(slot.x, slot.y);
    rig.scale.set(slot.scale);
    rig.play(spineboyPlacement.animation, { loop: true });
    rigs1.push(rig);
    stage1.addChild(rig);
  }
  counters.reset();
  renderer.render({ container: stage1 });
  gl.finish();
  const renderGroupMutantSpineboy100x = counters.drawCalls;
  stage1.removeChildren();
  for (const r of rigs1) r.destroy({ children: true });
  stage1.destroy({ children: true });

  // Mutant 2: set MeshGeometry batchMode = 'auto' on 100 raptor instances
  const raptorAssets = await getCachedRigPlayModel('raptor', baseUrl);
  const raptorGrid = computePlacementGrid('raptor', 100);
  const raptorPlacement = SKELETON_PLACEMENT.raptor;
  const stage2 = new Container();
  const rigs2: PixiRig[] = [];
  for (const slot of raptorGrid) {
    const rig = new PixiRig(raptorAssets, { ticker: null, autoUpdate: false });
    rig.renderer.meshBatchMode = 'auto';
    // Re-set existing geometries created during constructor's initial render to 'auto'
    for (const child of rig.children) {
      if ('geometry' in child && child.geometry) {
        (child.geometry as { batchMode: 'auto' | 'batch' }).batchMode = 'auto';
      }
    }
    rig.position.set(slot.x, slot.y);
    rig.scale.set(slot.scale);
    rig.play(raptorPlacement.animation, { loop: true });
    rigs2.push(rig);
    stage2.addChild(rig);
  }
  counters.reset();
  renderer.render({ container: stage2 });
  gl.finish();
  const meshBatchAutoMutantRaptor100x = counters.drawCalls;
  stage2.removeChildren();
  for (const r of rigs2) r.destroy({ children: true });
  stage2.destroy({ children: true });

  // Mutant 3: both `renderGroup: true` and `meshBatchMode = 'auto'` on 100 raptor instances (reproducing old 300 draw calls)
  const stage3 = new Container();
  const rigs3: PixiRig[] = [];
  for (const slot of raptorGrid) {
    const rig = new PixiRig(raptorAssets, {
      ticker: null,
      autoUpdate: false,
      renderGroup: true,
    });
    rig.renderer.meshBatchMode = 'auto';
    for (const child of rig.children) {
      if ('geometry' in child && child.geometry) {
        (child.geometry as { batchMode: 'auto' | 'batch' }).batchMode = 'auto';
      }
    }
    rig.position.set(slot.x, slot.y);
    rig.scale.set(slot.scale);
    rig.play(raptorPlacement.animation, { loop: true });
    rigs3.push(rig);
    stage3.addChild(rig);
  }
  counters.reset();
  renderer.render({ container: stage3 });
  gl.finish();
  const combinedMutantRaptor100x = counters.drawCalls;
  stage3.removeChildren();
  for (const r of rigs3) r.destroy({ children: true });
  stage3.destroy({ children: true });

  requireDrawCalls('renderGroupMutantSpineboy100x', renderGroupMutantSpineboy100x);
  requireDrawCalls('meshBatchAutoMutantRaptor100x', meshBatchAutoMutantRaptor100x);
  requireDrawCalls('combinedMutantRaptor100x', combinedMutantRaptor100x);
  return {
    renderGroupMutantSpineboy100x,
    meshBatchAutoMutantRaptor100x,
    combinedMutantRaptor100x,
    pass:
      renderGroupMutantSpineboy100x === 100 &&
      meshBatchAutoMutantRaptor100x === 201 &&
      combinedMutantRaptor100x === 300,
  };
}
