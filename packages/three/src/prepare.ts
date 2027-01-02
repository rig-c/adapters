import { type DrawNumbers, type DrawSlot, isImmutableSpan, numberCount, numberOffset, numberSource } from '@rig-c/adapters-shared';
import type { LiveNumbers, ModelAssets, PosedSlot } from '@rig-c/play';
import type { Entry } from './mesh.ts';
import { clipPolygon } from './clip.ts';

export const REGION_INDICES = Object.freeze([0, 1, 2, 2, 3, 0]);

export interface PageCache {
  page: string;
  image: HTMLImageElement | null;
}

export type Prepared = {
  slot: PosedSlot | DrawSlot;
  key: string;
  image: HTMLImageElement;
  name: string;
  entry?: Entry;
  polygon: number[] | null;
  reuseUV: boolean;
  reuseIndex: boolean;
  pointsSource: LiveNumbers;
  pointsOffset: number;
  pointsCount: number;
  tintSource: LiveNumbers;
  tintOffset: number;
};

function failPrepare(detail: string, why: string): never {
  throw new Error(`${detail}: ${why}`);
}

function validateValues(
  values: DrawNumbers,
  count: number,
  field: string,
  indexed: boolean,
  detail: string,
): { source: LiveNumbers; offset: number; length: number } {
  const source = numberSource(values), offset = numberOffset(values), length = numberCount(values);
  if ((!indexed && !Array.isArray(values)) || length !== count) {
    failPrepare(detail, `${field} length=${Array.isArray(values) || indexed ? length : undefined} (expected ${count})`);
  }
  for (let i = 0; i < count; i++) {
    const value = source[offset + i];
    if (!Number.isFinite(value) || !Number.isFinite(Math.fround(value))) {
      failPrepare(detail, `${field}[${i}]=${String(value)} (expected finite float32)`);
    }
  }
  return { source, offset, length };
}

export function prepare(slot: PosedSlot | DrawSlot, key: string, indexed: boolean, assets: ModelAssets,
  capacity: number, prior: Entry | undefined, force: boolean, row?: Prepared, pageCache?: PageCache): Prepared {
  const detail = `ThreeRenderer: slot "${slot?.slot ?? '<unnamed>'}" on page "${slot?.page ?? '<unnamed>'}"`;
  if (!slot || (slot.kind !== 'region' && slot.kind !== 'mesh')) failPrepare(detail, `kind=${String(slot && (slot as { kind?: unknown }).kind)} (expected region or mesh)`);
  if (typeof slot.slot !== 'string' || slot.slot.length === 0 || typeof slot.page !== 'string' || slot.page.length === 0) failPrepare(detail, 'expected non-empty slot and page names');
  if (slot.blend !== 'Normal' && slot.blend !== 'Additive' && slot.blend !== 'Multiply' && slot.blend !== 'Screen') failPrepare(detail, `blend=${slot.blend} (expected Normal, Additive, Multiply, Screen)`);
  if (typeof slot.pma !== 'boolean') failPrepare(detail, `pma=${String(slot.pma)} (expected boolean)`);
  if (!indexed && !Number.isFinite((slot as PosedSlot).z)) failPrepare(detail, `z=${String((slot as PosedSlot).z)} (expected finite draw-order index)`);
  let image: HTMLImageElement;
  if (pageCache && pageCache.image !== null && pageCache.page === slot.page) {
    image = pageCache.image;
  } else {
    const fetched = assets.pageImages.get(slot.page);
    if (!fetched || !(fetched.naturalWidth > 0 && fetched.naturalHeight > 0)) failPrepare(detail, 'page image absent or not decoded (expected positive naturalWidth/naturalHeight)');
    image = fetched;
    if (pageCache) { pageCache.page = slot.page; pageCache.image = image; }
  }
  const tintInfo = validateValues(slot.tint, 4, 'tint', indexed, detail);
  if (slot.dark !== undefined) validateValues(slot.dark, 3, 'dark', indexed, detail);
  const coords = slot.kind === 'region' ? slot.corners : slot.vertices;
  const coordCount = numberCount(coords);
  if ((!indexed && !Array.isArray(coords)) || coordCount < 6 || coordCount % 2 !== 0) failPrepare(detail, `positions length=${Array.isArray(coords) || indexed ? coordCount : undefined} (expected even length >=6)`);
  const pointsInfo = validateValues(coords, slot.kind === 'region' ? 8 : coordCount, slot.kind === 'region' ? 'corners' : 'vertices', indexed, detail);
  const sameVertexCount = !force && prior !== undefined && prior.mesh.geometry.getAttribute('position')?.count === coordCount / 2;
  const reuseUV = sameVertexCount && prior.uvs === slot.uvs && isImmutableSpan(slot.uvs, indexed);
  if (!reuseUV) {
    validateValues(slot.uvs, coordCount, 'uvs', indexed, detail);
  }
  const indices = slot.kind === 'region' ? REGION_INDICES : slot.triangles;
  const reuseIndex = sameVertexCount && prior.indices === indices && isImmutableSpan(indices, indexed);
  if (!reuseIndex) {
    if ((!indexed && !Array.isArray(indices)) || indices.length < 3 || indices.length % 3 !== 0) failPrepare(detail, `triangles length=${indices?.length} (expected multiple of three >=3)`);
    for (let i = 0; i < indices.length; i++) {
      const v = indices[i];
      if (!Number.isInteger(v) || v < 0 || v >= coordCount / 2) failPrepare(detail, `triangles[${i}]=${v} (expected integer 0..${coordCount / 2 - 1})`);
    }
  }
  if (!indexed && slot.kind === 'mesh' && !Number.isInteger(slot.sequence)) failPrepare(detail, `sequence=${slot.sequence} (expected integer)`);
  const polygon = slot.clip !== undefined ? clipPolygon(slot.clip, detail, capacity, indexed) : null;
  if (!row) {
    return {
      slot, key, name: slot.slot, entry: prior, image, polygon, reuseUV, reuseIndex,
      pointsSource: pointsInfo.source, pointsOffset: pointsInfo.offset, pointsCount: pointsInfo.length,
      tintSource: tintInfo.source, tintOffset: tintInfo.offset,
    };
  }
  row.slot = slot;
  row.key = key;
  row.name = slot.slot;
  row.entry = prior;
  row.image = image;
  row.polygon = polygon;
  row.reuseUV = reuseUV;
  row.reuseIndex = reuseIndex;
  row.pointsSource = pointsInfo.source;
  row.pointsOffset = pointsInfo.offset;
  row.pointsCount = pointsInfo.length;
  row.tintSource = tintInfo.source;
  row.tintOffset = tintInfo.offset;
  return row;
}
