import { loadModel, type ModelAssets, type PosedFrame } from '@rig-c/play';
import { fixtureModelUrl } from '@rig-c/adapters-shared/fixtures';
import Phaser from 'phaser';

const assetsCache = new Map<string, Promise<ModelAssets>>();
export function assetsFor(rig: string): Promise<ModelAssets> {
  let promise = assetsCache.get(rig);
  if (!promise) { promise = loadModel({ modelUrl: fixtureModelUrl(rig) }); assetsCache.set(rig, promise); }
  return promise;
}

let gamePromise: Promise<{ game: Phaser.Game; scene: Phaser.Scene }> | undefined;
export function gameFor(): Promise<{ game: Phaser.Game; scene: Phaser.Scene }> {
  return gamePromise ??= new Promise((resolve) => {
    const game = new Phaser.Game({
      type: Phaser.WEBGL, width: 800, height: 600, transparent: true,
      audio: { noAudio: true }, banner: false,
      render: { antialias: false, antialiasGL: false, roundPixels: false, preserveDrawingBuffer: true },
      scene: { create(this: Phaser.Scene) { queueMicrotask(() => { game.loop.stop(); resolve({ game, scene: this }); }); } },
    });
  });
}

export function blendFactors(renderer: Phaser.Renderer.WebGL.WebGLRenderer, index: number | string): number[] {
  if (typeof index !== 'number') throw new Error(`HARNESS_BLEND: expected numeric native blend index, found ${index}`);
  const factors = renderer.blendModes[index]?.func;
  if (!factors) throw new Error(`HARNESS_BLEND: native blend ${index} has no factors (expected a native blend factor array)`);
  return [...factors];
}

export function composite(canvas: HTMLCanvasElement): string {
  const target = document.createElement('canvas'); target.width = canvas.width; target.height = canvas.height;
  const ctx = target.getContext('2d'); if (!ctx) throw new Error('HARNESS_CONTEXT: 2d context absent');
  ctx.fillStyle = '#14161a'; ctx.fillRect(0, 0, target.width, target.height); ctx.drawImage(canvas, 0, 0);
  return target.toDataURL().split(',')[1];
}

export function bounds(frame: PosedFrame) {
  const coords = frame.order.flatMap((slot) => slot.kind === 'region' ? slot.corners : slot.vertices);
  const xs = coords.filter((_, i) => i % 2 === 0), ys = coords.filter((_, i) => i % 2 === 1);
  const left = Math.floor(Math.min(...xs)) - 16, top = Math.ceil(Math.max(...ys)) + 16;
  const bottom = Math.floor(Math.min(...ys)) - 16;
  return { left, top, bottom, width: Math.ceil(Math.max(...xs)) + 16 - left, height: top - bottom };
}
