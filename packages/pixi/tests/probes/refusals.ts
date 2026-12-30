import { type ModelAssets, type PosedFrame, type PosedMesh, type PosedRegion, type PosedSlot } from '@rig-c/play';
import { Container, Mesh, type MeshGeometry } from 'pixi.js';
import { PixiRenderer, PixiRig } from '../../src/index.ts';
import { getAssets, poseAt, readBoneNames } from './context.ts';

export interface RefusalCaseResult {
  name: string;
  threw: boolean;
  message: string;
  childrenAfterThrow: number;
}

export async function refusalProbe(): Promise<RefusalCaseResult[]> {
  const walkAssets = await getAssets('walk');
  const figureAssets = await getAssets('figure');

  const walkSample = poseAt(walkAssets, 0.5);
  const figureSample = poseAt(figureAssets, 0.5, 'walk');

  const results: RefusalCaseResult[] = [];

  const runCase = (
    name: string,
    assets: ModelAssets,
    frame: PosedFrame,
    preRenderFrame?: PosedFrame,
  ): void => {
    const root = new Container();
    const renderer = new PixiRenderer(root, assets);
    if (preRenderFrame) {
      renderer.render(preRenderFrame);
    }
    let threw = false;
    let message = '';
    try {
      renderer.render(frame);
    } catch (err) {
      threw = true;
      message = err instanceof Error ? err.message : String(err);
    }
    const childrenAfterThrow = root.children.length;
    renderer.dispose();
    root.destroy({ children: true });
    results.push({ name, threw, message, childrenAfterThrow });
  };

  const baseRegion = walkSample.frame.order[3] as PosedRegion;
  const baseMesh = figureSample.frame.order.find((s): s is PosedMesh => s.kind === 'mesh')!;

  // Case 1: missing page in assets.pageImages
  {
    const pagesCopy = new Map(walkAssets.pageImages);
    pagesCopy.delete(baseRegion.page);
    const brokenAssets: ModelAssets = {
      ...walkAssets,
      pageImages: pagesCopy,
    };
    runCase('missing-page', brokenAssets, walkSample.frame);
  }

  // Case 2: clip polygon with fewer than 3 vertices (< 6 coordinates)
  {
    const badClipSlot: PosedSlot = {
      ...baseRegion,
      slot: 'clip_too_short_slot',
      clip: {
        polygon: [0, 0, 100, 0],
        inverse: false,
        convex: true,
      },
    };
    runCase('clip-too-short', walkAssets, { order: [badClipSlot] }, walkSample.frame);
  }

  // Case 3: self-crossing (bowtie) clip polygon refused by clipShapeOf
  {
    const crossingClipSlot: PosedSlot = {
      ...baseRegion,
      slot: 'clip_bowtie_slot',
      clip: {
        polygon: [0, 0, 100, 100, 100, 0, 0, 100],
        inverse: false,
        convex: false,
      },
    };
    runCase('clip-self-crossing', walkAssets, { order: [crossingClipSlot] }, walkSample.frame);
  }

  // Case 4: collinear clip polygon (every vertex on one line)
  {
    const collinearClipSlot: PosedSlot = {
      ...baseRegion,
      slot: 'clip_collinear_slot',
      clip: {
        polygon: [0, 0, 50, 50, 100, 100],
        inverse: false,
        convex: true,
      },
    };
    runCase('clip-collinear', walkAssets, { order: [collinearClipSlot] }, walkSample.frame);
  }

  // Case 5: repeated-vertex non-convex clip polygon
  {
    const repeatedClipSlot: PosedSlot = {
      ...baseRegion,
      slot: 'clip_repeated_vertex_slot',
      clip: {
        polygon: [0, 0, 100, 0, 50, 50, 100, 0, 0, 100],
        inverse: false,
        convex: false,
      },
    };
    runCase('clip-repeated-vertices', walkAssets, { order: [repeatedClipSlot] }, walkSample.frame);
  }

  // Case 5b: concave (dart/L-shape) clip polygon marked convex: true
  {
    const nonConvexMarkedConvexSlot: PosedSlot = {
      ...baseRegion,
      slot: 'clip_nonconvex_marked_convex_slot',
      clip: {
        polygon: [0, 0, 100, 0, 30, 30, 0, 100],
        inverse: false,
        convex: true,
      },
    };
    runCase(
      'clip-nonconvex-marked-convex',
      walkAssets,
      { order: [nonConvexMarkedConvexSlot] },
      walkSample.frame,
    );
  }

  // Case 6: mesh slot with out-of-range triangle index
  {
    const badTriMesh: PosedMesh = {
      ...baseMesh,
      slot: 'broken_mesh_tris',
      triangles: [0, 1, 9999],
    };
    runCase('mesh-bad-triangles', figureAssets, { order: [badTriMesh] }, figureSample.frame);
  }

  // Case 7: mesh slot with mismatched uvs length
  {
    const badUvMesh: PosedMesh = {
      ...baseMesh,
      slot: 'broken_mesh_uvs',
      uvs: [0, 0, 1, 0],
    };
    runCase('mesh-uv-mismatch', figureAssets, { order: [badUvMesh] });
  }

  // Case 8: slot with malformed dark tint
  {
    const badDarkSlot: PosedSlot = {
      ...baseRegion,
      slot: 'bad_dark_slot',
      dark: [0.2, Number.NaN, 0.4],
    };
    runCase('invalid-dark', walkAssets, { order: [badDarkSlot] });
  }

  // Case 9: slot with unknown blend mode
  {
    const badBlendSlot = {
      ...baseRegion,
      slot: 'bad_blend_slot',
      blend: 'Subtract' as unknown as PosedRegion['blend'],
    };
    runCase('invalid-blend', walkAssets, { order: [badBlendSlot] });
  }

  // Case 10: slot with unknown kind
  {
    const badKindSlot = {
      ...baseRegion,
      slot: 'bad_kind_slot',
      kind: 'point' as unknown as PosedRegion['kind'],
    };
    runCase('invalid-kind', walkAssets, { order: [badKindSlot] });
  }

  return results;
}

export interface PixiRigRefusalAndFreezeResult {
  refusals: Array<{ name: string; threw: boolean; message: string }>;
  frozenAssetsLifecycleSucceeded: boolean;
  defaultRenderGroupFalse: boolean;
  optInRenderGroupTrue: boolean;
  clippedRenderGroupTrue: boolean;
  unclippedAfterClipRenderGroupFalse: boolean;
  inPlaceMutatedVerticesUpdated: boolean;
  allMeshGeometriesBatchMode: boolean;
}

export async function pixiRigRefusalAndFreezeProbe(): Promise<PixiRigRefusalAndFreezeResult> {
  const walkAssets = await getAssets('walk');
  const flexAssets = await getAssets('flex');
  const figureAssets = await getAssets('figure');
  const refusals: Array<{ name: string; threw: boolean; message: string }> = [];

  const capture = (name: string, fn: () => void): void => {
    let threw = false;
    let message = '';
    try {
      fn();
    } catch (err) {
      threw = true;
      message = err instanceof Error ? err.message : String(err);
    }
    refusals.push({ name, threw, message });
  };

  capture('invalid-assets', () => {
    new PixiRig(null as unknown as ModelAssets);
  });

  capture('invalid-initial-timescale', () => {
    new PixiRig(walkAssets, { timescale: -1 });
  });

  capture('invalid-render-group', () => {
    new PixiRig(walkAssets, { renderGroup: 'yes' as unknown as boolean });
  });

  const rig = new PixiRig(walkAssets, { ticker: null, autoUpdate: false });

  capture('unknown-animation', () => {
    rig.play('nonexistent_animation_xyz');
  });

  capture('empty-animation-name', () => {
    rig.play('');
  });

  capture('unknown-bone', () => {
    rig.bone('nonexistent_bone_xyz');
  });

  capture('empty-bone-name', () => {
    rig.bone('');
  });

  capture('negative-dt', () => {
    rig.advance(-0.016);
  });

  capture('nan-dt', () => {
    rig.advance(Number.NaN);
  });

  capture('nan-seek', () => {
    rig.seek(Number.NaN);
  });

  capture('negative-timescale-setter', () => {
    rig.timescale = -0.5;
  });

  rig.destroy();

  capture('play-after-destroy', () => {
    rig.play('walk');
  });

  capture('advance-after-destroy', () => {
    rig.advance(0.016);
  });

  capture('seek-after-destroy', () => {
    rig.seek(0.2);
  });

  capture('bone-after-destroy', () => {
    rig.bone('root');
  });

  capture('bounds-after-destroy', () => {
    rig.bounds();
  });

  // Verify that running a full PixiRig lifecycle over frozen ModelAssets and frozen PosedFrames mutates nothing.
  let frozenAssetsLifecycleSucceeded = false;
  const frozenAssets: ModelAssets = Object.freeze({
    ...walkAssets,
    document: Object.freeze({ ...walkAssets.document }),
  });
  const frozenRig = new PixiRig(frozenAssets, { ticker: null, autoUpdate: false });
  frozenRig.play('walk');
  frozenRig.advance(1 / 60);
  frozenRig.seek(0.4);
  const boneNames = readBoneNames(frozenRig);
  const frame = frozenRig.drawnFrame();
  Object.freeze(frame);
  Object.freeze(frame.order);
  for (const slot of frame.order) {
    Object.freeze(slot);
    if (slot.kind === 'region') {
      Object.freeze(slot.corners);
    } else {
      Object.freeze(slot.vertices);
    }
  }
  frozenRig.renderer.render(frame);
  const b = frozenRig.bounds();
  const rootBone = frozenRig.bone(boneNames[0] ?? 'root');
  const defaultRenderGroupFalse = frozenRig.isRenderGroup === false;
  frozenRig.destroy();
  if (b !== null && Number.isFinite(rootBone.x) && Number.isFinite(rootBone.y)) {
    frozenAssetsLifecycleSucceeded = true;
  }

  const optInRig = new PixiRig(walkAssets, {
    ticker: null,
    autoUpdate: false,
    renderGroup: true,
  });
  const optInRenderGroupTrue = optInRig.isRenderGroup === true;
  optInRig.destroy();

  const flexRig = new PixiRig(flexAssets, { ticker: null, autoUpdate: false });
  flexRig.play('wave');
  const allMeshGeometriesBatchMode =
    flexRig.isRenderGroup === false &&
    flexRig.children.every((child) => {
      if (child instanceof Mesh) {
        return child.geometry.batchMode === 'batch';
      }
      return true;
    });
  // Verify in-place mutation of an existing PosedMesh.vertices array still updates MeshGeometry.positions
  const mutableFrame = flexRig.drawnFrame();
  const meshSlot = mutableFrame.order.find((s): s is PosedMesh => s.kind === 'mesh');
  let inPlaceMutatedVerticesUpdated = false;
  if (meshSlot) {
    const mutableVerts = [...meshSlot.vertices];
    const clonedSlot: PosedMesh = { ...meshSlot, vertices: mutableVerts };
    const customFrame: PosedFrame = {
      ...mutableFrame,
      order: mutableFrame.order.map((s) => (s === meshSlot ? clonedSlot : s)),
    };
    flexRig.renderer.render(customFrame);
    const uploadsBefore = flexRig.renderer.positionUploadCount;
    mutableVerts[0] = mutableVerts[0]! + 12.5;
    flexRig.renderer.render(customFrame);
    const uploadsAfter = flexRig.renderer.positionUploadCount;
    const meshView = flexRig.children.find(
      (c): c is Mesh<MeshGeometry> => c instanceof Mesh && c.label === meshSlot.slot,
    );
    inPlaceMutatedVerticesUpdated =
      uploadsAfter === uploadsBefore + 1 &&
      meshView !== undefined &&
      meshView.geometry.positions[0] === Math.fround(mutableVerts[0]!);
  }
  flexRig.destroy();

  const clippedRig = new PixiRig(figureAssets, { ticker: null, autoUpdate: false });
  clippedRig.play('mask');
  const clippedRenderGroupTrue = clippedRig.isRenderGroup === true;
  clippedRig.play('walk');
  const unclippedAfterClipRenderGroupFalse = clippedRig.isRenderGroup === false;
  clippedRig.destroy();

  return {
    refusals,
    frozenAssetsLifecycleSucceeded,
    defaultRenderGroupFalse,
    optInRenderGroupTrue,
    clippedRenderGroupTrue,
    unclippedAfterClipRenderGroupFalse,
    inPlaceMutatedVerticesUpdated,
    allMeshGeometriesBatchMode,
  };
}
