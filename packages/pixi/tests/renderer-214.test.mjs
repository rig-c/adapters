import { expect, test } from 'bun:test';
import { Container, RendererType, Texture, Ticker } from 'pixi.js';
import { getPageRefCount, PixiRenderer, PixiRig } from '../src/index.ts';
import { destroyDirectView, renderRigFrame } from '../src/renderer.ts';
import { directViewCounts, canDrawDirect, isDirectViewEnabled, setDirectViewEnabled } from '../src/direct-view.ts';

function fixture() {
  const image = { naturalWidth: 8, naturalHeight: 8 };
  const assets = { pageImages: new Map([['__proto__', image]]) };
  const root = new Container();
  const renderer = new PixiRenderer(root, assets);
  const slot = { kind: 'region', slot: 'constructor', page: '__proto__', region: 'quad',
    blend: 'Normal', pma: false, tint: [1, 1, 1, 1], corners: [0, 0, 0, 8, 8, 8, 8, 0],
    uvs: [0, 1, 0, 0, 1, 0, 1, 1] };
  const frame = { order: [slot] };
  return { image, assets, root, renderer, slot, frame };
}

test('a duplicate slot cannot collide with a literal name containing the occurrence separator', () => {
  const { root, renderer, slot } = fixture();
  const names = ['constructor', 'constructor', 'constructor\0' + '1', '__proto__', '__proto__'];
  const order = names.map((name, i) => ({ ...slot, slot: name, tint: [1, 1, 1, i / 5] }));
  try {
    renderer.render({ order });
    const first = root.children.slice();
    expect(first.map(c => c.label)).toEqual(names);
    expect(first.map(c => c.alpha)).toEqual(order.map(s => s.tint[3]));
    renderer.render({ order: [] });
    renderer.render({ order });
    first.forEach((child, i) => expect(root.children[i]).toBe(child));
  } finally { renderer.dispose(); }
});

test('an inherited order or inherited array entry cannot replace an accepted draw', () => {
  const { root, renderer, frame } = fixture();
  try {
    renderer.render(frame);
    const sprite = root.children[0];
    const inherited = Object.setPrototypeOf(new Array(1), frame.order);
    for (const bad of [Object.create(frame), { order: inherited }]) {
      expect(() => renderer.render(bad)).toThrow(/PixiRenderer: .*frame\.order/);
      expect(root.children[0]).toBe(sprite);
    }
  } finally { renderer.dispose(); }
});

test('repair a native sprite texture swap without rebuilding the cached page', () => {
  const { root, renderer, frame } = fixture();
  try {
    renderer.render(frame);
    const sprite = root.children[0], texture = sprite.texture;
    sprite.texture = Texture.EMPTY;
    renderer.render(frame);
    expect(sprite.texture === texture).toBe(true);
    expect(renderer.textureViewCount).toBe(1);
  } finally { renderer.dispose(); }
});

test('basis-only edits skip position writes and translations still move the sprite', () => {
  const { root, renderer, slot, frame } = fixture();
  try {
    renderer.render(frame);
    const sprite = root.children[0];
    let writes = 0;
    const set = sprite.position.set.bind(sprite.position);
    sprite.position.set = (...args) => { writes++; return set(...args); };
    slot.corners[4] = slot.corners[6] = 16;
    renderer.render(frame);
    expect(sprite.scale.x).toBe(2);
    expect(writes).toBe(0);
    for (let i = 0; i < 8; i += 2) slot.corners[i] += 3;
    renderer.render(frame);
    expect([writes, sprite.x, sprite.scale.x]).toEqual([1, 3, 2]);
  } finally { renderer.dispose(); }
});

test('a childAdded listener cannot re-enter submission or strand rows on disposal', () => {
  const { root, renderer, slot, image, assets } = fixture();
  const frame = { order: [slot, { ...slot, slot: 'other' }] };
  let nested = '';
  root.once('childAdded', () => {
    try { renderer.render({ order: [] }); } catch (error) { nested = String(error); }
    renderer.dispose();
  });
  try {
    renderer.render(frame);
    expect(nested).toContain('render already in progress');
    expect([root.children.length, renderer.spriteCount, getPageRefCount(image)]).toEqual([0, 0, 0]);
    expect(() => renderer.render({ get generation() { throw Error('expired'); } })).toThrow('disposed PixiRenderer');
    const next = new PixiRenderer(root, assets);
    try { next.render(frame); expect(root.children.length).toBe(2); } finally { next.dispose(); }
    expect(getPageRefCount(image)).toBe(0);
  } finally { renderer.dispose(); }
});

test('a destroyed host cannot take a new page hold', () => {
  const { root, renderer, image, frame } = fixture();
  root.destroy();
  try {
    expect(() => renderer.render(frame)).toThrow(/PixiRenderer: .*destroyed/);
    expect(getPageRefCount(image)).toBe(0);
  } finally { renderer.dispose(); }
});

test('ticker removal failure still releases the renderer, player and container exactly once', () => {
  const { root, renderer, image, frame } = fixture();
  // Exercise the real teardown with a minimal player, without constructing a DOM host.
  const rig = Object.setPrototypeOf(root, PixiRig.prototype);
  let disposals = 0;
  class BrokenTicker extends Ticker {
    remove(fn) { super.remove(fn); throw Error('remove failed'); }
  }
  const ticker = new BrokenTicker();
  Object.assign(rig, { renderer, player: { dispose() { disposals++; } }, ticker, onTick() {} });
  ticker.add(rig.onTick);
  renderer.render(frame);
  try {
    expect(isDirectViewEnabled(rig)).toBe(false);
    setDirectViewEnabled(rig, true);
    expect(() => rig.destroy()).toThrow('remove failed');
    rig.destroy();
    expect(isDirectViewEnabled(rig)).toBe(false);
    expect([ticker.count, getPageRefCount(image), renderer.isDisposed, disposals, rig.destroyed])
      .toEqual([0, 0, true, 1, true]);
  } finally { renderer.dispose(); ticker.destroy(); }
});

test('direct routing stays opt-in and suspends while the host context is lost', () => {
  const { root, renderer, frame } = fixture();
  let lost = false;
  const host = { type: RendererType.WEBGL, gl: { isContextLost: () => lost } };
  try {
    expect(canDrawDirect(root, frame)).toBe(false);
    setDirectViewEnabled(root, true, host);
    expect(canDrawDirect(root, frame)).toBe(true);
    lost = true;
    expect(canDrawDirect(root, frame)).toBe(false);
    lost = false;
    expect(canDrawDirect(root, frame)).toBe(true);
  } finally { setDirectViewEnabled(root, false); renderer.dispose(); }
});

test('the first direct view is owned before a childAdded listener disposes it', () => {
  const { root, renderer, frame, image } = fixture();
  const rig = Object.assign(root, { renderer, player: { poser: 'runtime' } });
  const baseline = directViewCounts().views;
  setDirectViewEnabled(rig, true, { type: RendererType.WEBGL, gl: { isContextLost: () => false } });
  rig.once('childAdded', () => renderer.dispose());
  try {
    renderRigFrame(rig, frame);
    expect([directViewCounts().views, rig.children.length, getPageRefCount(image)]).toEqual([baseline, 0, 0]);
  } finally { setDirectViewEnabled(rig, false); renderer.dispose(); destroyDirectView(renderer); }
});

test('a direct page cannot use layout dimensions to hide a failed decode', () => {
  const { root, renderer, frame, image } = fixture();
  const rig = Object.assign(root, { renderer, player: { poser: 'runtime' } });
  setDirectViewEnabled(rig, true, { type: RendererType.WEBGL, gl: { isContextLost: () => false } });
  try {
    image.width = 8;
    for (const bad of [0, NaN, Infinity]) {
      image.naturalWidth = bad;
      expect(() => renderRigFrame(rig, frame)).toThrow(/PIXI_DIRECT_PAGE: .*constructor.*__proto__/);
      expect(getPageRefCount(image)).toBe(0);
    }
  } finally { renderer.dispose(); setDirectViewEnabled(rig, false); }
});

test('prototype fields cannot stand in for an own slot or page, including valid map keys', () => {
  const { renderer, frame, slot, root } = fixture();
  try {
    renderer.render(frame);
    const sprite = root.children[0];
    for (const key of ['slot', 'page', 'blend', 'kind', 'pma', 'tint', 'corners', 'uvs', 'dark', 'clip']) {
      const candidate = Object.assign(Object.create({ ...slot, dark: undefined, clip: undefined }), slot,
        { dark: undefined, clip: undefined });
      delete candidate[key];
      expect(() => renderer.render({ order: [candidate] })).toThrow(`inherited ${key}`);
      expect(root.children[0]).toBe(sprite);
    }
    for (const blend of ['constructor', '__proto__']) {
      expect(() => renderer.render({ order: [{ ...slot, blend }] })).toThrow('unsupported blend');
    }
    for (const bad of [NaN, -Infinity]) {
      expect(() => renderer.render({ order: [{ ...slot, tint: [bad, 1, 1, 1] }] })).toThrow('non-finite tint');
    }
    expect(sprite.tint).toBe(0xffffff);
  } finally { renderer.dispose(); }
});

test('snapshot-only draws avoid the live pool and a disposed renderer drops it', () => {
  const { renderer, frame, slot } = fixture();
  try {
    renderer.render(frame);
    expect(renderer.liveViews).toBeNull();
    const live = { generation: 2, count: 1, drawOrder: [0], vertices: slot.corners, tint: slot.tint,
      attachments: [{ ...slot, slotIndex: 0, count: 8, offset: 0, attachment: 'quad', skin: null,
        placeholder: null, triangles: [], clip: null, dark: null }] };
    renderer.render(live);
    const pool = renderer.liveViews;
    expect(pool).toBeTruthy();
    renderer.render(live);
    expect(renderer.liveViews).toBe(pool);
    renderer.dispose();
    expect(renderer.liveViews).toBeNull();
  } finally { renderer.dispose(); }
});

test('native destruction during a snapshot draw cannot reattach the frame to the rig', () => {
  const { root, renderer, frame } = fixture();
  const rig = Object.setPrototypeOf(root, PixiRig.prototype);
  Object.assign(rig, { renderer, player: { poser: 'oracle', dispose() {} }, retainedRuntimeFrame: {} });
  rig.once('childAdded', () => rig.destroy());
  rig.renderFrame(frame);
  expect(rig.destroyed).toBe(true);
  expect(rig.lastDrawnFrame).toBeNull();
  expect(rig.retainedRuntimeFrame).toBeNull();
});
