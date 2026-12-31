import Phaser from 'phaser';
import { RigPlayer, loadModel, type PosedFrame, type LiveFrame } from '@rig-c/play';
import { PhaserRenderer } from '../src/index.ts';
import { bounds, assetsFor, gameFor } from './host.ts';
import { makePremultipliedTwinImage } from '../../shared/tests/png.ts';

export async function livePictureProbe(options: {
  rigName: string; animation?: string; time: number; pma?: boolean; poser?: 'auto' | 'oracle';
  mutant?: 'vertices' | 'clip' | 'dark' | 'pma' | 'order';
}) {
  const publicBench = options.rigName === 'spineboy' || options.rigName === 'raptor';
  const baseAssets = publicBench
    ? await loadModel({ modelUrl: `/bench/${options.rigName}/skeleton.model.json`, regions: 'none', setsUrl: null })
    : await assetsFor(options.rigName);
  const urls: string[] = [];
  let assets = baseAssets;
  if (options.pma) {
    const pages = new Map<string, HTMLImageElement>();
    for (const [name, page] of baseAssets.pageImages) {
      const twin = await makePremultipliedTwinImage(page);
      pages.set(name, twin.image); urls.push(twin.url);
    }
    assets = { ...baseAssets, pageImages: pages };
  }
  const player = new RigPlayer(document.createElement('div'), baseAssets, { mode: 'canvas', poser: options.poser ?? 'oracle', liveFrameChecks: true });
  const animation = options.animation ?? baseAssets.animations[0].name;
  player.play(animation, { loop: true }); player.seek(options.time);
  const original = player.posedFrame();
  const snapshot: PosedFrame = options.pma ? { order: original.order.map((slot) => ({ ...slot, pma: true })) } : original;
  const borrowed = player.liveFrame();
  let live: LiveFrame = borrowed;
  if (options.pma || options.mutant) {
    const vertices = new Float64Array(borrowed.vertices.length);
    for (let i = 0; i < vertices.length; i++) vertices[i] = borrowed.vertices[i] + (options.mutant === 'vertices' && i % 2 === 0 ? 20 : 0);
    const drawOrder = new Int32Array(borrowed.count);
    for (let i = 0; i < drawOrder.length; i++) drawOrder[i] = borrowed.drawOrder[options.mutant === 'order' ? drawOrder.length - 1 - i : i];
    const attachments = borrowed.attachments.map((a) => ({
      ...a,
      pma: options.mutant === 'pma' ? false : options.pma ? true : a.pma,
      clip: options.mutant === 'clip' ? null : a.clip,
      dark: options.mutant === 'dark' ? null : a.dark,
    }));
    live = { generation: borrowed.generation, count: borrowed.count, vertices, drawOrder, tint: borrowed.tint, attachments };
  }
  const box = bounds(snapshot), { game, scene } = await gameFor();
  game.scale.resize(box.width, box.height);
  const gl = (game.renderer as Phaser.Renderer.WebGL.WebGLRenderer).gl;
  const readPixels = (): Uint8Array => {
    const out = new Uint8Array(box.width * box.height * 4);
    gl.finish(); gl.readPixels(0, 0, box.width, box.height, gl.RGBA, gl.UNSIGNED_BYTE, out);
    return out;
  };
  const root = scene.add.container(-box.left, box.top);
  const old = new PhaserRenderer(root, assets), renderer = new PhaserRenderer(root, assets);
  try {
    old.render(snapshot); game.step(0, 0); const expected = readPixels();
    old.dispose();
    renderer.render(live); game.step(0, 0); const actual = readPixels();
    let byteDifferences = 0, contentPixels = 0;
    for (let i = 0; i < actual.length; i++) if (actual[i] !== expected[i]) byteDifferences++;
    for (let i = 3; i < expected.length; i += 4) if (expected[i] !== 0) contentPixels++;
    return {
      byteDifferences, contentPixels, poser: player.poser, order: snapshot.order.length,
      clips: snapshot.order.filter((slot) => slot.clip).length, darks: snapshot.order.filter((slot) => slot.dark).length,
      blends: Array.from(new Set(snapshot.order.map((slot) => slot.blend))), pma: options.pma ?? false,
    };
  } finally {
    old.dispose(); renderer.dispose(); root.destroy(); player.dispose();
    if (publicBench) baseAssets.dispose();
    for (const url of urls) URL.revokeObjectURL(url);
  }
}
