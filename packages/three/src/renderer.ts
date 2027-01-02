import { type DrawSlot, LiveDrawViews, RetainedRuntimeFrame } from '@rig-c/adapters-shared';
import type { LiveFrame, ModelAssets, PosedFrame, PosedSlot } from '@rig-c/play';
import type { Group, ShaderMaterial, Texture, WebGLRenderer } from 'three';
import { createEntry, updateEntry, type Entry } from './mesh.ts';
import { getLivePageTextureCount, getSharedPageTexture, pagePma, releasePage, retainMaterial } from './pages.ts';
import { prepare, type PageCache, type Prepared } from './prepare.ts';

export function isWebGLHost(value: unknown): value is WebGLRenderer { return typeof value === 'object' && value !== null && 'isWebGLRenderer' in value && value.isWebGLRenderer === true; }

export interface ThreeRigResourceCounts { meshes: number; geometries: number; materials: number; clipTextures: number; retainedPages: number; livePageTextures: number }

/** Native meshes in Y-up local space. The application owns the WebGL renderer and camera. */
export class ThreeRenderer {
  positionUploadCount = 0;
  uvUploadCount = 0;
  triangleUploadCount = 0;
  alwaysReuploadGeometry = false;
  /** Negative-control switch; normal disposal always releases retained page textures. */
  releasePageTexturesOnDispose = true;
  private disposed = false;
  private readonly pool = new Map<string, Entry>();
  private readonly rows: Prepared[] = [];
  private activeCount = 0;
  private readonly materials = new Map<HTMLImageElement, ShaderMaterial>();
  private readonly retained = new Set<HTMLImageElement>();
  private readonly liveViews = new LiveDrawViews('ThreeRenderer');
  private readonly retainedRuntimeFrame = new RetainedRuntimeFrame('ThreeRenderer');
  private accepted: PosedFrame | null = null;
  private hasRetained = false;
  constructor(readonly root: Group, readonly assets: ModelAssets, readonly host: WebGLRenderer) {
    if (!root?.isGroup || !assets || !(assets.pageImages instanceof Map) || !isWebGLHost(host)) throw new Error('ThreeRenderer: expected Group, ModelAssets.pageImages Map and WebGLRenderer');
    this.retainedRuntimeFrame.liveFrameChecks = false;
  }
  get drawnFrame(): PosedFrame | null {
    if (this.accepted) return this.accepted;
    if (!this.hasRetained) return null;
    this.accepted = this.retainedRuntimeFrame.snapshot();
    return this.accepted;
  }
  get geometryUploadCount(): number { return this.positionUploadCount + this.uvUploadCount + this.triangleUploadCount; }
  get isDisposed(): boolean { return this.disposed; }
  resourceCounts(): ThreeRigResourceCounts {
    return { meshes: this.pool.size, geometries: this.pool.size, materials: this.materials.size, clipTextures: [...this.pool.values()].filter((e) => e.polygon !== null).length, retainedPages: this.retained.size, livePageTextures: getLivePageTextureCount() };
  }
  getPageTexture(name: string): Texture | undefined { const image = this.assets.pageImages.get(name); return image && this.retained.has(image) ? getSharedPageTexture(image) : undefined; }
  private material(item: Prepared): ShaderMaterial {
    let material = this.materials.get(item.image);
    if (material) return material;
    material = retainMaterial(item, this);
    this.retained.add(item.image);
    this.materials.set(item.image, material); return material;
  }
  render(frame: PosedFrame | LiveFrame): void {
    if (this.disposed) throw new Error('ThreeRenderer: render called after dispose (expected active renderer)');
    if (!frame || typeof frame !== 'object') throw new Error('ThreeRenderer: frame.order absent (expected PosedSlot array)');
    if ('order' in frame) {
      if (!Array.isArray(frame.order)) throw new Error('ThreeRenderer: frame.order absent (expected PosedSlot array)');
      this.renderOrder(frame.order, false);
      this.accepted = frame;
      this.hasRetained = false;
      return;
    }
    try {
      this.renderOrder(this.liveViews.read(frame), true);
      this.retainedRuntimeFrame.capture(frame);
      this.accepted = null;
      this.hasRetained = true;
    } finally {
      this.liveViews.release();
    }
  }
  private renderOrder(order: readonly (PosedSlot | DrawSlot)[], indexed: boolean): void {
    // Only reuse occurrence keys if the complete ordered name sequence matches.
    // A failed preparation discards the scratch rows, never the accepted meshes.
    const rows = this.rows;
    const count = order.length;
    let stable = rows.length === count;
    for (let i = 0; stable && i < count; i++) stable = rows[i].name === order[i]?.slot;
    const occurrences = stable ? null : new Map<string, number>();
    const capacity = this.host.capabilities.maxTextureSize;
    // Per-call single-slot page cache: reset every renderOrder() call so warm-page
    // dimension mutations are still caught on slot 0 of the next frame.
    const pageCache: PageCache = { page: '', image: null };
    try {
      for (let i = 0; i < count; i++) {
        const slot = order[i], row = rows[i];
        let key: string, prior: Entry | undefined;
        if (occurrences) {
          const name = slot?.slot ?? '<unnamed>';
          const occurrence = occurrences.get(name) ?? 0;
          occurrences.set(name, occurrence + 1);
          key = `${name}\0${occurrence}`;
          prior = this.pool.get(key);
        } else {
          key = row.key;
          prior = row.entry;
        }
        rows[i] = prepare(slot, key, indexed, this.assets, capacity, prior, this.alwaysReuploadGeometry, row, pageCache);
      }
      rows.length = count;
      // Only pages without a retained convention need a temporary map.
      let conventions: Map<HTMLImageElement, boolean> | undefined;
      let lastImage: HTMLImageElement | null = null;
      let lastPma = false;
      for (let i = 0; i < count; i++) {
        const { image, slot } = rows[i];
        if (image === lastImage) {
          if (lastPma !== slot.pma) throw new Error(`ThreeRenderer: slot "${slot.slot}" page "${slot.page}" pma=${slot.pma} conflicts with retained pma=${lastPma} (expected one convention per page image)`);
          continue;
        }
        const pma = pagePma(image) ?? conventions?.get(image);
        if (pma === undefined) (conventions ??= new Map()).set(image, slot.pma);
        else if (pma !== slot.pma) throw new Error(`ThreeRenderer: slot "${slot.slot}" page "${slot.page}" pma=${slot.pma} conflicts with retained pma=${pma} (expected one convention per page image)`);
        lastImage = image;
        lastPma = pma ?? slot.pma;
      }
    } catch (error) {
      rows.length = 0;
      throw error;
    }

    const children = this.root.children, start = children.length - count;
    let placed = this.activeCount === count && start >= 0;
    this.activeCount = -1; // A host exception must force a fresh placement.
    let lastMatImage: HTMLImageElement | null = null;
    let lastMaterial: ShaderMaterial | null = null;
    for (let i = 0; i < count; i++) {
      const item = rows[i];
      let material: ShaderMaterial;
      if (item.image === lastMatImage && lastMaterial !== null) {
        material = lastMaterial;
      } else {
        material = this.material(item);
        lastMatImage = item.image;
        lastMaterial = material;
      }
      let entry = item.entry;
      if (!entry) {
        entry = createEntry(item, material);
        this.pool.set(item.key, entry);
        item.entry = entry;
      }
      const { mesh } = entry;
      updateEntry(entry, item, indexed, this);
      if (mesh.material !== material) mesh.material = material;
      if (mesh.renderOrder !== i) mesh.renderOrder = i;
      if (children[start + i] !== mesh || mesh.parent !== this.root) placed = false;
    }
    // Leave application-owned siblings in place. Avoid remove/add events on a held order.
    if (!placed) {
      for (const { mesh } of this.pool.values()) if (mesh.parent === this.root) this.root.remove(mesh);
      for (let i = 0; i < count; i++) this.root.add(rows[i].entry!.mesh);
    }
    this.activeCount = count;
  }
  dispose(): void {
    if (this.disposed) return; this.disposed = true;
    for (const e of this.pool.values()) { e.mesh.removeFromParent(); e.mesh.geometry.dispose(); e.polygon?.dispose(); }
    this.pool.clear(); this.rows.length = 0; this.hasRetained = false; this.accepted = null;
    for (const material of this.materials.values()) material.dispose(); this.materials.clear();
    if (this.releasePageTexturesOnDispose) for (const image of this.retained) releasePage(image, this);
    this.retained.clear();
  }
}
