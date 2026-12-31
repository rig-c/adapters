import {
  LiveDrawViews,
  numberSource,
  numberOffset,
  numberCount,
  type DrawClip,
  type DrawMesh,
  type DrawRegion,
  type DrawSlot,
} from './live.ts';
import { canDrawDirect, createDirectView } from './direct-view.ts';
import { clamp01 } from '@rig-c/adapters-shared';
import { type RigPlayer, type ModelAssets, type LiveFrame, type PosedFrame } from '@rig-c/play';
import {
  Container,
  Graphics,
  ImageSource,
  Texture,
  type BLEND_MODES,
} from 'pixi.js';
import {
  BLEND_PIXI,
  type PixiColorMatrix,
  darkMatrixAt,
  assertFiniteTuple,
  assertFiniteEvenArray,
  type ValidatedClip,
  validateClip,
  drawClipIntoGraphics,
} from './validation.ts';
import {
  sharedPageSources,
  RendererTextures,
  DirectPageTextures,
  getLivePageTextureCount,
} from './page-textures.ts';
import {
  destroySlotViews, updateRegionView, updateMeshView,
  type MeshSlotEntry, type PreparedSlotItem, type RegionSlotEntry, type SlotCounter,
} from './slot-views.ts';

function blendPixiMode(blend: unknown): BLEND_MODES | undefined {
  if (blend === 'Normal') return 'normal';
  if (blend === 'Additive') return 'add';
  if (blend === 'Multiply') return 'multiply';
  if (blend === 'Screen') return 'screen';
  return undefined;
}

interface ValidatedPageInfo {
  pageImage: HTMLImageElement;
  pw: number;
  ph: number;
}

const directViews = new WeakMap<PixiRenderer, {
  view: ReturnType<typeof createDirectView>;
  textureFor: (slot: DrawSlot, ordinal: number) => Texture;
}>();
const directAccess = new WeakMap<PixiRenderer, {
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
  } catch (error) {
    if (state !== previous) view.destroy();
    throw error;
  }

  access.updateGroup();
  if (state !== previous || view.parent !== rig) {
    access.enter();
    rig.addChild(view);
    directViews.set(renderer, state);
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
  private liveInput = false;
  private livePositionsUnchanged = false;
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
  private readonly liveViews = new LiveDrawViews();
  private readonly validatedPages = new Map<string, ValidatedPageInfo>();
  private readonly slotCounts = new Map<string, { generation: number; count: number }>();
  private drawGeneration = 0;
  private readonly preparedPool: PreparedSlotItem[] = [];
  private autoPromotedRenderGroup = false;
  private disposed = false;

  constructor(
    public readonly root: Container,
    private readonly assets: ModelAssets,
  ) {
    directAccess.set(this, {
      createPages: () => new DirectPageTextures((pageImage, pma) => this.textures.sourceFor(pageImage, pma)),
      pageImageFor: (slot, ordinal) => {
        const pageImage = this.assets.pageImages.get(slot.page);
        const width = pageImage?.naturalWidth || pageImage?.width || 0;
        const height = pageImage?.naturalHeight || pageImage?.height || 0;
        if (!pageImage || !Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0) {
          throw new Error(`PIXI_DIRECT_PAGE: drawOrder[${ordinal}] slot "${slot.slot}" page "${slot.page}" needs a decoded page image`);
        }
        return pageImage;
      },
      updateGroup: () => {
        if (this.useRenderGroup) {
          if (!root.isRenderGroup) {
            root.enableRenderGroup();
            this.autoPromotedRenderGroup = true;
          }
        } else if (this.autoPromotedRenderGroup && root.isRenderGroup) {
          root.disableRenderGroup();
          this.autoPromotedRenderGroup = false;
        }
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
    if (!frame || typeof frame !== 'object') {
      throw new Error('PixiRenderer: frame.order is missing or not an array (expected PosedFrame or LiveFrame)');
    }
    if ('order' in frame) {
      this.lastLiveFrame = null;
      this.renderOrder(frame.order, false);
      return;
    }
    // read() checks the generation before renderOrder can touch scene objects.
    try {
      const order = this.liveViews.read(frame);
      const generation = frame.generation;
      this.liveInput = true;
      this.livePositionsUnchanged = this.lastLiveFrame?.deref() === frame && this.lastLiveGeneration === generation;
      this.renderOrder(order, true);
      if (this.lastLiveFrame?.deref() !== frame) this.lastLiveFrame = new WeakRef(frame);
      this.lastLiveGeneration = generation;
    } finally {
      this.liveInput = false;
      this.livePositionsUnchanged = false;
      this.liveViews.release();
      this.validatedClips.clear();
      // Static UV/index references are compared only by identity. Production
      // metadata stays stable; a prior checked proxy is never read by index.
    }
  }

  private renderOrder(order: readonly DrawSlot[], indexed: boolean): void {
    if (this.disposed) {
      throw new Error(
        'PixiRenderer: cannot render on a disposed PixiRenderer (expected active renderer)',
      );
    }
    if (!Array.isArray(order)) {
      throw new Error('PixiRenderer: frame.order is missing or not an array (expected PosedFrame)');
    }

    this.validatedClips.clear();
    this.validatedPages.clear();
    // Reuse counters without rebuilding the Map's backing table every draw.
    const generation = this.drawGeneration = (this.drawGeneration + 1) >>> 0;
    if (generation === 0) this.slotCounts.clear();
    const slotCount = order.length;
    const prepared = this.preparedPool;
    const slotCounts = this.slotCounts;
    const countsEmpty = slotCounts.size === 0;
    let lastPageName = '';
    let lastPageImage: HTMLImageElement | null = null;
    let lastPw = 0;
    let lastPh = 0;
    let lastSourceImage: HTMLImageElement | null = null;
    let lastSourcePma: boolean | null = null;

    for (let i = 0; i < slotCount; i++) {
      const slot = order[i];
      const slotName =
        slot && typeof slot === 'object' && typeof slot.slot === 'string' && slot.slot.length > 0
          ? slot.slot
          : '<unnamed>';
      let item = prepared[i];
      if (!item) {
        item = {
          kind: 'region',
          poolKey: '',
          slot,
          texture: Texture.EMPTY,
          blendMode: 'normal',
          color: 0xffffff,
          alpha: 1,
          darkMatrix: null,
          clipPlan: null,
          cachedSlotName: '',
          cachedCounter: null,
          cachedOccurrence: -1,
          regionEntry: undefined,
          meshEntry: undefined,
        };
        prepared[i] = item;
      }
      let counter: SlotCounter | undefined =
        !countsEmpty && item.cachedCounter !== null && item.cachedSlotName === slotName
          ? item.cachedCounter
          : undefined;
      if (!counter) {
        counter = slotCounts.get(slotName);
        if (!counter) {
          counter = { generation, count: 0 };
          slotCounts.set(slotName, counter);
        }
        item.cachedSlotName = slotName;
        item.cachedCounter = counter;
      }
      if (counter.generation !== generation) {
        counter.generation = generation;
        counter.count = 0;
      }
      const occurrence = counter.count++;
      let poolKey: string;
      if (occurrence === 0) {
        poolKey = slotName;
      } else if (item.cachedSlotName === slotName && item.cachedOccurrence === occurrence && item.poolKey.length > slotName.length) {
        poolKey = item.poolKey;
      } else {
        poolKey = `${slotName}\u0000${occurrence}`;
      }
      if (item.poolKey !== poolKey) {
        item.poolKey = poolKey;
        item.cachedOccurrence = occurrence;
        item.regionEntry = undefined;
        item.meshEntry = undefined;
      }
      const pageState = this.prepareSlot(
        slot, poolKey, item, indexed,
        lastPageName, lastPageImage, lastPw, lastPh,
        lastSourceImage, lastSourcePma,
      );
      lastPageName = pageState.pageName;
      lastPageImage = pageState.pageImage;
      lastPw = pageState.pw;
      lastPh = pageState.ph;
      lastSourceImage = pageState.sourceImage;
      lastSourcePma = pageState.sourcePma;
    }

    // Promote root to a RenderGroup only when explicitly requested or when a
    // clipping mask is present (so unparented stencil mask Graphics share root's
    // coordinate space `(worldX, -worldY)` under any ancestor transform, while
    // unclipped multi-instance rigs batch across instances in one RenderGroup).
    let hasClip = false;
    for (let i = 0; i < slotCount; i++) {
      if (prepared[i].clipPlan !== null) {
        hasClip = true;
        break;
      }
    }
    if (this.useRenderGroup || hasClip) {
      if (!this.root.isRenderGroup) {
        this.root.enableRenderGroup();
        this.autoPromotedRenderGroup = true;
      }
    } else if (this.autoPromotedRenderGroup && this.root.isRenderGroup) {
      this.root.disableRenderGroup();
      this.autoPromotedRenderGroup = false;
    }

    // Check whether one clip covers every slot in the frame (the whole-skeleton root clip case).
    const firstClip = slotCount > 0 ? prepared[0].slot.clip : undefined;
    let allShareRootClip = firstClip !== undefined;
    if (allShareRootClip) {
      for (let i = 1; i < slotCount; i++) {
        if (prepared[i].slot.clip !== firstClip) {
          allShareRootClip = false;
          break;
        }
      }
    }

    if (allShareRootClip && firstClip !== undefined && prepared[0].clipPlan !== null) {
      if (!this.rootMask) {
        this.rootMask = new Graphics();
      }
      drawClipIntoGraphics(this.rootMask, prepared[0].clipPlan);
      this.root.setMask({ mask: this.rootMask, inverse: firstClip.inverse });
    } else if (this.root.mask) {
      this.root.setMask({ inverse: false });
      this.root.mask = null;
    }

    // Remove excess children from root if the previous frame had more slots.
    while (this.root.children.length > slotCount) {
      this.root.removeChildAt(this.root.children.length - 1);
    }

    let maskPoolIndex = 0;

    for (let i = 0; i < slotCount; i++) {
      const item = prepared[i];

      const view =
        item.kind === 'region'
          ? updateRegionView(this.regionPool, item, item.slot as DrawRegion)
          : updateMeshView(
              this.meshPool, this, this.liveInput, this.livePositionsUnchanged, item, item.slot as DrawMesh,
            );

      if (!allShareRootClip && item.clipPlan !== null && item.slot.clip !== undefined) {
        while (this.maskPool.length <= maskPoolIndex) {
          this.maskPool.push(new Graphics());
        }
        const maskGraphics = this.maskPool[maskPoolIndex++];
        drawClipIntoGraphics(maskGraphics, item.clipPlan);
        view.setMask({ mask: maskGraphics, inverse: item.slot.clip.inverse });
      } else if (view.mask) {
        view.setMask({ inverse: false });
        view.mask = null;
      }

      if (this.root.children[i] !== view) {
        this.root.addChildAt(view, i);
      }
    }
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
    this.disposed = true;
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
    this.validatedClips.clear();
    this.validatedPages.clear();
    this.slotCounts.clear();
    this.preparedPool.length = 0;
  }

  private readonly pageCursor = {
    pageName: '',
    pageImage: null as HTMLImageElement | null,
    pw: 0,
    ph: 0,
    sourceImage: null as HTMLImageElement | null,
    sourcePma: null as boolean | null,
  };

  private prepareSlot(
    slot: DrawSlot,
    poolKey: string,
    out: PreparedSlotItem,
    indexed: boolean,
    lastPageName: string,
    lastPageImage: HTMLImageElement | null,
    lastPw: number,
    lastPh: number,
    lastSourceImage: HTMLImageElement | null,
    lastSourcePma: boolean | null,
  ): typeof this.pageCursor {
    const cursor = this.pageCursor;
    cursor.pageName = lastPageName;
    cursor.pageImage = lastPageImage;
    cursor.pw = lastPw;
    cursor.ph = lastPh;
    cursor.sourceImage = lastSourceImage;
    cursor.sourcePma = lastSourcePma;

    if (!slot || typeof slot !== 'object') {
      throw new Error(
        'PixiRenderer: encountered invalid slot entry in frame.order (expected PosedSlot object)',
      );
    }
    const slotName =
      typeof slot.slot === 'string' && slot.slot.length > 0 ? slot.slot : '<unnamed>';
    const pageName =
      typeof slot.page === 'string' && slot.page.length > 0 ? slot.page : '<unnamed>';

    if (slot.kind !== 'region' && slot.kind !== 'mesh') {
      throw new Error(
        `PixiRenderer: slot "${slotName}" on page "${pageName}" has unsupported kind "${String((slot as { kind?: unknown }).kind)}" (expected "region" or "mesh")`,
      );
    }

    const blendMode = blendPixiMode(slot.blend);
    if (blendMode === undefined) {
      throw new Error(
        `PixiRenderer: slot "${slotName}" on page "${pageName}" has unsupported blend mode "${String(slot.blend)}" (expected Normal, Additive, Multiply, or Screen)`,
      );
    }

    if (typeof slot.pma !== 'boolean') {
      throw new Error(
        `PixiRenderer: slot "${slotName}" on page "${pageName}" has invalid pma=${String(slot.pma)} (expected boolean)`,
      );
    }

    let pageImage: HTMLImageElement;
    let pw: number;
    let ph: number;
    if (lastPageImage !== null && slot.page === lastPageName) {
      pageImage = lastPageImage;
      pw = lastPw;
      ph = lastPh;
    } else {
      let pageInfo = this.validatedPages.get(slot.page);
      if (!pageInfo) {
        const fetched = this.assets.pageImages.get(slot.page);
        if (!fetched) {
          throw new Error(
            `PixiRenderer: slot "${slotName}" references page "${pageName}", which is missing from assets.pageImages (expected HTMLImageElement for "${pageName}")`,
          );
        }

        const fw = fetched.naturalWidth || fetched.width;
        const fh = fetched.naturalHeight || fetched.height;
        if (!Number.isFinite(fw) || !Number.isFinite(fh) || fw <= 0 || fh <= 0) {
          throw new Error(
            `PixiRenderer: slot "${slotName}" page "${pageName}" has invalid image dimensions ${String(fw)}x${String(fh)} (expected positive decoded dimensions)`,
          );
        }
        pageInfo = { pageImage: fetched, pw: fw, ph: fh };
        this.validatedPages.set(slot.page, pageInfo);
      }
      pageImage = pageInfo.pageImage;
      pw = pageInfo.pw;
      ph = pageInfo.ph;
      cursor.pageName = slot.page;
      cursor.pageImage = pageImage;
      cursor.pw = pw;
      cursor.ph = ph;
    }

    const checkDynamic = !indexed || this.liveFrameChecks;
    if (checkDynamic) assertFiniteTuple(slot.tint, 4, 'tint', slotName, pageName, indexed);
    const tint = numberSource(slot.tint);
    const tintOffset = numberOffset(slot.tint);

    let darkMatrix: PixiColorMatrix | null = null;
    if (slot.dark !== undefined) {
      if (checkDynamic) assertFiniteTuple(slot.dark, 3, 'dark', slotName, pageName, indexed);
      darkMatrix = darkMatrixAt(tint, tintOffset, slot.dark);
    }

    let clipPlan: ValidatedClip | null = null;
    if (slot.clip !== undefined) {
      let cachedPlan = this.validatedClips.get(slot.clip);
      if (!cachedPlan) {
        cachedPlan = validateClip(slot.clip, slotName, pageName, indexed);
        this.validatedClips.set(slot.clip, cachedPlan);
      }
      clipPlan = cachedPlan;
    }

    const r = Math.round(clamp01(tint[tintOffset + 0]) * 255);
    const g = Math.round(clamp01(tint[tintOffset + 1]) * 255);
    const b = Math.round(clamp01(tint[tintOffset + 2]) * 255);
    const color = (r << 16) | (g << 8) | b;
    const alpha = clamp01(tint[tintOffset + 3]);

    if (slot.kind === 'region') {
      if (checkDynamic) assertFiniteTuple(slot.corners, 8, 'corners', slotName, pageName, indexed);

      let regionEntry = out.regionEntry;
      if (!regionEntry) {
        regionEntry = this.regionPool.get(poolKey);
        if (regionEntry) out.regionEntry = regionEntry;
      }
      let texture: Texture;
      if (
        !this.alwaysReuploadGeometry &&
        regionEntry &&
        regionEntry.uvsRef === slot.uvs &&
        regionEntry.page === slot.page &&
        regionEntry.pma === slot.pma &&
        regionEntry.texture !== null &&
        !regionEntry.texture.destroyed
      ) {
        if (pageImage !== lastSourceImage || slot.pma !== lastSourcePma) {
          this.textures.sourceFor(pageImage, slot.pma);
          cursor.sourceImage = pageImage;
          cursor.sourcePma = slot.pma;
        }
        texture = regionEntry.texture;
      } else {
        assertFiniteTuple(slot.uvs, 8, 'uvs', slotName, pageName, indexed);
        texture = this.textures.regionTextureFor(pageImage, pw, ph, slot);
        cursor.sourceImage = pageImage;
        cursor.sourcePma = slot.pma;
      }

      out.kind = 'region';
      out.poolKey = poolKey;
      out.slot = slot;
      out.texture = texture;
      out.blendMode = blendMode;
      out.color = color;
      out.alpha = alpha;
      out.darkMatrix = darkMatrix;
      out.clipPlan = clipPlan;
      return cursor;
    }

    // slot.kind === 'mesh'
    if (checkDynamic) assertFiniteEvenArray(slot.vertices, 6, 'vertices', slotName, pageName, indexed);
    let meshEntry = out.meshEntry;
    if (!meshEntry) {
      meshEntry = this.meshPool.get(poolKey);
      if (meshEntry) out.meshEntry = meshEntry;
    }

    const sameVertexCount =
      !this.alwaysReuploadGeometry &&
      meshEntry !== undefined &&
      meshEntry.positions.length === numberCount(slot.vertices);

    if (!sameVertexCount || !meshEntry || meshEntry.uvsRef !== slot.uvs) {
      assertFiniteTuple(slot.uvs, numberCount(slot.vertices), 'uvs', slotName, pageName, indexed);
    }

    if (!sameVertexCount || !meshEntry || meshEntry.trianglesRef !== slot.triangles) {
      if (
        (!indexed && !Array.isArray(slot.triangles)) ||
        slot.triangles.length < 3 ||
        slot.triangles.length % 3 !== 0
      ) {
        throw new Error(
          `PixiRenderer: slot "${slotName}" on page "${pageName}" has invalid triangles length ${Array.isArray(slot.triangles) ? slot.triangles.length : 'non-array'} (expected multiple of 3 >= 3)`,
        );
      }
      const vertexCount = numberCount(slot.vertices) / 2;
      for (let i = 0; i < slot.triangles.length; i++) {
        const idx = slot.triangles[i];
        if (!Number.isInteger(idx) || idx < 0 || idx >= vertexCount) {
          throw new Error(
            `PixiRenderer: slot "${slotName}" on page "${pageName}" has out-of-range triangle index triangles[${i}]=${String(idx)} (expected integer in 0..${vertexCount - 1})`,
          );
        }
      }
    }
    if (!indexed && (typeof slot.sequence !== 'number' || !Number.isInteger(slot.sequence))) {
      throw new Error(
        `PixiRenderer: slot "${slotName}" on page "${pageName}" has invalid sequence=${String(slot.sequence)} (expected integer)`,
      );
    }

    let texture: Texture;
    if (
      !this.alwaysReuploadGeometry &&
      meshEntry &&
      meshEntry.page === slot.page &&
      meshEntry.pma === slot.pma &&
      meshEntry.texture !== null &&
      !meshEntry.texture.destroyed
    ) {
      if (pageImage !== lastSourceImage || slot.pma !== lastSourcePma) {
        this.textures.sourceFor(pageImage, slot.pma);
        cursor.sourceImage = pageImage;
        cursor.sourcePma = slot.pma;
      }
      texture = meshEntry.texture;
    } else {
      texture = this.textures.pageTextureFor(pageImage, slot.page, slot.pma);
      cursor.sourceImage = pageImage;
      cursor.sourcePma = slot.pma;
    }

    out.kind = 'mesh';
    out.poolKey = poolKey;
    out.slot = slot;
    out.texture = texture;
    out.blendMode = blendMode;
    out.color = color;
    out.alpha = alpha;
    out.darkMatrix = darkMatrix;
    out.clipPlan = clipPlan;
    return cursor;
  }
}
