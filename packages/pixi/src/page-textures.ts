import { ImageSource, Texture } from 'pixi.js';
import { type PixiRenderer } from './renderer.ts';

interface SharedPageSourceEntry {
  source: ImageSource;
  pma: boolean;
  holders: Set<PixiRenderer>;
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
