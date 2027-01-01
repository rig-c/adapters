import Phaser from 'phaser';
import type { BlendMode, LiveAttachment, LiveFrame, PosedClip, PosedFrame, PosedMesh, PosedRegion, PosedSlot } from '@rig-c/play';
import { PhaserRenderer, getPhaserLivePageTextureCount, getPhaserPageRefCount, getPhaserPageTexture, readMeshScreenVertices, type PhaserRegionView } from '../src/index.ts';
import { assetsFor, blendFactors, gameFor } from './host.ts';

const ORIGIN = 20;
const QUAD = [0, 0, 0, -64, 64, -64, 64, 0];
const UVS = [0, 0, 0, 1, 1, 1, 1, 0];
const QUAD_INDICES = [0, 1, 2, 0, 2, 3];
const BLENDS: Record<BlendMode, number[]> = {
  Normal: [1, 771, 1, 771],
  Additive: [1, 1, 1, 1],
  Multiply: [774, 771, 1, 771],
  Screen: [1, 769, 1, 769],
};

function mesh(slot = 'mesh', z = 0): PosedMesh {
  return {
    kind: 'mesh', slot, z, page: 'white', pma: false, blend: 'Normal', sequence: 0,
    vertices: [...QUAD], uvs: [...UVS], triangles: [...QUAD_INDICES], tint: [1, 1, 1, 1],
  };
}

async function pageImage(color: string, rightColor = color) {
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = 2;
  const ctx = canvas.getContext('2d')!;
  ctx.fillStyle = color;
  ctx.fillRect(0, 0, 1, 2);
  ctx.fillStyle = rightColor;
  ctx.fillRect(1, 0, 1, 2);
  const image = new Image();
  image.src = canvas.toDataURL();
  await image.decode();
  return image;
}

async function setup() {
  const [source, white, red] = await Promise.all([assetsFor('walk'), pageImage('#ffffff'), pageImage('#ff0000', '#0000ff')]);
  const assets = { ...source, pageImages: new Map([['white', white], ['red', red]]) };
  const { game, scene } = await gameFor();
  const native = game.renderer as Phaser.Renderer.WebGL.WebGLRenderer;
  const root = scene.add.container(ORIGIN, ORIGIN);
  const views = () => root.list.filter((child): child is PhaserRegionView => child instanceof Phaser.GameObjects.Mesh2D);
  const step = () => game.step(0, 0);
  return { assets, game, scene, native, root, views, step, white, red };
}

type Host = Awaited<ReturnType<typeof setup>>;

function nativeRows(host: Host) {
  return host.views().map((view) => ({
    name: view.name,
    points: readMeshScreenVertices(view),
    cpuUVs: view.vertices.filter((_, i) => i % 4 >= 2).map(Math.fround),
    nativeUVs: Array.from(view.slotBuffers!.uv.viewF32!),
    indices: Array.from(view.slotBuffers!.index.viewU16!),
    count: view.slotBuffers!.count,
    light: [...view.slotLight],
    dark: [...view.slotDark],
    tint: view.tint,
    alpha: view.alpha,
    blend: blendFactors(host.native, view.blendMode),
    page: [...host.assets.pageImages].find(([, image]) =>
      getPhaserPageTexture(host.native, image, !view.texture.source[0].glTexture!.pma) === view.texture)?.[0],
    uploadPma: view.texture.source[0].glTexture!.pma,
  }));
}

function expectedRows(order: readonly PosedSlot[], x: number, y: number) {
  const clamp = (value: number) => Math.min(1, Math.max(0, value));
  return order.map((slot) => {
    const coords = slot.kind === 'region' ? slot.corners : slot.vertices;
    const indices = slot.kind === 'region' ? QUAD_INDICES : slot.triangles;
    return {
      name: slot.slot,
      points: coords.map((coord, i) => Math.fround(i % 2 ? y - coord : x + coord)),
      cpuUVs: slot.uvs.map(Math.fround),
      nativeUVs: slot.uvs.map(Math.fround),
      indices: [...indices],
      count: indices.length,
      light: slot.tint.slice(0, 3),
      dark: slot.dark ? [...slot.dark] : [0, 0, 0],
      tint: slot.tint.slice(0, 3).reduce((rgb, value) => (rgb << 8) | Math.round(clamp(value) * 255), 0),
      alpha: clamp(slot.tint[3]),
      blend: BLENDS[slot.blend],
      page: slot.page,
      uploadPma: !slot.pma,
    };
  });
}

function readCurrent(host: Host, order: readonly PosedSlot[]) {
  return { actual: nativeRows(host), expected: expectedRows(order, host.root.x, host.root.y), glError: host.native.gl.getError() };
}

function refusal(action: () => void) {
  try { action(); return ''; }
  catch (error) { return String(error); }
}

export async function posedDirtyProbe() {
  const host = await setup();
  const { assets, native, root, views, step, white, red, scene } = host;
  const baselinePages = getPhaserLivePageTextureCount(native);
  const baselinePrograms = new Set(native.glProgramWrappers);
  const renderer = new PhaserRenderer(root, assets);
  const rendererPrograms = native.glProgramWrappers.filter((program) => !baselinePrograms.has(program));
  const first = mesh(), second = mesh('second', 1);
  const order: PosedSlot[] = [first, second];
  const frame: PosedFrame = { order };
  const capture = (label: string) => {
    renderer.render(frame);
    step();
    return { label, ...readCurrent(host, order) };
  };
  try {
    const stages = [capture('initial')];
    const whiteKey = getPhaserPageTexture(native, white)?.key;
    const originalView = views()[0];
    root.setPosition(ORIGIN + 10, ORIGIN + 5);
    step();
    stages.push({ label: 'parent moved without resubmitting the frame', ...readCurrent(host, order) });
    first.vertices[0] = 8;
    stages.push(capture('positions'));
    first.uvs[0] = 0.25;
    stages.push(capture('same UV array'));
    let getterUV = 0.25;
    const accessorUVs = [...first.uvs];
    Object.defineProperty(accessorUVs, 0, { get: () => getterUV });
    Object.freeze(accessorUVs);
    first.uvs = accessorUVs;
    stages.push(capture('frozen UV array with a getter'));
    getterUV = 0.5;
    stages.push(capture('same frozen UV getter returned a new value'));
    first.uvs = [...first.uvs];
    first.triangles[2] = 3;
    stages.push(capture('same index array'));
    first.tint.splice(0, 4, 0.5, 0.25, 0.75, 0.5);
    stages.push(capture('same light and alpha tuple'));
    first.dark = [0.125, 0.25, 0.375];
    stages.push(capture('dark added'));
    first.dark[1] = 0.75;
    stages.push(capture('same dark tuple'));
    delete first.dark;
    first.blend = 'Multiply';
    stages.push(capture('dark removed and blend changed'));
    first.page = 'red';
    stages.push(capture('page changed'));
    const redKey = getPhaserPageTexture(native, red)?.key;
    first.pma = true;
    stages.push(capture('same page different PMA'));
    const redPmaKey = getPhaserPageTexture(native, red, true)?.key;
    first.vertices.push(32, -96);
    first.uvs.push(0.5, 0.5);
    first.triangles.push(2, 3, 4);
    stages.push(capture('same geometry arrays grew'));
    first.vertices.length -= 2;
    first.uvs.length -= 2;
    first.triangles.length -= 3;
    stages.push(capture('same geometry arrays shrank'));
    first.uvs[0] = 0.75;
    first.triangles[2] = 2;
    Object.freeze(first.uvs);
    Object.freeze(first.triangles);
    stages.push(capture('last edit before freezing the same arrays'));
    const region: PosedRegion = { ...first, kind: 'region', region: 'quad', corners: first.vertices };
    order[0] = region;
    stages.push(capture('same name mesh to region'));
    order[0] = first;
    stages.push(capture('same name region to mesh'));
    const currentView = views()[0];
    const removed = currentView.slotBuffers!;
    order.reverse();
    stages.push(capture('same order array reversed'));
    const reorderedViewRetained = views()[1] === currentView;
    order.pop();
    stages.push(capture('same order array lost a slot'));
    const removalReleased = currentView.slotBuffers === undefined && !native.glVAOWrappers.includes(removed.vao)
      && [removed.position, removed.uv, removed.index].every((buffer) => !native.glBufferWrappers.includes(buffer));
    order.push(first);
    stages.push(capture('same order array regained slot'));
    const readded = views()[1];
    const readdedIsNew = readded !== currentView && readded !== originalView;
    order.length = 0;
    stages.push(capture('empty order'));
    order.push(first, second);
    stages.push(capture('order restored'));
    const beforeDispose = views();
    const disposableBuffers = beforeDispose.map((view) => view.slotBuffers!);
    const textureKeys = [whiteKey, redKey, redPmaKey];
    renderer.dispose();
    renderer.dispose();
    const disposedClean = root.list.length === 0 && renderer.drawnFrame === null
      && getPhaserLivePageTextureCount(native) === baselinePages
      && rendererPrograms.length > 0 && rendererPrograms.every((program) => !native.glProgramWrappers.includes(program))
      && disposableBuffers.every(({ position, uv, index, vao }) => !native.glVAOWrappers.includes(vao)
        && [position, uv, index].every((buffer) => !native.glBufferWrappers.includes(buffer)))
      && [getPhaserPageRefCount(native, white), getPhaserPageRefCount(native, red), getPhaserPageRefCount(native, red, true)].every((count) => count === 0)
      && textureKeys.every((key) => key !== undefined && !scene.textures.exists(key));
    const disposedMessage = refusal(() => renderer.render(frame));
    const recreated = new PhaserRenderer(root, assets);
    try {
      recreated.render(frame);
      step();
      stages.push({ label: 'recreated with same frame', ...readCurrent(host, order) });
      const recreatedWithNewResources = views().every((view) =>
        !beforeDispose.includes(view) && !textureKeys.includes(view.texture.key));
      return { stages, reorderedViewRetained, removalReleased, readdedIsNew, disposedClean, disposedMessage, recreatedWithNewResources };
    } finally { recreated.dispose(); }
  } finally { renderer.dispose(); root.destroy(); }
}

export async function liveDirtyProbe() {
  const host = await setup();
  const { assets, root, step } = host;
  const renderer = new PhaserRenderer(root, assets);
  const first = mesh(), second = mesh('second', 1);
  // Start both position and tint spans at a nonzero offset to catch row-offset reuse.
  const toAttachment = (slot: PosedMesh, offset: number, slotIndex: number) => ({
    slot: slot.slot, slotIndex, attachment: slot.slot, placeholder: slot.slot, skin: 'default',
    kind: 'mesh' as const, region: null, page: slot.page, pma: slot.pma, blend: slot.blend,
    offset, count: slot.vertices.length, uvs: new Float64Array(slot.uvs), triangles: new Uint16Array(slot.triangles),
    dark: new Float64Array([0, 0, 0]), clip: null,
  } satisfies LiveAttachment);
  const a = toAttachment(first, 8, 1), b = toAttachment(second, 16, 2);
  const vertices = new Float64Array([99, 99, 99, 99, 99, 99, 99, 99, ...QUAD, ...QUAD, ...QUAD]);
  const tint = new Float64Array([0, 0, 0, 0, ...first.tint, ...second.tint]);
  const drawOrder = new Uint16Array([0, 1]);
  const attachments = [a, b];
  const frame = { count: 2, generation: 1, vertices, tint, drawOrder, attachments } satisfies LiveFrame;
  const stages = [];
  const capture = (label: string, selected: typeof attachments) => {
    renderer.render(frame);
    step();
    const expected = selected.map((slot): PosedMesh => ({
      ...mesh(slot.slot, slot.slotIndex), page: slot.page, pma: slot.pma, blend: slot.blend,
      vertices: Array.from(vertices.slice(slot.offset, slot.offset + slot.count)),
      uvs: Array.from(slot.uvs), triangles: Array.from(slot.triangles),
      tint: [tint[slot.slotIndex * 4], tint[slot.slotIndex * 4 + 1], tint[slot.slotIndex * 4 + 2], tint[slot.slotIndex * 4 + 3]],
      dark: [slot.dark[0], slot.dark[1], slot.dark[2]],
    }));
    return { label, ...readCurrent(host, expected) };
  };
  try {
    stages.push(capture('initial', [a, b]));
    vertices[8] = 12;
    tint.set([0.25, 0.5, 0.75, 0.5], 4);
    a.dark[0] = 0.5;
    stages.push(capture('same dynamic spans', [a, b]));
    a.uvs[0] = 0.375;
    stages.push(capture('same typed UV span', [a, b]));
    a.triangles[2] = 3;
    stages.push(capture('same typed index span', [a, b]));
    a.offset = 24;
    vertices[24] = 24;
    a.page = 'red';
    a.pma = true;
    a.blend = 'Screen';
    drawOrder.set([1, 0]);
    stages.push(capture('same metadata and order table', [b, a]));
    frame.count = 1;
    stages.push(capture('same frame count decreased', [b]));
    frame.count = 2;
    stages.push(capture('same frame count recovered', [b, a]));
    const accepted = renderer.drawnFrame;
    const acceptedSnapshot = JSON.stringify(accepted);
    const before = nativeRows(host);
    b.uvs[0] = 0.25;
    a.offset = vertices.length;
    const refusalMessage = refusal(() => renderer.render(frame));
    step();
    const after = nativeRows(host);
    const retained = renderer.drawnFrame === accepted && JSON.stringify(renderer.drawnFrame) === acceptedSnapshot;
    a.offset = 24;
    frame.generation++;
    stages.push(capture('same live frame recovered', [b, a]));
    const recoveredSnapshot = renderer.drawnFrame;
    const detached = recoveredSnapshot?.generation === 2 && recoveredSnapshot.order[0].uvs[0] === 0.25
      && JSON.stringify(accepted) === acceptedSnapshot;
    return { stages, before, after, refusalMessage, retained, detached };
  } finally { renderer.dispose(); root.destroy(); }
}

export async function refusalDirtyProbe() {
  const host = await setup();
  const { assets, native, root, views, step, white } = host;
  const renderer = new PhaserRenderer(root, assets);
  const leading = mesh('leading'), bad = mesh('candidate', 1);
  const clip: PosedClip = { polygon: [0, 0, 32, 0, 32, -64, 0, -64], inverse: false, convex: false };
  bad.clip = clip;
  bad.dark = [0.125, 0.25, 0.375];
  const accepted: PosedFrame = { order: [leading, bad] };
  const candidate: PosedFrame = { order: [mesh('pending', 2), bad] };
  candidate.order[0].page = 'red';
  try {
    renderer.render(accepted);
    step();
    const baselinePages = getPhaserLivePageTextureCount(native);
    const children = [...root.list];
    const buffers = views().map((view) => view.slotBuffers);
    const before = nativeRows(host);
    const corruptions: Array<{ label: string; corrupt: () => void; repair: () => void }> = [
      { label: 'uvs', corrupt: () => { bad.uvs[0] = NaN; }, repair: () => { bad.uvs[0] = 0.25; } },
      { label: 'triangle index', corrupt: () => { bad.triangles[0] = 4; }, repair: () => { bad.triangles[0] = 0; } },
      { label: 'tint', corrupt: () => { bad.tint[3] = Infinity; }, repair: () => { bad.tint[3] = 0.5; } },
      { label: 'dark', corrupt: () => { bad.dark![1] = NaN; }, repair: () => { bad.dark![1] = 0.75; } },
      { label: 'clip', corrupt: () => { clip.polygon[2] = NaN; }, repair: () => { clip.polygon[2] = 40; } },
      { label: 'missing page', corrupt: () => { assets.pageImages.delete('white'); }, repair: () => { assets.pageImages.set('white', white); } },
      { label: 'undecoded page', corrupt: () => { assets.pageImages.set('white', new Image()); }, repair: () => { assets.pageImages.set('white', white); } },
      { label: 'duplicate slot', corrupt: () => { candidate.order.push(bad); }, repair: () => { candidate.order.pop(); } },
    ];
    const refusals = [];
    for (const { label, corrupt, repair } of corruptions) {
      corrupt();
      const message = refusal(() => renderer.render(candidate));
      repair();
      step();
      const unchanged = renderer.drawnFrame === accepted && root.list.length === children.length
        && children.every((child, index) => root.list[index] === child)
        && views().every((view, index) => view.slotBuffers === buffers[index])
        && getPhaserLivePageTextureCount(native) === baselinePages;
      refusals.push({ label, message, unchanged, actual: nativeRows(host) });
    }
    renderer.render(candidate);
    step();
    return { refusals, before, recovered: readCurrent(host, candidate.order), acceptedRecovery: renderer.drawnFrame === candidate };
  } finally { renderer.dispose(); root.destroy(); }
}

export async function clipDirtyProbe() {
  const host = await setup();
  const { assets, game, native, root, step, views } = host;
  const renderer = new PhaserRenderer(root, assets);
  const a = mesh('clipped'), b = mesh('unclipped', 1);
  b.vertices = b.vertices.map((coord, i) => i % 2 === 0 ? coord + 80 : coord);
  const clip: PosedClip = { polygon: [0, 0, 32, 0, 32, -64, 0, -64], inverse: false, convex: false };
  a.clip = clip;
  const frame: PosedFrame = { order: [a, b] };
  const copy = document.createElement('canvas');
  copy.width = 180;
  copy.height = 100;
  const ctx = copy.getContext('2d')!;
  const read = (label: string) => {
    renderer.render(frame);
    step();
    ctx.clearRect(0, 0, copy.width, copy.height);
    ctx.drawImage(game.canvas, 0, 0);
    const sample = (x: number, y: number) => Array.from(ctx.getImageData(ORIGIN + x, ORIGIN + y, 1, 1).data);
    const layout = root.list.map((child) => child instanceof Phaser.GameObjects.Mesh2D ? child.name
      : child instanceof Phaser.GameObjects.Stencil ? 'open'
      : child instanceof Phaser.GameObjects.StencilReference ? 'close' : 'unexpected');
    return { label, layout, left: sample(16, 20), right: sample(48, 16), notch: sample(32, 50), outside: sample(96, 16), glError: native.gl.getError() };
  };
  try {
    const stages = [read('initial')];
    const initialHelpers = root.list.filter((child) => !views().some((view) => view === child));
    stages.push(read('held'));
    const reusedHelpers = initialHelpers.every((child) => root.list.includes(child));
    for (let i = 0; i < clip.polygon.length; i += 2) clip.polygon[i] += 32;
    stages.push(read('same polygon moved'));
    clip.inverse = true;
    stages.push(read('same clip became inverse'));
    clip.inverse = false;
    clip.polygon.splice(0, clip.polygon.length, 0, 0, 64, 0, 64, -64, 32, -32, 0, -64);
    stages.push(read('same polygon became concave'));
    clip.convex = true;
    stages.push(read('same clip enabled convex hull'));
    delete a.clip;
    a.tint[3] = 0;
    stages.push(read('clip removed and alpha became zero'));
    a.tint[3] = 1;
    a.page = 'red';
    a.uvs.splice(0, 8, 0.25, 0.5, 0.25, 0.5, 0.25, 0.5, 0.25, 0.5);
    stages.push(read('alpha recovered on new page'));
    a.uvs.splice(0, 8, 0.75, 0.5, 0.75, 0.5, 0.75, 0.5, 0.75, 0.5);
    stages.push(read('same UV array sampled the other texel'));
    a.dark = [0, 0, 0];
    stages.push(read('dark tuple initialized'));
    a.dark[0] = 1;
    stages.push(read('same dark tuple changed the shader output'));
    delete a.dark;
    a.triangles.splice(3, 3, 0, 1, 2);
    stages.push(read('same index array removed the upper triangle'));
    const clippedView = views()[0];
    clippedView.setVisible(false);
    stages.push(read('native view hidden'));
    clippedView.setVisible(true);
    stages.push(read('native view visible again'));
    return { stages, reusedHelpers };
  } finally { renderer.dispose(); root.destroy(); }
}

export async function heldDirtyProbe(alwaysUpload: boolean) {
  const host = await setup();
  const { assets, root, views, step } = host;
  const renderer = new PhaserRenderer(root, assets);
  const a = mesh(), frame: PosedFrame = { order: [a, mesh('second', 1)] };
  try {
    renderer.render(frame);
    step();
    const [first] = views();
    const buffers = first.slotBuffers!;
    const calls = { alpha: 0, blend: 0, placement: 0, position: 0, uv: 0, index: 0 };
    const originals = {
      alpha: first.setAlpha, blend: first.setBlendMode, placement: root.bringToTop,
      position: buffers.position.update, uv: buffers.uv.update, index: buffers.index.update,
    };
    let renderingFrame = false;
    // Container drawing also calls setAlpha. Observe the adapter submit separately.
    first.setAlpha = (...args) => { if (renderingFrame) calls.alpha++; return originals.alpha.apply(first, args); };
    first.setBlendMode = (...args) => { if (renderingFrame) calls.blend++; return originals.blend.apply(first, args); };
    root.bringToTop = (...args) => { if (renderingFrame) calls.placement++; return originals.placement.apply(root, args); };
    buffers.position.update = (...args) => { calls.position++; return originals.position.apply(buffers.position, args); };
    buffers.uv.update = (...args) => { calls.uv++; return originals.uv.apply(buffers.uv, args); };
    buffers.index.update = (...args) => { calls.index++; return originals.index.apply(buffers.index, args); };
    try {
      renderer.alwaysReuploadGeometry = alwaysUpload;
      renderingFrame = true;
      renderer.render(frame);
      renderingFrame = false;
      step();
      const missing = host.native.blendModes.length;
      const missingBlend = refusal(() => blendFactors(host.native, missing));
      return { calls, missingBlend, retained: first === views()[0] && first.slotBuffers === buffers, ...readCurrent(host, frame.order) };
    } finally {
      first.setAlpha = originals.alpha;
      first.setBlendMode = originals.blend;
      root.bringToTop = originals.placement;
      buffers.position.update = originals.position;
      buffers.uv.update = originals.uv;
      buffers.index.update = originals.index;
    }
  } finally { renderer.dispose(); root.destroy(); }
}
