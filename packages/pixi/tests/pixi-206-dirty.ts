import type { LiveAttachment, ModelAssets, PosedFrame, PosedMesh, PosedRegion } from '@rig-c/play';
import { ColorMatrixFilter, Container, Graphics, Mesh, Sprite, type MeshGeometry } from 'pixi.js';
import { getPageRefCount, PixiRenderer, readSpriteScreenCorners } from '../src/index.ts';
import type { PageCursor } from '../src/slot-preparation.ts';

async function image() {
  const page = new Image();
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = 16;
  page.src = canvas.toDataURL();
  await page.decode();
  return page;
}

function region(slot = 'tile'): PosedRegion {
  return {
    slot, z: 0, kind: 'region', region: 'quad', page: 'a', pma: false,
    blend: 'Normal', tint: [1, 1, 1, 1],
    corners: [0, 0, 0, 8, 8, 8, 8, 0], uvs: [0, 1, 0, 0, 1, 0, 1, 1],
  };
}

function mesh(slot = 'cloth'): PosedMesh {
  return {
    slot, z: 1, kind: 'mesh', sequence: 0, page: 'b', pma: false,
    blend: 'Normal', tint: [1, 1, 1, 1],
    vertices: [0, 0, 0, 8, 8, 8, 8, 0], uvs: [0, 1, 0, 0, 1, 0, 1, 1],
    triangles: [0, 1, 2, 2, 3, 0],
  };
}

function clip() {
  return { polygon: [0, 0, 8, 0, 8, 8, 0, 8], inverse: false, convex: true };
}

async function scene() {
  const pageImages = new Map([['a', await image()], ['b', await image()], ['c', await image()]]);
  const assets = { pageImages } as ModelAssets;
  const root = new Container();
  const renderer = new PixiRenderer(root, assets);
  const tile = region();
  const cloth = mesh();
  const frame: PosedFrame = { order: [tile, cloth] };
  const draw = () => renderer.render(frame);
  const close = () => { renderer.dispose(); root.destroy(); };
  return { root, renderer, assets, pageImages, frame, tile, cloth, draw, close };
}

function filter(view: Container) {
  const effect = view.filters?.[0];
  if (!(effect instanceof ColorMatrixFilter)) throw new Error(`Missing dark filter for ${view.label}`);
  return effect;
}

function mask(view: Container) {
  if (!(view.mask instanceof Graphics)) throw new Error(`Missing clip on ${view.label || 'root'}`);
  return view.mask;
}

// Omitting the submission deliberately leaves a stale host. Read values, never
// references into a mutable Pixi object, before the real draw and its replay.
function transitions(draw: () => void) {
  const rows: { field: string; stale: unknown; actual: unknown; replay: unknown; expected: unknown }[] = [];
  function change<T>(field: string, edit: () => void, read: () => T, expected: T) {
    edit();
    const stale = read();
    draw();
    const actual = read();
    draw();
    rows.push({ field, stale, actual, replay: read(), expected });
  }
  return { rows, change };
}

export async function fields() {
  const { tile, cloth, root, draw, close, pageImages, assets } = await scene();
  const { rows, change } = transitions(draw);
  try {
    draw();
    const sprite = () => root.children[0] as Sprite;
    const clothView = () => root.children[1] as Mesh<MeshGeometry>;
    const geometry = () => clothView().geometry;
    const replacement = await image();
    change('region image under same key', () => pageImages.set('a', replacement),
      () => sprite().texture.source.resource === replacement, true);
    const next = await image();
    change('mesh image under same key', () => pageImages.set('b', next),
      () => clothView().texture.source.resource === next, true);

    for (const [slot, view] of [[tile, sprite], [cloth, clothView]] as const) {
      const name = slot.kind;
      const page = slot.page;
      const source = () => view().texture.source;
      change(name + ' page', () => { slot.page = 'c'; }, () => source().resource === pageImages.get('c'), true);
      change(name + ' page restore', () => { slot.page = page; }, () => source().resource === pageImages.get(page), true);
      change(name + ' PMA', () => { slot.pma = true; }, () => source().alphaMode, 'premultiplied-alpha');
      change(name + ' straight', () => { slot.pma = false; }, () => source().alphaMode, 'premultiply-alpha-on-upload');

      // A second renderer can retag a shared source between two identical draws.
      const peer = new PixiRenderer(new Container(), assets);
      try {
        change(name + ' shared PMA', () => peer.render({ order: [{ ...slot, pma: true }] }),
          () => source().alphaMode, 'premultiply-alpha-on-upload');
      } finally { peer.dispose(); peer.root.destroy(); }

      change(name + ' blend', () => { slot.blend = 'Additive'; }, () => view().blendMode, 'add');
      change(name + ' tint', () => { slot.tint[1] = 0.5; }, () => view().tint, 0xff80ff);
      change(name + ' alpha', () => { slot.tint[3] = 0.25; }, () => view().alpha, 0.25);
      const style = () => [view().tint, view().alpha, view().blendMode, view().filters?.length ?? 0];
      change(name + ' dark enable', () => { slot.dark = [0.25, 0, 0]; }, style, [0xffffff, 1, 'normal', 1]);
      const matrix = () => Array.from(filter(view()).matrix);
      change(name + ' dark value', () => { slot.dark![2] = 0.5; }, matrix, [
        0.75, 0, 0, 0, 0.25, 0, 0.5, 0, 0, 0, 0, 0, 0.5, 0, 0.5, 0, 0, 0, 0.25, 0,
      ]);
      change(name + ' dark light', () => { slot.tint[0] = 0.5; }, () => matrix()[0], 0.25);
      change(name + ' dark alpha', () => { slot.tint[3] = 0.75; }, () => matrix()[18], 0.75);
      change(name + ' dark blend', () => { slot.blend = 'Screen'; }, () => filter(view()).blendMode, 'screen');
      change(name + ' dark disable', () => { delete slot.dark; }, style, [0x8080ff, 0.75, 'screen', 0]);
    }

    change('corners', () => { tile.corners[4] = tile.corners[6] = 12; },
      () => readSpriteScreenCorners(sprite()).map(v => v + 0), [0, 0, 0, -8, 12, -8, 12, 0]);
    change('region UV and basis', () => { tile.uvs[4] = tile.uvs[6] = 0.5; },
      () => [sprite().texture.uvs.x1, sprite().texture.orig.width, readSpriteScreenCorners(sprite())[4]], [0.5, 8, 12]);
    change('vertices', () => { cloth.vertices[7] = 2; }, () => Array.from(geometry().positions), [0, 0, 0, 8, 8, 8, 8, 2]);
    change('mesh UV', () => { cloth.uvs[6] = 0.5; }, () => Array.from(geometry().uvs), [0, 1, 0, 0, 1, 0, 0.5, 1]);
    change('topology', () => { cloth.triangles.splice(0, 6, 0, 1, 3, 1, 2, 3); },
      () => Array.from(geometry().indices), [0, 1, 3, 1, 2, 3]);
    change('index count', () => { cloth.triangles.length = 3; }, () => Array.from(geometry().indices), [0, 1, 3]);
    change('vertex count', () => { cloth.vertices.push(4, 4); cloth.uvs.push(0.5, 0.5); },
      () => [geometry().positions.length, geometry().uvs.length], [10, 10]);
    return rows;
  } finally { close(); }
}

export async function clips() {
  const { tile, cloth, root, draw, close } = await scene();
  const { rows, change } = transitions(draw);
  const shape = clip();
  const owners = () => [root, ...root.children].map(view => Boolean(view.mask));
  try {
    draw();
    change('partial clip', () => { tile.clip = shape; }, owners, [false, true, false]);
    const inside = (view: Container) => mask(view).containsPoint({ x: 7, y: -6 });
    change('partial polygon', () => { shape.polygon[4] = 4; }, () => inside(root.children[0]), false);
    change('partial inverse', () => { shape.inverse = true; }, () => root.children[0]._maskOptions?.inverse, true);
    change('root clip', () => { cloth.clip = shape; }, owners, [true, false, false]);
    change('root inverse', () => { shape.inverse = false; }, () => root._maskOptions?.inverse, false);
    change('root polygon', () => { shape.polygon[4] = 8; }, () => inside(root), true);
    change('separate but equal clips', () => { cloth.clip = clip(); }, owners, [false, true, true]);
    change('mask pool reassignment', () => { delete tile.clip; }, owners, [false, false, true]);
    change('clip removal', () => { delete cloth.clip; }, owners, [false, false, false]);
    return rows;
  } finally { close(); }
}

export async function membership() {
  const { tile, cloth, root, draw, frame, close } = await scene();
  const { rows, change } = transitions(draw);
  const labels = () => root.children.map(view => view.label);
  try {
    draw();
    const [sprite, original] = root.children;
    change('order', () => frame.order.reverse(), labels, ['cloth', 'tile']);
    change('hide first', () => frame.order.shift(), labels, ['tile']);
    change('hide all', () => frame.order.pop(), labels, []);
    change('restore', () => frame.order.push(tile, cloth),
      () => [root.children.length === 2, root.children[0] === sprite, root.children[1] === original], [true, true, true]);
    change('replace kind', () => { frame.order[0] = mesh(tile.slot); },
      () => root.children.map(child => child instanceof Mesh), [true, true]);
    change('restore kind', () => { frame.order[0] = tile; },
      () => root.children.map(child => child === sprite), [true, false]);

    function pair(name: string) {
      frame.order = [region(name), region(name)];
      draw();
      return root.children.slice();
    }
    const first = pair('long');
    const second = pair('x');
    const last = pair('long');
    return { rows, names: [first, second, last].map(pair => pair.map(child => child.label)),
      unique: new Set([...first, ...second]).size, restored: last.map((child, i) => child === first[i]) };
  } finally { close(); }
}

export async function skips() {
  const { tile, cloth, root, renderer, draw, close } = await scene();
  tile.dark = [0.25, 0, 0];
  tile.clip = clip();
  try {
    draw();
    const [sprite, child] = root.children;
    const geometry = (child as Mesh<MeshGeometry>).geometry;
    const buffers = [geometry.getBuffer('aPosition'), geometry.getBuffer('aUV'), geometry.indexBuffer];
    const updates = [0, 0, 0];
    buffers.forEach((buffer, i) => buffer.on('update', () => { updates[i]++; }));
    const graphics = mask(sprite);
    const clear = graphics.clear;
    let clears = 0;
    graphics.clear = function() { clears++; return clear.call(this); };
    const filters = sprite.filters;
    const effect = filter(sprite);
    const matrix = effect.matrix;
    const sample = () => ({
      stable: root.children[0] === sprite && mask(sprite) === graphics && sprite.filters === filters &&
        filter(sprite) === effect && effect.matrix === matrix && root.children[1] === child &&
        (child as Mesh<MeshGeometry>).geometry === geometry,
      clears, updates: updates.slice(),
      uploads: [renderer.positionUploadCount, renderer.uvUploadCount, renderer.triangleUploadCount],
    });

    draw();
    const held = sample();
    cloth.tint[0] = 0.25;
    draw();
    const sibling = sample();
    const changedTint = child.tint;
    // Force the redundant work that the unchanged-slot checks must detect.
    renderer.alwaysReuploadGeometry = true;
    draw();
    sprite.filters = [effect];
    graphics.clear();
    const forced = sample();
    return { held, sibling, changedTint, forced };
  } finally { close(); }
}

export async function live(checked: boolean) {
  const { root, renderer, tile, cloth, close } = await scene();
  renderer.liveFrameChecks = checked;
  const vertices = new Float64Array([...tile.corners, ...cloth.vertices]);
  const tint = new Float64Array([...tile.tint, ...cloth.tint]);
  const uvs = new Float32Array(cloth.uvs);
  const indices = new Uint32Array(cloth.triangles);
  const common = { attachment: 'quad', skin: null, placeholder: null, region: 'quad',
    pma: false, blend: 'Normal', count: 8, dark: null, clip: null } as const;
  const attachments: LiveAttachment[] = [
    { ...common, slot: tile.slot, slotIndex: 0, kind: 'region', page: 'a', offset: 0, uvs: tile.uvs, triangles: [] },
    { ...common, slot: cloth.slot, slotIndex: 1, kind: 'mesh', page: 'b', offset: 8, uvs, triangles: indices },
  ];
  const frame = { generation: 1, count: 2, drawOrder: [0, 1], vertices, tint, attachments };
  const draw = () => renderer.render(frame);
  const { rows, change } = transitions(draw);
  try {
    draw();
    const child = root.children[1] as Mesh<MeshGeometry>;
    const positions = child.geometry.positions;
    change('live vertex', () => { vertices[15] = 3; frame.generation++; }, () => child.geometry.positions[7], 3);
    change('live UV', () => { uvs[6] = 0.5; frame.generation++; }, () => child.geometry.uvs[6], 0.5);
    change('live topology', () => { indices.set([0, 1, 3, 1, 2, 3]); frame.generation++; },
      () => Array.from(child.geometry.indices), [0, 1, 3, 1, 2, 3]);
    change('live tint offset', () => { tint[6] = 0.5; frame.generation++; }, () => child.tint, 0xffff80);
    change('live order', () => { frame.drawOrder.reverse(); frame.generation++; },
      () => root.children.map(view => view.label), ['cloth', 'tile']);
    change('live count', () => { frame.count = 1; frame.generation++; },
      () => root.children.map(view => view.label), ['cloth']);
    // Only the initial draw and the vertex edit require position uploads.
    // All later generations changed other fields while retaining positions.
    const before = renderer.positionUploadCount;
    draw();
    return { rows, retained: positions === child.geometry.positions && child === root.children[0],
      heldUploads: renderer.positionUploadCount - before, uploads: before };
  } finally { close(); }
}

export async function fixedLive() {
  const { root, renderer, cloth, pageImages, close } = await scene();
  renderer.liveFrameChecks = false;
  const slot: LiveAttachment = Object.freeze({
    slot: cloth.slot, slotIndex: 0, attachment: 'quad', skin: null, placeholder: null, region: null,
    kind: 'mesh', page: 'b', offset: 0, count: 8, pma: false, blend: 'Normal', dark: null, clip: null,
    uvs: Object.freeze(cloth.uvs), triangles: Object.freeze(cloth.triangles),
  });
  const frame = {
    generation: 0, count: 1, drawOrder: new Int32Array([0]), vertices: new Float64Array(cloth.vertices),
    tint: new Float64Array(cloth.tint), attachments: Object.freeze([slot]),
  };
  const cursor = (renderer as unknown as { pageCursor: PageCursor }).pageCursor;
  let preparations = 0;
  const prepare = cursor.prepare.bind(cursor);
  cursor.prepare = (...args) => { preparations++; prepare(...args); };
  const draw = () => { frame.generation++; renderer.render(frame); };
  const { rows, change } = transitions(draw);
  try {
    draw();
    const mesh = root.children[0] as Mesh<MeshGeometry>;
    const positions = () => Array.from(mesh.geometry.positions);
    change('moving tail', () => { frame.vertices[7] = 3; }, positions, [0, 0, 0, 8, 8, 8, 8, 3]);
    change('moving head and tail', () => { frame.vertices[0] = 2; frame.vertices[7] = 4; },
      positions, [2, 0, 0, 8, 8, 8, 8, 4]);
    const steady = [preparations, renderer.positionUploadCount];
    change('live color', () => { frame.tint[0] = 0.5; }, () => mesh.tint, 0x80ffff);
    change('live topology replacement', () => {
      frame.attachments = Object.freeze([Object.freeze({ ...slot, triangles: Object.freeze([0, 1, 3]) })]);
    }, () => Array.from(mesh.geometry.indices), [0, 1, 3]);
    const replacement = await image();
    change('live page replacement', () => pageImages.set('b', replacement),
      () => mesh.texture.source.resource === replacement, true);
    renderer.alwaysReuploadGeometry = true;
    draw();
    return { rows, steady, forced: [preparations, renderer.positionUploadCount] };
  } finally { close(); }
}

export async function lifetime() {
  const { renderer, tile, frame, root, draw, close, assets, pageImages } = await scene();
  tile.clip = clip();
  tile.dark = [0.25, 0, 0];
  const refs = () => ['a', 'b'].map(page => getPageRefCount(pageImages.get(page)!));
  let next: PixiRenderer | undefined;
  try {
    draw();
    const [sprite, child] = root.children;
    const texture = (sprite as Sprite).texture;
    const graphics = mask(sprite);
    const effect = filter(sprite);
    const geometry = (child as Mesh<MeshGeometry>).geometry;
    const mounted = refs();
    renderer.dispose();
    renderer.dispose();
    const released = refs();
    const empty = root.children.length;
    let refusal = '';
    try { draw(); } catch (error) { refusal = String(error); }
    next = new PixiRenderer(root, assets);
    next.render(frame);
    const [newSprite, newChild] = root.children;
    const fresh = newSprite !== sprite && newChild !== child && mask(newSprite) !== graphics &&
      filter(newSprite) !== effect && (newSprite as Sprite).texture !== texture &&
      (newChild as Mesh<MeshGeometry>).geometry !== geometry;
    const recreated = refs();
    const labels = root.children.map(view => view.label);
    next.dispose();
    return { mounted, released, empty, refusal, recreated, fresh, labels, final: refs(),
      destroyed: [sprite, child, graphics, texture].map(item => item.destroyed) };
  } finally { next?.dispose(); close(); }
}

export async function refusals() {
  const { tile, cloth, root, draw, close } = await scene();
  const shape = clip();
  tile.clip = shape;
  try {
    draw();
    const sprite = root.children[0];
    const child = root.children[1] as Mesh<MeshGeometry>;
    const cases: [number[], number, number][] = [
      [tile.uvs, 4, NaN], [cloth.uvs, 6, Infinity], [cloth.triangles, 5, 4], [shape.polygon, 4, NaN],
    ];
    return cases.map(([buffer, index, invalid]) => {
      const saved = buffer[index];
      buffer[index] = invalid;
      let message = '';
      try { draw(); } catch (error) { message = String(error); }
      finally { buffer[index] = saved; }
      const retained = root.children[0] === sprite && root.children[1] === child &&
        child.geometry.uvs[6] === 1 && child.geometry.indices[5] === 0;
      draw();
      return { message, retained };
    });
  } finally { close(); }
}
