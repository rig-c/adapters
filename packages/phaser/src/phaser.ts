import { retainPage, releasePage, type RetainedPage } from './pages.ts';
import {
  clamp01,
  type DrawClip,
  type DrawNumbers,
  type DrawSlot,
  isImmutableSpan,
  LiveDrawViews,
  numberCount,
  numberOffset,
  numberSource,
  RetainedRuntimeFrame,
} from '@rig-c/adapters-shared';
import type { BlendMode, LiveFrame, ModelAssets, PosedClip, PosedFrame, PosedSlot } from '@rig-c/play';
import { FrameSubmitter, regionTriangles, type SlotView } from './mesh.ts';
import { clipPoints, createClipPair, type ClipPair } from './clip.ts';
import Phaser from 'phaser';

/**
 * PosedFrame's premultiplied-output factors: srcRGB, dstRGB, srcAlpha, dstAlpha.
 * GL constants: ONE=1, ONE_MINUS_SRC_ALPHA=771, DST_COLOR=774,
 * ONE_MINUS_SRC_COLOR=769. Phaser's ADD preset uses DST_ALPHA for destination
 * instead of ONE; MULTIPLY uses DST_COLOR for source alpha instead of ONE.
 * Reuse a native preset only when its four factors match this contract.
 */
export const BLEND_PHASER: Readonly<Record<BlendMode, readonly [number, number, number, number]>> = {
  Normal: [1, 771, 1, 771],
  Additive: [1, 1, 1, 1],
  Multiply: [774, 771, 1, 771],
  Screen: [1, 769, 1, 769],
};

const engineBlendModes = new WeakMap<Phaser.Renderer.WebGL.WebGLRenderer, Record<BlendMode, number>>();
function blendModesFor(renderer: Phaser.Renderer.WebGL.WebGLRenderer): Record<BlendMode, number> {
  const cached = engineBlendModes.get(renderer);
  if (cached) return cached;
  const presets: Record<BlendMode, number> = { Normal: Phaser.BlendModes.NORMAL, Additive: Phaser.BlendModes.ADD, Multiply: Phaser.BlendModes.MULTIPLY, Screen: Phaser.BlendModes.SCREEN };
  const modes = { ...presets };
  for (const blend of Object.keys(presets) as BlendMode[]) {
    const factors = [...BLEND_PHASER[blend]];
    const preset = renderer.blendModes[presets[blend]].func;
    if (JSON.stringify(preset) === JSON.stringify(factors)) continue;
    // In 4.2.1 addBlendMode's returned index precedes its appended entry. Read
    // the actual new slot, verify it, and use updateBlendMode for four factors.
    const index = renderer.blendModes.length;
    renderer.addBlendMode(factors, renderer.gl.FUNC_ADD);
    renderer.updateBlendMode(index, factors, renderer.gl.FUNC_ADD);
    if (renderer.blendModes.length !== index + 1 || JSON.stringify(renderer.blendModes[index].func) !== JSON.stringify(factors)) {
      throw new Error(`PhaserRenderer: blend "${blend}" registration at ${index} did not retain factors ${factors.join(',')} (expected native four-factor mode)`);
    }
    modes[blend] = index;
  }
  // Modes belong to the engine, not a rig: removing one would splice indices
  // used by other scene objects. One registry per engine lives until teardown.
  engineBlendModes.set(renderer, modes);
  return modes;
}

/** Phaser's native tint is RGB8; opacity remains the object's scalar alpha. */
export function tintToPhaser(tint: readonly [number, number, number, number]): { color: number; alpha: number } {
  assertFiniteValues(tint, 4, 'tint', 'tintToPhaser', false);
  return { color: rgb(tint[0], tint[1], tint[2]), alpha: clamp01(tint[3]) };
}

function rgb(r: number, g: number, b: number): number {
  return (Math.round(clamp01(r) * 255) << 16) | (Math.round(clamp01(g) * 255) << 8) | Math.round(clamp01(b) * 255);
}

/** The actual native scene object, including its inspectable GPU wrappers. */
export type PhaserRegionView = SlotView;

function assertFiniteValues(values: DrawNumbers, expectedLength: number, field: string, detail: string, indexed: boolean): void {
  const source = numberSource(values), offset = numberOffset(values), count = numberCount(values);
  if ((!indexed && !Array.isArray(values)) || count !== expectedLength) {
    const actualLength = Array.isArray(values) || indexed ? count : undefined;
    throw new Error(`${detail} has invalid ${field} length ${actualLength} (expected ${expectedLength})`);
  }
  for (let i = 0; i < count; i++) {
    const value = source[offset + i];
    if (!Number.isFinite(value)) throw new Error(`${detail} has non-finite ${field}[${i}]=${value} (expected finite number)`);
  }
}

interface SlotRow {
  name: string;
  image: HTMLImageElement;
  view?: SlotView;
  immutableUV: boolean;
  immutableIndex: boolean;
  reuseUV: boolean;
  reuseIndex: boolean;
  live: boolean;
}

interface ClipPlan { key: string; points: Phaser.Math.Vector2[] }

function updateView(view: SlotView, slot: DrawSlot | PosedSlot, row: SlotRow, indexed: boolean,
  submitter: FrameSubmitter, blend: Phaser.BlendModes): void {
  const coords = slot.kind === 'region' ? slot.corners : slot.vertices;
  const source = numberSource(coords), offset = numberOffset(coords), count = numberCount(coords);
  const vertices = view.vertices;
  let uvChanged = vertices.length !== count * 2;
  if (uvChanged) vertices.length = count * 2;
  if (source instanceof Float64Array) {
    for (let i = offset, out = 0; i < offset + count; i += 2, out += 4) {
      vertices[out] = source[i];
      vertices[out + 1] = -source[i + 1];
    }
  } else {
    for (let i = 0; i < count; i += 2) {
      vertices[i * 2] = source[offset + i];
      vertices[i * 2 + 1] = -source[offset + i + 1];
    }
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
    const indices = view.indices;
    const length = triangles.length / 3 * 4;
    indexChanged = indices.length !== length;
    if (indexChanged) indices.length = length;
    for (let i = 0, out = 0; i < triangles.length; i += 3, out += 4) {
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
  for (let i = 0; i < 3; i++) {
    const value = slot.dark?.[i] ?? 0;
    if (view.slotDark[i] !== value) view.slotDark[i] = value;
  }
  if (!indexed) {
    view.posedSlot = slot as PosedSlot;
  } else {
    const prior = view.posedSlot;
    if (!row.live || !prior || prior.page !== slot.page || prior.pma !== slot.pma || prior.kind !== slot.kind ||
        prior.blend !== slot.blend || (prior.kind === 'region' && slot.kind === 'region' && prior.region !== slot.region)) {
      const tint: PosedSlot['tint'] = [r, g, b, a];
      const common = { slot: slot.slot, z: 0, page: slot.page, pma: slot.pma, blend: slot.blend, uvs: [], tint };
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

/** Native PosedFrame drawing. The caller owns its container, scene and assets. */
export class PhaserRenderer {
  private readonly textures = [new Map<HTMLImageElement, RetainedPage>(), new Map<HTMLImageElement, RetainedPage>()];
  private readonly rows: SlotRow[] = [];
  private readonly display: Phaser.GameObjects.GameObject[] = [];
  private placed = false;
  private readonly views = new Map<string, SlotView>();
  private readonly submitter: FrameSubmitter;
  private readonly blendModes: Record<BlendMode, number>;
  private readonly native: Phaser.Renderer.WebGL.WebGLRenderer;
  private readonly liveViews = new LiveDrawViews('PhaserRenderer');
  private readonly retainedRuntimeFrame = new RetainedRuntimeFrame('PhaserRenderer');
  private clips: Array<ClipPair & { key: string }> = [];
  private disposed = false;
  private accepted: PosedFrame | null = null;
  private hasRetained = false;
  get drawnFrame(): PosedFrame | null {
    if (this.accepted) return this.accepted;
    if (!this.hasRetained) return null;
    this.accepted = this.retainedRuntimeFrame.snapshot();
    return this.accepted;
  }
  get alwaysReuploadGeometry(): boolean { return this.submitter.alwaysReuploadGeometry; }
  set alwaysReuploadGeometry(value: boolean) { this.submitter.alwaysReuploadGeometry = value; }

  constructor(readonly container: Phaser.GameObjects.Container, readonly assets: ModelAssets) {
    const native = container.scene.sys.game.renderer;
    if (!(native instanceof Phaser.Renderer.WebGL.WebGLRenderer)) throw new Error('PhaserRenderer: scene renderer must be Phaser WebGLRenderer (found Canvas or HEADLESS)');
    this.native = native;
    this.submitter = new FrameSubmitter(native);
    this.blendModes = blendModesFor(native);
    this.retainedRuntimeFrame.liveFrameChecks = false;
  }

  private pageTextureFor(image: HTMLImageElement, pma: boolean): string {
    const pages = this.textures[pma ? 1 : 0];
    let entry = pages.get(image);
    if (!entry) {
      entry = retainPage(this.native, this.container.scene.textures, image, pma, this);
      pages.set(image, entry);
    }
    return entry.texture.key;
  }

  render(frame: PosedFrame | LiveFrame): void {
    if (this.disposed) throw new Error('PhaserRenderer: render called after dispose (expected a live renderer)');
    if (!frame || typeof frame !== 'object') throw new Error('PhaserRenderer: invalid frame.order (expected PosedFrame array)');
    if ('order' in frame) {
      if (!Array.isArray(frame.order)) throw new Error('PhaserRenderer: invalid frame.order (expected PosedFrame array)');
      this.renderOrder(frame.order, false);
      this.accepted = frame;
      this.hasRetained = false;
      return;
    }
    try {
      this.renderOrder(this.liveViews.read(frame), true);
      this.retainedRuntimeFrame.capture(frame);
      this.accepted = null;
      this.hasRetained = true;
    } finally {
      this.liveViews.release();
    }
  }

  private renderOrder(order: readonly (PosedSlot | DrawSlot)[], indexed: boolean): void {
    const rows = this.rows;
    let stable = this.placed && rows.length === order.length;
    this.placed = false;
    for (let i = 0; stable && i < order.length; i++) stable = rows[i].name === order[i].slot;
    const names = stable ? null : new Set<string>();
    let plans: Map<PosedClip | DrawClip, ClipPlan> | undefined;
    // Refuse malformed data before touching the previous accepted scene.
    for (let n = 0; n < order.length; n++) {
      const slot = order[n];
      const detail = `PhaserRenderer: slot "${slot.slot}" on page "${slot.page}"`;
      if (names?.has(slot.slot)) throw new Error(`${detail} repeats a slot name (expected unique names)`);
      names?.add(slot.slot);
      if (slot.kind !== 'region' && slot.kind !== 'mesh') throw new Error(`${detail} has unsupported kind "${String((slot as {kind:unknown}).kind)}" (expected region or mesh)`);
      if (typeof slot.pma !== 'boolean') throw new Error(`${detail} has invalid pma=${String(slot.pma)} (expected boolean)`);
      const image = this.assets.pageImages.get(slot.page);
      if (!image) throw new Error(`${detail} is missing from assets.pageImages (expected loaded page)`);
      if (!(image.naturalWidth > 0 && image.naturalHeight > 0)) {
        throw new Error(`${detail} has naturalWidth=${image.naturalWidth} naturalHeight=${image.naturalHeight} (expected decoded page with positive dimensions)`);
      }
      const coords = slot.kind === 'region' ? slot.corners : slot.vertices;
      const coordCount = numberCount(coords);
      if ((!indexed && !Array.isArray(coords)) || coordCount < 6 || coordCount % 2 !== 0 || (slot.kind === 'region' && coordCount !== 8)) throw new Error(`${detail} has invalid geometry (expected four region corners or finite mesh x/y pairs)`);
      if (coordCount / 2 > 65535) throw new Error(`${detail} has ${coordCount / 2} vertices (expected at most 65535 (maximum index 65534; 65535 is primitive restart) for native UNSIGNED_SHORT elements)`);
      assertFiniteValues(coords, coordCount, 'vertices', detail, indexed);
      const row: SlotRow = rows[n] ??= {
        name: slot.slot, image, immutableUV: false, immutableIndex: false, reuseUV: false, reuseIndex: false, live: false,
      };
      if (!stable) {
        row.name = slot.slot;
        row.view = this.views.get(slot.slot);
        row.live = false;
      }
      row.image = image;
      const priorView = row.view;
      const priorBuffers = priorView?.slotBuffers;
      const sameVertexCount = !this.alwaysReuploadGeometry && priorView !== undefined && priorView.vertices.length === coordCount * 2;
      row.reuseUV = stable && sameVertexCount && row.immutableUV && priorBuffers?.uvs === slot.uvs && isImmutableSpan(slot.uvs, indexed);
      if (!row.reuseUV) {
        assertFiniteValues(slot.uvs, coordCount, 'uvs', detail, indexed);
        row.immutableUV = isImmutableSpan(slot.uvs, indexed);
      }
      assertFiniteValues(slot.tint, 4, 'tint', detail, indexed);
      if (slot.dark !== undefined) assertFiniteValues(slot.dark, 3, 'dark', detail, indexed);
      const triangles = slot.kind === 'region' ? regionTriangles : slot.triangles;
      row.reuseIndex = stable && sameVertexCount && row.immutableIndex && priorBuffers?.triangles === triangles && isImmutableSpan(triangles, indexed);
      if (slot.kind === 'mesh') {
        if (!row.reuseIndex) {
          if ((!indexed && !Array.isArray(slot.triangles)) || slot.triangles.length < 3 || slot.triangles.length % 3 !== 0) throw new Error(`${detail} has invalid triangles (expected index triples)`);
          for (let i = 0; i < slot.triangles.length; i++) {
            const index = slot.triangles[i];
            if (!Number.isInteger(index) || index < 0 || index >= coordCount / 2) throw new Error(`${detail} has triangle index ${index} (expected integer in 0..${coordCount / 2 - 1})`);
          }
        }
      }
      if (!row.reuseIndex) row.immutableIndex = isImmutableSpan(triangles, indexed);
      if (!Object.hasOwn(BLEND_PHASER, slot.blend)) throw new Error(`${detail} has unsupported blend "${slot.blend}" (expected Normal, Additive, Multiply or Screen)`);
      if (slot.clip !== undefined && !plans?.has(slot.clip)) {
        if (!this.native.gl.getContextAttributes()?.stencil) throw new Error(`${detail} requires stencil storage (expected WebGL stencil enabled)`);
        const points = clipPoints(slot.clip, detail, indexed);
        const key = JSON.stringify([slot.clip.inverse, points.map((p) => [p.x, p.y])]);
        (plans ??= new Map()).set(slot.clip, { points, key });
      }
    }
    rows.length = order.length;
    this.native.renderNodes.finishBatch();
    if (names) for (const [name, view] of this.views) {
      if (names.has(name)) continue;
      this.submitter.remove(view); view.destroy(); this.views.delete(name);
    }
    const display = this.display;
    let length = 0, clipCount = 0;
    let pair: (ClipPair & { key: string }) | undefined;
    for (let i = 0; i < order.length; i++) {
      const slot = order[i], row = rows[i];
      const plan = slot.clip ? plans!.get(slot.clip) : undefined;
      if (plan?.key !== pair?.key) {
        if (pair) display[length++] = pair.close;
        pair = undefined;
        if (plan) {
          const prior = this.clips[clipCount];
          if (prior?.key === plan.key) pair = prior;
          else {
            pair = { ...createClipPair(this.container.scene, slot.clip!, plan.points), key: plan.key };
            if (prior) { prior.close.destroy(); prior.open.destroy(); }
            this.clips[clipCount] = pair;
          }
          clipCount++;
          display[length++] = pair.open;
        }
      }
      const key = this.pageTextureFor(row.image, slot.pma);
      let view = row.view;
      if (!view) {
        view = new Phaser.GameObjects.Mesh2D(this.container.scene, 0, 0, key, [], [], true) as SlotView;
        view.setName(slot.slot).setOrigin(0, 0);
        view.vertexRoundMode = 'off'; view.setRenderNodeRole('Submitter', this.submitter);
        view.slotLight = [1, 1, 1]; view.slotDark = [0, 0, 0];
        row.view = view;
        this.views.set(slot.slot, view);
      } else if (view.texture.key !== key) view.setTexture(key);
      updateView(view, slot, row, indexed, this.submitter, this.blendModes[slot.blend] as Phaser.BlendModes);
      display[length++] = view;
    }
    if (pair) display[length++] = pair.close;
    display.length = length;
    while (this.clips.length > clipCount) {
      const stale = this.clips.pop()!;
      stale.close.destroy(); stale.open.destroy();
    }
    // Compare the complete native suffix, including stencil open/close pairs.
    const list = this.container.list, start = list.length - length;
    for (let i = 0; i < length; i++) {
      if (list[start + i] === display[i] && display[i].parentContainer === this.container) continue;
      for (let j = 0; j < length; j++) {
        const child = display[j];
        if (child.parentContainer === this.container) this.container.bringToTop(child);
        else this.container.add(child);
      }
      break;
    }
    this.placed = true;
  }

  dispose(): void {
    if (this.disposed) return;
    this.native.renderNodes.finishBatch();
    for (const pair of this.clips) { pair.close.destroy(); pair.open.destroy(); } this.clips = [];
    for (const view of this.views.values()) { this.submitter.remove(view); view.destroy(); } this.views.clear();
    this.submitter.dispose();
    for (const pages of this.textures) {
      for (const entry of pages.values()) releasePage(this.native, this.container.scene.textures, entry, this);
      pages.clear();
    }
    this.rows.length = this.display.length = 0;
    this.hasRetained = false; this.accepted = null; this.disposed = true;
  }
}

/** Read native Mesh2D vertices through its native Float32 world matrix. */
export function readRegionScreenCorners(view: Phaser.GameObjects.Mesh2D): number[] {
  const matrix = view.getWorldTransformMatrix();
  const result: number[] = [];
  for (let i = 0; i < view.vertices.length; i += 4) {
    const point = matrix.transformPoint(view.vertices[i], view.vertices[i + 1]);
    result.push(point.x, point.y);
  }
  return result;
}
