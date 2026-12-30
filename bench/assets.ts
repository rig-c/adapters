import { loadModel, type ModelAssets } from '@rig-c/play';
import { PixiRig } from '@rig-c/pixi';
import { ImageSource } from 'pixi.js';
import {
  AtlasAttachmentLoader,
  Physics,
  type SkeletonData,
  SkeletonJson,
  Spine,
  SpineTexture,
  TextureAtlas,
} from '../tests/oracle/pixi-spine-bridge.ts';
import type { BenchSkeleton } from './bench-types.ts';

interface VerifiedFixtures {
  fetch: typeof globalThis.fetch;
  imageUrl(url: string): string;
}

let verifiedFixtures: VerifiedFixtures | null = null;

/** A capture installs its verified bytes before any model, image or control loads. */
export function useVerifiedFixtures(fixtures: VerifiedFixtures): void {
  if (verifiedFixtures || cachedOfficialAssets.size || cachedRigPlayAssets.size || cachedCompareRigPlayAssets.size) {
    throw new Error('HARDWARE_FIXTURE_ORDER: install verified bytes once, before loading assets');
  }
  verifiedFixtures = fixtures;
}

async function requireFetchText(skeleton: string, url: string, cache: RequestCache = 'default'): Promise<string> {
  let response: Response;
  try {
    response = await (verifiedFixtures?.fetch ?? fetch)(url, { cache });
  } catch (err) {
    throw new Error(
      `BENCH_ASSET_MISSING: ${skeleton} (${url}) network failure: ${err instanceof Error ? err.message : String(err)} — run "bash scripts/fetch-assets.sh"`,
    );
  }
  if (!response.ok) {
    throw new Error(
      `BENCH_ASSET_MISSING: ${skeleton} (${url}) HTTP ${response.status} — run "bash scripts/fetch-assets.sh"`,
    );
  }
  const text = await response.text();
  if (text.trimStart().startsWith('<!doctype html') || text.trimStart().startsWith('<html')) {
    throw new Error(
      `BENCH_ASSET_MISSING: ${skeleton} (${url}) returned HTML fallback instead of asset — run "bash scripts/fetch-assets.sh"`,
    );
  }
  return text;
}

async function requireImage(skeleton: string, url: string): Promise<HTMLImageElement> {
  const img = new Image();
  img.crossOrigin = 'anonymous';
  img.src = verifiedFixtures?.imageUrl(url) ?? url;
  try {
    await img.decode();
  } catch {
    throw new Error(
      `BENCH_ASSET_MISSING: ${skeleton} (${url}) failed to decode image — run "bash scripts/fetch-assets.sh"`,
    );
  }
  if (img.naturalWidth <= 0 || img.naturalHeight <= 0) {
    throw new Error(
      `BENCH_ASSET_MISSING: ${skeleton} (${url}) decoded empty image — run "bash scripts/fetch-assets.sh"`,
    );
  }
  return img;
}

export async function verifyAssets(
  skeleton: string,
  baseUrl = '/bench',
): Promise<{ ok: true; skeleton: string; checkedFiles: string[] }> {
  if (skeleton !== 'spineboy' && skeleton !== 'raptor') {
    throw new Error(
      `BENCH_SKELETON_UNKNOWN: "${skeleton}" (expected "spineboy" or "raptor")`,
    );
  }
  const dir = `${baseUrl}/${skeleton}`;
  const required = [
    `${dir}/skeleton.model.json`,
    `${dir}/${skeleton}-pro.json`,
    `${dir}/${skeleton}.atlas`,
    `${dir}/${skeleton}.png`,
  ];
  for (const fileUrl of required) {
    if (fileUrl.endsWith('.png')) {
      await requireImage(skeleton, fileUrl);
    } else {
      await requireFetchText(skeleton, fileUrl, 'no-store');
    }
  }
  return { ok: true, skeleton, checkedFiles: required };
}

interface LoadedSpineOfficial {
  skeletonData: SkeletonData;
  atlas: TextureAtlas;
  sources: ImageSource[];
  dispose(): void;
}

export async function loadSpineOfficial(
  skeleton: BenchSkeleton,
  baseUrl = '/bench',
  cacheBust = '',
  cache: RequestCache = 'default',
): Promise<LoadedSpineOfficial> {
  const dir = `${baseUrl}/${skeleton}`;
  const suffix = cacheBust ? `?cb=${encodeURIComponent(cacheBust)}` : '';
  const [jsonText, atlasText] = await Promise.all([
    requireFetchText(skeleton, `${dir}/${skeleton}-pro.json${suffix}`, cache),
    requireFetchText(skeleton, `${dir}/${skeleton}.atlas${suffix}`, cache),
  ]);
  const atlas = new TextureAtlas(atlasText);
  const sources: ImageSource[] = [];
  for (const page of atlas.pages) {
    const img = await requireImage(skeleton, `${dir}/${page.name}${suffix}`);
    const source = new ImageSource({
      resource: img,
      alphaMode: page.pma ? 'premultiplied-alpha' : 'premultiply-alpha-on-upload',
      scaleMode: 'linear',
      addressMode: 'clamp-to-edge',
      autoGenerateMipmaps: false,
    });
    sources.push(source);
    page.setTexture(SpineTexture.from(source));
  }
  const reader = new SkeletonJson(new AtlasAttachmentLoader(atlas));
  const parsed: unknown = JSON.parse(jsonText);
  const skeletonData = reader.readSkeletonData(parsed);
  return {
    skeletonData,
    atlas,
    sources,
    dispose() {
      atlas.dispose();
      for (const source of sources) {
        source.destroy();
      }
    },
  };
}

interface CompareBundleModule {
  loadModel: typeof loadModel;
  PixiRig: typeof PixiRig;
}

let compareBundleModule: CompareBundleModule | null = null;
let compareAsPrimary = false;
let primaryBundleModule: CompareBundleModule | null = null;

export function useCompareAsPrimary(enabled: boolean): void { compareAsPrimary = enabled; }
const cachedOfficialAssets = new Map<BenchSkeleton, LoadedSpineOfficial>();
const cachedRigPlayAssets = new Map<BenchSkeleton, ModelAssets>();
const cachedCompareRigPlayAssets = new Map<BenchSkeleton, ModelAssets>();

function requireCompareBundle(): CompareBundleModule {
  if (!compareBundleModule) {
    throw new Error('BENCH_COMPARE_BUNDLE: compare bundle is not registered; call registerCompareBundle() first');
  }
  return compareBundleModule;
}

export async function registerCompareBundle(
  source: { moduleUrl?: string; moduleCode?: string; label?: string } | string,
): Promise<{ ok: true; label: string }> {
  const opts = typeof source === 'string' ? { moduleUrl: source, label: source } : source;
  const label = opts.label ?? opts.moduleUrl ?? 'inline-compare-bundle';
  let importUrl = opts.moduleUrl ?? '';
  let revokeUrl = '';
  if (typeof opts.moduleCode === 'string' && opts.moduleCode.length > 0) {
    revokeUrl = URL.createObjectURL(new Blob([opts.moduleCode], { type: 'text/javascript' }));
    importUrl = revokeUrl;
  }
  if (!importUrl) {
    throw new Error(`BENCH_COMPARE_BUNDLE: missing moduleUrl or moduleCode for "${label}"`);
  }
  let imported: unknown;
  try {
    imported = await import(/* @vite-ignore */ importUrl);
  } catch (err) {
    throw new Error(
      `BENCH_COMPARE_BUNDLE: failed to load "${label}": ${err instanceof Error ? err.message : String(err)}`,
    );
  } finally {
    if (revokeUrl) URL.revokeObjectURL(revokeUrl);
  }
  const candidate = imported as Partial<CompareBundleModule> | null;
  if (
    !candidate ||
    typeof candidate.loadModel !== 'function' ||
    typeof candidate.PixiRig !== 'function'
  ) {
    throw new Error(
      `BENCH_COMPARE_BUNDLE: "${label}" must export functions { loadModel, PixiRig }`,
    );
  }
  compareBundleModule = {
    loadModel: candidate.loadModel,
    PixiRig: candidate.PixiRig,
  };
  cachedCompareRigPlayAssets.clear();
  return { ok: true, label };
}

/** Register an independent primary adapter without replacing the comparison arm. */
export async function registerPrimaryBundle(source: { moduleCode: string; label: string }): Promise<void> {
  const saved = compareBundleModule;
  await registerCompareBundle(source);
  primaryBundleModule = compareBundleModule;
  compareBundleModule = saved;
  cachedRigPlayAssets.clear();
}

export async function loadRigPlayModel(
  skeleton: BenchSkeleton,
  baseUrl = '/bench',
  cacheBust = '',
  arm: 'rig-c-pixi' | 'rig-c-pixi-compare' = 'rig-c-pixi',
): Promise<ModelAssets> {
  const suffix = cacheBust ? `?cb=${encodeURIComponent(cacheBust)}` : '';
  const modelUrl = `${baseUrl}/${skeleton}/skeleton.model.json${suffix}`;
  const loader = arm === 'rig-c-pixi-compare' || compareAsPrimary ? requireCompareBundle().loadModel : (primaryBundleModule?.loadModel ?? loadModel);
  try {
    return await loader({
      modelUrl, regions: 'none',
      ...(verifiedFixtures ? {
        fetch: verifiedFixtures.fetch,
        resolvePage: (pageName: string, sourceUrl: string) => verifiedFixtures!.imageUrl(
          new URL(pageName, new URL(sourceUrl, document.baseURI)).href,
        ),
        // The frozen public fixtures contain no sets sidecar. Do not probe an unverified URL.
        setsUrl: null,
      } : {}),
    });
  } catch (err) {
    throw new Error(
      `BENCH_ASSET_MISSING: ${skeleton} (${modelUrl}) failed to load model: ${err instanceof Error ? err.message : String(err)} — run "bash scripts/fetch-assets.sh"`,
    );
  }
}

export async function getCachedSpineOfficial(
  skeleton: BenchSkeleton,
  baseUrl = '/bench',
): Promise<LoadedSpineOfficial> {
  const existing = cachedOfficialAssets.get(skeleton);
  if (existing) return existing;
  const loaded = await loadSpineOfficial(skeleton, baseUrl);
  cachedOfficialAssets.set(skeleton, loaded);
  return loaded;
}

export async function getCachedRigPlayModel(
  skeleton: BenchSkeleton,
  baseUrl = '/bench',
  arm: 'rig-c-pixi' | 'rig-c-pixi-compare' = 'rig-c-pixi',
): Promise<ModelAssets> {
  const cache = arm === 'rig-c-pixi-compare' ? cachedCompareRigPlayAssets : cachedRigPlayAssets;
  const existing = cache.get(skeleton);
  if (existing) return existing;
  const loaded = await loadRigPlayModel(skeleton, baseUrl, '', arm);
  cache.set(skeleton, loaded);
  return loaded;
}

export function createOfficialInstance(
  skeletonData: SkeletonData,
  animation: string,
  x: number,
  y: number,
  scale: number,
  initialTime: number,
): Spine {
  const spine = new Spine({ skeletonData, autoUpdate: false });
  spine.position.set(x, y);
  spine.scale.set(scale);
  spine.skeleton.setupPose();
  spine.state.setAnimation(0, animation, true);
  spine.update(0);
  spine.skeleton.updateWorldTransform(Physics.reset);
  if (initialTime > 0) {
    spine.update(initialTime);
  }
  return spine;
}

export function rigConstructor(arm: 'rig-c-pixi' | 'rig-c-pixi-compare'): typeof PixiRig {
  return arm === 'rig-c-pixi-compare' || compareAsPrimary ? requireCompareBundle().PixiRig : (primaryBundleModule?.PixiRig ?? PixiRig);
}

export function createRigInstance(
  assets: ModelAssets,
  animation: string,
  x: number,
  y: number,
  scale: number,
  initialTime: number,
  useSeek = true,
  arm: 'rig-c-pixi' | 'rig-c-pixi-compare' = 'rig-c-pixi',
): PixiRig {
  const RigCtor = rigConstructor(arm);
  const rig = new RigCtor(assets, { ticker: null, autoUpdate: false, liveFrameChecks: false });
  rig.position.set(x, y);
  rig.scale.set(scale);
  rig.play(animation, { loop: true });
  if (useSeek) {
    rig.seek(initialTime);
  } else if (initialTime > 0) {
    rig.advance(initialTime);
  }
  return rig;
}
