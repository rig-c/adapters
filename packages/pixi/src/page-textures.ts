import type { DrawRegion } from './live.ts';
import { ImageSource, Rectangle, Texture } from 'pixi.js';

interface SharedPageSourceEntry {
  source: ImageSource;
  pma: boolean;
  holders: Set<RendererTextures>;
}

export const sharedPageSources = new WeakMap<HTMLImageElement, SharedPageSourceEntry>();
export const livePageSources = new Set<ImageSource>();

interface SparePageSource {
  source: ImageSource;
  users: number;
}

interface DirectPageTexture {
  texture: Texture;
  primary: SharedPageSourceEntry | undefined;
  spare: SparePageSource | undefined;
}

const sparePageSources = new WeakMap<HTMLImageElement, Map<boolean, SparePageSource>>();

function reserveSparePage(pageImage: HTMLImageElement, pma: boolean): SparePageSource {
  let modes = sparePageSources.get(pageImage);
  if (!modes) {
    modes = new Map();
    sparePageSources.set(pageImage, modes);
  }
  let entry = modes.get(pma);
  if (!entry) {
    const source = new ImageSource({
      resource: pageImage,
      alphaMode: pma ? 'premultiplied-alpha' : 'premultiply-alpha-on-upload',
      scaleMode: 'linear',
      addressMode: 'clamp-to-edge',
      autoGenerateMipmaps: false,
    });
    entry = { source, users: 0 };
    modes.set(pma, entry);
    livePageSources.add(source);
  }
  entry.users++;
  return entry;
}

export class DirectPageTextures {
  private readonly pages = new Map<HTMLImageElement, Map<boolean, DirectPageTexture>>();

  constructor(private readonly retainPrimary: (pageImage: HTMLImageElement, pma: boolean) => ImageSource) {}

  get(pageImage: HTMLImageElement, pma: boolean): Texture {
    let modes = this.pages.get(pageImage);
    if (!modes) {
      modes = new Map();
      this.pages.set(pageImage, modes);
    }
    const cached = modes.get(pma);
    if (cached) return cached.texture;

    let primary = sharedPageSources.get(pageImage);
    let spare: SparePageSource | undefined;
    let source: ImageSource;
    if (!primary || primary.source.destroyed || primary.pma === pma) {
      source = this.retainPrimary(pageImage, pma);
      primary = sharedPageSources.get(pageImage);
    } else {
      primary = undefined;
      spare = reserveSparePage(pageImage, pma);
      source = spare.source;
    }
    const texture = new Texture({ source });
    modes.set(pma, { texture, primary, spare });
    return texture;
  }

  refresh(): boolean {
    let changed = false;
    for (const [pageImage, modes] of this.pages) {
      for (const [pma, page] of modes) {
        // Legacy renders can retag their shared primary between fill and batch submission.
        if (page.primary && (page.primary.pma !== pma || page.primary.source.destroyed)) {
          const spare = reserveSparePage(pageImage, pma);
          page.primary = undefined;
          page.spare = spare;
          page.texture.source = spare.source;
          changed = true;
        }
      }
    }
    return changed;
  }

  destroy(): void {
    for (const [image, modes] of this.pages) {
      for (const [pma, page] of modes) {
        page.texture.destroy(false);
        const spare = page.spare;
        if (spare && --spare.users === 0) {
          spare.source.destroy();
          livePageSources.delete(spare.source);
          const spares = sparePageSources.get(image)!;
          spares.delete(pma);
          if (spares.size === 0) sparePageSources.delete(image);
        }
      }
    }
    this.pages.clear();
  }
}

/**
 * Returns the number of live shared page `ImageSource` textures currently held
 * across all active `PixiRenderer` / `PixiRig` instances.
 */
export function getLivePageTextureCount(): number {
  return livePageSources.size;
}

/**
 * Returns the number of active `PixiRenderer` / `PixiRig` instances currently
 * retaining the shared `ImageSource` for `pageImage`.
 */
export function getPageRefCount(pageImage: HTMLImageElement): number {
  return sharedPageSources.get(pageImage)?.holders.size ?? 0;
}

/**
 * Returns the shared `ImageSource` currently allocated for `pageImage`, or
 * `undefined` if no active renderer retains `pageImage`.
 */
export function getSharedPageSource(pageImage: HTMLImageElement): ImageSource | undefined {
  return sharedPageSources.get(pageImage)?.source;
}

/** One holder per renderer. Direct views borrow the same primary sources. */
export class RendererTextures {
  readonly retainedPages = new Set<HTMLImageElement>();
  readonly regionTextures = new Map<string, Texture>();
  readonly pageTextures = new Map<string, Texture>();

  release(releasePageSources: boolean): void {
    for (const texture of this.pageTextures.values()) {
      texture.destroy(false);
    }
    this.pageTextures.clear();
    for (const pageImage of this.retainedPages) {
      const entry = sharedPageSources.get(pageImage);
      if (!entry) continue;
      entry.holders.delete(this);
      if (entry.holders.size === 0 && releasePageSources) {
        entry.source.destroy();
        livePageSources.delete(entry.source);
        sharedPageSources.delete(pageImage);
      }
    }
    this.retainedPages.clear();
  }

  private dropViews(source: ImageSource): void {
    for (const views of [this.regionTextures, this.pageTextures]) {
      for (const [key, texture] of views) {
        if (!texture.destroyed && texture.source !== source) continue;
        views.delete(key);
        if (!texture.destroyed) texture.destroy(false);
      }
    }
  }

  sourceFor(pageImage: HTMLImageElement, pma: boolean): ImageSource {
    const desiredAlphaMode = pma ? 'premultiplied-alpha' : 'premultiply-alpha-on-upload';
    let entry = sharedPageSources.get(pageImage);
    if (!entry || entry.source.destroyed) {
      const source = new ImageSource({
        resource: pageImage,
        alphaMode: desiredAlphaMode,
        scaleMode: 'linear',
        addressMode: 'clamp-to-edge',
        autoGenerateMipmaps: false,
      });
      // Holders retain the image, even if its previous GPU source was
      // destroyed. An ordinary unload keeps both the source and its views.
      const previous = entry;
      entry = {
        source,
        pma,
        holders: previous?.holders ?? new Set<RendererTextures>(),
      };
      sharedPageSources.set(pageImage, entry);
      livePageSources.add(source);
      if (previous) {
        livePageSources.delete(previous.source);
        for (const holder of previous.holders) holder.dropViews(previous.source);
      }
    } else if (entry.pma !== pma) {
      entry.pma = pma;
      entry.source.alphaMode = desiredAlphaMode;
      entry.source.update();
    }

    if (!this.retainedPages.has(pageImage)) {
      this.retainedPages.add(pageImage);
      entry.holders.add(this);
    }

    return entry.source;
  }

  pageTextureFor(pageImage: HTMLImageElement, pageName: string, pma: boolean): Texture {
    const source = this.sourceFor(pageImage, pma);
    const key = `${source.uid}:${pageName}\u0000${pma ? '1' : '0'}`;
    let texture = this.pageTextures.get(key);
    if (texture && !texture.destroyed) return texture;
    texture = new Texture({ source });
    this.pageTextures.set(key, texture);
    return texture;
  }

  regionTextureFor(
    pageImage: HTMLImageElement,
    pw: number,
    ph: number,
    slot: DrawRegion,
  ): Texture {
    const blU = slot.uvs[0], blV = slot.uvs[1], ulU = slot.uvs[2], ulV = slot.uvs[3];
    const urU = slot.uvs[4], urV = slot.uvs[5], brU = slot.uvs[6], brV = slot.uvs[7];
    const source = this.sourceFor(pageImage, slot.pma);
    const key = `${source.uid}:${slot.page}\u0000${slot.pma ? '1' : '0'}\u0000${blU},${blV},${ulU},${ulV},${urU},${urV},${brU},${brV}`;
    let texture = this.regionTextures.get(key);
    if (texture && !texture.destroyed) return texture;
    const u1 = Math.min(blU, ulU, urU, brU);
    const u2 = Math.max(blU, ulU, urU, brU);
    const v1 = Math.min(blV, ulV, urV, brV);
    const v2 = Math.max(blV, ulV, urV, brV);

    const frameW = Math.max(1, (u2 - u1) * pw);
    const frameH = Math.max(1, (v2 - v1) * ph);
    const frame = new Rectangle(u1 * pw, v1 * ph, frameW, frameH);

    // Detect 90-degree atlas rotation (`region.degrees === 90`), where UL and UR
    // share U (`ulU === urU`) and UL and BL share V (`ulV === blV`).
    const turned = Math.abs(ulU - urU) < Math.abs(ulU - blU);
    const orig = turned
      ? new Rectangle(0, 0, frameH, frameW)
      : new Rectangle(0, 0, frameW, frameH);
    const rotate = turned ? 6 : 0;

    texture = new Texture({
      source,
      frame,
      orig,
      rotate,
    });

    // Preserve the exact float32 UVs from PosedRegion.uvs on the four Sprite corners:
    // (x0, y0) = UL, (x1, y1) = UR, (x2, y2) = BR, (x3, y3) = BL.
    texture.uvs.x0 = ulU;
    texture.uvs.y0 = ulV;
    texture.uvs.x1 = urU;
    texture.uvs.y1 = urV;
    texture.uvs.x2 = brU;
    texture.uvs.y2 = brV;
    texture.uvs.x3 = blU;
    texture.uvs.y3 = blV;

    this.regionTextures.set(key, texture);
    return texture;
  }
}
