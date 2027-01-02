import {
  clamp01,
  type DrawSlot,
  numberOffset,
  numberSource,
} from '@rig-c/adapters-shared';
import type { BlendMode, LiveNumbers, PosedSlot } from '@rig-c/play';
import { FrameSubmitter, regionTriangles, type SlotView } from './mesh.ts';
import { BLEND_PHASER, rgb } from './validation.ts';
import Phaser from 'phaser';

function sameFactors(a: readonly number[] | undefined, b: readonly number[]): boolean {
  return a !== undefined && a.length === b.length && a[0] === b[0] && a[1] === b[1] && a[2] === b[2] && a[3] === b[3];
}

const engineBlendModes = new WeakMap<Phaser.Renderer.WebGL.WebGLRenderer, Record<BlendMode, number>>();
export function blendModesFor(renderer: Phaser.Renderer.WebGL.WebGLRenderer): Record<BlendMode, number> {
  const cached = engineBlendModes.get(renderer);
  if (cached) return cached;
  const presets: Record<BlendMode, number> = {
    Normal: Phaser.BlendModes.NORMAL,
    Additive: Phaser.BlendModes.ADD,
    Multiply: Phaser.BlendModes.MULTIPLY,
    Screen: Phaser.BlendModes.SCREEN,
  };
  const modes = { ...presets };
  for (const blend of Object.keys(presets) as BlendMode[]) {
    const factors = [...BLEND_PHASER[blend]];
    const preset = renderer.blendModes[presets[blend]].func;
    if (sameFactors(preset, factors)) continue;
    // In 4.2.1 addBlendMode's returned index precedes its appended entry. Read
    // the actual new slot, verify it, and use updateBlendMode for four factors.
    const index = renderer.blendModes.length;
    renderer.addBlendMode(factors, renderer.gl.FUNC_ADD);
    renderer.updateBlendMode(index, factors, renderer.gl.FUNC_ADD);
    if (renderer.blendModes.length !== index + 1 || !sameFactors(renderer.blendModes[index].func, factors)) {
      throw new Error(`PhaserRenderer: blend "${blend}" registration at ${index} did not retain factors ${factors.join(',')} (expected native four-factor mode)`);
    }
    modes[blend] = index;
  }
  // Modes belong to the engine, not a rig: removing one would splice indices
  // used by other scene objects. One registry per engine lives until teardown.
  engineBlendModes.set(renderer, modes);
  return modes;
}

export interface SlotRow {
  name: string;
  page: string;
  detail: string;
  image: HTMLImageElement;
  pageKey?: string;
  view?: SlotView;
  immutableUV: boolean;
  immutableIndex: boolean;
  reuseUV: boolean;
  reuseIndex: boolean;
  live: boolean;
  coordSource?: LiveNumbers;
  coordOffset: number;
  coordCount: number;
}

export interface ClipPlan { inverse: boolean; points: Phaser.Math.Vector2[] }

// Compare the validated screen polygon, including any hull conversion. The
// original clip can change in place even while multiple slots share it.
export function sameClip(a?: ClipPlan, b?: ClipPlan): boolean {
  if (a === b) return true;
  if (!a || !b || a.inverse !== b.inverse || a.points.length !== b.points.length) return false;
  for (let i = 0; i < a.points.length; i++) {
    if (a.points[i].x !== b.points[i].x || a.points[i].y !== b.points[i].y) return false;
  }
  return true;
}

export function updateView(
  view: SlotView,
  slot: DrawSlot | PosedSlot,
  row: SlotRow,
  indexed: boolean,
  submitter: FrameSubmitter,
  blend: Phaser.BlendModes,
): void {
  const source = row.coordSource!;
  row.coordSource = undefined;
  const offset = row.coordOffset;
  const count = row.coordCount;
  const vertices = view.vertices;
  let uvChanged = vertices.length !== count * 2;
  if (uvChanged) vertices.length = count * 2;
  for (let i = offset, out = 0; i < offset + count; i += 2, out += 4) {
    const x = source[i], y = -source[i + 1];
    if (vertices[out] !== x) vertices[out] = x;
    if (vertices[out + 1] !== y) vertices[out + 1] = y;
  }

  // Mutable arrays can change in place. Compare with the owned native view
  // before overwriting it, including changes that preserve the vertex count.
  if (!row.reuseUV) {
    const uvs = slot.uvs;
    for (let i = 0, out = 2; i < count; i += 2, out += 4) {
      const u = uvs[i], v = uvs[i + 1];
      if (vertices[out] !== u || vertices[out + 1] !== v) {
        vertices[out] = u; vertices[out + 1] = v;
        uvChanged = true;
      }
    }
  }
  let indexChanged = false;
  if (!row.reuseIndex) {
    const triangles = slot.kind === 'region' ? regionTriangles : slot.triangles;
    const triLength = triangles.length;
    const indices = view.indices;
    const length = triLength / 3 * 4;
    indexChanged = indices.length !== length;
    if (indexChanged) indices.length = length;
    for (let i = 0, out = 0; i < triLength; i += 3, out += 4) {
      const a = triangles[i], b = triangles[i + 1], c = triangles[i + 2];
      if (indices[out] !== a || indices[out + 1] !== b || indices[out + 2] !== c) {
        indices[out] = a; indices[out + 1] = b; indices[out + 2] = c; indices[out + 3] = 0;
        indexChanged = true;
      }
    }
  }
  if (slot.kind === 'region') {
    if (!view.useOrderedIndices || indexChanged) view.buildOrderedIndices(2, true);
  } else if (view.useOrderedIndices) {
    view.useOrderedIndices = false;
    view.indicesOrdered = null;
  }
  submitter.syncBuffers(view, slot, uvChanged, indexChanged);
  const tint = numberSource(slot.tint), start = numberOffset(slot.tint);
  const r = tint[start], g = tint[start + 1], b = tint[start + 2], a = tint[start + 3];
  const light = view.slotLight;
  if (light[0] !== r || light[1] !== g || light[2] !== b) {
    light[0] = r; light[1] = g; light[2] = b;
  }
  const dark = slot.dark;
  const d0 = dark ? dark[0] : 0;
  const d1 = dark ? dark[1] : 0;
  const d2 = dark ? dark[2] : 0;
  const viewDark = view.slotDark;
  if (viewDark[0] !== d0 || viewDark[1] !== d1 || viewDark[2] !== d2) {
    viewDark[0] = d0; viewDark[1] = d1; viewDark[2] = d2;
  }
  if (!indexed) {
    view.posedSlot = slot as PosedSlot;
  } else {
    const prior = view.posedSlot;
    if (!row.live || !prior || prior.page !== slot.page || prior.pma !== slot.pma || prior.kind !== slot.kind ||
        prior.blend !== slot.blend || (prior.kind === 'region' && slot.kind === 'region' && prior.region !== slot.region)) {
      const tintCopy: PosedSlot['tint'] = [r, g, b, a];
      const common = { slot: slot.slot, z: 0, page: slot.page, pma: slot.pma, blend: slot.blend, uvs: [], tint: tintCopy };
      view.posedSlot = slot.kind === 'region'
        ? { ...common, kind: 'region', region: slot.region, corners: [] }
        : { ...common, kind: 'mesh', vertices: [], triangles: [], sequence: 0 };
    } else {
      const values = prior.tint;
      if (values[0] !== r || values[1] !== g || values[2] !== b || values[3] !== a) {
        values[0] = r; values[1] = g; values[2] = b; values[3] = a;
      }
    }
  }
  row.live = indexed;
  const color = rgb(r, g, b), alpha = clamp01(a);
  if (view.tint !== color) view.tint = color;
  if (view.alpha !== alpha) view.setAlpha(alpha);
  if (view.blendMode !== blend) view.setBlendMode(blend);
}

/** Read native Mesh2D vertices through its native Float32 world matrix. */
export function readRegionScreenCorners(view: Phaser.GameObjects.Mesh2D): number[] {
  if (view.isDestroyed) throw new Error(`PhaserRenderer: slot "${view.name}" has a destroyed view (expected a live mesh)`);
  const matrix = view.getWorldTransformMatrix();
  const result: number[] = [];
  const point = { x: 0, y: 0 };
  for (let i = 0; i < view.vertices.length; i += 4) {
    matrix.transformPoint(view.vertices[i], view.vertices[i + 1], point);
    if (!Number.isFinite(point.x) || !Number.isFinite(point.y)) {
      throw new Error(`PhaserRenderer: slot "${view.name}" transformed vertex ${i / 4} to (${point.x}, ${point.y}) (expected finite screen coordinates)`);
    }
    result.push(point.x, point.y);
  }
  return result;
}
