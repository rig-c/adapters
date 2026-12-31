import type { BlendMode, LiveAttachment, LiveFrame, LiveNumbers } from '@rig-c/play';

export type NumericTypedArray =
  | Int8Array
  | Uint8Array
  | Uint8ClampedArray
  | Int16Array
  | Uint16Array
  | Int32Array
  | Uint32Array
  | Float32Array
  | Float64Array;

/** True for built-in numeric TypedArrays without an own shadowing length property. */
export function isPlainTypedArray(value: unknown): value is NumericTypedArray {
  return ArrayBuffer.isView(value) && !(value instanceof DataView) && !Object.hasOwn(value, 'length');
}

export interface CertifiedSlot {
  readonly attachment: LiveAttachment;
  readonly slot: string;
  readonly slotIndex: number;
  readonly tintOffset: number;
  readonly minTintLength: number;
  readonly kind: 'region' | 'mesh';
  readonly region: string | null;
  readonly page: string;
  readonly pma: boolean;
  readonly blend: BlendMode;
  readonly offset: number;
  readonly count: number;
  readonly minVerticesLength: number;
  readonly uvs: LiveNumbers;
  readonly uvToken: number;
  readonly triangles: LiveNumbers;
  readonly indexToken: number;
  readonly plainNullDarkClip: boolean;
}

const immutableLengths = new WeakSet<object>();
const immutableSpans = new WeakSet<object>();
const immutableMetadata = new WeakSet<LiveAttachment>();
const certifiedTables = new WeakMap<readonly LiveAttachment[], ReadonlyArray<CertifiedSlot | null> | null>();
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
  if (isPlainTypedArray(value)) return;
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

/** Certifies a frozen attachment table once so steady live reads skip per-slot descriptor checks. */
export function certifyAttachments(attachments: readonly LiveAttachment[]): ReadonlyArray<CertifiedSlot | null> | null {
  if (!Array.isArray(attachments) || !Object.isFrozen(attachments)) return null;
  const cached = certifiedTables.get(attachments);
  if (cached !== undefined) return cached;

  const listDescriptors = Object.getOwnPropertyDescriptors(attachments);
  const length = attachments.length;
  for (let i = 0; i < length; i++) {
    const desc = listDescriptors[i];
    if (!Object.hasOwn(listDescriptors, i) || !desc || !('value' in desc)) {
      certifiedTables.set(attachments, null);
      return null;
    }
  }

  const table: Array<CertifiedSlot | null> = new Array<CertifiedSlot | null>(length);
  for (let i = 0; i < length; i++) {
    const a = attachments[i];
    if (!a || typeof a !== 'object' || !frozenData(a)) {
      table[i] = null;
      continue;
    }
    if (a.kind !== 'region' && a.kind !== 'mesh') {
      table[i] = null;
      continue;
    }
    if (
      typeof a.slot !== 'string' || a.slot.length === 0 ||
      typeof a.page !== 'string' || a.page.length === 0 ||
      (a.kind === 'region' && (typeof a.region !== 'string' || a.region.length === 0))
    ) {
      table[i] = null;
      continue;
    }
    const minVerticesLength = a.offset + a.count;
    const tintOffset = a.slotIndex * 4;
    const minTintLength = tintOffset + 4;
    if (
      !Number.isSafeInteger(a.offset) || !Number.isSafeInteger(a.count) || !Number.isSafeInteger(a.slotIndex) ||
      a.offset < 0 || a.count < 0 || a.slotIndex < 0 ||
      !Number.isSafeInteger(minVerticesLength) || !Number.isSafeInteger(minTintLength) ||
      (a.kind === 'region' ? a.count !== 8 : a.count < 6 || a.count % 2 !== 0)
    ) {
      table[i] = null;
      continue;
    }
    const descriptors = Object.getOwnPropertyDescriptors(a);
    const uvsDesc = Object.hasOwn(descriptors, 'uvs') ? descriptors.uvs : undefined;
    const trianglesDesc = Object.hasOwn(descriptors, 'triangles') ? descriptors.triangles : undefined;
    if (!uvsDesc || !('value' in uvsDesc) || !trianglesDesc || !('value' in trianglesDesc)) {
      table[i] = null;
      continue;
    }
    const uvs = a.uvs;
    const uvToken = spanToken(uvs);
    if (!uvToken || uvs.length !== a.count) {
      table[i] = null;
      continue;
    }
    checkedUVs.add(uvs);

    const triangles = a.triangles;
    let indexToken = -1;
    if (a.kind === 'mesh') {
      indexToken = spanToken(triangles);
      if (!indexToken || triangles.length < 3 || triangles.length % 3 !== 0) {
        table[i] = null;
        continue;
      }
      const vertexCount = a.count / 2;
      let valid = true;
      for (let j = 0; j < triangles.length; j++) {
        const idx = triangles[j];
        if (!Number.isInteger(idx) || idx < 0 || idx >= vertexCount) {
          valid = false;
          break;
        }
      }
      if (!valid) {
        table[i] = null;
        continue;
      }
      checkedIndices.set(triangles, a.count);
    } else if (!isPlainTypedArray(triangles) && !(Array.isArray(triangles) && Object.isFrozen(triangles)) && !spanToken(triangles)) {
      table[i] = null;
      continue;
    }

    const darkDesc = Object.hasOwn(descriptors, 'dark') ? descriptors.dark : undefined;
    const clipDesc = Object.hasOwn(descriptors, 'clip') ? descriptors.clip : undefined;
    const plainNullDarkClip = Boolean(
      darkDesc && 'value' in darkDesc && darkDesc.value === null &&
      clipDesc && 'value' in clipDesc && clipDesc.value === null,
    );

    table[i] = {
      attachment: a,
      slot: a.slot,
      slotIndex: a.slotIndex,
      tintOffset,
      minTintLength,
      kind: a.kind,
      region: a.kind === 'region' ? a.region : null,
      page: a.page,
      pma: a.pma,
      blend: a.blend,
      offset: a.offset,
      count: a.count,
      minVerticesLength,
      uvs,
      uvToken,
      triangles,
      indexToken,
      plainNullDarkClip,
    };
  }

  certifiedTables.set(attachments, table);
  return table;
}

/** Structural-only check for unchecked capture fallback: validates static shapes/indices without scanning dynamic vertices/tint. */
export function checkRetainedStructural(a: LiveAttachment, owner: string): void {
  const detail = () => `${owner}: live slot "${a.slot}"`;
  function length(field: string, found: number, required: string): never {
    throw new Error(`${detail()} ${field} length=${found} needs ${required}`);
  }
  if (a.kind === 'region' ? a.count !== 8 : a.count < 6 || a.count % 2 !== 0) {
    length('vertex span', a.count, a.kind === 'region' ? '8 coordinates' : 'at least three coordinate pairs');
  }
  if (a.dark !== null && a.dark.length !== 3) length('dark', a.dark.length, '3 components');
  if (a.clip !== null) {
    const polygon = a.clip.polygon;
    if (polygon.length < 6 || polygon.length % 2 !== 0) length('clip.polygon', polygon.length, 'at least three coordinate pairs');
  }
  if (a.uvs.length !== a.count) length('uvs', a.uvs.length, `${a.count} coordinates`);
  if (!checkedUVs.has(a.uvs)) {
    for (let i = 0; i < a.uvs.length; i++) {
      const value = a.uvs[i];
      if (!Number.isFinite(value)) throw new Error(`${detail()} uvs[${i}]=${value} needs a finite number`);
    }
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
