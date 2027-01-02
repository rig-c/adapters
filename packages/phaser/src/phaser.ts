import { getPhaserPageTexture, retainPage, releasePage, type RetainedPage } from './pages.ts';
import {
  type DrawClip,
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
import {
  assertFiniteRange,
  assertFiniteValues,
  BLEND_PHASER,
  checkSlotFields,
  describe,
  isValidBlend,
  requireIndex,
  tintToPhaser,
} from './validation.ts';
import { blendModesFor, readRegionScreenCorners, sameClip, updateView, type ClipPlan, type SlotRow } from './slot-view.ts';
import Phaser from 'phaser';

export { BLEND_PHASER, readRegionScreenCorners, tintToPhaser };

/** The actual native scene object, including its inspectable GPU wrappers. */
export type PhaserRegionView = SlotView;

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
      for (let i = 0; i < this.rows.length; i++) this.rows[i].coordSource = undefined;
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
    const orderLength = order.length;
    let stable = this.placed && rows.length === orderLength;
    this.placed = false;
    for (let i = 0; (stable || !indexed) && i < orderLength; i++) {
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
    for (let n = 0; n < orderLength; n++) {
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
      const coordSource = numberSource(coords);
      const coordOffset = numberOffset(coords);
      const coordCount = numberCount(coords);
      if ((!indexed && !Array.isArray(coords)) || coordCount < 6 || coordCount % 2 !== 0 || (slot.kind === 'region' && coordCount !== 8)) throw new Error(`${detail} has invalid geometry (expected four region corners or finite mesh x/y pairs)`);
      const vertexCount = coordCount / 2;
      if (vertexCount > 65535) throw new Error(`${detail} has ${vertexCount} vertices (expected at most 65535 (maximum index 65534; 65535 is primitive restart) for native UNSIGNED_SHORT elements)`);
      assertFiniteRange(coords, coordSource, coordOffset, coordCount, coordCount, 'vertices', detail, indexed);
      const row: SlotRow = rows[n] ??= {
        name: slot.slot, page: slot.page, detail, image,
        immutableUV: false, immutableIndex: false, reuseUV: false, reuseIndex: false, live: false,
        coordOffset: 0, coordCount: 0,
      };
      row.coordSource = coordSource;
      row.coordOffset = coordOffset;
      row.coordCount = coordCount;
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
          const triLength = triangles.length;
          if ((!indexed && !Array.isArray(triangles)) || triLength < 3 || triLength % 3 !== 0) throw new Error(`${detail} has invalid triangles (expected index triples)`);
          for (let i = 0; i < triLength; i++) {
            if (!indexed) requireIndex(triangles, i, 'triangles', detail);
            const index = triangles[i];
            if (!Number.isInteger(index) || index < 0 || index >= vertexCount) throw new Error(`${detail} has triangle index ${describe(index)} (expected integer in 0..${vertexCount - 1})`);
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
    rows.length = orderLength;
    this.native.renderNodes.finishBatch();
    if (names) for (const [name, view] of this.views) {
      if (names.has(name)) continue;
      this.submitter.remove(view); view.destroy(); this.views.delete(name);
    }
    const display = this.display;
    let length = 0, clipCount = 0;
    let pair: (ClipPair & { plan: ClipPlan }) | undefined;
    let previousPlan: ClipPlan | undefined;
    for (let i = 0; i < orderLength; i++) {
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
