import { CanvasRenderer, type PosedFrame, type PosedSlot } from '@rig-c/play';
import { BufferAttribute, Group, OrthographicCamera, PerspectiveCamera, Scene, Vector3 } from 'three';
import { ThreeRenderer, readMeshScreenVertices } from '../src/index.ts';
import { makePremultipliedTwinImage } from '../../shared/tests/png.ts';
import { posed, host, bounds, cameraFor, composite, views } from './host.ts';

export type Mutant = 'none' | 'drop-slot' | 'swap-order' | 'ignore-clip' | 'drop-dark' | 'ignore-pma' | 'shift-vertex';
function mutated(frame: PosedFrame, mutant: Mutant): PosedFrame {
  const order = frame.order.map((slot): PosedSlot => mutant === 'ignore-clip' ? { ...slot, clip: undefined } : mutant === 'drop-dark' ? { ...slot, dark: undefined } : mutant === 'ignore-pma' ? { ...slot, pma: false } : slot);
  if (mutant === 'drop-slot') order.splice(Math.floor(order.length / 2), 1);
  if (mutant === 'swap-order') order.reverse();
  return { order };
}
export async function format() {
  const value = 1 + 2 ** -30, attribute = new BufferAttribute(new Float32Array([value, 0, 0]), 3);
  return { input: value, stored: attribute.getX(0), quantized: Math.fround(value), format: attribute.array.constructor.name, beyondQuantization: attribute.getX(0) - Math.fround(value) };
}
export async function geometry(name: string, animation: string | undefined, time: number, mutant: Mutant = 'none', perspective = false) {
  const { assets, frame } = await posed(name, animation, time), renderer = host(900, 640), root = new Group(), scene = new Scene(); scene.add(root);
  root.position.set(19.1, -9.2, -12.3); root.scale.set(0.9, 1.1, 1); root.rotation.set(perspective ? 0.2 : 0, perspective ? -0.35 : 0, 0.17);
  const camera = perspective ? new PerspectiveCamera(40, 900 / 640, 0.1, 5000) : new OrthographicCamera(-450, 450, 320, -320, 0.1, 5000); camera.position.z = 1400;
  const draw = new ThreeRenderer(root, assets, renderer);
  try {
    draw.render(frame); if (mutant === 'swap-order') views(root).reverse().forEach((mesh, i) => mesh.renderOrder = i);
    if (mutant === 'shift-vertex') { const attr = views(root)[0].geometry.getAttribute('position'); attr.setX(0, attr.getX(0) + 0.25); attr.needsUpdate = true; }
    renderer.render(scene, camera); root.updateWorldMatrix(true, true); camera.updateWorldMatrix(true, false);
    let coordinates = 0, maxError = 0, quantization = 0, maxLocalError = 0;
    for (const [index, mesh] of views(root).entries()) {
      const slot = frame.order[index], source = slot.kind === 'region' ? slot.corners : slot.vertices;
      const positions = mesh.geometry.getAttribute('position'), actual = readMeshScreenVertices(mesh, camera, 900, 640);
      for (let i = 0; i < source.length; i += 2) {
        const expected = new Vector3(Math.fround(source[i]), Math.fround(source[i + 1]), 0).applyMatrix4(root.matrixWorld).project(camera);
        const exact = new Vector3(source[i], source[i + 1], 0).applyMatrix4(root.matrixWorld).project(camera);
        const pixel = [(expected.x + 1) * 450, (1 - expected.y) * 320], raw = [(exact.x + 1) * 450, (1 - exact.y) * 320];
        maxLocalError = Math.max(maxLocalError, Math.abs(positions.getX(i / 2) - Math.fround(source[i])), Math.abs(positions.getY(i / 2) - Math.fround(source[i + 1])));
        for (let axis = 0; axis < 2; axis++) { maxError = Math.max(maxError, Math.abs(actual[i + axis] - pixel[axis])); quantization = Math.max(quantization, Math.abs(raw[axis] - pixel[axis])); coordinates++; }
      }
    }
    return { coordinates, maxError, maxLocalError, quantization, names: [...views(root)].sort((a, b) => a.renderOrder - b.renderOrder).map((m) => m.name), expected: frame.order.map((s) => s.slot), meshCount: views(root).length, materialCount: new Set(views(root).map((m) => m.material)).size, pageCount: new Set(frame.order.map((s) => s.page)).size, glError: renderer.getContext().getError() };
  } finally { draw.dispose(); }
}
export async function picture(name: string, animation: string | undefined, time: number, mutant: Mutant = 'none', pma = false) {
  const loaded = await posed(name, animation, time), urls: string[] = [];
  let assets = loaded.assets;
  if (pma) {
    const images = new Map<string, HTMLImageElement>();
    for (const [name, page] of assets.pageImages) { const twin = await makePremultipliedTwinImage(page); images.set(name, twin.image); urls.push(twin.url); }
    assets = { ...assets, pageImages: images };
  }
  const frame = pma ? { order: loaded.frame.order.map((s) => ({ ...s, pma: true })) } : loaded.frame;
  const box = bounds(frame), reference = new CanvasRenderer(document.createElement('div'), assets.pageImages);
  reference.pixelRatio = 1; reference.backend = 'webgl'; reference.viewport = { x: box.left, y: box.bottom, width: box.width, height: box.height }; reference.render(frame);
  const referencePng = composite(reference.canvas), backend = reference.backendActive; reference.dispose();
  const renderer = host(box.width, box.height), scene = new Scene(), root = new Group(); scene.add(root);
  const draw = new ThreeRenderer(root, assets, renderer);
  try {
    draw.render(mutated(frame, mutant)); renderer.render(scene, cameraFor(box));
    return { referencePng, threePng: composite(renderer.domElement), backend, glError: renderer.getContext().getError(), slots: frame.order.length, clipped: frame.order.filter((s) => s.clip).length, dark: frame.order.filter((s) => s.dark).length, pma };
  } finally { draw.dispose(); for (const url of urls) URL.revokeObjectURL(url); }
}
