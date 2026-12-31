import type { LiveAttachment, LiveFrame, LiveNumbers, PosedClip, PosedFrame, PosedMesh, PosedRegion, PosedSlot } from '@rig-c/play';
import { attachmentAt, checkFrame, checkRetained, frozenData, spanToken } from './live-validation.ts';
export { isImmutableSpan } from './live-validation.ts';

export type DrawClip = Omit<PosedClip, 'polygon'> & { polygon: LiveNumbers };
type Common = { tint: DrawNumbers; dark?: LiveNumbers; clip?: DrawClip };
export type DrawRegion = Omit<PosedRegion, 'z' | 'corners' | 'uvs' | 'tint' | 'dark' | 'clip'> & Common & { corners: DrawNumbers; uvs: LiveNumbers };
export type DrawMesh = Omit<PosedMesh, 'z' | 'vertices' | 'uvs' | 'triangles' | 'tint' | 'dark' | 'clip' | 'sequence'> & Common & {
  vertices: DrawNumbers; uvs: LiveNumbers; triangles: LiveNumbers; sequence?: number;
};
export type DrawSlot = DrawRegion | DrawMesh;
const EMPTY: LiveNumbers = Object.freeze([]);

/** Internal span, with no per-coordinate properties, accessors or proxies. */
export class NumberSpan {
  source: LiveNumbers = EMPTY;
  offset = 0;
  constructor(readonly count: number) {}
}

export type DrawNumbers = LiveNumbers | NumberSpan;
export function numberSource(value: DrawNumbers): LiveNumbers { return value instanceof NumberSpan ? value.source : value; }
export function numberOffset(value: DrawNumbers): number { return value instanceof NumberSpan ? value.offset : 0; }
export function numberCount(value: DrawNumbers): number { return value instanceof NumberSpan ? value.count : (value ? value.length : -1); }

interface Row { slot: DrawSlot; points: NumberSpan; tint: NumberSpan; identity: number }

/** Pooled draw views. All lease references are dropped at the end of render(). */
export class LiveDrawViews {
  readonly order: DrawSlot[] = [];
  private readonly rows: Row[] = [];
  // Only a numeric token survives release: no borrowed attachment or buffer
  // reference is retained to identify an immutable metadata row.
  private readonly validated = new WeakMap<LiveAttachment, number>();
  private nextIdentity = 1;

  constructor(private readonly owner = 'PixiRenderer') {}

  read(frame: LiveFrame): readonly DrawSlot[] {
    void frame.generation; // Checked stale leases refuse before scene mutation.
    const { vertices, tint, count } = frame;
    const owner = this.owner;
    checkFrame(frame, owner);
    for (let i = 0; i < count; i++) {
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
        const tint = new NumberSpan(4);
        const common = { slot: a.slot, blend: a.blend, tint, page: a.page ?? '', pma: a.pma, uvs: EMPTY };
        const slot: DrawSlot = a.kind === 'region'
          ? { ...common, kind: 'region', region: a.region ?? '', corners: points }
          : { ...common, kind: 'mesh', vertices: points, triangles: EMPTY };
        row = { slot, points, tint, identity: 0 };
        this.rows[i] = row;
      }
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
      }
      // Buffer references and nested dark/clip objects are never identity-cached.
      // They are reread each draw and cleared by release even on the fast path.
      slot.uvs = a.uvs; slot.dark = a.dark ?? undefined; slot.clip = a.clip ?? undefined;
      if (slot.kind === 'mesh') slot.triangles = a.triangles;
      this.order[i] = slot;
    }
    this.order.length = count;
    return this.order;
  }

  release(): void {
    for (const row of this.rows) {
      row.points.source = EMPTY; row.tint.source = EMPTY;
      row.slot.uvs = EMPTY; row.slot.dark = undefined; row.slot.clip = undefined;
      if (row.slot.kind === 'mesh') row.slot.triangles = EMPTY;
    }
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

interface SavedRow {
  template: PosedSlot; offset: number; count: number; tintOffset: number;
  dark?: number[]; clip?: PosedClip;
  darkBuffer?: number[]; clipBuffer?: PosedClip;
}

/** Only actual typed arrays take the native-copy path; checked proxies stay indexed. */
function copyNumbers(target: Float64Array, source: LiveNumbers): void {
  if (ArrayBuffer.isView(source) && source instanceof Float64Array) {
    target.set(source);
  } else {
    for (let i = 0; i < target.length; i++) target[i] = source[i];
  }
}

function savedNumbers(source: Float64Array, offset: number, count: number): number[] {
  const result = new Array<number>(count);
  for (let i = 0; i < count; i++) result[i] = source[offset + i];
  return result;
}

/** Exact last-drawn values, independent of later direct RigPlayer mutations. */
export class RetainedRuntimeFrame {
  private readonly templates = new WeakMap<LiveAttachment, Template>();
  private readonly checkedTemplates = new Map<string, Template>();
  private readonly rows: SavedRow[] = [];
  private vertices = new Float64Array(0);
  private tint = new Float64Array(0);
  private count = 0;
  private generation = 0;
  private retained: PosedFrame | null = null;

  constructor(private readonly owner = 'PixiRig') {}

  capture(frame: LiveFrame, seed?: () => PosedFrame): void {
    let snapshot: PosedFrame | null = null;
    const { count, attachments, drawOrder, vertices, tint } = frame;
    // Validate before touching the last draw, even when capture is called directly.
    checkFrame(frame, this.owner);
    for (let i = 0; i < count; i++) checkRetained(frame, attachmentAt(frame, i, this.owner), this.owner);
    // One owned copy per buffer avoids transient views for every drawn row.
    // No borrowed lease reference survives capture, including checked buffers.
    if (this.vertices.length !== vertices.length) this.vertices = new Float64Array(vertices.length);
    if (this.tint.length !== tint.length) this.tint = new Float64Array(tint.length);
    copyNumbers(this.vertices, vertices);
    copyNumbers(this.tint, tint);
    for (let i = 0; i < count; i++) {
      const a = attachments[drawOrder[i]];
      // Frozen production metadata avoids key construction. Checked leases
      // wrap metadata anew, so keep a bounded fallback for seed-only fields.
      let cached = this.templates.get(a);
      const key = cached ? undefined : identity(a);
      if (key !== undefined) cached = this.checkedTemplates.get(key);
      const uv = spanToken(a.uvs);
      const indices = a.kind === 'mesh' ? spanToken(a.triangles) : -1;
      // Tokens retain no lease references. Mutable geometry always detaches.
      if (!cached || !uv || !indices || cached.uv !== uv || cached.indices !== indices) {
        let slot = cached?.slot;
        if (!slot && seed) {
          snapshot ??= seed();
          slot = snapshot.order[i];
          if (!slot || slot.slot !== a.slot || slot.kind !== a.kind || slot.page !== a.page) {
            throw new Error(`${this.owner}: live slot "${a.slot}" needs a matching snapshot metadata seed at draw index ${i}`);
          }
        }
        slot ??= templateFromAttachment(a);
        const uvs = Array.from(a.uvs);
        slot = slot.kind === 'mesh' ? { ...slot, uvs, triangles: Array.from(a.triangles) } : { ...slot, uvs };
        cached = { slot, uv, indices };
        if (this.checkedTemplates.size >= Math.max(64, attachments.length * 2)) this.checkedTemplates.clear();
        this.checkedTemplates.set(key ?? identity(a), cached);
      }
      if (frozenData(a)) this.templates.set(a, cached);
      const template = cached.slot;
      let row = this.rows[i];
      if (!row) {
        row = { template, offset: a.offset, count: a.count, tintOffset: a.slotIndex * 4 };
        this.rows[i] = row;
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
    this.count = frame.count;
    this.generation = frame.generation;
    this.retained = null;
  }

  snapshot(): PosedFrame {
    if (this.retained) return this.retained;
    const order: PosedSlot[] = [];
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
    this.retained = { order };
    Object.defineProperty(this.retained, 'generation', { value: this.generation, enumerable: false, configurable: true });
    return this.retained;
  }

  /** Explicit draw() already requested a detached snapshot. */
  retain(frame: PosedFrame): void { this.retained = frame; }
}
