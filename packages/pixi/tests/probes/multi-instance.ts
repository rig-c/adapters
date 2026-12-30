import { RigPlayer } from '@rig-c/play';
import { Container } from 'pixi.js';
import {
  getLivePageTextureCount,
  getPageRefCount,
  getSharedPageSource,
  PixiRenderer,
  PixiRig,
  type PixiRigResourceCounts,
} from '../../src/index.ts';
import { getAssets, getPixiGl, poseAt, defaultAnimationFor } from './context.ts';

export interface MultiInstanceAggregateCounts {
  activeRigs: number;
  totalSprites: number;
  totalMeshes: number;
  totalGeometries: number;
  totalMasks: number;
  totalFilters: number;
  totalTextureViews: number;
  totalRetainedPageHolds: number;
  livePageTextures: number;
  minPageRefCount: number;
  maxPageRefCount: number;
  allPageSourcesDestroyed: boolean;
}

export interface MultiInstanceProbeOptions {
  rigName: string;
  animation?: string;
  instanceCount?: number;
  mutantSkipLastPageRelease?: boolean;
}

export interface MultiInstanceProbeResult {
  rigName: string;
  animation: string;
  instanceCount: number;
  distinctTimes: number[];
  distinctDrawnFrames: number;
  allTenMatchBarePlayers: boolean;
  sharedPageSourcesIdenticalAcrossAllTen: boolean;
  perRigCountsBefore: PixiRigResourceCounts;
  destroyedRigCountsAfterFirstDestroy: PixiRigResourceCounts;
  survivingRigCountsAfterFirstDestroy: PixiRigResourceCounts;
  aggregateBeforeDestroy: MultiInstanceAggregateCounts;
  aggregateAfterFirstDestroy: MultiInstanceAggregateCounts;
  aggregateAfterNineDestroys: MultiInstanceAggregateCounts;
  aggregateAfterLastDestroy: MultiInstanceAggregateCounts;
}

export async function multiInstanceProbe(
  options: MultiInstanceProbeOptions,
): Promise<MultiInstanceProbeResult> {
  const assets = await getAssets(options.rigName);
  const animName = options.animation ?? defaultAnimationFor(assets);
  const count = options.instanceCount ?? 10;

  const gl = await getPixiGl(800, 600);
  const stage = new Container();

  const rigs: PixiRig[] = [];
  const distinctTimes: number[] = [];
  let allTenMatchBarePlayers = true;

  for (let i = 0; i < count; i++) {
    const t = Number((0.05 + i * 0.11).toFixed(4));
    distinctTimes.push(t);
    const rig = new PixiRig(assets, { ticker: null, autoUpdate: false });
    rig.play(animName);
    rig.seek(t);
    stage.addChild(rig);
    rigs.push(rig);

    const bare = new RigPlayer(document.createElement('div'), assets, {
      mode: assets.regions === 'none' ? 'canvas' : 'dom',
    });
    bare.play(animName);
    bare.seek(t);
    if (JSON.stringify(rig.drawnFrame()) !== JSON.stringify(bare.posedFrame())) {
      allTenMatchBarePlayers = false;
    }
    bare.dispose();
  }

  gl.render({ container: stage });

  const distinctDrawnFrames = new Set(rigs.map((r) => JSON.stringify(r.drawnFrame()))).size;

  // Verify all 10 rigs share the exact same ImageSource object for every rendered page.
  const renderedPageNames = Array.from(new Set(rigs[0].drawnFrame().order.map((s) => s.page)));
  const renderedPageImages = renderedPageNames
    .map((name) => assets.pageImages.get(name))
    .filter((img): img is HTMLImageElement => img !== undefined);
  const trackedSources = renderedPageImages
    .map((img) => getSharedPageSource(img))
    .filter((s) => s !== undefined);

  let sharedPageSourcesIdenticalAcrossAllTen = renderedPageNames.length > 0;
  for (const pageName of renderedPageNames) {
    const firstSource = rigs[0].renderer.getPageSource(pageName);
    if (!firstSource) {
      sharedPageSourcesIdenticalAcrossAllTen = false;
      continue;
    }
    for (let i = 1; i < count; i++) {
      if (rigs[i].renderer.getPageSource(pageName) !== firstSource) {
        sharedPageSourcesIdenticalAcrossAllTen = false;
      }
    }
  }

  const measureAggregate = (): MultiInstanceAggregateCounts => {
    let activeRigs = 0;
    let totalSprites = 0;
    let totalMeshes = 0;
    let totalGeometries = 0;
    let totalMasks = 0;
    let totalFilters = 0;
    let totalTextureViews = 0;
    let totalRetainedPageHolds = 0;

    for (const r of rigs) {
      if (!r.renderer.isDisposed) {
        activeRigs++;
      }
      const c = r.resourceCounts();
      totalSprites += c.sprites;
      totalMeshes += c.meshes;
      totalGeometries += c.geometries;
      totalMasks += c.masks;
      totalFilters += c.filters;
      totalTextureViews += c.textureViews;
      totalRetainedPageHolds += c.retainedPages;
    }

    const refCounts = renderedPageImages.map((img) => getPageRefCount(img));
    const minPageRefCount = refCounts.length > 0 ? Math.min(...refCounts) : 0;
    const maxPageRefCount = refCounts.length > 0 ? Math.max(...refCounts) : 0;
    const allPageSourcesDestroyed =
      trackedSources.length > 0 && trackedSources.every((src) => src.destroyed);

    return {
      activeRigs,
      totalSprites,
      totalMeshes,
      totalGeometries,
      totalMasks,
      totalFilters,
      totalTextureViews,
      totalRetainedPageHolds,
      livePageTextures: getLivePageTextureCount(),
      minPageRefCount,
      maxPageRefCount,
      allPageSourcesDestroyed,
    };
  };

  const perRigCountsBefore = rigs[0].resourceCounts();
  const aggregateBeforeDestroy = measureAggregate();

  // Destroy 1st instance (`rigs[0]`): frees only its own objects; other 9 rigs and shared page textures remain live.
  rigs[0].destroy();
  const destroyedRigCountsAfterFirstDestroy = rigs[0].resourceCounts();
  const survivingRigCountsAfterFirstDestroy = rigs[1].resourceCounts();
  const aggregateAfterFirstDestroy = measureAggregate();

  // Verify the surviving 9 rigs still advance and render into the WebGL stage without issue.
  for (let i = 1; i < count; i++) {
    rigs[i].advance(1 / 60);
  }
  gl.render({ container: stage });

  // Destroy instances 1..count-2 (leaving only the last instance `rigs[count - 1]`).
  for (let i = 1; i < count - 1; i++) {
    rigs[i].destroy();
  }
  const aggregateAfterNineDestroys = measureAggregate();

  // Destroy the last instance (`rigs[count - 1]`): frees the shared page textures.
  const lastRig = rigs[count - 1];
  if (options.mutantSkipLastPageRelease) {
    lastRig.renderer.releasePageSourcesOnDispose = false;
  }
  lastRig.destroy();
  const aggregateAfterLastDestroy = measureAggregate();

  // Clean up if mutant left page sources unreleased so subsequent tests see a clean state.
  if (options.mutantSkipLastPageRelease) {
    for (const src of trackedSources) {
      if (!src.destroyed) {
        src.destroy();
      }
    }
    const dummyRoot = new Container();
    const cleaner = new PixiRenderer(dummyRoot, assets);
    cleaner.render(poseAt(assets, 0, animName).frame);
    cleaner.dispose();
    dummyRoot.destroy();
  }

  stage.destroy({ children: true });

  return {
    rigName: options.rigName,
    animation: animName,
    instanceCount: count,
    distinctTimes,
    distinctDrawnFrames,
    allTenMatchBarePlayers,
    sharedPageSourcesIdenticalAcrossAllTen,
    perRigCountsBefore,
    destroyedRigCountsAfterFirstDestroy,
    survivingRigCountsAfterFirstDestroy,
    aggregateBeforeDestroy,
    aggregateAfterFirstDestroy,
    aggregateAfterNineDestroys,
    aggregateAfterLastDestroy,
  };
}
