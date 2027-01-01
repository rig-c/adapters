import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { LiveAttachment, LiveFrame, PosedMesh } from '@rig-c/play';
import { LiveDrawViews, RetainedRuntimeFrame } from '../src/index.ts';

function fixture() {
  const mesh = {
    slot: 'constructor', slotIndex: 0, attachment: 'mesh', skin: null, placeholder: null,
    kind: 'mesh', region: null, page: 'page', pma: false, blend: 'Normal', offset: 0, count: 6,
    uvs: Object.freeze([0, 0, 0, 1, 1, 0]), triangles: Object.freeze([0, 1, 2]), dark: null, clip: null,
  } satisfies LiveAttachment;
  return {
    generation: 0, count: 1, drawOrder: new Int32Array([0]), vertices: new Float64Array([1, 0, 0, 1, 1, 0]),
    tint: new Float64Array([1, 1, 1, 1]), attachments: Object.freeze([Object.freeze(mesh)]),
  } satisfies LiveFrame;
}

function refuse(frame: LiveFrame, reason: RegExp) {
  assert.throws(() => new LiveDrawViews('Host').read(frame), reason);
  assert.throws(() => new RetainedRuntimeFrame('Host').capture(frame), reason);
}

test('invalid lease generations refuse before reading buffers', () => {
  for (const generation of [NaN, Infinity, -1, 1.5, Number.MAX_SAFE_INTEGER + 1]) {
    refuse({ ...fixture(), generation, get vertices(): never { throw Error('read before generation'); } },
      /Host: live frame generation=.*needs/);
  }
});

for (const checked of [true, false]) {
  test(`stale lease cannot overwrite an unread draw (checked=${checked})`, () => {
    const frame = fixture();
    const saved = new RetainedRuntimeFrame('Host');
    saved.liveFrameChecks = checked;
    saved.capture(frame);
    saved.capture(frame);
    frame.vertices[0] = 9;
    assert.throws(() => saved.capture({ ...frame, get generation(): never { throw Error('LIVE_FRAME_STALE'); } }),
      /LIVE_FRAME_STALE/);
    assert.equal((saved.snapshot().order[0] as PosedMesh).vertices[0], 1);
  });

  test(`fractional typed draw indices refuse by name (checked=${checked})`, () => {
    const frame = fixture();
    const saved = new RetainedRuntimeFrame('Host');
    saved.liveFrameChecks = checked;
    saved.capture(frame);
    const bad = { ...frame, drawOrder: new Float64Array([0.5]) };
    const reason = /Host: live drawOrder\[0\]=0\.5/;
    assert.throws(() => saved.capture(bad), reason);
    assert.throws(() => new LiveDrawViews('Host').read(bad), reason);
  });
}

test('invalid fallback preserves the previous certified draw order before snapshot', () => {
  const frame = fixture();
  const other = Object.freeze({ ...frame.attachments[0], slot: 'other' });
  const both = { ...frame, attachments: Object.freeze([...frame.attachments, other]),
    count: 2, drawOrder: new Int32Array([0, 1]) };
  const saved = new RetainedRuntimeFrame('Host');
  saved.liveFrameChecks = false;
  saved.capture(both);
  both.drawOrder.reverse();
  saved.capture(both);
  assert.throws(() => saved.capture({ ...both, count: 3 }), /Host: live frame count=3/);
  assert.deepEqual(saved.snapshot().order.map(a => a.slot), ['other', 'constructor']);
});

test('a lease changing during seed lookup refuses without replacing the last draw', () => {
  const frame = fixture();
  const saved = new RetainedRuntimeFrame('Host');
  saved.capture(frame);
  frame.vertices[0] = 9;
  const changed = { ...frame, attachments: [{ ...frame.attachments[0], slot: 'changed' }] };
  assert.throws(() => saved.capture(changed, () => {
    changed.generation++;
    return { order: [{ kind: 'mesh', slot: 'changed', page: 'page', pma: false, z: 0, blend: 'Normal',
      vertices: [], uvs: [], triangles: [], sequence: 1, tint: [1, 1, 1, 1] }] };
  }), /LIVE_FRAME_STALE/);
  assert.equal((saved.snapshot().order[0] as PosedMesh).vertices[0], 1);
});

function inherited(values: readonly number[]) {
  const sparse = [...values];
  delete sparse[0];
  Object.setPrototypeOf(sparse, values);
  return Object.freeze(sparse);
}

for (const field of ['drawOrder', 'vertices', 'tint', 'uvs', 'triangles', 'dark', 'clip.polygon'] as const) {
  test(`sparse ${field} cannot borrow a numeric prototype entry`, () => {
    const frame = fixture();
    const mesh = frame.attachments[0];
    const broken = field === 'drawOrder' || field === 'vertices' || field === 'tint'
      ? { ...frame, [field]: inherited([...frame[field]]) }
      : { ...frame, attachments: [{ ...mesh, ...(field === 'clip.polygon'
        ? { clip: { polygon: inherited(mesh.uvs), inverse: false, convex: true } }
        : { [field]: inherited(field === 'dark' ? [0, 1, 0] : mesh[field]) }) }] };
    refuse(broken, new RegExp(`Host: live .*${field}\\[0\\].*needs`));
  });
}

test('shadowed typed lengths cannot make a short native buffer appear in bounds', () => {
  const frame = fixture();
  for (const own of [false, true]) {
    const vertices = new Float64Array(2);
    const target = own ? vertices : Object.create(Object.getPrototypeOf(vertices));
    Object.defineProperty(target, 'length', { value: 6 });
    if (!own) Object.setPrototypeOf(vertices, target);
    refuse({ ...frame, vertices }, /Host: live vertices.*length=6.*needs/);
  }
});

test('retained static geometry uses only the validated indexed cells', () => {
  const frame = fixture();
  const mesh = frame.attachments[0];
  const uvs = [...mesh.uvs];
  Object.defineProperty(uvs, Symbol.iterator, { value: function* () { yield NaN; } });
  const saved = new RetainedRuntimeFrame();
  saved.capture({ ...frame, attachments: [Object.freeze({ ...mesh, uvs: Object.freeze(uvs) })] });
  assert.deepEqual(saved.snapshot().order[0].uvs, mesh.uvs);
});

test('checked warm capture reuses certified static metadata but rechecks active values', () => {
  const frame = fixture();
  let reads = 0;
  const attachment = new Proxy(frame.attachments[0], { get(target, key) {
    if (key === 'uvs' || key === 'triangles') reads++;
    return Reflect.get(target, key);
  } });
  const watched = { ...frame, attachments: Object.freeze([attachment]) };
  const saved = new RetainedRuntimeFrame('Host');
  saved.capture(watched);
  assert.ok(reads > 0);
  reads = 0;
  saved.capture(watched);
  assert.equal(reads, 0);
  frame.tint[1] = -Infinity;
  assert.throws(() => saved.capture(watched), /Host: live slot "constructor" tint\[1\]=-Infinity.*finite/);
  assert.equal(saved.snapshot().order[0].tint[1], 1);
});

test('a mutable row after a certified prefix does not repeat dynamic validation', () => {
  const frame = fixture();
  const mesh = frame.attachments[0];
  const sentinel = 0.12341234;
  const mixed = {
    ...frame, count: 2, drawOrder: new Int32Array([0, 1]),
    vertices: new Float64Array([sentinel, 1, 0, 2, 1, 0, ...frame.vertices]),
    attachments: Object.freeze([mesh, { ...mesh, slot: 'other', offset: 6 }]),
  };
  const saved = new RetainedRuntimeFrame('Host');
  saved.capture(mixed);
  const finite = Number.isFinite;
  let checks = 0;
  try {
    Number.isFinite = (value: unknown) => {
      if (value === sentinel) checks++;
      return finite(value);
    };
    saved.capture(mixed);
  } finally {
    Number.isFinite = finite;
  }
  assert.equal(checks, 1);
  mixed.vertices[6] = Infinity;
  assert.throws(() => saved.capture(mixed), /slot "other" vertices\[6\]=Infinity.*finite/);
});

test('synthetic readonly descriptors alone cannot certify nonfinite UVs', () => {
  const frame = fixture();
  const mesh = frame.attachments[0];
  const uvs = new Proxy([NaN, ...mesh.uvs.slice(1)], {
    getOwnPropertyDescriptor(target, key) {
      if (key === 'length') return Reflect.getOwnPropertyDescriptor(target, key);
      return { configurable: true, enumerable: true, get: () => Reflect.get(target, key) };
    },
  });
  const bad = { ...frame, attachments: Object.freeze([Object.freeze({ ...mesh, uvs })]) };
  assert.throws(() => new RetainedRuntimeFrame('Host').capture(bad), /uvs\[0\]=NaN.*finite/);
});

test('draw detects a generation change during translation', () => {
  const frame = fixture();
  const changing = { ...frame, get generation() { return frame.generation; },
    get drawOrder() { frame.generation++; return frame.drawOrder; } };
  assert.throws(() => new LiveDrawViews('Host').read(changing), /LIVE_FRAME_STALE/);
});

test('inactive capacity and independent players do not invalidate active spans', () => {
  const frame = fixture();
  const padded = { ...frame, generation: 10, vertices: [...frame.vertices, NaN], drawOrder: [0, NaN] };
  padded.vertices.length++;
  padded.drawOrder.length++;
  const saved = new RetainedRuntimeFrame();
  saved.capture(padded);
  assert.equal(saved.snapshot().generation, 10);
  saved.capture(frame);
  assert.equal(saved.snapshot().generation, 0);
});
