import { expect, test } from 'bun:test';
import { LiveDrawViews, RetainedRuntimeFrame } from '../src/live.ts';

function frameFor(slot = 'constructor') {
  const mesh = Object.freeze({
    slot, slotIndex: 0, attachment: 'mesh', skin: null, placeholder: null, kind: 'mesh',
    region: null, page: '__proto__', pma: false, blend: 'Normal', offset: 0, count: 6,
    uvs: Object.freeze([0, 0, 0, 1, 1, 0]), triangles: Object.freeze([0, 1, 2]), dark: null, clip: null,
  });
  return { generation: 1, count: 1, drawOrder: new Int32Array([0]), attachments: Object.freeze([mesh]),
    vertices: new Float64Array([0, 0, 0, 1, 1, 0]), tint: new Float64Array([1, 1, 1, 1]) };
}

for (const certified of [true, false]) {
  test(`a detached snapshot cannot edit cached UVs or indices (certified=${certified})`, () => {
    const frame = frameFor();
    if (!certified) frame.attachments = [...frame.attachments];
    const saved = new RetainedRuntimeFrame();
    saved.capture(frame);
    const old = saved.snapshot().order[0];
    const edits = [Reflect.set(old.uvs, 0, 0.75), Reflect.set(old.triangles, 0, 2)];
    saved.capture(frame);
    const next = saved.snapshot().order[0];
    expect(next.uvs).toEqual(frame.attachments[0].uvs);
    expect(next.triangles).toEqual(frame.attachments[0].triangles);
    expect(edits).toEqual([false, false]);
    expect(next.uvs).toBe(old.uvs);
    expect(next.triangles).toBe(old.triangles);
  });
}

test('a later metadata seed mismatch cannot publish a partial template cache', () => {
  const saved = new RetainedRuntimeFrame();
  const frame = frameFor();
  const second = frameFor('other').attachments[0];
  const both = { ...frame, count: 2, drawOrder: [0, 1], attachments: [...frame.attachments, second] };
  const seed = z => ({ order: [{ slot: 'constructor', page: '__proto__', kind: 'mesh', z, sequence: 4 }] });
  expect(() => saved.capture(both, () => seed(11))).toThrow(/other.*matching snapshot/);
  saved.capture(frame, () => seed(22));
  expect(saved.snapshot().order[0].z).toBe(22);
});

test('a throwing nested field during row refill still releases all borrowed spans', () => {
  const frame = frameFor();
  const views = new LiveDrawViews();
  const row = views.read(frame)[0];
  views.release();
  let reads = 0;
  const failing = { ...frame.attachments[0], get clip() {
    if (++reads > 1) throw Error('expired clip');
    return null;
  } };
  try {
    expect(() => views.read({ ...frame, attachments: [failing] })).toThrow('expired clip');
  } finally { views.release(); }
  expect(row.vertices.source.length).toBe(0);
  expect(row.tint.source.length).toBe(0);
  expect(row.uvs.length).toBe(0);
  expect(row.triangles.length).toBe(0);
});

for (const mutable of ['uvs', 'triangles']) {
  test(`changing only ${mutable} does not copy the other immutable buffer`, () => {
    const saved = new RetainedRuntimeFrame();
    const frame = frameFor();
    const mesh = frame.attachments[0];
    const values = [...mesh[mutable]];
    const fixed = mutable === 'uvs' ? 'triangles' : 'uvs';
    frame.attachments = [Object.freeze({ ...mesh, [mutable]: values })];
    saved.capture(frame);
    const previous = saved.snapshot().order[0];
    values[0] = 1;
    saved.capture(frame);
    const current = saved.snapshot().order[0];
    expect(current[mutable][0]).toBe(1);
    expect(previous[mutable][0]).toBe(0);
    expect(current[fixed]).toBe(previous[fixed]);
  });
}
