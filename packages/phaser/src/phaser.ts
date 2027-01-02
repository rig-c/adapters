import { getPhaserPageTexture, retainPage, releasePage, type RetainedPage } from './pages.ts';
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

// A malformed field may have no prototype or shadow its conversion methods.
function describe(value: unknown): string {
  if (value !== null && typeof value === 'object') return 'object';
  return typeof value === 'function' ? 'function' : String(value);
}

function requireIndex(values: object, index: number, field: string, detail: string): void {
  if (!Object.hasOwn(values, index)) throw new Error(`${detail} is missing ${field}[${index}] (expected an own array entry)`);
}

// Live views have their own span contract. Detached records must supply the
// fields consumed by the renderer, even when their prototype has defaults.
const commonFields = ['slot', 'page', 'kind', 'blend', 'pma', 'tint', 'uvs'];
const meshFields = [...commonFields, 'vertices', 'triangles'];
const regionFields = [...commonFields, 'corners'];
function checkSlotFields(slot: PosedSlot | DrawSlot, detail: string): void {
  for (const field of slot.kind === 'mesh' ? meshFields : regionFields) {
    if (!Object.hasOwn(slot, field)) throw new Error(`${detail} is missing its own ${field} (expected a posed slot field)`);
  }
  if ('dark' in slot && !Object.hasOwn(slot, 'dark')) throw new Error(`${detail} has inherited dark (expected own dark field)`);
  if ('clip' in slot && !Object.hasOwn(slot, 'clip')) throw new Error(`${detail} has inherited clip (expected own clip field)`);
  if (typeof slot.slot !== 'string' || typeof slot.page !== 'string') {
    throw new Error(`${detail} has invalid keys (expected string slot and page names)`);
  }
}

function assertFiniteValues(values: DrawNumbers, expectedLength: number, field: string, detail: string, indexed: boolean): void {
  const source = numberSource(values), offset = numberOffset(values), count = numberCount(values);
  if ((!indexed && !Array.isArray(values)) || count !== expectedLength) {
    const actualLength = Array.isArray(values) || indexed ? count : undefined;
    throw new Error(`${detail} has invalid ${field} length ${actualLength} (expected ${expectedLength})`);
  }
  for (let i = 0; i < count; i++) {
    if (!indexed) requireIndex(source, i, field, detail);
    const value = source[offset + i];
    if (!Number.isFinite(value)) throw new Error(`${detail} has non-finite ${field}[${i}]=${describe(value)} (expected finite number)`);
  }
}

function isValidBlend(blend: unknown): blend is BlendMode {
  switch (blend) {
    case 'Normal':
    case 'Additive':
    case 'Multiply':
    case 'Screen':
      return true;
    default:
      return false;
  }
}

interface SlotRow {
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
}

interface ClipPlan { inverse: boolean; points: Phaser.Math.Vector2[] }

// Compare the validated screen polygon, including any hull conversion. The
// original clip can change in place even while multiple slots share it.
function sameClip(a?: ClipPlan, b?: ClipPlan): boolean {
  if (a === b) return true;
  if (!a || !b || a.inverse !== b.inverse || a.points.length !== b.points.length) return false;
  for (let i = 0; i < a.points.length; i++) {
    if (a.points[i].x !== b.points[i].x || a.points[i].y !== b.points[i].y) return false;
  }
  return true;
}

function updateView(view: SlotView, slot: DrawSlot | PosedSlot, row: SlotRow, indexed: boolean,
  submitter: FrameSubmitter, blend: Phaser.BlendModes): void {
  const coords = slot.kind === 'region' ? slot.corners : slot.vertices;
  const source = numberSource(coords), offset = numberOffset(coords), count = numberCount(coords);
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
  private readonly manager: Phaser.Textures.TextureManager;
  private readonly world = new Phaser.GameObjects.Components.TransformMatrix();
  private readonly parent = new Phaser.GameObjects.Components.TransformMatrix();
  private liveViews: LiveDrawViews | null = null;
  private retainedRuntimeFrame: RetainedRuntimeFrame | null = null;
  private clips: Array<ClipPair & { plan: ClipPlan }> = [];
  private rendering = false;
  private disposed = false;
  private accepted: PosedFrame | null = null;
  private hasRetained = false;
  get drawnFrame(): PosedFrame | null {
    if (this.disposed) return null;
    if (this.accepted) return this.accepted;
    if (!this.hasRetained || !this.retainedRuntimeFrame) return null;
    this.accepted = this.retainedRuntimeFrame.snapshot();
    return this.accepted;
  }
  get alwaysReuploadGeometry(): boolean { return this.submitter.alwaysReuploadGeometry; }
  set alwaysReuploadGeometry(value: boolean) { this.submitter.alwaysReuploadGeometry = value; }

  constructor(readonly container: Phaser.GameObjects.Container, readonly assets: ModelAssets) {
    if (container.isDestroyed || !container.scene) throw new Error('PhaserRenderer: destroyed container (expected a live scene container)');
    const native = container.scene.sys.game.renderer;
    if (!(native instanceof Phaser.Renderer.WebGL.WebGLRenderer)) throw new Error('PhaserRenderer: scene renderer must be Phaser WebGLRenderer (found Canvas or HEADLESS)');
    this.native = native;
    this.manager = container.scene.textures;
    this.blendModes = blendModesFor(native);
    this.submitter = new FrameSubmitter(native);
  }

  private pageTextureFor(image: HTMLImageElement, pma: boolean): string {
    const pages = this.textures[pma ? 1 : 0];
    let entry = pages.get(image);
    if (!entry) {
      entry = retainPage(this.native, this.manager, image, pma, this);
      pages.set(image, entry);
    }
    return entry.texture.key;
  }

  render(frame: PosedFrame | LiveFrame): void {
    if (this.disposed) throw new Error('PhaserRenderer: render called after dispose (expected a live renderer)');
    if (this.rendering) throw new Error('PhaserRenderer: render already in progress (expected the previous render to finish)');
    if (this.container.isDestroyed || !this.container.scene) throw new Error('PhaserRenderer: destroyed container (expected a live scene container)');
    if (this.native.contextLost) return;
    if (!frame || typeof frame !== 'object') throw new Error('PhaserRenderer: invalid frame.order (expected PosedFrame array)');
    const posed = 'order' in frame;
    this.rendering = true;
    try {
      if (posed) {
        if (!Object.hasOwn(frame, 'order') || !Array.isArray(frame.order)) throw new Error('PhaserRenderer: invalid frame.order (expected PosedFrame array)');
        this.renderOrder(frame.order, false);
        this.accepted = frame;
        this.hasRetained = false;
        return;
      }
      this.liveViews ??= new LiveDrawViews('PhaserRenderer');
      this.renderOrder(this.liveViews.read(frame), true);
      if (this.disposed) return;
      if (!this.retainedRuntimeFrame) {
        this.retainedRuntimeFrame = new RetainedRuntimeFrame('PhaserRenderer');
        this.retainedRuntimeFrame.liveFrameChecks = false;
      }
      this.retainedRuntimeFrame.capture(frame);
      this.accepted = null;
      this.hasRetained = true;
    } finally {
      if (!posed) this.liveViews?.release();
      this.rendering = false;
      if (this.disposed) this.releaseResources();
    }
  }

  private renderOrder(order: readonly (PosedSlot | DrawSlot)[], indexed: boolean): void {
    // Validate the native Float32 result once, including ancestor transforms.
    // Mirrored and zero scales are both valid.
    const matrix = this.container.getWorldTransformMatrix(this.world, this.parent).matrix;
    for (let i = 0; i < 6; i++) {
      if (!Number.isFinite(matrix[i])) throw new Error(`PhaserRenderer: container transform[${i}]=${matrix[i]} (expected finite world matrix)`);
    }
    const rows = this.rows;
    let stable = this.placed && rows.length === order.length;
    this.placed = false;
    for (let i = 0; (stable || !indexed) && i < order.length; i++) {
      if (!indexed) {
        requireIndex(order, i, 'frame.order', 'PhaserRenderer: frame');
        if (!order[i] || typeof order[i] !== 'object') throw new Error(`PhaserRenderer: invalid frame.order[${i}]=${describe(order[i])} (expected a posed slot)`);
      }
      if (stable) stable = rows[i].name === order[i].slot;
    }
    const names = stable ? null : new Set<string>();
    let plans: Map<PosedClip | DrawClip, ClipPlan> | undefined;
    // Per-call single-slot (page, pma) cache: reset every renderOrder() call so
    // warm-page dimension and GPU-backing mutations are still caught on slot 0.
    let lastPage = '';
    let lastPma = false;
    let lastImage: HTMLImageElement | null = null;
    let lastPageKey: string | undefined;
    // Refuse malformed data before touching the previous accepted scene.
    for (let n = 0; n < order.length; n++) {
      const slot = order[n];
      const previous = rows[n];
      const sameKeys = previous && previous.name === slot.slot && previous.page === slot.page;
      const detail = sameKeys ? previous.detail
        : `PhaserRenderer: slot "${describe(slot.slot)}" on page "${describe(slot.page)}"`;
      if (slot.kind !== 'region' && slot.kind !== 'mesh') throw new Error(`${detail} has unsupported kind "${describe((slot as {kind:unknown}).kind)}" (expected region or mesh)`);
      if (!indexed) checkSlotFields(slot, detail);
      if (names?.has(slot.slot)) throw new Error(`${detail} repeats a slot name (expected unique names)`);
      names?.add(slot.slot);
      if (typeof slot.pma !== 'boolean') throw new Error(`${detail} has invalid pma=${describe(slot.pma)} (expected boolean)`);
      let image: HTMLImageElement;
      if (lastImage !== null && lastPage === slot.page) {
        image = lastImage;
      } else {
        const fetched = this.assets.pageImages.get(slot.page);
        if (!fetched) throw new Error(`${detail} is missing from assets.pageImages (expected loaded page)`);
        const { naturalWidth, naturalHeight } = fetched;
        if (!Number.isSafeInteger(naturalWidth) || naturalWidth <= 0 || !Number.isSafeInteger(naturalHeight) || naturalHeight <= 0) {
          throw new Error(`${detail} has naturalWidth=${describe(naturalWidth)} naturalHeight=${describe(naturalHeight)} (expected decoded page with positive dimensions)`);
        }
        image = fetched;
      }
      const coords = slot.kind === 'region' ? slot.corners : slot.vertices;
      const coordCount = numberCount(coords);
      if ((!indexed && !Array.isArray(coords)) || coordCount < 6 || coordCount % 2 !== 0 || (slot.kind === 'region' && coordCount !== 8)) throw new Error(`${detail} has invalid geometry (expected four region corners or finite mesh x/y pairs)`);
      if (coordCount / 2 > 65535) throw new Error(`${detail} has ${coordCount / 2} vertices (expected at most 65535 (maximum index 65534; 65535 is primitive restart) for native UNSIGNED_SHORT elements)`);
      assertFiniteValues(coords, coordCount, 'vertices', detail, indexed);
      const row: SlotRow = rows[n] ??= {
        name: slot.slot, page: slot.page, detail, image,
        immutableUV: false, immutableIndex: false, reuseUV: false, reuseIndex: false, live: false,
      };
      if (!stable) {
        row.name = slot.slot;
        row.view = this.views.get(slot.slot);
        row.live = false;
      }
      if (!sameKeys) { row.detail = detail; row.page = slot.page; }
      if (row.image !== image) row.image = image;
      // A retained page can outlive its native backing. Check the current
      // wrapper before committing any view, including on a sibling's first use.
      let pageKey: string | undefined;
      if (lastImage === image && lastPma === slot.pma) {
        pageKey = lastPageKey;
      } else {
        const owned = this.textures[slot.pma ? 1 : 0].get(image);
        const texture = owned?.texture ?? getPhaserPageTexture(this.native, image, slot.pma);
        if (texture && !texture.source?.[0]?.glTexture?.webGLTexture) {
          throw new Error(`${detail} has no native texture backing (expected an uploaded WebGL page)`);
        }
        pageKey = owned?.texture.key;
        lastPage = slot.page;
        lastImage = image;
        lastPma = slot.pma;
        lastPageKey = pageKey;
      }
      row.pageKey = pageKey;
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
            if (!indexed) requireIndex(slot.triangles, i, 'triangles', detail);
            const index = slot.triangles[i];
            if (!Number.isInteger(index) || index < 0 || index >= coordCount / 2) throw new Error(`${detail} has triangle index ${describe(index)} (expected integer in 0..${coordCount / 2 - 1})`);
          }
        }
      }
      if (!row.reuseIndex) row.immutableIndex = isImmutableSpan(triangles, indexed);
      if (!isValidBlend(slot.blend)) throw new Error(`${detail} has unsupported blend "${describe(slot.blend)}" (expected Normal, Additive, Multiply or Screen)`);
      if (slot.clip !== undefined && !plans?.has(slot.clip)) {
        if (!indexed && slot.clip) {
          const clip = slot.clip;
          if (!Object.hasOwn(clip, 'polygon') || !Object.hasOwn(clip, 'inverse') || !Object.hasOwn(clip, 'convex')) {
            throw new Error(`${detail} has invalid clip (expected own polygon, inverse and convex fields)`);
          }
          if (Array.isArray(clip.polygon)) {
            for (let i = 0; i < clip.polygon.length; i++) requireIndex(clip.polygon, i, 'clip.polygon', detail);
          }
        }
        if (!this.native.gl.getContextAttributes()?.stencil) throw new Error(`${detail} requires stencil storage (expected WebGL stencil enabled)`);
        const points = clipPoints(slot.clip, detail, indexed);
        (plans ??= new Map()).set(slot.clip, { points, inverse: slot.clip.inverse });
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
    let pair: (ClipPair & { plan: ClipPlan }) | undefined;
    let previousPlan: ClipPlan | undefined;
    for (let i = 0; i < order.length; i++) {
      const slot = order[i], row = rows[i];
      const plan = slot.clip ? plans!.get(slot.clip) : undefined;
      if (!sameClip(plan, previousPlan)) {
        if (pair) display[length++] = pair.close;
        pair = undefined;
        if (plan) {
          const prior = this.clips[clipCount];
          if (prior && sameClip(prior.plan, plan)) pair = prior;
          else {
            pair = { ...createClipPair(this.container.scene, slot.clip!, plan.points), plan };
            if (prior) { prior.close.destroy(); prior.open.destroy(); }
            this.clips[clipCount] = pair;
          }
          clipCount++;
          display[length++] = pair.open;
        }
      }
      previousPlan = plan;
      const key = row.pageKey ?? this.pageTextureFor(row.image, slot.pma);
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
    // A native destroy listener can dispose while renderOrder still owns the
    // rows. Block new work now and release once the outer call unwinds.
    this.disposed = true;
    if (!this.rendering) this.releaseResources();
  }

  private releaseResources(): void {
    this.hasRetained = false; this.accepted = null;
    this.liveViews = null;
    this.retainedRuntimeFrame = null;
    this.native.renderNodes.finishBatch();
    for (const pair of this.clips) { pair.close.destroy(); pair.open.destroy(); } this.clips = [];
    for (const view of this.views.values()) { this.submitter.remove(view); view.destroy(); } this.views.clear();
    this.submitter.dispose();
    for (const pages of this.textures) {
      // The caller may have destroyed the container, clearing container.scene.
      for (const entry of pages.values()) releasePage(this.native, this.manager, entry, this);
      pages.clear();
    }
    this.rows.length = this.display.length = 0;
  }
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
