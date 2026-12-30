import { CanvasRenderer, type ModelAssets, type PosedFrame, type PosedMesh } from '@rig-c/play';
import { Container, type Mesh, type MeshGeometry } from 'pixi.js';
import { Group, OrthographicCamera, Scene, WebGLRenderer } from 'three';
import { PixiRenderer, readMeshScreenVertices as pixiVertices } from '../../pixi/src/index.ts';
import { getAssets, getPixiGl, poseAt } from '../../pixi/tests/probes/context.ts';
import { PhaserRenderer, readMeshScreenVertices as phaserVertices } from '../../phaser/src/index.ts';
import Phaser from 'phaser';
import { compositeOnBackdrop } from '../../pixi/tests/probes/frames.ts';
import { ThreeRenderer, readMeshScreenVertices as threeVertices, type ThreeSlotMesh } from '../../three/src/index.ts';

type Host = 'pixi' | 'phaser' | 'three';
const size = 256;

function composite(canvas: HTMLCanvasElement) {
  if (canvas.width !== size || canvas.height !== size) throw new Error(`Expected ${size}px square, got ${canvas.width}x${canvas.height}`);
  return compositeOnBackdrop(canvas, size, size);
}

async function openHost(host: Host, assets: ModelAssets) {
  if (host === 'pixi') {
    const gl = await getPixiGl(size, size);
    const stage = new Container(), root = stage.addChild(new Container());
    const renderer = new PixiRenderer(root, assets);
    return {
      draw(frame: PosedFrame) {
        renderer.render(frame);
        gl.render({ container: stage });
        const meshes = root.children as Mesh<MeshGeometry>[];
        return { png: composite(gl.canvas as HTMLCanvasElement), names: meshes.map(m => m.label), points: meshes.flatMap(pixiVertices) };
      },
      dispose() { renderer.dispose(); stage.destroy({ children: true }); },
    };
  }
  if (host === 'phaser') {
    const scene = await new Promise<Phaser.Scene>(resolve => {
      new Phaser.Game({
        type: Phaser.WEBGL, width: size, height: size, transparent: true,
        audio: { noAudio: true }, banner: false,
        render: { antialias: false, antialiasGL: false, roundPixels: false, preserveDrawingBuffer: true },
        scene: { create(this: Phaser.Scene) { queueMicrotask(() => resolve(this)); } },
      });
    });
    const game = scene.game;
    game.loop.stop();
    const root = scene.add.container(0, 0), renderer = new PhaserRenderer(root, assets);
    return {
      draw(frame: PosedFrame) {
        renderer.render(frame);
        game.step(0, 0);
        const meshes = root.list.filter(view => view instanceof Phaser.GameObjects.Mesh2D);
        return { png: composite(game.canvas), names: meshes.map(m => m.name), points: meshes.flatMap(phaserVertices) };
      },
      dispose() { renderer.dispose(); root.destroy(); game.destroy(true); game.step(0, 0); },
    };
  }
  const gl = new WebGLRenderer({ alpha: true, antialias: false, preserveDrawingBuffer: true });
  gl.setSize(size, size);
  const scene = new Scene(), root = new Group();
  scene.add(root);
  const camera = new OrthographicCamera(0, size, 0, -size, 0.1, 2000);
  camera.position.z = 1000;
  const renderer = new ThreeRenderer(root, assets, gl);
  return {
    draw(frame: PosedFrame) {
      renderer.render(frame);
      gl.render(scene, camera);
      const meshes = [...root.children] as ThreeSlotMesh[];
      meshes.sort((a, b) => a.renderOrder - b.renderOrder);
      return { png: composite(gl.domElement), names: meshes.map(m => m.name), points: meshes.flatMap(m => threeVertices(m, camera, size, size)) };
    },
    dispose() { renderer.dispose(); gl.dispose(); },
  };
}

// Fit a real textured mesh into a fixed viewport. Only the adapter receives defects.
function layers(mesh: PosedMesh) {
  const xs = mesh.vertices.filter((_, i) => i % 2 === 0);
  const ys = mesh.vertices.filter((_, i) => i % 2 === 1);
  const fit = (v: number, axis: number[]) => 32 + 192 * (v - Math.min(...axis)) / (Math.max(...axis) - Math.min(...axis));
  const vertices = mesh.vertices.map((v, i) => i % 2 ? fit(v, ys) - size : fit(v, xs));
  const base: PosedMesh = { ...mesh, slot: 'base', vertices, z: 0, blend: 'Normal', tint: [0.35, 0.55, 1, 0.65] };
  const overlay: PosedMesh = {
    ...base, slot: 'overlay', z: 1, blend: 'Additive', tint: [1, 0.7, 0.4, 0.75],
    vertices: vertices.map((v, i) => i % 2 ? v : v + 12 + 0.06 * vertices[i + 1]),
    clip: { polygon: [16, -16, 128, -16, 128, -240, 16, -240], inverse: false, convex: true },
  };
  return { base, overlay };
}

async function stress(host: Host) {
  const assets = await getAssets('glow');
  const mesh = poseAt(assets, 0.5, 'burn').frame.order.find(s => s.kind === 'mesh');
  if (!mesh) throw new Error('glow/burn at 0.5 needs a mesh');
  const { base, overlay } = layers(mesh);
  const target = await openHost(host, assets);
  const oracle = new CanvasRenderer(document.createElement('div'), assets.pageImages);
  oracle.backend = 'webgl';
  oracle.pixelRatio = 1;
  oracle.viewport = { x: 0, y: -size, width: size, height: size };
  function capture(name: string, expected: PosedMesh[], actual = expected) {
    oracle.render({ order: expected });
    const reference = composite(oracle.canvas);
    const result = target.draw({ order: actual });
    const coords = expected.flatMap(s => s.vertices.map((v, i) => Math.fround(i % 2 ? -v : v)));
    return {
      name, reference, backend: oracle.backendActive, png: result.png,
      names: result.names, expectedNames: expected.map(s => s.slot),
      count: result.points.length, expectedCount: coords.length,
      error: Math.max(...coords.map((v, i) => Math.abs(v - result.points[i]))),
    };
  }
  try {
    const first = [base, overlay];
    const reset: PosedMesh[] = [{ ...overlay, clip: undefined, blend: 'Normal', z: 0 }, { ...base, z: 1 }];
    return [
      capture('layered', first),
      capture('reset', reset),
      capture('restored', first),
      capture('no-clip', first, [base, { ...overlay, clip: undefined }]),
      capture('shift', first, [{ ...base, vertices: base.vertices.map((v, i) => i ? v : v + 1) }, overlay]),
      capture('stale-order', reset, [...reset].reverse()),
    ];
  } finally { oracle.dispose(); target.dispose(); }
}

declare global { interface Window { stress: typeof stress } }
window.stress = stress;
