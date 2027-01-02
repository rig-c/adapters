import type { LiveAttachment, LiveFrame, LiveNumbers, PosedClip, PosedFrame, PosedMesh, PosedRegion, PosedSlot } from '@rig-c/play';
import {
  attachmentAt, certifyAttachments, checkDynamicDarkClip, checkFrame, checkRetained,
  checkRetainedDynamic, checkRetainedStructural, frozenData, isPlainTypedArray, spanToken,
  type CertifiedSlot,
} from './live-validation.ts';
export { isImmutableSpan } from './live-validation.ts';

export type DrawClip = Omit<PosedClip, 'polygon'> & { polygon: LiveNumbers };
type Common = { tint: DrawNumbers; dark?: LiveNumbers; clip?: DrawClip };
export type DrawRegion = Omit<PosedRegion, 'z' | 'corners' | 'uvs' | 'tint' | 'dark' | 'clip'> & Common & { corners: DrawNumbers; uvs: LiveNumbers };
export type DrawMesh = Omit<PosedMesh, 'z' | 'vertices' | 'uvs' | 'triangles' | 'tint' | 'dark' | 'clip' | 'sequence'> & Common & {
  vertices: DrawNumbers; uvs: LiveNumbers; triangles: LiveNumbers; sequence?: number;
};
export type DrawSlot = DrawRegion | DrawMesh;
const EMPTY: LiveNumbers = Object.freeze([]);
const EMPTY_SPAN_SOURCE: LiveNumbers = new Float64Array(0);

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

interface Row { slot: DrawSlot; points: NumberSpan; tint: NumberSpan; identity: number; cert: CertifiedSlot | null }

function leaseGeneration(frame: LiveFrame, owner: string, expected?: number): number {
  const generation = frame.generation; // Play's checked leases throw here, including on colour-only invalidation.
  if (!Number.isSafeInteger(generation) || generation < 0) {
    throw new Error(`${owner}: live frame generation=${generation} needs a nonnegative safe integer`);
  }
  if (expected !== undefined && generation !== expected) {
    throw new Error(`${owner}: LIVE_FRAME_STALE: live frame generation=${generation} needs borrowed generation ${expected}`);
  }
  return generation;
}

function certifiedAt(table: ReadonlyArray<CertifiedSlot | null>, index: number, vertices: number, tint: number): CertifiedSlot | null {
  if (!Number.isInteger(index) || index < 0 || index >= table.length) return null;
  const cert = table[index];
  return cert !== null && cert.minVerticesLength <= vertices && cert.minTintLength <= tint ? cert : null;
}

/** Pooled draw views. All lease references are dropped at the end of render(). */
export class LiveDrawViews {
  readonly order: DrawSlot[] = [];
  private readonly rows: Row[] = [];
  private activeCount = 0;
  // Only a numeric token survives release: no borrowed attachment or buffer
  // reference is retained to identify an immutable metadata row.
  private readonly validated = new WeakMap<LiveAttachment, number>();
  private nextIdentity = 1;

  constructor(private readonly owner = 'PixiRenderer') {}

  read(frame: LiveFrame): readonly DrawSlot[] {
    const owner = this.owner;
    const generation = leaseGeneration(frame, owner);
    const { drawOrder, vertices, tint, count, attachments } = frame;
    const certTable =
      isPlainTypedArray(drawOrder) &&
      isPlainTypedArray(vertices) &&
      isPlainTypedArray(tint) &&
      Number.isInteger(count) && count >= 0 && count <= drawOrder.length
        ? certifyAttachments(attachments)
        : null;
    if (certTable === null) checkFrame(frame, owner);
    const verticesLength = vertices.length;
    const tintLength = tint.length;
    for (let i = 0; i < count; i++) {
      if (certTable !== null) {
        const cert = certifiedAt(certTable, drawOrder[i], verticesLength, tintLength);
        if (cert !== null) {
          let row = this.rows[i];
          if (!row || row.slot.kind !== cert.kind || row.points.count !== cert.count) {
            const points = new NumberSpan(cert.count);
            const tintSpan = new NumberSpan(4);
            const common = { slot: cert.slot, blend: cert.blend, tint: tintSpan, page: cert.page, pma: cert.pma, uvs: cert.uvs };
            const slot: DrawSlot = cert.kind === 'region'
              ? { ...common, kind: 'region', region: cert.region ?? '', corners: points }
              : { ...common, kind: 'mesh', vertices: points, triangles: cert.triangles };
            row = { slot, points, tint: tintSpan, identity: 0, cert: null };
            this.rows[i] = row;
          }
          row.points.source = vertices;
          row.tint.source = tint;
          const slot = row.slot;
          // A dynamic dark/clip getter may throw. Record this row for release()
          // before invoking any getter so borrowed references are always cleared.
          if (i >= this.activeCount) this.activeCount = i + 1;
          if (row.cert !== cert) {
            row.points.offset = cert.offset;
            row.tint.offset = cert.tintOffset;
            slot.slot = cert.slot;
            slot.blend = cert.blend;
            slot.page = cert.page;
            slot.pma = cert.pma;
            if (slot.kind === 'region') slot.region = cert.region ?? '';
            row.cert = cert;
            row.identity = 0;
          }
          slot.uvs = cert.uvs;
          if (slot.kind === 'mesh') slot.triangles = cert.triangles;
          if (cert.plainNullDarkClip) {
            slot.dark = undefined;
            slot.clip = undefined;
          } else {
            const dark = cert.plainNullDark ? null : cert.attachment.dark;
            const clip = cert.plainNullClip ? null : cert.attachment.clip;
            if (dark !== null || clip !== null) checkDynamicDarkClip(owner, cert.slot, dark, clip);
            slot.dark = dark ?? undefined;
            slot.clip = clip ?? undefined;
          }
          this.order[i] = slot;
          continue;
        }
      }
      const a = attachmentAt(frame, i, owner);
      let identity = this.validated.get(a) ?? 0;
      if (identity === 0) {
        if (typeof a.slot !== 'string' || a.slot.length === 0 || typeof a.page !== 'string' || a.page.length === 0 ||
            (a.kind === 'region' && (typeof a.region !== 'string' || a.region.length === 0))) {
          throw new Error(`${owner}: live slot "${a.slot}" needs named slot, page and region metadata`);
        }
        if (frozenData(a)) {
          identity = this.nextIdentity++;
          this.validated.set(a, identity);
        }
      }
      let row = this.rows[i];
      if (!row || row.slot.kind !== a.kind || row.points.count !== a.count) {
        const points = new NumberSpan(a.count);
        const tintSpan = new NumberSpan(4);
        const common = { slot: a.slot, blend: a.blend, tint: tintSpan, page: a.page ?? '', pma: a.pma, uvs: EMPTY };
        const slot: DrawSlot = a.kind === 'region'
          ? { ...common, kind: 'region', region: a.region ?? '', corners: points }
          : { ...common, kind: 'mesh', vertices: points, triangles: EMPTY };
        row = { slot, points, tint: tintSpan, identity: 0, cert: null };
        this.rows[i] = row;
      }
      // A later attachment getter may throw. Include this row in release()
      // before storing the first borrowed reference.
      if (i >= this.activeCount) this.activeCount = i + 1;
      row.points.source = vertices;
      row.tint.source = tint;
      const slot = row.slot;
      // Frozen own primitive identity fields cannot change. Mutable metadata,
      // inherited values and accessors always take the translation path.
      if (identity === 0 || row.identity !== identity) {
        row.points.offset = a.offset; row.tint.offset = a.slotIndex * 4;
        slot.slot = a.slot; slot.blend = a.blend; slot.page = a.page ?? ''; slot.pma = a.pma;
        if (slot.kind === 'region') slot.region = a.region ?? '';
        row.identity = identity;
        row.cert = null;
      }
      // Buffer references and nested dark/clip objects are never identity-cached.
      // They are reread each draw and cleared by release even on the fast path.
      slot.uvs = a.uvs; slot.dark = a.dark ?? undefined; slot.clip = a.clip ?? undefined;
      if (slot.kind === 'mesh') slot.triangles = a.triangles;
      this.order[i] = slot;
    }
    leaseGeneration(frame, owner, generation);
    this.order.length = count;
    return this.order;
  }

  release(): void {
    const limit = this.activeCount;
    for (let i = 0; i < limit; i++) {
      const row = this.rows[i];
      row.points.source = EMPTY_SPAN_SOURCE; row.tint.source = EMPTY_SPAN_SOURCE;
      row.slot.uvs = EMPTY; row.slot.dark = undefined; row.slot.clip = undefined;
      if (row.slot.kind === 'mesh') row.slot.triangles = EMPTY;
    }
    this.activeCount = 0;
  }
}

function identity(a: LiveAttachment): string {
  return JSON.stringify([a.slotIndex, a.slot, a.skin, a.placeholder, a.attachment, a.kind, a.page, a.region, a.pma, a.blend]);
}

function templateFromAttachment(a: LiveAttachment): PosedSlot {
  const common = {
    slot: a.slot,
    z: a.slotIndex,
    blend: a.blend,
    tint: [1, 1, 1, 1] as [number, number, number, number],
    // Reserve the snapshot's key position even when the first row has no dark tint.
    dark: undefined,
  };
  return a.kind === 'region'
    ? {
        ...common,
        kind: 'region',
        region: a.region ?? '',
        corners: [],
        page: a.page ?? '',
        pma: a.pma,
        uvs: [],
      }
    : {
        ...common,
        kind: 'mesh',
        page: a.page ?? '',
        pma: a.pma,
        vertices: [],
        uvs: [],
        triangles: [],
        sequence: 0,
      };
}

interface Template { slot: PosedSlot; uv: number; indices: number }
interface PendingSeed { attachment: LiveAttachment | null; key: string; index: number; template: Template }

interface SavedRow {
  template: PosedSlot; offset: number; count: number; tintOffset: number;
  dark?: number[]; clip?: PosedClip;
  darkBuffer?: number[]; clipBuffer?: PosedClip;
}

/** Only actual typed arrays take the native-copy path; checked proxies stay indexed. */
function copyNumbers(target: Float64Array, source: LiveNumbers): void {
  if (ArrayBuffer.isView(source)) {
    target.set(source);
  } else {
    for (let i = 0; i < target.length; i++) target[i] = source[i];
  }
}

function savedNumbers(source: LiveNumbers, offset = 0, count = source.length): number[] {
  const result = new Array<number>(count);
  for (let i = 0; i < count; i++) result[i] = source[offset + i];
  return result;
}

// Play shares static geometry by identity. Freeze only our detached copy,
// and reuse each buffer independently when its sibling changes.
function savedGeometry(source: LiveNumbers, token: number, previous?: number, copy?: number[]): number[] {
  if (token && token === previous && copy) return copy;
  const values = savedNumbers(source);
  if (token) Object.freeze(values);
  return values;
}

/** Exact last-drawn values, independent of later direct RigPlayer mutations. */
export class RetainedRuntimeFrame {
  /** Standalone calls default to full finite-value validation; trusted hosts opt out after checking or when unchecked. */
  liveFrameChecks = true;
  private readonly templates = new WeakMap<LiveAttachment, Template>();
  private readonly fastTemplates = new WeakMap<readonly LiveAttachment[], Array<PosedSlot | undefined>>();
  private readonly checkedTemplates = new Map<string, Template>();
  private rows: SavedRow[] = [];
  // Fallback reads and snapshot seeds can run user code or invalidate a lease.
  // Stage in reusable storage until the final generation check succeeds.
  private pendingRows: SavedRow[] = [];
  private pendingVertices = new Float64Array(0);
  private pendingTint = new Float64Array(0);
  private orderIndices = new Int32Array(0);
  private fastSlots: Array<PosedSlot | undefined> | null = null;
  private fastCerts: ReadonlyArray<CertifiedSlot | null> | null = null;
  private vertices = new Float64Array(0);
  private tint = new Float64Array(0);
  private count = 0;
  private generation = 0;
  private retained: PosedFrame | null = null;

  constructor(private readonly owner = 'PixiRig') {}

  private cacheByName(key: string, template: Template, capacity: number): void {
    if (this.checkedTemplates.size >= capacity) this.checkedTemplates.clear();
    this.checkedTemplates.set(key, template);
  }

  capture(frame: LiveFrame, seed?: () => PosedFrame): void {
    const generation = leaseGeneration(frame, this.owner);
    let snapshot: PosedFrame | null = null;
    const { count, attachments, drawOrder, vertices, tint } = frame;
    const plainBuffers = isPlainTypedArray(drawOrder) && isPlainTypedArray(vertices) && isPlainTypedArray(tint);
    const certTable =
      plainBuffers && Number.isInteger(count) && count >= 0 && count <= drawOrder.length
        ? certifyAttachments(attachments)
        : null;
    let slotsTable = certTable !== null ? this.fastTemplates.get(attachments) : undefined;

    // A mixed table can leave the fast path partway through the draw.
    // The certified prefix has already passed its active span checks.
    let validated = 0;
    if (certTable !== null && slotsTable !== undefined) {
      const verticesLength = vertices.length;
      const tintLength = tint.length;
      for (; validated < count; validated++) {
        const idx = drawOrder[validated];
        const cert = certifiedAt(certTable, idx, verticesLength, tintLength);
        if (cert === null || slotsTable[idx] === undefined) break;
        if (cert.plainNullDarkClip) {
          if (this.liveFrameChecks) checkRetainedDynamic(frame, cert, this.owner);
        } else {
          const dark = cert.plainNullDark ? null : cert.attachment.dark;
          const clip = cert.plainNullClip ? null : cert.attachment.clip;
          if (dark !== null || clip !== null) break;
          if (this.liveFrameChecks) checkRetainedDynamic(frame, cert, this.owner);
        }
      }
      if (validated === count) {
        leaseGeneration(frame, this.owner, generation);
        if (this.vertices.length !== vertices.length) this.vertices = new Float64Array(vertices.length);
        if (this.tint.length !== tint.length) this.tint = new Float64Array(tint.length);
        copyNumbers(this.vertices, vertices);
        copyNumbers(this.tint, tint);
        if (this.orderIndices.length < count) this.orderIndices = new Int32Array(Math.max(count, drawOrder.length));
        if (count === drawOrder.length) this.orderIndices.set(drawOrder);
        else for (let i = 0; i < count; i++) this.orderIndices[i] = drawOrder[i];
        this.fastSlots = slotsTable;
        this.fastCerts = certTable;
        this.count = count;
        this.generation = generation;
        this.retained = null;
        return;
      }
    }

    if (certTable === null) checkFrame(frame, this.owner);
    if (this.liveFrameChecks) {
      for (let i = validated; i < count; i++) checkRetained(frame, attachmentAt(frame, i, this.owner), this.owner);
    } else {
      for (let i = validated; i < count; i++) checkRetainedStructural(attachmentAt(frame, i, this.owner), this.owner);
    }
    // A materialized snapshot owns its data, so its old rows and buffers can
    // be refilled directly. Only an unread draw requires a second workspace.
    const preserve = this.retained === null && this.count > 0;
    const rows = preserve ? this.pendingRows : this.rows;
    let nextVertices = preserve ? this.pendingVertices : this.vertices;
    let nextTint = preserve ? this.pendingTint : this.tint;
    if (nextVertices.length !== vertices.length) nextVertices = new Float64Array(vertices.length);
    if (nextTint.length !== tint.length) nextTint = new Float64Array(tint.length);
    copyNumbers(nextVertices, vertices);
    copyNumbers(nextTint, tint);
    const capacity = Math.max(64, attachments.length * 2);
    let pendingSeeds: PendingSeed[] | undefined;
    for (let i = 0; i < count; i++) {
      const idx = drawOrder[i];
      const a = attachments[idx];
      // Frozen production metadata avoids key construction. Checked leases
      // wrap metadata anew, so keep a bounded fallback for seed-only fields.
      const previous = this.templates.get(a);
      let cached = previous;
      const key = cached ? undefined : identity(a);
      if (key !== undefined) cached = this.checkedTemplates.get(key);
      const needsSeed = !cached && seed !== undefined;
      const uv = spanToken(a.uvs);
      const indices = a.kind === 'mesh' ? spanToken(a.triangles) : -1;
      // Tokens retain no lease references. Mutable geometry always detaches.
      if (!cached || !uv || !indices || cached.uv !== uv || cached.indices !== indices) {
        let slot = cached?.slot;
        if (!slot && seed) {
          if (!snapshot) {
            snapshot = seed();
            leaseGeneration(frame, this.owner, generation);
          }
          slot = snapshot.order[i];
          if (!slot || slot.slot !== a.slot || slot.kind !== a.kind || slot.page !== a.page) {
            throw new Error(`${this.owner}: live slot "${a.slot}" needs a matching snapshot metadata seed at draw index ${i}`);
          }
        }
        slot ??= templateFromAttachment(a);
        const uvs = savedGeometry(a.uvs, uv, cached?.uv, slot.uvs);
        slot = slot.kind === 'mesh'
          ? { ...slot, uvs, triangles: savedGeometry(a.triangles, indices, cached?.indices, slot.triangles) }
          : { ...slot, uvs };
        cached = { slot, uv, indices };
        if (key !== undefined && !needsSeed) this.cacheByName(key, cached, capacity);
      }
      const template = cached.slot;
      const certified = certTable?.[idx] != null;
      if (certified && !slotsTable) {
        slotsTable = new Array<PosedSlot | undefined>(attachments.length).fill(undefined);
        this.fastTemplates.set(attachments, slotsTable);
      }
      // Only a cold seed needs staging. A refused later row or expired lease
      // must not seed z/sequence for a future draw via any of the three caches.
      if (needsSeed) {
        (pendingSeeds ??= []).push({ attachment: frozenData(a) ? a : null, key: key!, index: certified ? idx : -1, template: cached });
      } else {
        if (previous !== cached && frozenData(a)) this.templates.set(a, cached);
        if (certified) slotsTable![idx] = template;
      }
      let row = rows[i];
      if (!row) {
        row = { template, offset: a.offset, count: a.count, tintOffset: a.slotIndex * 4 };
        rows[i] = row;
      }
      row.template = template;
      row.offset = a.offset; row.count = a.count; row.tintOffset = a.slotIndex * 4;
      // These can change independently of attachment identity. Detach at draw,
      // before a checked lease expires or the caller changes a nested buffer.
      if (a.dark === null) row.dark = undefined;
      else {
        const dark = row.darkBuffer ??= [];
        dark.length = a.dark.length;
        for (let j = 0; j < dark.length; j++) dark[j] = a.dark[j];
        row.dark = dark;
      }
      if (a.clip === null) row.clip = undefined;
      else {
        const clip = row.clipBuffer ??= { polygon: [], inverse: false, convex: true };
        clip.polygon.length = a.clip.polygon.length;
        for (let j = 0; j < clip.polygon.length; j++) clip.polygon[j] = a.clip.polygon[j];
        clip.inverse = a.clip.inverse; clip.convex = a.clip.convex;
        row.clip = clip;
      }
    }
    leaseGeneration(frame, this.owner, generation);
    if (pendingSeeds) for (const { attachment, key, index, template } of pendingSeeds) {
      this.cacheByName(key, template, capacity);
      if (attachment) this.templates.set(attachment, template);
      if (index >= 0) slotsTable![index] = template.slot;
    }
    if (preserve) {
      this.pendingRows = this.rows;
      this.pendingVertices = this.vertices;
      this.pendingTint = this.tint;
    }
    this.rows = rows;
    this.vertices = nextVertices;
    this.tint = nextTint;
    this.fastSlots = null;
    this.fastCerts = null;
    this.count = count;
    this.generation = generation;
    this.retained = null;
  }

  snapshot(): PosedFrame {
    if (this.retained) return this.retained;
    const order: PosedSlot[] = [];
    if (this.fastSlots !== null && this.fastCerts !== null) {
      for (let i = 0; i < this.count; i++) {
        const idx = this.orderIndices[i];
        const template = this.fastSlots[idx]!;
        const cert = this.fastCerts[idx]!;
        const common = { ...template, tint: savedNumbers(this.tint, cert.tintOffset, 4) as [number, number, number, number] };
        delete common.dark;
        delete common.clip;
        order.push(template.kind === 'region'
          ? { ...common, kind: 'region', region: template.region, corners: savedNumbers(this.vertices, cert.offset, cert.count) }
          : { ...common, kind: 'mesh', vertices: savedNumbers(this.vertices, cert.offset, cert.count), triangles: template.triangles, sequence: template.sequence });
      }
    } else {
      for (let i = 0; i < this.count; i++) {
        const { template, offset, count, tintOffset, dark, clip } = this.rows[i];
        const common = { ...template, tint: savedNumbers(this.tint, tintOffset, 4) as [number, number, number, number] };
        if (dark) common.dark = Array.from(dark) as [number, number, number]; else delete common.dark;
        if (clip) common.clip = {
          polygon: Array.from(clip.polygon), inverse: clip.inverse, convex: clip.convex,
        }; else delete common.clip;
        order.push(template.kind === 'region'
          ? { ...common, kind: 'region', region: template.region, corners: savedNumbers(this.vertices, offset, count) }
          : { ...common, kind: 'mesh', vertices: savedNumbers(this.vertices, offset, count), triangles: template.triangles, sequence: template.sequence });
      }
    }
    this.retained = { order };
    Object.defineProperty(this.retained, 'generation', { value: this.generation, enumerable: false, configurable: true });
    return this.retained;
  }

  /** Explicit draw() already requested a detached snapshot. */
  retain(frame: PosedFrame): void {
    this.fastSlots = null;
    this.fastCerts = null;
    this.retained = frame;
  }
}
