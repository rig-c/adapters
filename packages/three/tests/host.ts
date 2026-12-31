import { RigPlayer, loadModel, type ModelAssets, type PosedFrame } from '@rig-c/play';
import { fixtureModelUrl } from '@rig-c/adapters-shared/fixtures';
import { Group, Mesh, OrthographicCamera, WebGLRenderer } from 'three';
import { type ThreeSlotMesh } from '../src/index.ts';

const cache = new Map<string, Promise<ModelAssets>>();
export async function assetsFor(name: string) { let p = cache.get(name); if (!p) { p = loadModel({ modelUrl: fixtureModelUrl(name) }); cache.set(name, p); } return p; }
export async function posed(name: string, animation: string | undefined, time: number) {
  const assets = await assetsFor(name), player = new RigPlayer(document.createElement('div'), assets);
  player.play(animation ?? assets.animations[0].name); player.seek(time);
  const frame = player.posedFrame(); player.dispose(); return { assets, frame };
}
let webgl: WebGLRenderer | undefined;
export function host(width: number, height: number) {
  webgl ??= new WebGLRenderer({ alpha: true, premultipliedAlpha: true, antialias: false, preserveDrawingBuffer: true });
  webgl.setPixelRatio(1); webgl.setSize(width, height); webgl.setClearColor(0, 0); return webgl;
}
export function bounds(frame: PosedFrame) {
  const points = frame.order.flatMap((s) => s.kind === 'region' ? s.corners : s.vertices);
  const xs = points.filter((_, i) => i % 2 === 0), ys = points.filter((_, i) => i % 2 === 1);
  const left = Math.floor(Math.min(...xs)) - 16, right = Math.ceil(Math.max(...xs)) + 16;
  const top = Math.ceil(Math.max(...ys)) + 16, bottom = Math.floor(Math.min(...ys)) - 16;
  return { left, right, top, bottom, width: right - left, height: top - bottom };
}
export function cameraFor(box: ReturnType<typeof bounds>) { const c = new OrthographicCamera(box.left, box.right, box.top, box.bottom, 0.1, 2000); c.position.z = 1000; c.updateMatrixWorld(); return c; }
export function composite(canvas: HTMLCanvasElement) {
  const out = document.createElement('canvas'); out.width = canvas.width; out.height = canvas.height;
  const ctx = out.getContext('2d')!; ctx.fillStyle = '#14161a'; ctx.fillRect(0, 0, out.width, out.height); ctx.drawImage(canvas, 0, 0);
  return out.toDataURL('image/png').split(',')[1];
}
export function views(root: Group): ThreeSlotMesh[] { return root.children.filter((x) => x instanceof Mesh) as ThreeSlotMesh[]; }
