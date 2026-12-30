import { type DrawNumbers, type DrawSlot, isImmutableSpan, numberCount, numberOffset, numberSource } from '@rig-c/adapters-shared';
import type { BlendMode, LiveNumbers, ModelAssets, PosedSlot } from '@rig-c/play';
import { clipPolygon } from './clip.ts';

const REGION_INDICES = Object.freeze([0, 1, 2, 2, 3, 0]);

export type Prepared = {
  slot: PosedSlot | DrawSlot;
  key: string;
  image: HTMLImageElement;
  positions: DrawNumbers;
  indices: LiveNumbers;
  polygon: number[] | null;
  light: [number, number, number, number];
  dark: [number, number, number];
  inverse: boolean;
  blend: BlendMode;
};

interface PreviousGeometry {
  vertexCount: number;
  uvs: LiveNumbers | null;
  indices: LiveNumbers | null;
}

export function prepare(slot: PosedSlot | DrawSlot, key: string, indexed: boolean, assets: ModelAssets,
  capacity: number, prior?: PreviousGeometry): Prepared {
  const detail = `ThreeRenderer: slot "${slot?.slot ?? '<unnamed>'}" on page "${slot?.page ?? '<unnamed>'}"`;
  const fail = (why: string): never => { throw new Error(`${detail}: ${why}`); };
  if (!slot || (slot.kind !== 'region' && slot.kind !== 'mesh')) fail(`kind=${String(slot && (slot as { kind?: unknown }).kind)} (expected region or mesh)`);
  if (typeof slot.slot !== 'string' || slot.slot.length === 0 || typeof slot.page !== 'string' || slot.page.length === 0) fail('expected non-empty slot and page names');
  if (!['Normal', 'Additive', 'Multiply', 'Screen'].includes(slot.blend)) fail(`blend=${slot.blend} (expected Normal, Additive, Multiply, Screen)`);
  if (typeof slot.pma !== 'boolean') fail(`pma=${String(slot.pma)} (expected boolean)`);
  if (!indexed && !Number.isFinite((slot as PosedSlot).z)) fail(`z=${String((slot as PosedSlot).z)} (expected finite draw-order index)`);
  const image = assets.pageImages.get(slot.page);
  if (!image || !(image.naturalWidth > 0 && image.naturalHeight > 0)) fail('page image absent or not decoded (expected positive naturalWidth/naturalHeight)');
  const valid = (values: DrawNumbers, count: number, field: string) => {
    const source = numberSource(values), offset = numberOffset(values), length = numberCount(values);
    if ((!indexed && !Array.isArray(values)) || length !== count) fail(`${field} length=${Array.isArray(values) || indexed ? length : undefined} (expected ${count})`);
    for (let i = 0; i < count; i++) {
      const value = source[offset + i];
      if (!Number.isFinite(value) || !Number.isFinite(Math.fround(value))) fail(`${field}[${i}]=${String(value)} (expected finite float32)`);
    }
  };
  valid(slot.tint, 4, 'tint'); if (slot.dark !== undefined) valid(slot.dark, 3, 'dark');
  const coords = slot.kind === 'region' ? slot.corners : slot.vertices;
  const coordCount = numberCount(coords);
  if ((!indexed && !Array.isArray(coords)) || coordCount < 6 || coordCount % 2 !== 0) fail(`positions length=${Array.isArray(coords) || indexed ? coordCount : undefined} (expected even length >=6)`);
  valid(coords, slot.kind === 'region' ? 8 : coordCount, slot.kind === 'region' ? 'corners' : 'vertices');
  const sameVertexCount = prior !== undefined && prior.vertexCount === coordCount / 2;
  if (!sameVertexCount || !isImmutableSpan(slot.uvs, indexed) || prior.uvs !== slot.uvs) {
    valid(slot.uvs, coordCount, 'uvs');
  }
  const indices = slot.kind === 'region' ? REGION_INDICES : slot.triangles;
  if (!sameVertexCount || !isImmutableSpan(indices, indexed) || prior.indices !== indices) {
    if ((!indexed && !Array.isArray(indices)) || indices.length < 3 || indices.length % 3 !== 0) fail(`triangles length=${indices?.length} (expected multiple of three >=3)`);
    for (let i = 0; i < indices.length; i++) {
      const v = indices[i];
      if (!Number.isInteger(v) || v < 0 || v >= coordCount / 2) fail(`triangles[${i}]=${v} (expected integer 0..${coordCount / 2 - 1})`);
    }
  }
  if (!indexed && slot.kind === 'mesh' && !Number.isInteger(slot.sequence)) fail(`sequence=${slot.sequence} (expected integer)`);
  const tintSource = numberSource(slot.tint), tintOffset = numberOffset(slot.tint);
  const light: [number, number, number, number] = [
    tintSource[tintOffset + 0],
    tintSource[tintOffset + 1],
    tintSource[tintOffset + 2],
    tintSource[tintOffset + 3],
  ];
  const dark: [number, number, number] = slot.dark ? [slot.dark[0], slot.dark[1], slot.dark[2]] : [0, 0, 0];
  return {
    slot,
    key,
    image: image!,
    positions: coords,
    indices,
    polygon: slot.clip !== undefined ? clipPolygon(slot.clip, detail, capacity, indexed) : null,
    light,
    dark,
    inverse: slot.clip?.inverse ?? false,
    blend: slot.blend,
  };
}
