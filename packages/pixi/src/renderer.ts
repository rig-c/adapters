import { LiveDrawViews, type DrawClip, type DrawSlot } from './live.ts';
import { canDrawDirect, createDirectView } from './direct-view.ts';
import { type RigPlayer, type ModelAssets, type LiveFrame, type PosedFrame } from '@rig-c/play';
import { Container, type Graphics, ImageSource, type Texture } from 'pixi.js';
import { BLEND_PIXI, type ValidatedClip } from './validation.ts';
import {
  sharedPageSources,
  RendererTextures,
  DirectPageTextures,
  getLivePageTextureCount,
} from './page-textures.ts';
import { destroySlotViews, type MeshSlotEntry, type RegionSlotEntry } from './slot-views.ts';
import { PageCursor, createItem, type SlotItem, type ValidatedPageInfo } from './slot-preparation.ts';
import { submitSlots, updateRenderGroup } from './slot-scene.ts';

const snapshotFields = ['kind', 'slot', 'page', 'blend', 'pma', 'tint', 'uvs', 'dark', 'clip'];
const regionFields = [...snapshotFields, 'corners'];
const meshFields = [...snapshotFields, 'vertices', 'triangles', 'sequence'];

const directViews = new WeakMap<PixiRenderer, {
  view: ReturnType<typeof createDirectView>;
  textureFor: (slot: DrawSlot, ordinal: number) => Texture;
}>();
const directAccess = new WeakMap<PixiRenderer, {
  begin: () => void;
  end: () => void;
  createPages: () => DirectPageTextures;
  pageImageFor: (slot: DrawSlot, ordinal: number) => HTMLImageElement;
  updateGroup: () => void;
  enter: () => void;
}>();

export function destroyDirectView(renderer: PixiRenderer): void {
  const state = directViews.get(renderer);
  if (state) {
    directViews.delete(renderer);
    state.view.destroy();
  }
}

export function renderRigFrame(rig: Container & { renderer: PixiRenderer; player: RigPlayer }, frame: PosedFrame | LiveFrame): void {
  const { renderer } = rig;
  if (rig.player.poser !== 'runtime' || !canDrawDirect(rig, frame)) {
    renderer.render(frame);
    // The stock frame validated and drew successfully. Detach the direct
    // view before releasing its private textures. Shared pages stay retained
    // by this renderer and the direct pipe lives as long as its Pixi host.
    destroyDirectView(renderer);
    return;
  }

  if (renderer.isDisposed) throw new Error('PIXI_DIRECT_FRAME: expected an active PixiRenderer');
  const access = directAccess.get(renderer)!;
  access.begin();
  try {
    const previous = directViews.get(renderer);
    let state = previous;
    if (!state || state.view.destroyed) {
      const pages = access.createPages();
      const view = createDirectView(() => pages.refresh());
      view.once('destroyed', () => pages.destroy());
      state = {
        view,
        textureFor: (slot, ordinal) => pages.get(access.pageImageFor(slot, ordinal), slot.pma),
      };
    }
    const { view, textureFor } = state;
    try {
      view.fill(frame, textureFor, BLEND_PIXI, renderer.liveFrameChecks);
      access.updateGroup();
      if (state !== previous || view.parent !== rig) {
        access.enter();
        rig.addChild(view);
        directViews.set(renderer, state);
      }
    } catch (error) {
      if (state !== previous) view.destroy();
      throw error;
    }
  } finally {
    access.end();
  }
}

/**
 * Per-instance display object and texture resource counts owned by a
 * `PixiRenderer` / `PixiRig`.
 */
export interface PixiRigResourceCounts {
  sprites: number;
  meshes: number;
  geometries: number;
  masks: number;
  filters: number;
  textureViews: number;
  retainedPages: number;
  livePageTextures: number;
}

/**
 * Renders a `@rig-c/play` `PosedFrame` — region slots (`kind: 'region'`), mesh
 * slots (`kind: 'mesh'`), clipping polygons (`clip`), two-colour tints (`dark`),
 * and premultiplied or straight atlas pages (`pma`) — into a PixiJS `Container`.
 *
 * The renderer owns nothing of the pose: every slot's world corners or mesh
 * vertices, page UVs, triangle indices, tint, dark tint, clip polygon, and
 * blend mode are read straight from the `PosedFrame` record. World coordinates
 * (`x` right, `y` up) map into `root`'s local coordinate space as
 * `(worldX, -worldY)`, matching `@rig-c/play`'s `CanvasRenderer` and
 * `DomRenderer`.
 *
 * Page `ImageSource` textures are reference-counted per `HTMLImageElement` across
 * `PixiRenderer` instances so several `PixiRig`s over one `ModelAssets` load share
 * the same GPU page textures and only the last `dispose()` / `destroy()` frees them.
 */
export class PixiRenderer {
  /** Number of mesh UV buffer allocations/uploads performed across `render()` calls. */
  uvUploadCount = 0;
  /** Number of mesh triangle index buffer allocations/uploads performed across `render()` calls. */
  triangleUploadCount = 0;
  /** Total mesh UV + triangle index buffer uploads (`uvUploadCount + triangleUploadCount`). */
  geometryUploadCount = 0;
  /** Number of mesh vertex position buffer allocations/uploads performed across `render()` calls. */
  positionUploadCount = 0;
  /** Number of `MeshGeometry` instances created by this renderer. */
  meshGeometryCount = 0;
  /**
   * When true, forces `positions`, `uvs`, and `triangles` buffers to re-upload
   * on every frame even when array references or vertex coordinates are unchanged
   * (used as the negative control for static / `timescale = 0` geometry reuse).
   */
  alwaysReuploadGeometry = false;
  /** Validate dynamic live tuples; snapshots always retain full validation. */
  liveFrameChecks = true;
  private rendering = false;
  private lastLiveFrame: WeakRef<LiveFrame> | null = null;
  private lastLiveGeneration = -1;
  /**
   * When true (default), `dispose()` decrements and destroys shared page
   * `ImageSource`s when the last holder is disposed. Setting to `false` serves
   * as the negative control for Bar 3's page texture unload check.
   */
  releasePageSourcesOnDispose = true;
  /**
   * When true, promotes `this.root` into its own PixiJS `RenderGroup` even when
   * no clipping mask is active. Defaults to `false` so multiple `PixiRig`
   * instances in the same container batch together in a single draw call.
   */
  useRenderGroup = false;
  /**
   * Batch mode assigned to each `MeshGeometry` owned by this renderer. Defaults
   * to `'batch'` so meshes exceeding PixiJS v8's 100-vertex `'auto'` threshold
   * still batch with surrounding slots and instances.
   */
  meshBatchMode: 'auto' | 'batch' = 'batch';

  private readonly textures = new RendererTextures();
  private readonly regionPool = new Map<string, RegionSlotEntry>();
  private readonly meshPool = new Map<string, MeshSlotEntry>();
  private readonly maskPool: Graphics[] = [];
  private rootMask: Graphics | null = null;
  private readonly validatedClips = new Map<DrawClip, ValidatedClip>();
  private liveViews: LiveDrawViews | null = null;
  private readonly validatedPages = new Map<string, ValidatedPageInfo>();
  private readonly slotCounts = new Map<string, { generation: number; count: number }>();
  private drawGeneration = 0;
  private readonly preparedPool: SlotItem[] = [];
  private autoPromotedRenderGroup = false;
  private disposed = false;

  constructor(
    public readonly root: Container,
    private readonly assets: ModelAssets,
  ) {
    directAccess.set(this, {
      begin: () => this.beginRender(),
      end: () => this.endRender(),
      createPages: () => new DirectPageTextures((pageImage, pma) => this.textures.sourceFor(pageImage, pma)),
      pageImageFor: (slot, ordinal) => {
        const pageImage = this.assets.pageImages.get(slot.page);
        const width = pageImage?.naturalWidth ?? pageImage?.width ?? 0;
        const height = pageImage?.naturalHeight ?? pageImage?.height ?? 0;
        if (!pageImage || !Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0) {
          throw new Error(`PIXI_DIRECT_PAGE: drawOrder[${ordinal}] slot "${slot.slot}" page "${slot.page}" needs a decoded page image`);
        }
        return pageImage;
      },
      updateGroup: () => {
        this.autoPromotedRenderGroup = updateRenderGroup(root, this.useRenderGroup, this.autoPromotedRenderGroup);
      },
      enter: () => {
        root.removeChildren();
        if (this.rootMask) {
          if (root.mask === this.rootMask) {
            root.setMask({ inverse: false });
            root.mask = null;
          }
          this.rootMask.destroy();
          this.rootMask = null;
        }
        destroySlotViews(this.regionPool, this.meshPool, this.maskPool, this.textures.regionTextures);
        this.lastLiveFrame = null;
        this.pageCursor.reset();
        this.validatedClips.clear();
        this.validatedPages.clear();
        this.slotCounts.clear();
        this.preparedPool.length = 0;
      },
    });
  }

  /** Number of pooled `Sprite` instances currently owned by this renderer. */
  get spriteCount(): number {
    return this.regionPool.size;
  }

  /** Number of pooled `Mesh` instances currently owned by this renderer. */
  get meshCount(): number {
    return this.meshPool.size;
  }

  /** Number of pooled `Graphics` mask instances currently owned by this renderer. */
  get maskCount(): number {
    return (this.rootMask ? 1 : 0) + this.maskPool.length;
  }

  /** Number of `ColorMatrixFilter` instances currently owned by this renderer. */
  get filterCount(): number {
    let count = 0;
    for (const entry of this.regionPool.values()) {
      if (entry.darkFilter) count++;
    }
    for (const entry of this.meshPool.values()) {
      if (entry.darkFilter) count++;
    }
    return count;
  }

  /** Number of lightweight `Texture` views (`regionTextures + pageTextures`) owned by this renderer. */
  get textureViewCount(): number {
    return this.textures.regionTextures.size + this.textures.pageTextures.size;
  }

  /** Number of page `HTMLImageElement`s currently retained by this renderer. */
  get retainedPageCount(): number {
    return this.textures.retainedPages.size;
  }

  /** Whether `dispose()` has been called on this renderer. */
  get isDisposed(): boolean {
    return this.disposed;
  }

  /**
   * Returns a snapshot of the display objects, geometries, texture views, and
   * shared page textures currently owned or retained by this renderer.
   */
  resourceCounts(): PixiRigResourceCounts {
    return {
      sprites: this.spriteCount,
      meshes: this.meshCount,
      geometries: this.meshPool.size,
      masks: this.maskCount,
      filters: this.filterCount,
      textureViews: this.textureViewCount,
      retainedPages: this.retainedPageCount,
      livePageTextures: getLivePageTextureCount(),
    };
  }

  /**
   * Draws one `PosedFrame` into `this.root`.
   *
   * Validates every slot in `frame.order` before mutating `this.root.children`
   * so a refused frame never leaves a half-updated scene graph.
   */
  render(frame: PosedFrame | LiveFrame): void {
    this.beginRender();
    try {
      if (!frame || typeof frame !== 'object') {
        throw new Error('PixiRenderer: frame.order is missing or not an array (expected PosedFrame or LiveFrame)');
      }
      if ('order' in frame) {
        if (!Object.hasOwn(frame, 'order')) throw new Error('PixiRenderer: expected an own frame.order array');
        this.lastLiveFrame = null;
        this.renderOrder(frame.order, false, false);
        return;
      }
      this.liveViews ??= new LiveDrawViews();
      const order = this.liveViews.read(frame);
      const generation = frame.generation;
      const sameFrame = this.lastLiveFrame?.deref() === frame;
      this.renderOrder(order, true, sameFrame && this.lastLiveGeneration === generation);
      if (!sameFrame) this.lastLiveFrame = new WeakRef(frame);
      this.lastLiveGeneration = generation;
    } finally {
      this.liveViews?.release();
      if (this.validatedClips.size) this.validatedClips.clear();
      this.endRender();
    }
  }

  private beginRender(): void {
    if (this.disposed) throw new Error('PixiRenderer: cannot render on a disposed PixiRenderer (expected active renderer)');
    if (this.rendering) throw new Error('PixiRenderer: render already in progress (expected the previous render to finish)');
    if (this.root.destroyed) throw new Error('PixiRenderer: destroyed root (expected a live container)');
    this.rendering = true;
  }

  private endRender(): void {
    this.rendering = false;
    if (this.disposed) this.releaseResources();
  }

  private renderOrder(order: readonly DrawSlot[], indexed: boolean, held: boolean): void {
    if (!Array.isArray(order)) {
      throw new Error('PixiRenderer: frame.order is missing or not an array (expected PosedFrame)');
    }

    if (this.validatedPages.size) this.validatedPages.clear();
    // Reuse counters without rebuilding the Map's backing table every draw.
    const generation = this.drawGeneration = (this.drawGeneration + 1) >>> 0;
    if (generation === 0) this.slotCounts.clear();
    const slotCount = order.length;
    const prepared = this.preparedPool;
    if (this.slotCounts.size === 0) {
      // A rollover also invalidates references in inactive tail rows.
      for (const item of prepared) item.cachedCounter = null;
    }
    const plainLive = indexed && !this.liveFrameChecks && !this.alwaysReuploadGeometry;
    const reuse = plainLive && this.pageCursor.reuseLive(order, prepared, this.assets);
    let hasClip = false;
    let rootClip: ValidatedClip | null = null;
    if (!reuse) {
      this.pageCursor.reset();
      for (let i = 0; i < slotCount; i++) {
        if (!indexed && !Object.hasOwn(order, i)) {
          throw new Error(`PixiRenderer: missing frame.order[${i}] (expected an own slot entry)`);
        }
        const item = this.prepareSlot(order[i], i, indexed);
        if (item.clipPlan) hasClip = true;
        if (i === 0) rootClip = item.clipPlan;
        else if (rootClip !== item.clipPlan) rootClip = null;
      }
    }
    this.autoPromotedRenderGroup = updateRenderGroup(
      this.root, this.useRenderGroup || hasClip, this.autoPromotedRenderGroup,
    );
    this.rootMask = submitSlots(
      this.root, this, prepared, slotCount, this.regionPool, this.meshPool,
      indexed, held, rootClip, this.rootMask, this.maskPool, reuse,
    );
    if (plainLive && !reuse && !hasClip) this.pageCursor.rememberLive(prepared, slotCount);
  }

  /**
   * Returns the shared `ImageSource` retained by this renderer for `pageName`,
   * or `undefined` if that page has not been rendered by this renderer (or after
   * `dispose()`).
   */
  getPageSource(pageName: string): ImageSource | undefined {
    const pageImage = this.assets.pageImages.get(pageName);
    if (!pageImage || !this.textures.retainedPages.has(pageImage)) return undefined;
    return sharedPageSources.get(pageImage)?.source;
  }

  /**
   * Removes all display objects from `this.root`, destroys the PixiJS
   * geometries, texture views, masks, and filters created by this renderer, and
   * releases this renderer's hold on each shared page `ImageSource` (destroying
   * the `ImageSource` when the last holder releases it). Does not dispose
   * `ModelAssets`. Idempotent.
   */
  dispose(): void {
    if (this.disposed) return;
    // Pixi dispatches child events synchronously. A listener can dispose
    // during submission, while the outer call still needs its pooled rows.
    this.disposed = true;
    if (!this.rendering) this.releaseResources();
  }

  private releaseResources(): void {
    this.liveViews = null;
    this.lastLiveFrame = null;
    destroyDirectView(this);
    if (this.root.mask) {
      this.root.setMask({ inverse: false });
      this.root.mask = null;
    }
    this.root.removeChildren();
    if (this.autoPromotedRenderGroup && this.root.isRenderGroup) {
      this.root.disableRenderGroup();
      this.autoPromotedRenderGroup = false;
    }
    if (this.rootMask) {
      this.rootMask.destroy();
      this.rootMask = null;
    }
    destroySlotViews(this.regionPool, this.meshPool, this.maskPool, this.textures.regionTextures);
    this.textures.release(this.releasePageSourcesOnDispose);
    this.pageCursor.reset();
    this.validatedClips.clear();
    this.validatedPages.clear();
    this.slotCounts.clear();
    this.preparedPool.length = 0;
  }

  private readonly pageCursor = new PageCursor(
    this.textures, this.regionPool, this.meshPool, this.validatedPages, this.validatedClips,
  );

  private prepareSlot(slot: DrawSlot, index: number, indexed: boolean): SlotItem {
    if (!indexed && slot && typeof slot === 'object') {
      for (const key of slot.kind === 'mesh' ? meshFields : regionFields) {
        if (!Object.hasOwn(slot, key) && key in slot) {
          throw new Error(`PixiRenderer: frame.order[${index}] has inherited ${key} (expected an own slot field)`);
        }
      }
    }
    const item = this.preparedPool[index] ??= createItem(slot);
    const name = typeof slot?.slot === 'string' && slot.slot.length ? slot.slot : '<unnamed>';
    const sameName = item.cachedSlotName === name;
    let counter = sameName ? item.cachedCounter : null;
    if (!counter) {
      counter = this.slotCounts.get(name) ?? null;
      if (!counter) {
        counter = { generation: this.drawGeneration, count: 0 };
        this.slotCounts.set(name, counter);
      }
      item.cachedSlotName = name;
      item.cachedCounter = counter;
    }
    if (counter.generation !== this.drawGeneration) {
      counter.generation = this.drawGeneration;
      counter.count = 0;
    }
    const occurrence = counter.count++;
    if (!sameName || occurrence !== item.cachedOccurrence) {
      // Keep ordinary names allocation-free. Prefix every exceptional key
      // with its occurrence, including the first use of a name containing NUL.
      item.poolKey = occurrence === 0 && !name.includes('\0') ? name : `${occurrence}\0${name}`;
      item.cachedOccurrence = occurrence;
      item.regionEntry = undefined;
      item.meshEntry = undefined;
    }
    this.pageCursor.prepare(slot, item, indexed, this.assets, this.liveFrameChecks, this.alwaysReuploadGeometry);
    return item;
  }
}
