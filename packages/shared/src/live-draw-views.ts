import type { LiveAttachment, LiveFrame } from '@rig-c/play';
import {
  certifiedAt,
  type DrawSlot,
  EMPTY,
  EMPTY_SPAN_SOURCE,
  leaseGeneration,
  NumberSpan,
} from './draw-numbers.ts';
import {
  attachmentAt,
  certifyAttachments,
  checkDynamicDarkClip,
  checkFrame,
  frozenData,
  isPlainTypedArray,
  type CertifiedSlot,
} from './live-validation.ts';

interface Row { slot: DrawSlot; points: NumberSpan; tint: NumberSpan; identity: number; cert: CertifiedSlot | null }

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
    const order = this.order;
    const rows = this.rows;
    for (let i = 0; i < count; i++) {
      if (certTable !== null) {
        const cert = certifiedAt(certTable, drawOrder[i], verticesLength, tintLength);
        if (cert !== null) {
          let row = rows[i];
          if (!row || row.slot.kind !== cert.kind || row.points.count !== cert.count) {
            const points = new NumberSpan(cert.count);
            const tintSpan = new NumberSpan(4);
            const common = { slot: cert.slot, blend: cert.blend, tint: tintSpan, page: cert.page, pma: cert.pma, uvs: cert.uvs };
            const slot: DrawSlot = cert.kind === 'region'
              ? { ...common, kind: 'region', region: cert.region ?? '', corners: points }
              : { ...common, kind: 'mesh', vertices: points, triangles: cert.triangles };
            row = { slot, points, tint: tintSpan, identity: 0, cert: null };
            rows[i] = row;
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
          order[i] = slot;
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
      let row = rows[i];
      if (!row || row.slot.kind !== a.kind || row.points.count !== a.count) {
        const points = new NumberSpan(a.count);
        const tintSpan = new NumberSpan(4);
        const common = { slot: a.slot, blend: a.blend, tint: tintSpan, page: a.page ?? '', pma: a.pma, uvs: EMPTY };
        const slot: DrawSlot = a.kind === 'region'
          ? { ...common, kind: 'region', region: a.region ?? '', corners: points }
          : { ...common, kind: 'mesh', vertices: points, triangles: EMPTY };
        row = { slot, points, tint: tintSpan, identity: 0, cert: null };
        rows[i] = row;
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
      order[i] = slot;
    }
    leaseGeneration(frame, owner, generation);
    order.length = count;
    return order;
  }

  release(): void {
    const limit = this.activeCount;
    const rows = this.rows;
    for (let i = 0; i < limit; i++) {
      const row = rows[i];
      row.points.source = EMPTY_SPAN_SOURCE; row.tint.source = EMPTY_SPAN_SOURCE;
      row.slot.uvs = EMPTY; row.slot.dark = undefined; row.slot.clip = undefined;
      if (row.slot.kind === 'mesh') row.slot.triangles = EMPTY;
    }
    this.activeCount = 0;
  }
}
