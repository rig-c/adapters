import { fixtureModelUrl } from '@rig-c/adapters-shared/fixtures';
import { loadModel, type ModelAssets, type PosedFrame, RigPlayer } from '@rig-c/play';
import { WebGLRenderer } from 'pixi.js';
import type { PixiRig } from '../../src/index.ts';

export const STAGE_BG = '#14161a';
export const PAD = 16;

const cachedAssets = new Map<string, Promise<ModelAssets>>();

export function getAssets(rigName: string): Promise<ModelAssets> {
  let promise = cachedAssets.get(rigName);
  if (!promise) {
    promise = loadModel({ modelUrl: fixtureModelUrl(rigName) });
    cachedAssets.set(rigName, promise);
  }
  return promise;
}

let sharedPixiGl: WebGLRenderer | null = null;

export async function getPixiGl(width: number, height: number): Promise<WebGLRenderer> {
  if (!sharedPixiGl) {
    const gl = new WebGLRenderer();
    await gl.init({
      width,
      height,
      resolution: 1,
      antialias: false,
      backgroundAlpha: 0,
      preserveDrawingBuffer: true,
      clearBeforeRender: true,
    });
    sharedPixiGl = gl;
  } else {
    sharedPixiGl.resize(width, height, 1);
  }
  return sharedPixiGl;
}

export function poseAt(
  assets: ModelAssets,
  time: number,
  animationName?: string,
): { animation: string; frame: PosedFrame } {
  const dummy = document.createElement('div');
  const player = new RigPlayer(dummy, assets);
  const animation = animationName ?? assets.animations[0].name;
  player.play(animation);
  player.seek(time);
  const frame = player.posedFrame();
  player.dispose();
  return { animation, frame };
}

export function defaultAnimationFor(assets: ModelAssets): string {
  return assets.animations[0]?.name ?? '';
}

export function readBoneNames(rig: PixiRig): readonly string[] {
  let names: readonly string[] = [];
  rig.adjust = (bones) => {
    names = bones.names;
  };
  rig.adjust = null;
  return names;
}
