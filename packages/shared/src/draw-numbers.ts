import type { LiveFrame, LiveNumbers, PosedClip, PosedMesh, PosedRegion } from '@rig-c/play';
import type { CertifiedSlot } from './live-validation.ts';

export type DrawClip = Omit<PosedClip, 'polygon'> & { polygon: LiveNumbers };
type Common = { tint: DrawNumbers; dark?: LiveNumbers; clip?: DrawClip };
export type DrawRegion = Omit<PosedRegion, 'z' | 'corners' | 'uvs' | 'tint' | 'dark' | 'clip'> & Common & { corners: DrawNumbers; uvs: LiveNumbers };
export type DrawMesh = Omit<PosedMesh, 'z' | 'vertices' | 'uvs' | 'triangles' | 'tint' | 'dark' | 'clip' | 'sequence'> & Common & {
  vertices: DrawNumbers; uvs: LiveNumbers; triangles: LiveNumbers; sequence?: number;
};
export type DrawSlot = DrawRegion | DrawMesh;
export const EMPTY: LiveNumbers = Object.freeze([]);
export const EMPTY_SPAN_SOURCE: LiveNumbers = new Float64Array(0);

/** Internal span, with no per-coordinate properties, accessors or proxies. */
export class NumberSpan {
  source: LiveNumbers = EMPTY_SPAN_SOURCE;
  offset = 0;
  constructor(readonly count: number) {}
}

export type DrawNumbers = LiveNumbers | NumberSpan;
export function numberSource(value: DrawNumbers): LiveNumbers { return value instanceof NumberSpan ? value.source : value; }
export function numberOffset(value: DrawNumbers): number { return value instanceof NumberSpan ? value.offset : 0; }
export function numberCount(value: DrawNumbers): number { return value instanceof NumberSpan ? value.count : (value ? value.length : -1); }

export function leaseGeneration(frame: LiveFrame, owner: string, expected?: number): number {
  const generation = frame.generation; // Play's checked leases throw here, including on colour-only invalidation.
  if (!Number.isSafeInteger(generation) || generation < 0) {
    throw new Error(`${owner}: live frame generation=${generation} needs a nonnegative safe integer`);
  }
  if (expected !== undefined && generation !== expected) {
    throw new Error(`${owner}: LIVE_FRAME_STALE: live frame generation=${generation} needs borrowed generation ${expected}`);
  }
  return generation;
}

export function certifiedAt(table: ReadonlyArray<CertifiedSlot | null>, index: number, vertices: number, tint: number): CertifiedSlot | null {
  if (!Number.isInteger(index) || index < 0 || index >= table.length) return null;
  const cert = table[index];
  return cert !== null && cert.minVerticesLength <= vertices && cert.minTintLength <= tint ? cert : null;
}

/** Only actual typed arrays take the native-copy path; checked proxies stay indexed. */
export function copyNumbers(target: Float64Array, source: LiveNumbers): void {
  if (ArrayBuffer.isView(source)) {
    target.set(source);
  } else {
    for (let i = 0; i < target.length; i++) target[i] = source[i];
  }
}

export function savedNumbers(source: LiveNumbers, offset = 0, count = source.length): number[] {
  const result = new Array<number>(count);
  for (let i = 0; i < count; i++) result[i] = source[offset + i];
  return result;
}

// Play shares static geometry by identity. Freeze only our detached copy,
// and reuse each buffer independently when its sibling changes.
export function savedGeometry(source: LiveNumbers, token: number, previous?: number, copy?: number[]): number[] {
  if (token && token === previous && copy) return copy;
  const values = savedNumbers(source);
  if (token) Object.freeze(values);
  return values;
}
