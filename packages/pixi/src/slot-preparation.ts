import { clamp01, isImmutableSpan } from '@rig-c/adapters-shared';
import type { LiveNumbers, ModelAssets } from '@rig-c/play';
import { Texture, type BLEND_MODES } from 'pixi.js';
import { numberSource, numberOffset, numberCount, type DrawClip, type DrawMesh, type DrawSlot, type NumberSpan } from './live.ts';
import { darkMatrixAt, assertFiniteTuple, assertFiniteEvenArray, type ValidatedClip, validateClip } from './validation.ts';
import type { RendererTextures } from './page-textures.ts';
import type { MeshSlotEntry, PreparedSlotItem, RegionSlotEntry } from './slot-views.ts';

function blendPixiMode(blend: unknown): BLEND_MODES | undefined {
  switch (blend) {
    case 'Normal': return 'normal';
    case 'Additive': return 'add';
    case 'Multiply': return 'multiply';
    case 'Screen': return 'screen';
    default: return undefined;
  }
}

export interface ValidatedPageInfo {
  pageImage: HTMLImageElement;
  pw: number;
  ph: number;
}

// The item belongs to an ordinal. Cache values, never a borrowed tint span.
export interface SlotItem extends PreparedSlotItem {
  r: number;
  g: number;
  b: number;
  a: number;
  dr: number;
  dg: number;
  db: number;
}

export function createItem(slot: DrawSlot): SlotItem {
  return {
    kind: 'region', poolKey: '', slot, texture: Texture.EMPTY, blendMode: 'normal',
    color: 0xffffff, alpha: 1, darkMatrix: null, clipPlan: null,
    cachedSlotName: '', cachedCounter: null, cachedOccurrence: -1,
    regionEntry: undefined, meshEntry: undefined,
    r: NaN, g: NaN, b: NaN, a: NaN, dr: NaN, dg: NaN, db: NaN,
  };
}

function prepareTint(out: SlotItem, slot: DrawSlot): void {
  const values = numberSource(slot.tint);
  const i = numberOffset(slot.tint);
  const r = values[i], g = values[i + 1], b = values[i + 2], a = values[i + 3];
  const dark = slot.dark;
  const same = out.r === r && out.g === g && out.b === b && out.a === a;
  if (dark === undefined) {
    if (same && out.darkMatrix === null) return;
    out.darkMatrix = null;
    out.color = (Math.round(clamp01(r) * 255) << 16) | (Math.round(clamp01(g) * 255) << 8) | Math.round(clamp01(b) * 255);
    out.alpha = clamp01(a);
  } else {
    if (same && out.darkMatrix && out.dr === dark[0] && out.dg === dark[1] && out.db === dark[2]) return;
    out.dr = dark[0];
    out.dg = dark[1];
    out.db = dark[2];
    out.darkMatrix = darkMatrixAt(values, i, dark);
  }
  out.r = r;
  out.g = g;
  out.b = b;
  out.a = a;
}

// Region textures store exact, unrounded UVs in UL, UR, BR, BL order.
function sameRegionUVs(texture: Texture, values: LiveNumbers): boolean {
  const uv = texture.uvs;
  return uv.x3 === values[0] && uv.y3 === values[1] && uv.x0 === values[2] && uv.y0 === values[3] &&
    uv.x1 === values[4] && uv.y1 === values[5] && uv.x2 === values[6] && uv.y2 === values[7];
}

/** Per-draw page and source reuse. A different renderer can retag a shared source between draws. */
export class PageCursor {
  private pageName = '';
  private pageImage: HTMLImageElement | null = null;
  private pw = 0;
  private ph = 0;
  private sourceImage: HTMLImageElement | null = null;
  private sourcePma = false;
  private reusableCount = 0;

  constructor(
    private readonly textures: RendererTextures,
    private readonly regionPool: Map<string, RegionSlotEntry>,
    private readonly meshPool: Map<string, MeshSlotEntry>,
    private readonly validatedPages: Map<string, ValidatedPageInfo>,
    private readonly validatedClips: Map<DrawClip, ValidatedClip>,
  ) {}

  reset(): void {
    this.reusableCount = 0;
    this.pageImage = this.sourceImage = null;
  }

  // Only arm after the entire order was submitted. Never carry a checked
  // lease or a mutable array across draws as proof of static geometry.
  rememberLive(items: SlotItem[], count: number): void {
    for (let i = 0; i < count; i++) {
      const slot = items[i].slot;
      if (slot.page !== this.pageName || slot.pma !== this.sourcePma ||
          slot.clip !== undefined || slot.dark !== undefined || !isImmutableSpan(slot.uvs, false) ||
          (slot.kind === 'mesh' && !isImmutableSpan(slot.triangles, false))) return;
    }
    this.reusableCount = count;
  }

  // LiveDrawViews refills its pooled rows in place. Compare each translated
  // field against the committed view or scalar cache, never the old row's
  // contents. Equal names at every ordinal also preserve duplicate keys.
  reuseLive(order: readonly DrawSlot[], items: SlotItem[], assets: ModelAssets): boolean {
    const image = this.pageImage;
    if (!image || !order.length || order.length !== this.reusableCount ||
        assets.pageImages.get(this.pageName) !== image ||
        (image.naturalWidth ?? image.width) !== this.pw || (image.naturalHeight ?? image.height) !== this.ph) return false;
    for (let i = 0; i < order.length; i++) {
      const slot = order[i];
      const item = items[i];
      if (item.slot !== slot || item.cachedSlotName !== slot.slot || item.kind !== slot.kind ||
          slot.page !== this.pageName || slot.pma !== this.sourcePma ||
          slot.clip !== undefined || slot.dark !== undefined || blendPixiMode(slot.blend) !== item.blendMode ||
          item.texture.destroyed || item.texture.source.destroyed || item.texture.source.resource !== image) return false;
      const tint = slot.tint as NumberSpan;
      const t = tint.source, j = tint.offset;
      if (t[j] !== item.r || t[j + 1] !== item.g || t[j + 2] !== item.b || t[j + 3] !== item.a) return false;
      if (slot.kind === 'mesh') {
        const entry = item.meshEntry!;
        const vertices = slot.vertices as NumberSpan;
        if (entry.uvsRef !== slot.uvs || entry.trianglesRef !== slot.triangles ||
            entry.positions.length !== vertices.count || !(vertices.source instanceof Float64Array)) return false;
        const mesh = entry.mesh;
        if (mesh.texture !== item.texture || mesh.label !== slot.slot || mesh.tint !== item.color ||
            mesh.alpha !== item.alpha || mesh.blendMode !== item.blendMode) return false;
      } else {
        const entry = item.regionEntry!;
        if (entry.uvsRef !== slot.uvs || entry.darkApplied) return false;
        const sprite = entry.sprite;
        if (sprite.texture !== item.texture || sprite.label !== slot.slot || sprite.tint !== item.color ||
            sprite.alpha !== item.alpha || sprite.blendMode !== item.blendMode) return false;
      }
    }
    // Another renderer may have retagged the shared page since the last draw.
    this.textures.sourceFor(image, this.sourcePma);
    return true;
  }

  prepare(
    slot: DrawSlot, out: SlotItem, indexed: boolean, assets: ModelAssets, liveFrameChecks: boolean, force: boolean,
  ): void {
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

    if (this.pageImage === null || this.pageName !== slot.page) {
      // The common single-page draw never needs a map entry.
      if (this.pageImage && !this.validatedPages.has(this.pageName)) {
        this.validatedPages.set(this.pageName, { pageImage: this.pageImage, pw: this.pw, ph: this.ph });
      }
      const pageInfo = this.pageImage && this.validatedPages.get(slot.page);
      if (pageInfo) {
        this.pageImage = pageInfo.pageImage;
        this.pw = pageInfo.pw;
        this.ph = pageInfo.ph;
      } else {
        const fetched = assets.pageImages.get(slot.page);
        if (!fetched) {
          throw new Error(
            `PixiRenderer: slot "${slotName}" references page "${pageName}", which is missing from assets.pageImages (expected HTMLImageElement for "${pageName}")`,
          );
        }

        // A layout size cannot make an undecoded image drawable.
        const fw = fetched.naturalWidth ?? fetched.width;
        const fh = fetched.naturalHeight ?? fetched.height;
        if (!Number.isFinite(fw) || !Number.isFinite(fh) || fw <= 0 || fh <= 0) {
          throw new Error(
            `PixiRenderer: slot "${slotName}" page "${pageName}" has invalid image dimensions ${String(fw)}x${String(fh)} (expected positive decoded dimensions)`,
          );
        }
        this.pageImage = fetched;
        this.pw = fw;
        this.ph = fh;
      }
      this.pageName = slot.page;
    }
    const pageImage = this.pageImage;
    const checkDynamic = !indexed || liveFrameChecks;
    if (checkDynamic) {
      assertFiniteTuple(slot.tint, 4, 'tint', slotName, pageName, indexed);
      if (slot.dark !== undefined) assertFiniteTuple(slot.dark, 3, 'dark', slotName, pageName, indexed);
    }
    prepareTint(out, slot);
    let clipPlan: ValidatedClip | null = null;
    if (slot.clip !== undefined) {
      let cachedPlan = this.validatedClips.get(slot.clip);
      if (!cachedPlan) {
        cachedPlan = validateClip(slot.clip, slotName, pageName, indexed);
        this.validatedClips.set(slot.clip, cachedPlan);
      }
      clipPlan = cachedPlan;
    }

    out.clipPlan = clipPlan;
    out.kind = slot.kind;
    out.slot = slot;
    out.blendMode = blendMode;
    const poolKey = out.poolKey;
    const entry = slot.kind === 'region'
      ? out.regionEntry ??= this.regionPool.get(poolKey)
      : out.meshEntry ??= this.meshPool.get(poolKey);
    const texture = entry?.texture;
    const reusable = !force && entry && entry.page === slot.page && entry.pma === slot.pma &&
      texture && !texture.destroyed && !texture.source.destroyed && texture.source.resource === pageImage;

    if (slot.kind === 'region') {
      if (checkDynamic) assertFiniteTuple(slot.corners, 8, 'corners', slotName, pageName, indexed);
      const knownUVs = entry?.uvsRef === slot.uvs && isImmutableSpan(slot.uvs, indexed);
      if (!knownUVs) assertFiniteTuple(slot.uvs, 8, 'uvs', slotName, pageName, indexed);
      if (!reusable || (!knownUVs && !sameRegionUVs(texture, slot.uvs))) {
        out.texture = this.textures.regionTextureFor(pageImage, this.pw, this.ph, slot);
        this.sourceImage = pageImage;
        this.sourcePma = slot.pma;
        return;
      }
    } else {
      if (checkDynamic) assertFiniteEvenArray(slot.vertices, 6, 'vertices', slotName, pageName, indexed);
      validateTopology(slot, out.meshEntry, indexed, force, slotName, pageName);
      if (!reusable) {
        out.texture = this.textures.pageTextureFor(pageImage, slot.page, slot.pma);
        this.sourceImage = pageImage;
        this.sourcePma = slot.pma;
        return;
      }
    }
    if (pageImage !== this.sourceImage || slot.pma !== this.sourcePma) {
      this.textures.sourceFor(pageImage, slot.pma);
      this.sourceImage = pageImage;
      this.sourcePma = slot.pma;
    }
    out.texture = texture;
  }
}

function validateTopology(
  slot: DrawMesh, meshEntry: MeshSlotEntry | undefined,
  indexed: boolean, force: boolean, slotName: string, pageName: string,
): void {
  const sameVertexCount =
    !force &&
    meshEntry !== undefined &&
    meshEntry.positions.length === numberCount(slot.vertices);

  if (!sameVertexCount || !meshEntry || meshEntry.uvsRef !== slot.uvs || !isImmutableSpan(slot.uvs, indexed)) {
    assertFiniteTuple(slot.uvs, numberCount(slot.vertices), 'uvs', slotName, pageName, indexed);
  }

  if (!sameVertexCount || !meshEntry || meshEntry.trianglesRef !== slot.triangles || !isImmutableSpan(slot.triangles, indexed)) {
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
}
