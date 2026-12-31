import { type DrawSlot, LiveDrawViews, RetainedRuntimeFrame } from '@rig-c/adapters-shared';
import type { LiveFrame, ModelAssets, PosedFrame, PosedSlot } from '@rig-c/play';
import type { Group, ShaderMaterial, Texture, WebGLRenderer } from 'three';
import { createEntry, updateEntry, type Entry, type ThreeSlotMesh } from './mesh.ts';
import { getLivePageTextureCount, getSharedPageTexture, pagePma, releasePage, retainMaterial } from './pages.ts';
import { prepare, type Prepared } from './prepare.ts';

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
    // Validate the complete frame, including cross-slot page conventions, before any allocation or scene mutation.
    const occurrences = new Map<string, number>();
    const prepared = order.map((s) => {
      const slotName = typeof s?.slot === 'string' && s.slot.length > 0 ? s.slot : '<unnamed>';
      const occurrence = occurrences.get(slotName) ?? 0; occurrences.set(slotName, occurrence + 1);
      const key = `${slotName}\0${occurrence}`;
      const prior = this.alwaysReuploadGeometry ? undefined : this.pool.get(key);
      return prepare(s, key, indexed, this.assets, this.host.capabilities.maxTextureSize, prior && {
        vertexCount: prior.mesh.geometry.getAttribute('position')?.count, uvs: prior.uvs, indices: prior.indices,
      });
    });
    const conventions = new Map<HTMLImageElement, boolean>();
    for (const item of prepared) {
      const pma = conventions.get(item.image) ?? pagePma(item.image);
      if (pma !== undefined && pma !== item.slot.pma) throw new Error(`ThreeRenderer: slot "${item.slot.slot}" page "${item.slot.page}" pma=${item.slot.pma} conflicts with retained pma=${pma} (expected one convention per page image)`);
      conventions.set(item.image, item.slot.pma);
    }
    const active: ThreeSlotMesh[] = [];
    prepared.forEach((item, index) => {
      const { key } = item;
      let entry = this.pool.get(key);
      if (!entry) {
        entry = createEntry(item, this.material(item));
        this.pool.set(key, entry);
      }
      const { mesh } = entry;
      updateEntry(entry, item, indexed, this);
      mesh.material = this.material(item); mesh.renderOrder = index;
      active.push(mesh);
    });
    // Remove only our display objects; application-owned siblings survive.
    for (const entry of this.pool.values()) if (entry.mesh.parent === this.root) this.root.remove(entry.mesh);
    for (const mesh of active) this.root.add(mesh);
  }
  dispose(): void {
    if (this.disposed) return; this.disposed = true;
    for (const e of this.pool.values()) { e.mesh.removeFromParent(); e.mesh.geometry.dispose(); e.polygon?.dispose(); }
    this.pool.clear();
    for (const material of this.materials.values()) material.dispose(); this.materials.clear();
    if (this.releasePageTexturesOnDispose) for (const image of this.retained) releasePage(image, this);
    this.retained.clear();
  }
}
