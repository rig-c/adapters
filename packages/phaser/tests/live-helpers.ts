import Phaser from 'phaser';
import { RigPlayer, type ModelAssets } from '@rig-c/play';

export const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
export function native(game: Phaser.Game) { return game.renderer as Phaser.Renderer.WebGL.WebGLRenderer; }
export function pixels(game: Phaser.Game): number {
  const canvas = document.createElement('canvas'); canvas.width = game.canvas.width; canvas.height = game.canvas.height;
  const ctx = canvas.getContext('2d')!; ctx.drawImage(game.canvas, 0, 0);
  const data = ctx.getImageData(0, 0, canvas.width, canvas.height).data; let n = 0;
  for (let i = 3; i < data.length; i += 4) if (data[i]) n++; return n;
}
export function bare(assets: ModelAssets) { return new RigPlayer(document.createElement('div'), assets, { mode: 'canvas' }); }
