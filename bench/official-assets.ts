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

import { requireFetchText, requireImage } from './fixture-io.ts';

export interface LoadedSpineOfficial {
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
  const dispose = () => {
    atlas.dispose();
    for (const source of sources) source.destroy();
  };
  try {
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
    return { skeletonData, atlas, sources, dispose };
  } catch (error) {
    dispose();
    throw error;
  }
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
