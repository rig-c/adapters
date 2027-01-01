import { expect, mock, test } from 'bun:test';

// Only the host boundary is stubbed. Exercise the renderer, page registry and
// buffer submission against the same mutable wrapper across loss and restore.
class WebGLRenderer {
  renderNodes = { finishBatch() {} };
  gl = { getContextAttributes: () => ({ stencil: true }) };
  glWrapper = { updateVAO() {} };
  blendModes = [[1, 771, 1, 771], [1, 1, 1, 1], [774, 771, 1, 771], [1, 769, 1, 769]].map(func => ({ func }));
  createTexture2D() { return { webGLTexture: {} }; }
  createProgram() { return {}; }
  createVertexBuffer(dataBuffer) { return { dataBuffer, viewF32: new Float32Array(dataBuffer), update() {} }; }
  createIndexBuffer(dataBuffer) { return { dataBuffer, viewU16: new Uint16Array(dataBuffer), update() {} }; }
  createVAO() { return { destroy() {} }; }
  deleteBuffer() {}
  deleteProgram() {}
}
class Mesh {
  vertices = [];
  indices = [];
  constructor(scene, x, y, key) { this.texture = scene.textures.get(key); }
  setName(name) { this.name = name; return this; }
  setOrigin() {}
  setRenderNodeRole() {}
  setAlpha(value) { this.alpha = value; }
  setBlendMode(value) { this.blendMode = value; }
  destroy() { this.parentContainer.list.splice(this.parentContainer.list.indexOf(this), 1); }
}
class Stencil {
  destroy() { this.parentContainer.list.splice(this.parentContainer.list.indexOf(this), 1); }
}
class Graphics {
  fillStyle() { return this; }
  fillPoints() {}
}
mock.module('phaser', () => ({ default: {
  BlendModes: { NORMAL: 0, ADD: 1, MULTIPLY: 2, SCREEN: 3 },
  Textures: { FilterMode: { LINEAR: 0 } },
  Utils: { Array: { Remove() {} } },
  Math: { Vector2: class { constructor(x, y) { this.x = x; this.y = y; } } },
  GameObjects: { Mesh2D: Mesh, Graphics, Stencil, StencilReference: Stencil, Components: { TransformMatrix: class {} } },
  Renderer: { WebGL: { WebGLRenderer, Wrappers: { WebGLVertexBufferLayoutWrapper: class {} },
    RenderNodes: { RenderNode: class {} } } },
} }));
const { PhaserRenderer } = await import('../src/phaser.ts');
const { getPhaserPageRefCount } = await import('../src/pages.ts');

function fixture() {
  const native = new WebGLRenderer();
  const textures = new Map();
  textures.addGLTexture = (key, glTexture) => {
    const texture = { key, source: [{ glTexture }], setFilter() {} };
    textures.set(key, texture);
    return texture;
  };
  textures.remove = texture => textures.delete(texture.key);
  const root = { scene: { sys: { game: { renderer: native } }, textures }, list: [],
    getWorldTransformMatrix: () => ({ matrix: [1, 0, 0, 1, 0, 0] }),
    bringToTop(view) { this.list.splice(this.list.indexOf(view), 1); this.list.push(view); },
    add(view) { view.parentContainer = this; this.list.push(view); } };
  const image = { naturalWidth: 8, naturalHeight: 8 };
  const renderer = new PhaserRenderer(root, { pageImages: new Map([['constructor', image]]) });
  const slot = { kind: 'mesh', slot: '__proto__', page: 'constructor', pma: false, blend: 'Normal',
    vertices: [0, 0, 0, 1, 1, 0], uvs: [0, 0, 0, 1, 1, 0], triangles: [0, 1, 2], tint: [1, 1, 1, 1] };
  const frame = { order: [slot] };
  renderer.render(frame);
  return { native, image, renderer, frame, slot, root, view: root.list[0] };
}

for (const missing of ['context', 'source', 'wrapper', 'handle']) {
  test(`refuse missing ${missing} before changing geometry, recover on restoration`, () => {
    const { native, renderer, image, frame, slot, view } = fixture();
    const source = view.texture.source[0], wrapper = source.glTexture;
    const next = { order: [{ ...slot, vertices: [2, ...slot.vertices.slice(1)] }] };
    try {
      if (missing === 'context') {
        native.contextLost = true;
        // Context loss suspends rendering without throwing so advance/restore loops survive.
        renderer.render(next);
      } else {
        if (missing === 'source') view.texture.source.length = 0;
        if (missing === 'wrapper') source.glTexture = null;
        if (missing === 'handle') wrapper.webGLTexture = null;
        expect(() => renderer.render(next)).toThrow(/slot "__proto__".*page "constructor".*texture/);
      }
      expect(renderer.drawnFrame).toBe(frame);
      expect(view.vertices[0]).toBe(0);
      native.contextLost = false;
      view.texture.source[0] = source;
      source.glTexture = wrapper;
      wrapper.webGLTexture = {};
      renderer.render(next);
      expect(view.vertices[0]).toBe(2);
      expect(getPhaserPageRefCount(native, image)).toBe(1);
    } finally { renderer.dispose(); renderer.dispose(); }
    expect(getPhaserPageRefCount(native, image)).toBe(0);
  });
}

test('held mesh coordinates skip writes and mutable input edits update only the changed cells', () => {
  const { renderer, view, slot, frame } = fixture();
  let writes = 0;
  view.vertices = new Proxy(view.vertices, { set(target, key, value) {
    writes++;
    return Reflect.set(target, key, value);
  } });
  try {
    renderer.render(frame);
    expect(writes).toBe(0);
    slot.vertices[3] = 4;
    renderer.render(frame);
    expect([writes, view.vertices[5]]).toEqual([1, -4]);
  } finally { renderer.dispose(); }
});

test('equal clips share their stencil without serialization and invalidate on point or inverse edits', () => {
  const { renderer, root, slot, frame } = fixture();
  const clip = { polygon: [0, 0, 8, 0, 0, 8], inverse: false, convex: false };
  slot.clip = clip;
  frame.order.push({ ...slot, slot: 'other', clip: { ...clip, polygon: [...clip.polygon] } });
  try {
    renderer.render(frame);
    expect(root.list.length).toBe(4);
    const first = root.list[0];
    const stringify = JSON.stringify;
    let serializations = 0;
    try {
      JSON.stringify = (...args) => { serializations++; return stringify(...args); };
      renderer.render(frame);
    } finally { JSON.stringify = stringify; }
    expect(root.list[0]).toBe(first);
    expect(serializations).toBe(0);
    clip.polygon[2] = 7;
    renderer.render(frame);
    expect(root.list.length).toBe(6);
    const second = root.list[0];
    expect(second).not.toBe(first);
    clip.inverse = true;
    renderer.render(frame);
    expect(root.list[0]).not.toBe(second);
    clip.polygon[2] = NaN;
    expect(() => renderer.render(frame)).toThrow(/invalid clip/);
  } finally { renderer.dispose(); }
});

test('snapshot-only hosts avoid live pools, and disposal drops retained live storage', () => {
  const { renderer, slot } = fixture();
  try {
    expect(renderer.liveViews).toBeNull();
    expect(renderer.retainedRuntimeFrame).toBeNull();
    const live = { generation: 2, count: 1, drawOrder: [0], vertices: slot.vertices, tint: slot.tint,
      attachments: [{ ...slot, slotIndex: 0, count: 6, offset: 0, attachment: 'mesh', skin: null,
        placeholder: null, region: null, clip: null, dark: null }] };
    renderer.render(live);
    const pool = renderer.liveViews;
    expect(pool).toBeTruthy();
    renderer.render(live);
    expect(renderer.liveViews).toBe(pool);
    const snapshot = renderer.drawnFrame;
    renderer.dispose();
    expect(renderer.liveViews).toBeNull();
    expect(renderer.retainedRuntimeFrame).toBeNull();
    expect(renderer.drawnFrame).toBeNull();
    expect(snapshot.order[0].vertices).toEqual(slot.vertices);
  } finally { renderer.dispose(); }
});
