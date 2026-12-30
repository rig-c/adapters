import { Container, Mesh, type MeshGeometry, Sprite } from 'pixi.js';
import {
  PixiRenderer,
  readMeshScreenVertices,
  readSpriteScreenCorners,
  worldToScreenCorners,
  worldToScreenVertices,
} from '../../src/index.ts';
import { getAssets, poseAt } from './context.ts';

export interface SlotInventory {
  rigName: string;
  animation: string;
  totalSlots: number;
  regionSlots: string[];
  meshSlots: Array<{ slot: string; page: string; vertices: number; triangles: number }>;
  clippedSlots: string[];
  darkSlots: string[];
}

/**
 * Inspects a rig's unfiltered `PosedFrame` at `time` through `RigPlayer`.
 */
export async function inspectRigSlots(
  rigName: string,
  time: number,
  animationName?: string,
): Promise<SlotInventory> {
  const assets = await getAssets(rigName);
  const { animation, frame } = poseAt(assets, time, animationName);

  const regionSlots: string[] = [];
  const meshSlots: Array<{ slot: string; page: string; vertices: number; triangles: number }> = [];
  const clippedSlots: string[] = [];
  const darkSlots: string[] = [];

  for (const slot of frame.order) {
    if (slot.kind === 'region') {
      regionSlots.push(slot.slot);
    } else {
      meshSlots.push({
        slot: slot.slot,
        page: slot.page,
        vertices: slot.vertices.length / 2,
        triangles: slot.triangles.length / 3,
      });
    }
    if (slot.clip !== undefined) clippedSlots.push(slot.slot);
    if (slot.dark !== undefined) darkSlots.push(slot.slot);
  }
  return {
    rigName,
    animation,
    totalSlots: frame.order.length,
    regionSlots,
    meshSlots,
    clippedSlots,
    darkSlots,
  };
}

export interface GeometryProbeOptions {
  rigName: string;
  animation?: string;
  time: number;
  mutant?: 'none' | 'swap-order' | 'shift-corner' | 'shift-mesh-vertex';
}

export interface GeometryProbeResult {
  rigName: string;
  animation: string;
  time: number;
  childrenCount: number;
  orderCount: number;
  regionCount: number;
  meshCount: number;
  meshVertexCount: number;
  orderMatches: boolean;
  childLabels: string[];
  orderNames: string[];
  maxCornerDeltaPx: number;
  maxMeshDeltaF32Px: number;
  maxMeshDeltaF64Px: number;
  maxMeshF32QuantizationPx: number;
  maxMeshBeyondF32QuantizationPx: number;
  perSlotMaxDeltaPx: Record<string, number>;
  rootMasked: boolean;
  maskedChildSlots: string[];
}

export async function geometryProbe(options: GeometryProbeOptions): Promise<GeometryProbeResult> {
  const assets = await getAssets(options.rigName);
  const { animation, frame } = poseAt(assets, options.time, options.animation);

  const stage = new Container();
  const root = new Container();
  root.position.set(280, 360);
  stage.addChild(root);
  stage.getGlobalTransform(stage.worldTransform, false);
  root.getGlobalTransform(root.worldTransform, false);

  const pixiRenderer = new PixiRenderer(root, assets);
  pixiRenderer.render(frame);

  if (options.mutant === 'swap-order' && root.children.length >= 2) {
    const regionIndices: number[] = [];
    for (let i = 0; i < root.children.length; i++) {
      if (root.children[i] instanceof Sprite) regionIndices.push(i);
    }
    if (regionIndices.length >= 2) {
      root.swapChildren(root.children[regionIndices[0]], root.children[regionIndices[1]]);
    } else {
      root.swapChildren(root.children[0], root.children[1]);
    }
  } else if (options.mutant === 'shift-corner') {
    const firstRegionIdx = frame.order.findIndex((s) => s.kind === 'region');
    if (firstRegionIdx >= 0) {
      const sprite = root.children[firstRegionIdx] as Sprite;
      sprite.x += 1e-3;
      sprite.getGlobalTransform(sprite.worldTransform, false);
    }
  } else if (options.mutant === 'shift-mesh-vertex') {
    const firstMeshIdx = frame.order.findIndex((s) => s.kind === 'mesh');
    if (firstMeshIdx >= 0) {
      const mesh = root.children[firstMeshIdx] as Mesh<MeshGeometry>;
      mesh.geometry.positions[0] += 1e-3;
    }
  }

  const childLabels = root.children.map((c) => c.label);
  const orderNames = frame.order.map((s) => s.slot);
  const orderMatches =
    childLabels.length === orderNames.length &&
    childLabels.every((label, i) => label === orderNames[i]);

  let maxCornerDeltaPx = 0;
  let maxMeshDeltaF32Px = 0;
  let maxMeshDeltaF64Px = 0;
  let maxMeshF32QuantizationPx = 0;
  let maxMeshBeyondF32QuantizationPx = 0;
  let regionCount = 0;
  let meshCount = 0;
  let meshVertexCount = 0;
  const perSlotMaxDeltaPx: Record<string, number> = {};
  const maskedChildSlots: string[] = [];

  const count = Math.min(root.children.length, frame.order.length);
  for (let i = 0; i < count; i++) {
    const child = root.children[i];
    const slot = frame.order[i];
    if (child.mask) {
      maskedChildSlots.push(slot.slot);
    }
    if (slot.kind === 'region') {
      regionCount++;
      if (!(child instanceof Sprite)) continue;
      const actual = readSpriteScreenCorners(child);
      const expected = worldToScreenCorners(slot.corners, root);
      let slotMax = 0;
      for (let k = 0; k < 8; k++) {
        const delta = Math.abs(actual[k] - expected[k]);
        if (delta > slotMax) slotMax = delta;
        if (delta > maxCornerDeltaPx) maxCornerDeltaPx = delta;
      }
      perSlotMaxDeltaPx[slot.slot] = slotMax;
    } else {
      meshCount++;
      meshVertexCount += slot.vertices.length / 2;
      if (!(child instanceof Mesh)) continue;
      const mesh = child as Mesh<MeshGeometry>;
      const actual = readMeshScreenVertices(mesh);
      const expectedF32 = worldToScreenVertices(slot.vertices, root, true);
      const expectedF64 = worldToScreenVertices(slot.vertices, root, false);
      let slotMaxF32 = 0;
      for (let k = 0; k < actual.length; k++) {
        const deltaF32 = Math.abs(actual[k] - expectedF32[k]);
        const deltaF64 = Math.abs(actual[k] - expectedF64[k]);
        const quant = Math.abs(expectedF64[k] - expectedF32[k]);
        const beyondQuant = Math.abs(deltaF64 - quant);
        if (deltaF32 > slotMaxF32) slotMaxF32 = deltaF32;
        if (deltaF32 > maxMeshDeltaF32Px) maxMeshDeltaF32Px = deltaF32;
        if (deltaF64 > maxMeshDeltaF64Px) maxMeshDeltaF64Px = deltaF64;
        if (quant > maxMeshF32QuantizationPx) maxMeshF32QuantizationPx = quant;
        if (beyondQuant > maxMeshBeyondF32QuantizationPx) {
          maxMeshBeyondF32QuantizationPx = beyondQuant;
        }
      }
      perSlotMaxDeltaPx[slot.slot] = slotMaxF32;
    }
  }

  const rootMasked = Boolean(root.mask);

  pixiRenderer.dispose();
  stage.destroy({ children: true });

  return {
    rigName: options.rigName,
    animation,
    time: options.time,
    childrenCount: childLabels.length,
    orderCount: orderNames.length,
    regionCount,
    meshCount,
    meshVertexCount,
    orderMatches,
    childLabels,
    orderNames,
    maxCornerDeltaPx,
    maxMeshDeltaF32Px,
    maxMeshDeltaF64Px,
    maxMeshF32QuantizationPx,
    maxMeshBeyondF32QuantizationPx,
    perSlotMaxDeltaPx,
    rootMasked,
    maskedChildSlots,
  };
}
