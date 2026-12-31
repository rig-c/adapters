import type { LiveAttachment, LiveFrame, LiveNumbers } from '@rig-c/play';

const immutableLengths = new WeakSet<object>();
const immutableSpans = new WeakSet<object>();
const immutableMetadata = new WeakSet<LiveAttachment>();
const IDENTITY_FIELDS = ['slot', 'slotIndex', 'attachment', 'skin', 'placeholder', 'kind', 'region', 'page', 'pma', 'blend', 'offset', 'count'];

/** True only for frozen numeric arrays or checked live-lease readonly spans; mutable snapshot arrays return false. */
export function isImmutableSpan(value: LiveNumbers, indexed: boolean): boolean {
  if (!value || typeof value !== 'object') return false;
  if (immutableSpans.has(value)) return true;
  if (Object.isFrozen(value) && Array.isArray(value)) {
    const descriptors = Object.getOwnPropertyDescriptors(value);
    for (let i = 0; i < value.length; i++) {
      const d = descriptors[i];
      if (!Object.hasOwn(descriptors, i) || !d || !('value' in d) || !Number.isFinite(d.value)) return false;
    }
    immutableSpans.add(value);
    return true;
  }
  // Play's checked array proxy synthesizes a fresh getter per descriptor
  // lookup. A normal getter or a single read-only cell proves nothing.
  if (!indexed || !Array.isArray(value) || value.length === 0) return false;
  const first = Object.getOwnPropertyDescriptor(value, 0);
  return Boolean(first?.get && !first.set && first.configurable &&
    first.get !== Object.getOwnPropertyDescriptor(value, 0)?.get);
}

/** Frozen own primitive fields cannot change through a prototype or getter. */
export function frozenData(value: LiveAttachment): boolean {
  if (immutableMetadata.has(value)) return true;
  if (!Object.isFrozen(value)) return false;
  const descriptors = Object.getOwnPropertyDescriptors(value);
  if (!IDENTITY_FIELDS.every(key => {
    const descriptor = descriptors[key];
    return Object.hasOwn(descriptors, key) && descriptor && 'value' in descriptor &&
      (descriptor.value === null || !['object', 'function'].includes(typeof descriptor.value));
  })) return false;
  immutableMetadata.add(value);
  return true;
}

function numbers(value: LiveNumbers, owner: string, field: string, slot?: string): void {
  if (value && typeof value === 'object' && immutableLengths.has(value)) return;
  if (!value || typeof value !== 'object' || !Number.isSafeInteger(value.length) || value.length < 0) {
    throw new Error(`${owner}: live ${slot === undefined ? field : `slot "${slot}" ${field}`} found ${value == null ? value : `length=${value.length}`} needs an indexed buffer with nonnegative integer length`);
  }
  // Only the length invariant is cached. Numeric contents are still validated
  // by the renderer, and a replaced dark/clip buffer takes this check anew.
  const length = Object.getOwnPropertyDescriptor(value, 'length');
  if (length && 'value' in length && !length.writable && !length.configurable && Object.isFrozen(value)) immutableLengths.add(value);
}

export function checkFrame(frame: LiveFrame, owner: string): void {
  const { drawOrder, vertices, tint, count } = frame;
  numbers(drawOrder, owner, 'drawOrder'); numbers(vertices, owner, 'vertices'); numbers(tint, owner, 'tint');
  if (!Number.isInteger(count) || count < 0 || count > drawOrder.length) {
    throw new Error(`${owner}: live frame count=${count} needs an integer in 0..${drawOrder.length}`);
  }
}

export function attachmentAt(frame: LiveFrame, i: number, owner: string): LiveAttachment {
  const { attachments, drawOrder, vertices, tint } = frame;
  const index = drawOrder[i];
  const a = attachments && index >= 0 && index < attachments.length && Object.hasOwn(attachments, index)
    ? attachments[index] : undefined;
  if (!Number.isInteger(index) || !a || (a.kind !== 'region' && a.kind !== 'mesh')) {
    throw new Error(`${owner}: live drawOrder[${i}]=${index} needs a region or mesh attachment`);
  }
  if (!Number.isSafeInteger(a.offset) || !Number.isSafeInteger(a.count) || a.offset < 0 || a.count < 0 ||
      !Number.isSafeInteger(a.slotIndex) || a.slotIndex < 0 || a.offset > vertices.length - a.count ||
      a.slotIndex * 4 > tint.length - 4) {
    throw new Error(`${owner}: live slot "${a.slot}" has invalid vertex span ${a.offset}+${a.count} or tint slotIndex=${a.slotIndex}, needs spans within vertices length=${vertices.length} and tint length=${tint.length}`);
  }
  numbers(a.uvs, owner, 'uvs', a.slot); numbers(a.triangles, owner, 'triangles', a.slot);
  if (a.dark !== null) numbers(a.dark, owner, 'dark', a.slot);
  if (a.clip !== null) numbers(a.clip?.polygon, owner, 'clip.polygon', a.slot);
  return a;
}

const tokens = new WeakMap<LiveNumbers, number>();
let nextToken = 1;
export function spanToken(span: LiveNumbers): number {
  let token = tokens.get(span);
  if (token === undefined && isImmutableSpan(span, true)) {
    token = nextToken++;
    tokens.set(span, token);
  }
  return token ?? 0;
}

const checkedUVs = new WeakSet<LiveNumbers>();
const checkedIndices = new WeakMap<LiveNumbers, number>();

/** The draw path leaves dynamic tuple validation to its host. A standalone
 * capture has no such guarantee and must check the active spans itself. */
export function checkRetained(frame: LiveFrame, a: LiveAttachment, owner: string): void {
  const detail = () => `${owner}: live slot "${a.slot}"`;
  function length(field: string, found: number, required: string): never {
    throw new Error(`${detail()} ${field} length=${found} needs ${required}`);
  }
  function finite(field: string, values: LiveNumbers, offset = 0, count = values.length): void {
    for (let i = offset; i < offset + count; i++) {
      const value = values[i];
      if (!Number.isFinite(value)) throw new Error(`${detail()} ${field}[${i}]=${value} needs a finite number`);
    }
  }
  if (a.kind === 'region' ? a.count !== 8 : a.count < 6 || a.count % 2 !== 0) {
    length('vertex span', a.count, a.kind === 'region' ? '8 coordinates' : 'at least three coordinate pairs');
  }
  finite('vertices', frame.vertices, a.offset, a.count);
  finite('tint', frame.tint, a.slotIndex * 4, 4);
  if (a.dark !== null) {
    if (a.dark.length !== 3) length('dark', a.dark.length, '3 components');
    finite('dark', a.dark);
  }
  if (a.clip !== null) {
    const polygon = a.clip.polygon;
    if (polygon.length < 6 || polygon.length % 2 !== 0) length('clip.polygon', polygon.length, 'at least three coordinate pairs');
    finite('clip.polygon', polygon);
  }
  if (a.uvs.length !== a.count) length('uvs', a.uvs.length, `${a.count} coordinates`);
  if (!checkedUVs.has(a.uvs)) {
    finite('uvs', a.uvs);
    if (spanToken(a.uvs)) checkedUVs.add(a.uvs);
  }
  if (a.kind === 'mesh' && checkedIndices.get(a.triangles) !== a.count) {
    const indices = a.triangles;
    if (indices.length < 3 || indices.length % 3 !== 0) length('triangles', indices.length, 'one or more index triples');
    for (let i = 0; i < indices.length; i++) {
      const v = indices[i];
      if (!Number.isInteger(v) || v < 0 || v >= a.count / 2) {
        throw new Error(`${detail()} triangles[${i}]=${v} needs an integer in 0..${a.count / 2 - 1}`);
      }
    }
    if (spanToken(indices)) checkedIndices.set(indices, a.count);
  }
}
