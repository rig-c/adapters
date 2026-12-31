import { loadModel, type ModelAssets } from '@rig-c/play';
import { PixiRig } from '@rig-c/pixi';
import type { BenchSkeleton } from './bench-types.ts';
import { importBundle, type CompareBundleModule } from './bundle-loader.ts';
import { installFixtures, verifiedFixtures, type VerifiedFixtures } from './fixture-io.ts';
import { loadSpineOfficial, type LoadedSpineOfficial } from './official-assets.ts';

export { verifyAssets } from './fixture-io.ts';
export { loadSpineOfficial, createOfficialInstance } from './official-assets.ts';

let compareBundleModule: CompareBundleModule | null = null;
let compareAsPrimary = false;
let primaryBundleModule: CompareBundleModule | null = null;

export function useCompareAsPrimary(enabled: boolean): void { compareAsPrimary = enabled; }
const cachedOfficialAssets = new Map<BenchSkeleton, LoadedSpineOfficial>();
const cachedRigPlayAssets = new Map<BenchSkeleton, ModelAssets>();
const cachedCompareRigPlayAssets = new Map<BenchSkeleton, ModelAssets>();

/** A capture installs its verified bytes before any model, image or control loads. */
export function useVerifiedFixtures(fixtures: VerifiedFixtures): void {
  if (verifiedFixtures || cachedOfficialAssets.size || cachedRigPlayAssets.size || cachedCompareRigPlayAssets.size) {
    throw new Error('HARDWARE_FIXTURE_ORDER: install verified bytes once, before loading assets');
  }
  installFixtures(fixtures);
}

function requireCompareBundle(): CompareBundleModule {
  if (!compareBundleModule) {
    throw new Error('BENCH_COMPARE_BUNDLE: compare bundle is not registered; call registerCompareBundle() first');
  }
  return compareBundleModule;
}

export async function registerCompareBundle(
  source: { moduleUrl?: string; moduleCode?: string; label?: string } | string,
): Promise<{ ok: true; label: string }> {
  const { bundle, label } = await importBundle(source);
  compareBundleModule = bundle;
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
