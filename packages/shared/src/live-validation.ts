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

const typedArray = Object.getPrototypeOf(Float64Array.prototype);
const nativeLength = Object.getOwnPropertyDescriptor(typedArray, 'length')!.get!;
const nativeName = Object.getOwnPropertyDescriptor(typedArray, Symbol.toStringTag)!.get!;

/** Never trust an own or inherited length in place of the native view bounds. */
export function isPlainTypedArray(value: unknown): value is NumericTypedArray {
  if (!ArrayBuffer.isView(value) || Object.hasOwn(value, 'length')) return false;
  const name = nativeName.call(value);
  return name !== undefined && name !== 'BigInt64Array' && name !== 'BigUint64Array' &&
    nativeLength.call(value) === (value as NumericTypedArray).length;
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
  readonly plainNullDark: boolean;
  readonly plainNullClip: boolean;
  readonly plainNullDarkClip: boolean;
}

const immutableLengths = new WeakSet<object>();
const immutableSpans = new WeakSet<object>();
const immutableMetadata = new WeakSet<LiveAttachment>();
const checkedUVs = new WeakSet<LiveNumbers>();
const checkedIndices = new WeakMap<LiveNumbers, number>();
const certifiedStatic = new WeakSet<LiveAttachment>();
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
      if (!Object.hasOwn(descriptors, i) || !d || !Object.hasOwn(d, 'value') || !Number.isFinite(d.value)) return false;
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
    return Object.hasOwn(descriptors, key) && descriptor && Object.hasOwn(descriptor, 'value') &&
      (descriptor.value === null || !['object', 'function'].includes(typeof descriptor.value));
  })) return false;
  immutableMetadata.add(value);
  return true;
}

function numbers(value: LiveNumbers, owner: string, field: string, slot?: string): void {
  if (isPlainTypedArray(value)) return;
  if (value && typeof value === 'object' && immutableLengths.has(value)) return;
  if (ArrayBuffer.isView(value)) {
    throw new Error(`${owner}: live ${slot === undefined ? field : `slot "${slot}" ${field}`} length=${value.length} needs a numeric typed array with native length`);
  }
  if (!value || typeof value !== 'object' || !Number.isSafeInteger(value.length) || value.length < 0) {
    const found = value == null ? value : `length=${value.length}`;
    const requirement = 'needs an indexed buffer with nonnegative integer length';
    throw new Error(slot === undefined
      ? `${owner}: live ${field} found ${found} ${requirement}`
      : `${owner}: live slot "${slot}" ${field} ${requirement}, found ${found}`);
  }
  // Only the length invariant is cached. Numeric contents are still validated
  // by the renderer, and a replaced dark/clip buffer takes this check anew.
  if (Object.isFrozen(value)) {
    const length = Object.getOwnPropertyDescriptor(value, 'length');
    if (length && Object.hasOwn(length, 'value')) immutableLengths.add(value);
  }
}

// Checked leases may expose virtual indexed buffers. Only actual arrays can
// have holes filled from Array.prototype. Inspect active spans, not capacity.
function dense(values: LiveNumbers, owner: string, slot: string, field: string, offset = 0, count = values.length): void {
  if (!Array.isArray(values) || immutableSpans.has(values)) return;
  for (let i = offset; i < offset + count; i++) {
    if (!Object.hasOwn(values, i)) {
      throw new Error(`${owner}: live slot "${slot}" ${field}[${i}] missing, needs an own indexed value`);
    }
  }
}

export function checkFrame(frame: LiveFrame, owner: string): void {
  const { drawOrder, vertices, tint, count } = frame;
  numbers(drawOrder, owner, 'drawOrder'); numbers(vertices, owner, 'vertices'); numbers(tint, owner, 'tint');
  if (!Number.isSafeInteger(count) || count < 0 || count > drawOrder.length) {
    throw new Error(`${owner}: live frame count=${count} needs an integer in 0..${drawOrder.length}`);
  }
}

export function attachmentAt(frame: LiveFrame, i: number, owner: string): LiveAttachment {
  const { attachments, drawOrder, vertices, tint } = frame;
  const index = Array.isArray(drawOrder) && !Object.hasOwn(drawOrder, i) ? undefined : drawOrder[i];
  const a = attachments && index !== undefined && Number.isInteger(index) &&
    index >= 0 && index < attachments.length && Object.hasOwn(attachments, index)
    ? attachments[index] : undefined;
  if (!a || (a.kind !== 'region' && a.kind !== 'mesh')) {
    throw new Error(`${owner}: live drawOrder[${i}]=${index} needs a region or mesh attachment`);
  }
  if (!Number.isSafeInteger(a.offset) || !Number.isSafeInteger(a.count) || a.offset < 0 || a.count < 0 ||
      !Number.isSafeInteger(a.slotIndex) || a.slotIndex < 0 || a.offset > vertices.length - a.count ||
      a.slotIndex * 4 > tint.length - 4) {
    throw new Error(`${owner}: live slot "${a.slot}" has invalid vertex span ${a.offset}+${a.count} or tint slotIndex=${a.slotIndex}, needs spans within vertices length=${vertices.length} and tint length=${tint.length}`);
  }
  dense(vertices, owner, a.slot, 'vertices', a.offset, a.count);
  dense(tint, owner, a.slot, 'tint', a.slotIndex * 4, 4);
  if (certifiedStatic.has(a)) return a;
  const { uvs, triangles, dark, clip, slot } = a;
  numbers(uvs, owner, 'uvs', slot); numbers(triangles, owner, 'triangles', slot);
  if (!checkedUVs.has(uvs)) dense(uvs, owner, slot, 'uvs');
  if (a.kind === 'mesh' && !checkedIndices.has(triangles)) dense(triangles, owner, slot, 'triangles');
  if (dark !== null) {
    numbers(dark, owner, 'dark', slot);
    dense(dark, owner, slot, 'dark');
  }
  if (clip !== null) {
    numbers(clip?.polygon, owner, 'clip.polygon', slot);
    dense(clip.polygon, owner, slot, 'clip.polygon');
  }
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

/** Certifies a frozen attachment table once so steady live reads skip per-slot descriptor checks. */
export function certifyAttachments(attachments: readonly LiveAttachment[]): ReadonlyArray<CertifiedSlot | null> | null {
  const cached = certifiedTables.get(attachments);
  if (cached !== undefined) return cached;
  if (!Array.isArray(attachments) || !Object.isFrozen(attachments)) return null;

  const listDescriptors = Object.getOwnPropertyDescriptors(attachments);
  const length = attachments.length;
  for (let i = 0; i < length; i++) {
    const desc = listDescriptors[i];
    if (!Object.hasOwn(listDescriptors, i) || !desc || !Object.hasOwn(desc, 'value')) {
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
    if (!uvsDesc || !Object.hasOwn(uvsDesc, 'value') || !trianglesDesc || !Object.hasOwn(trianglesDesc, 'value')) {
      table[i] = null;
      continue;
    }
    const uvs = a.uvs;
    // A checked proxy's getters say nothing about the values they return.
    // Only frozen data cells have already proved density and finiteness.
    const uvToken = isImmutableSpan(uvs, false) ? spanToken(uvs) : 0;
    if (!uvToken || uvs.length !== a.count) {
      table[i] = null;
      continue;
    }
    checkedUVs.add(uvs);

    const triangles = a.triangles;
    let indexToken = -1;
    if (a.kind === 'mesh') {
      indexToken = isImmutableSpan(triangles, false) ? spanToken(triangles) : 0;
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
    const plainNullDark = Boolean(darkDesc && Object.hasOwn(darkDesc, 'value') && darkDesc.value === null);
    const plainNullClip = Boolean(clipDesc && Object.hasOwn(clipDesc, 'value') && clipDesc.value === null);
    const plainNullDarkClip = plainNullDark && plainNullClip;

    if (plainNullDarkClip) certifiedStatic.add(a);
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
      plainNullDark,
      plainNullClip,
      plainNullDarkClip,
    };
  }

  certifiedTables.set(attachments, table);
  return table;
}

function wrongLength(owner: string, slot: string, field: string, found: number, required: string): never {
  throw new Error(`${owner}: live slot "${slot}" ${field} length=${found} needs ${required}`);
}

function finite(owner: string, slot: string, field: string, values: LiveNumbers, offset = 0, count = values.length): void {
  for (let i = offset; i < offset + count; i++) {
    const value = values[i];
    if (!Number.isFinite(value)) throw new Error(`${owner}: live slot "${slot}" ${field}[${i}]=${value} needs a finite number`);
  }
}

function validateRetained(a: LiveAttachment, owner: string, frame?: LiveFrame): void {
  const { slot, count, kind } = a;
  if (kind === 'region' ? count !== 8 : count < 6 || count % 2 !== 0) {
    wrongLength(owner, slot, 'vertex span', count, kind === 'region' ? '8 coordinates' : 'at least three coordinate pairs');
  }
  if (frame) {
    finite(owner, slot, 'vertices', frame.vertices, a.offset, count);
    finite(owner, slot, 'tint', frame.tint, a.slotIndex * 4, 4);
  }
  if (certifiedStatic.has(a)) return;
  const { dark, clip, uvs, triangles } = a;
  if (dark !== null) {
    if (dark.length !== 3) wrongLength(owner, slot, 'dark', dark.length, '3 components');
    if (frame) finite(owner, slot, 'dark', dark);
  }
  if (clip !== null) {
    const { polygon } = clip;
    if (polygon.length < 6 || polygon.length % 2 !== 0) {
      wrongLength(owner, slot, 'clip.polygon', polygon.length, 'at least three coordinate pairs');
    }
    if (frame) finite(owner, slot, 'clip.polygon', polygon);
  }
  if (uvs.length !== count) wrongLength(owner, slot, 'uvs', uvs.length, `${count} coordinates`);
  if (!checkedUVs.has(uvs)) {
    finite(owner, slot, 'uvs', uvs);
    if (spanToken(uvs)) checkedUVs.add(uvs);
  }
  if (kind === 'mesh' && checkedIndices.get(triangles) !== count) {
    if (triangles.length < 3 || triangles.length % 3 !== 0) {
      wrongLength(owner, slot, 'triangles', triangles.length, 'one or more index triples');
    }
    for (let i = 0; i < triangles.length; i++) {
      const v = triangles[i];
      if (!Number.isInteger(v) || v < 0 || v >= count / 2) {
        throw new Error(`${owner}: live slot "${slot}" triangles[${i}]=${v} needs an integer in 0..${count / 2 - 1}`);
      }
    }
    if (spanToken(triangles)) checkedIndices.set(triangles, count);
  }
}

/** Validate dynamic dark/clip fields on an otherwise certified static attachment. */
export function checkDynamicDarkClip(
  owner: string,
  slot: string,
  dark: LiveAttachment['dark'],
  clip: LiveAttachment['clip'],
): void {
  if (dark !== null) {
    numbers(dark, owner, 'dark', slot);
    dense(dark, owner, slot, 'dark');
  }
  if (clip !== null) {
    numbers(clip?.polygon, owner, 'clip.polygon', slot);
    dense(clip.polygon, owner, slot, 'clip.polygon');
  }
}

/** Check finite vertex and tint spans for a certified slot whose dark/clip were already observed as null. */
export function checkRetainedDynamic(frame: LiveFrame, cert: CertifiedSlot, owner: string): void {
  finite(owner, cert.slot, 'vertices', frame.vertices, cert.offset, cert.count);
  finite(owner, cert.slot, 'tint', frame.tint, cert.tintOffset, 4);
}

/** Unchecked hosts have already handled the dynamic tuples. */
export function checkRetainedStructural(a: LiveAttachment, owner: string): void {
  validateRetained(a, owner);
}

/** Standalone capture must check each active dynamic span, even on a cache hit. */
export function checkRetained(frame: LiveFrame, a: LiveAttachment, owner: string): void {
  validateRetained(a, owner, frame);
}
