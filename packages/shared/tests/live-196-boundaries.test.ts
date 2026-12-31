import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { LiveAttachment, LiveFrame, PosedMesh } from '@rig-c/play';
import { isImmutableSpan, LiveDrawViews, NumberSpan, RetainedRuntimeFrame } from '../src/index.ts';

function fixture() {
  const mesh = {
    slot: '__proto__', slotIndex: 0, attachment: 'constructor', skin: null, placeholder: null,
    kind: 'mesh', region: null, page: 'page', pma: false, blend: 'Normal', offset: 0, count: 6,
    uvs: [0, 0, 0, 1, 1, 0], triangles: [0, 1, 2], dark: [1, 0, 0],
    clip: { polygon: [0, 0, 0, 1, 1, 0], inverse: false, convex: true },
  } satisfies LiveAttachment;
  const frame = { generation: 1, count: 1, drawOrder: [0], vertices: [0, 0, 0, 1, 1, 0],
    tint: [1, 1, 1, 1], attachments: [mesh] } satisfies LiveFrame;
  return { mesh, frame };
}

for (const offset of [-1, 0.5, NaN, Infinity, 1, Number.MAX_SAFE_INTEGER]) {
  test(`draw span refuses offset ${offset}`, () => {
    const { mesh, frame } = fixture();
    mesh.offset = offset;
    assert.throws(() => new LiveDrawViews('Host').read(frame), /Host: live slot "__proto__".*span/);
  });
}

test('mutable tails and sparse or nonfinite frozen arrays cannot certify geometry', () => {
  const partial = Object.defineProperty([1, 2], 0, { writable: false });
  assert.deepEqual(isImmutableSpan(partial, true), false);
  assert.deepEqual(isImmutableSpan(Object.freeze(Array<number>(2)), true), false);
  assert.deepEqual(isImmutableSpan(Object.freeze([NaN]), true), false);
  assert.deepEqual(isImmutableSpan(Object.freeze([1, 2]), false), true);
});

test('inherited identity changes and mesh to region transitions refresh pooled spans', () => {
  const { mesh, frame } = fixture();
  const a = Object.freeze(Object.create(mesh)) as LiveAttachment;
  const views = new LiveDrawViews();
  const read = () => views.read({ ...frame, attachments: [a] })[0];
  assert.deepEqual(read().slot, '__proto__');
  views.release();
  mesh.slot = 'toString';
  assert.deepEqual(read().slot, 'toString');
  const region = { ...mesh, kind: 'region' as const, region: 'constructor', count: 8, uvs: [...mesh.uvs, 1, 1], triangles: [] };
  const slot = views.read({ ...frame, attachments: [region], vertices: region.uvs })[0];
  assert.deepEqual(slot.kind === 'region' && slot.corners instanceof NumberSpan && slot.corners.count, 8);
  assert.deepEqual('triangles' in slot, false);
});

test('draw order cannot select inherited attachments', () => {
  const { frame } = fixture();
  const attachments = Object.create(frame.attachments) as LiveAttachment[];
  assert.throws(() => new LiveDrawViews('Host').read({ ...frame, attachments }), /Host: live drawOrder\[0\]=0/);
});

for (const [field, value] of [['vertices', NaN], ['tint', Infinity], ['uvs', -Infinity], ['dark', NaN]] as const) {
  test(`retention rejects nonfinite ${field}`, () => {
    const { mesh, frame } = fixture();
    (field === 'vertices' || field === 'tint' ? frame[field] : mesh[field])[1] = value;
    assert.throws(() => new RetainedRuntimeFrame('Host').capture(frame),
      new RegExp(`Host: live slot "__proto__" ${field}\\[1\\]=${value}.*finite`));
  });
}

for (const field of ['uvs', 'triangles', 'dark', 'clip.polygon'] as const) {
  test(`retention rejects truncated ${field}`, () => {
    const { mesh, frame } = fixture();
    (field === 'clip.polygon' ? mesh.clip.polygon : mesh[field]).pop();
    assert.throws(() => new RetainedRuntimeFrame('Host').capture(frame),
      new RegExp(`Host: live slot "__proto__" ${field} length=.*needs`));
  });
}

test('retention refreshes mutable geometry without aliasing earlier snapshots', () => {
  const { mesh, frame } = fixture();
  const saved = new RetainedRuntimeFrame();
  saved.capture(frame);
  mesh.uvs[0] = 0.5; mesh.triangles.reverse(); mesh.dark[0] = 0; mesh.clip.polygon[0] = 1;
  const first = saved.snapshot().order[0] as PosedMesh;
  assert.deepEqual([first.uvs[0], first.triangles[0], first.dark?.[0], first.clip?.polygon[0]], [0, 0, 1, 0]);
  saved.capture(frame);
  const next = saved.snapshot().order[0] as PosedMesh;
  assert.deepEqual([next.uvs[0], next.triangles[0], next.dark?.[0], next.clip?.polygon[0]], [0.5, 2, 0, 1]);
  assert.deepEqual(first.uvs[0], 0);
  assert.deepEqual(Object.keys(next), Object.keys(first));
  saved.capture({ ...frame, count: 0 });
  assert.deepEqual(saved.snapshot().order, []);
});

test('retention refuses an out-of-range index before replacing the last draw', () => {
  const { frame, mesh } = fixture();
  const saved = new RetainedRuntimeFrame('Host');
  saved.capture(frame);
  frame.vertices[0] = 5;
  mesh.triangles[2] = 3;
  assert.throws(() => saved.capture(frame), /Host: live slot "__proto__" triangles\[2\]=3.*0\.\.2/);
  assert.equal((saved.snapshot().order[0] as PosedMesh).vertices[0], 0);
});

test('retention checks frame bounds even without a preceding draw', () => {
  const { frame, mesh } = fixture();
  const saved = new RetainedRuntimeFrame('Host');
  for (const count of [-1, 1.5, Infinity, NaN, 7, Number.MAX_SAFE_INTEGER]) {
    mesh.count = count;
    assert.throws(() => saved.capture(frame), /Host: live slot "__proto__".*span/);
  }
});

test('missing vertex backing names the field and requirement', () => {
  const { frame } = fixture();
  const broken = { ...frame, vertices: undefined } as unknown as LiveFrame;
  assert.throws(() => new RetainedRuntimeFrame('Host').capture(broken), /Host: live vertices.*undefined.*needs/);
});

test('frozen metadata does not freeze mutable UV contents', () => {
  const { mesh, frame } = fixture();
  Object.freeze(mesh);
  const saved = new RetainedRuntimeFrame();
  saved.capture(frame);
  mesh.uvs[1] = 0.25;
  saved.capture(frame);
  assert.equal(saved.snapshot().order[0].uvs[1], 0.25);
});

test('unchecked retention skips dynamic finite scans on certified frames while preserving lazy snapshot equality and structural bounds', () => {
  const attachment: LiveAttachment = Object.freeze({
    slot: 'mesh', slotIndex: 0, attachment: 'drawing', skin: 'default', placeholder: 'key',
    kind: 'mesh', region: null, page: 'page', pma: false, blend: 'Normal', offset: 0, count: 6,
    uvs: Object.freeze([0, 0, 0, 1, 1, 0]), triangles: Object.freeze([0, 1, 2]), dark: null, clip: null,
  });
  const attachments = Object.freeze([attachment]);
  const drawOrder = new Int32Array([0]);
  const sentinelV = 0.135792468;
  const sentinelT = 0.246813579;
  const vertices = new Float64Array([sentinelV, 0, 0, 1, 1, 0]);
  const tint = new Float64Array([sentinelT, 1, 1, 1]);
  const frame: LiveFrame = { generation: 1, count: 1, drawOrder, vertices, tint, attachments };
  const seed = () => ({
    order: [{
      slot: 'mesh', z: 5, blend: 'Normal' as const, tint: [sentinelT, 1, 1, 1] as [number, number, number, number],
      kind: 'mesh' as const, page: 'page', pma: false, vertices: [sentinelV, 0, 0, 1, 1, 0],
      uvs: [0, 0, 0, 1, 1, 0], triangles: [0, 1, 2], sequence: 7,
    }],
  });

  const unchecked = new RetainedRuntimeFrame('Host');
  unchecked.liveFrameChecks = false;
  // First capture certifies the table and seeds the template.
  unchecked.capture(frame, seed);

  const origIsFinite = Number.isFinite;
  let dynamicReads = 0;
  Number.isFinite = (value: unknown): boolean => {
    if (value === sentinelV || value === sentinelT) dynamicReads++;
    return origIsFinite(value);
  };
  try {
    unchecked.capture({ ...frame, generation: 2 }, () => { throw new Error('unexpected seed'); });
    assert.equal(dynamicReads, 0);

    // Planted control: liveFrameChecks=true must scan dynamic values.
    const checked = new RetainedRuntimeFrame('Host');
    checked.liveFrameChecks = true;
    checked.capture({ ...frame, generation: 2 }, seed);
    assert.ok(dynamicReads > 0);
  } finally {
    Number.isFinite = origIsFinite;
  }

  // Mutate source buffers after capture; lazy snapshot() must still match captured values.
  vertices[0] = 999;
  tint[0] = 0;
  drawOrder[0] = 99;
  const snapped = unchecked.snapshot();
  assert.equal(snapped.generation, 2);
  const slot = snapped.order[0] as PosedMesh;
  assert.equal(slot.vertices[0], sentinelV);
  assert.equal(slot.tint[0], sentinelT);
  assert.equal(slot.z, 5);
  assert.equal(slot.sequence, 7);
  assert.equal('dark' in slot, false);
  assert.equal('clip' in slot, false);

  // Structural bounds stay enforced even when liveFrameChecks is false.
  assert.throws(
    () => unchecked.capture({ ...frame, drawOrder: new Int32Array([5]) }),
    /Host: live drawOrder\[0\]=5/,
  );
  assert.throws(
    () => unchecked.capture({ ...frame, drawOrder: new Int32Array([0]), vertices: new Float64Array(4) }),
    /Host: live slot "mesh".*span/,
  );
  assert.throws(
    () => unchecked.capture({ ...frame, drawOrder: new Int32Array([0]), tint: new Float64Array(2) }),
    /Host: live slot "mesh".*tint slotIndex/,
  );
});
