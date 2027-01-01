import { expect, test } from 'bun:test';
import { Container } from 'pixi.js';
import { PixiRenderer, getLivePageTextureCount, getPageRefCount } from '../src/index.ts';

function scene() {
  const image = { naturalWidth: 8, naturalHeight: 8, width: 8, height: 8 };
  const assets = { pageImages: new Map([['__proto__', image]]) };
  const slot = { kind: 'region', slot: 'constructor', page: '__proto__', region: 'quad',
    blend: 'Normal', pma: false, tint: [1, 1, 1, 1], corners: [0, 0, 0, 8, 8, 8, 8, 0],
    uvs: [0, 1, 0, 0, 1, 0, 1, 1] };
  return { image, assets, frame: { order: [slot] } };
}

test('decoded image dimensions take precedence over nonzero display size on a warm page', () => {
  const { image, assets, frame } = scene();
  const renderer = new PixiRenderer(new Container(), assets);
  try {
    renderer.render(frame);
    const sprite = renderer.root.children[0];
    for (const field of ['naturalWidth', 'naturalHeight']) {
      for (const bad of [0, NaN, Infinity]) {
        image[field] = bad;
        expect(() => renderer.render(frame)).toThrow(/slot "constructor".*page "__proto__".*invalid image dimensions/);
        image[field] = 8;
        renderer.render(frame);
        expect(renderer.root.children[0]).toBe(sprite);
      }
    }
  } finally { renderer.dispose(); }
});

test('GPU unload keeps the shared source, destruction replaces it for all holders', () => {
  const { image, assets, frame } = scene();
  const baseline = getLivePageTextureCount();
  const a = new PixiRenderer(new Container(), assets);
  const b = new PixiRenderer(new Container(), assets);
  try {
    a.render(frame);
    b.render(frame);
    const source = a.getPageSource('__proto__');
    source.unload();
    a.render(frame);
    expect(a.root.children[0].texture.source).toBe(source);
    source.destroy();
    a.render(frame);
    b.render(frame);
    const replacement = a.root.children[0].texture.source;
    expect(replacement).not.toBe(source);
    expect(b.root.children[0].texture.source).toBe(replacement);
    expect(getPageRefCount(image)).toBe(2);
    a.dispose();
    expect(replacement.destroyed).toBe(false);
    expect(getPageRefCount(image)).toBe(1);
  } finally { a.dispose(); b.dispose(); }
  expect(getLivePageTextureCount()).toBe(baseline);
});

test('unchecked live reuse still checks decoded dimensions and recovers on the same image', () => {
  const { image, assets, frame } = scene();
  const renderer = new PixiRenderer(new Container(), assets);
  renderer.liveFrameChecks = false;
  const slot = frame.order[0];
  const live = { generation: 1, count: 1, drawOrder: new Int32Array([0]),
    vertices: new Float64Array(slot.corners), tint: new Float64Array(slot.tint),
    attachments: Object.freeze([Object.freeze({ ...slot, slotIndex: 0, offset: 0, count: 8,
      attachment: 'quad', skin: null, placeholder: null, dark: null, clip: null,
      uvs: Object.freeze(slot.uvs), triangles: Object.freeze([]) })]) };
  try {
    renderer.render(live);
    const texture = renderer.root.children[0].texture;
    image.naturalHeight = 0;
    expect(() => renderer.render(live)).toThrow(/invalid image dimensions 8x0/);
    image.naturalHeight = 8;
    renderer.render(live);
    expect(renderer.root.children[0].texture).toBe(texture);
  } finally { renderer.dispose(); }
});

test('replacing a dead source evicts its stale texture views across repeated draws', () => {
  const { assets, frame } = scene();
  const { corners, ...slot } = frame.order[0];
  frame.order.push({ ...slot, kind: 'mesh', slot: 'mesh', vertices: corners, sequence: 0, triangles: [0, 1, 2] });
  const renderer = new PixiRenderer(new Container(), assets);
  try {
    renderer.render(frame);
    for (let i = 0; i < 3; i++) {
      const old = renderer.root.children.map(c => c.texture);
      renderer.getPageSource('__proto__').destroy();
      renderer.render(frame);
      expect(renderer.textureViewCount).toBe(2);
      expect(old.every(t => t.destroyed)).toBe(true);
      expect(renderer.root.children.every(c => !c.texture.source.destroyed)).toBe(true);
    }
  } finally { renderer.dispose(); }
});
