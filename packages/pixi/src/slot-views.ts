import { ColorMatrixFilter, Mesh, MeshGeometry, Sprite, Texture, type BLEND_MODES, type Graphics } from 'pixi.js';
import { isImmutableSpan } from '@rig-c/adapters-shared';
import type { LiveNumbers } from '@rig-c/play';
import { numberSource, numberOffset, numberCount, type DrawSlot, type DrawMesh, type DrawRegion } from './live.ts';
import type { PixiColorMatrix, ValidatedClip } from './validation.ts';

type GeometryBuffer = ReturnType<MeshGeometry['getBuffer']>;

interface GeometryState {
  meshBatchMode: 'auto' | 'batch';
  alwaysReuploadGeometry: boolean;
  meshGeometryCount: number;
  positionUploadCount: number;
  uvUploadCount: number;
  triangleUploadCount: number;
  geometryUploadCount: number;
}

export interface SlotCounter {
  generation: number;
  count: number;
}

interface PreparedSlotCommon {
  poolKey: string;
  blendMode: BLEND_MODES;
  color: number;
  alpha: number;
  darkMatrix: PixiColorMatrix | null;
  clipPlan: ValidatedClip | null;
}

export interface PreparedSlotItem extends PreparedSlotCommon {
  kind: 'region' | 'mesh';
  slot: DrawSlot;
  texture: Texture;
  cachedSlotName: string;
  cachedCounter: SlotCounter | null;
  cachedOccurrence: number;
  regionEntry: RegionSlotEntry | undefined;
  meshEntry: MeshSlotEntry | undefined;
}

export interface MeshSlotEntry {
  mesh: Mesh<MeshGeometry>;
  geometry: MeshGeometry;
  positionBuffer: GeometryBuffer;
  positions: Float32Array;
  uvsRef: LiveNumbers | null;
  trianglesRef: LiveNumbers | null;
  page: string | null;
  pma: boolean | null;
  texture: Texture | null;
  darkFilter: ColorMatrixFilter | null;
  darkApplied: boolean;
}

export interface RegionSlotEntry {
  sprite: Sprite;
  darkFilter: ColorMatrixFilter | null;
  darkApplied: boolean;
  uvsRef: LiveNumbers | null;
  page: string | null;
  pma: boolean | null;
  texture: Texture | null;
  c0: number;
  c1: number;
  c2: number;
  c3: number;
  c4: number;
  c5: number;
  abX: number;
  abY: number;
  cdX: number;
  cdY: number;
}

export function destroySlotViews(
  regions: Map<string, RegionSlotEntry>,
  meshes: Map<string, MeshSlotEntry>,
  masks: Graphics[],
  regionTextures: Map<string, Texture>,
): void {
  for (const mask of masks) mask.destroy();
  masks.length = 0;
  for (const entry of regions.values()) {
    entry.darkFilter?.destroy();
    entry.sprite.destroy();
  }
  regions.clear();
  for (const entry of meshes.values()) {
    entry.darkFilter?.destroy();
    entry.mesh.destroy();
    entry.geometry.destroy(true);
  }
  meshes.clear();
  for (const texture of regionTextures.values()) texture.destroy(false);
  regionTextures.clear();
}

function updateRegionTransform(
  entry: RegionSlotEntry,
  sprite: Sprite,
  texture: Texture,
  cornersSpan: DrawRegion['corners'],
  textureChanged: boolean,
): void {
  // Apply the affine basis (a, b, c, d, tx, ty) directly via position,
  // skew, and scale with rotation=0 rather than sprite.setFromMatrix(),
  // because PixiJS Matrix.decompose zeroes skew when |skewX + skewY| < 1e-5,
  // which would shift corners of large sprites by up to ~3.3e-5 px.
  const corners = numberSource(cornersSpan);
  const cornerOffset = numberOffset(cornersSpan);
  const c0 = corners[cornerOffset + 0];
  const c1 = corners[cornerOffset + 1];
  const c2 = corners[cornerOffset + 2];
  const c3 = corners[cornerOffset + 3];
  const c4 = corners[cornerOffset + 4];
  const c5 = corners[cornerOffset + 5];
  if (
    !textureChanged &&
    entry.c0 === c0 &&
    entry.c1 === c1 &&
    entry.c2 === c2 &&
    entry.c3 === c3 &&
    entry.c4 === c4 &&
    entry.c5 === c5
  ) {
    return;
  }
  entry.c0 = c0;
  entry.c1 = c1;
  entry.c2 = c2;
  entry.c3 = c3;
  entry.c4 = c4;
  entry.c5 = c5;
  const sblX = c0;
  const sblY = -c1;
  const sulX = c2;
  const sulY = -c3;
  const surX = c4;
  const surY = -c5;
  if (sprite.x !== sulX || sprite.y !== sulY) sprite.position.set(sulX, sulY);
  const abX = surX - sulX;
  const abY = surY - sulY;
  const cdX = sblX - sulX;
  const cdY = sblY - sulY;
  if (
    !textureChanged &&
    entry.abX === abX &&
    entry.abY === abY &&
    entry.cdX === cdX &&
    entry.cdY === cdY
  ) {
    return;
  }
  entry.abX = abX;
  entry.abY = abY;
  entry.cdX = cdX;
  entry.cdY = cdY;
  const w = texture.orig.width;
  const h = texture.orig.height;
  let skX: number;
  let skY: number;
  let scX: number;
  let scY: number;
  if (abY === 0 && cdX === 0 && abX > 0 && cdY > 0) {
    skX = 0;
    skY = 0;
    scX = abX / w;
    scY = cdY / h;
  } else {
    const a = abX / w;
    const b = abY / w;
    const c = cdX / h;
    const d = cdY / h;
    skX = Math.atan2(c, d);
    skY = Math.atan2(b, a);
    scX = Math.sqrt(a * a + b * b);
    scY = Math.sqrt(c * c + d * d);
  }
  if (sprite.rotation !== 0) sprite.rotation = 0;
  if (sprite.skew.x !== skX || sprite.skew.y !== skY) sprite.skew.set(skX, skY);
  if (sprite.scale.x !== scX || sprite.scale.y !== scY) sprite.scale.set(scX, scY);
}

/** Fast path for reuseLive()-verified region slots: metadata, texture, color, and blend are already committed. */
export function updateRegionReuse(
  entry: RegionSlotEntry,
  texture: Texture,
  corners: DrawRegion['corners'],
): Sprite {
  const { sprite } = entry;
  updateRegionTransform(entry, sprite, texture, corners, false);
  return sprite;
}

export function updateRegionView(
  regions: Map<string, RegionSlotEntry>,
  item: PreparedSlotItem,
  slot: DrawRegion,
): Sprite {
  const { poolKey } = item;
  let entry = item.regionEntry;
  if (!entry) {
    entry = regions.get(poolKey);
    if (!entry) {
      const sprite = new Sprite(Texture.EMPTY);
      sprite.roundPixels = false;
      sprite.rotation = 0;
      entry = {
        sprite,
        darkFilter: null,
        darkApplied: false,
        uvsRef: null,
        page: null,
        pma: null,
        texture: null,
        c0: NaN,
        c1: NaN,
        c2: NaN,
        c3: NaN,
        c4: NaN,
        c5: NaN,
        abX: NaN,
        abY: NaN,
        cdX: NaN,
        cdY: NaN,
      };
      regions.set(poolKey, entry);
    }
    item.regionEntry = entry;
  }
  const { sprite } = entry;
  if (sprite.label !== slot.slot) {
    sprite.label = slot.slot;
  }
  const textureChanged = entry.texture !== item.texture;
  if (sprite.texture !== item.texture) {
    sprite.texture = item.texture;
  }
  entry.uvsRef = slot.uvs;
  entry.page = slot.page;
  entry.pma = slot.pma;
  entry.texture = item.texture;

  applyColorAndBlend(entry, sprite, item);
  updateRegionTransform(entry, sprite, item.texture, slot.corners, textureChanged);

  return sprite;
}

// Convert in the destination, comparing only up to the first difference.
// Moving meshes then take a straight copy loop, without temporary views.
function copyFloats(target: Float32Array, source: LiveNumbers, offset: number, force: boolean): boolean {
  let changed = force;
  let i = 0;
  while (!changed && i < target.length) {
    const previous = target[i];
    target[i] = source[offset + i];
    changed = target[i] !== previous;
    i++;
  }
  for (; i < target.length; i++) target[i] = source[offset + i];
  return changed;
}

export function updateMeshView(
  meshes: Map<string, MeshSlotEntry>,
  state: GeometryState,
  liveInput: boolean,
  livePositionsUnchanged: boolean,
  item: PreparedSlotItem,
  slot: DrawMesh,
): Mesh<MeshGeometry> {
  const { poolKey } = item;
  const verts = slot.vertices;
  const points = numberSource(verts);
  const offset = numberOffset(verts);
  const count = numberCount(verts);
  let entry = item.meshEntry;
  if (!entry) {
    entry = meshes.get(poolKey);
    if (entry) item.meshEntry = entry;
  }

  if (!entry) {
    const positions = new Float32Array(count);
    for (let i = 0; i < count; i += 2) {
      positions[i] = points[offset + i];
      positions[i + 1] = points[offset + i + 1];
    }
    const uvs = new Float32Array(slot.uvs.length);
    const indices = new Uint32Array(slot.triangles.length);
    for (let i = 0; i < uvs.length; i++) uvs[i] = slot.uvs[i];
    for (let i = 0; i < indices.length; i++) indices[i] = slot.triangles[i];
    const geometry = new MeshGeometry({
      positions,
      uvs,
      indices,
    });
    geometry.batchMode = state.meshBatchMode;
    const mesh = new Mesh({
      geometry,
      texture: item.texture,
      roundPixels: false,
    });
    // Keep Y-up Float32 positions, and reflect once through the host transform.
    mesh.scale.y = -1;
    state.meshGeometryCount++;
    state.positionUploadCount++;
    state.uvUploadCount++;
    state.triangleUploadCount++;
    state.geometryUploadCount = state.uvUploadCount + state.triangleUploadCount;

    entry = {
      mesh,
      geometry,
      positionBuffer: geometry.getBuffer('aPosition'),
      positions,
      uvsRef: slot.uvs,
      trianglesRef: slot.triangles,
      page: slot.page,
      pma: slot.pma,
      texture: item.texture,
      darkFilter: null,
      darkApplied: false,
    };
    meshes.set(poolKey, entry);
    item.meshEntry = entry;
  } else {
    if (entry.positions.length !== count) {
      const positions = new Float32Array(count);
      for (let i = 0; i < count; i += 2) {
        positions[i] = points[offset + i];
        positions[i + 1] = points[offset + i + 1];
      }
      entry.positions = positions;
      entry.geometry.positions = positions;
      entry.positionBuffer = entry.geometry.getBuffer('aPosition');
      state.positionUploadCount++;
    } else {
      if ((state.alwaysReuploadGeometry || !liveInput || !livePositionsUnchanged) &&
          copyFloats(entry.positions, points, offset, state.alwaysReuploadGeometry)) {
        entry.positionBuffer.update();
        state.positionUploadCount++;
      }
    }

    // Read indexed values directly; retain GPU buffers across checked leases too.
    if (state.alwaysReuploadGeometry || entry.uvsRef !== slot.uvs || !isImmutableSpan(slot.uvs, liveInput)) {
      let uvs = entry.geometry.uvs;
      // A new static-array identity requests an upload under the snapshot
      // contract, even when its values match. Keep the GPU buffer in place.
      let changed = state.alwaysReuploadGeometry || entry.uvsRef !== slot.uvs;
      if (uvs.length !== slot.uvs.length) {
        uvs = new Float32Array(slot.uvs.length);
        entry.geometry.uvs = uvs;
        changed = true;
      }
      if (copyFloats(uvs, slot.uvs, 0, changed)) {
        entry.geometry.getBuffer('aUV').update();
        state.uvUploadCount++;
      }
      entry.uvsRef = slot.uvs;
    }
    if (state.alwaysReuploadGeometry || entry.trianglesRef !== slot.triangles || !isImmutableSpan(slot.triangles, liveInput)) {
      let indices = entry.geometry.indices;
      let changed = state.alwaysReuploadGeometry || entry.trianglesRef !== slot.triangles;
      if (indices.length !== slot.triangles.length) {
        indices = new Uint32Array(slot.triangles.length);
        entry.geometry.indices = indices;
        changed = true;
      }
      for (let i = 0; i < indices.length; i++) {
        const value = slot.triangles[i];
        if (indices[i] !== value) { indices[i] = value; changed = true; }
      }
      if (changed) { entry.geometry.indexBuffer.update(); state.triangleUploadCount++; }
      entry.trianglesRef = slot.triangles;
    }
    state.geometryUploadCount = state.uvUploadCount + state.triangleUploadCount;

    entry.page = slot.page;
    entry.pma = slot.pma;
    entry.texture = item.texture;
  }

  const { mesh } = entry;
  if (mesh.label !== slot.slot) {
    mesh.label = slot.slot;
  }
  if (mesh.texture !== item.texture) {
    mesh.texture = item.texture;
  }
  applyColorAndBlend(entry, mesh, item);

  return mesh;
}

function applyColorAndBlend(
  entry: { darkFilter: ColorMatrixFilter | null; darkApplied: boolean },
  view: Sprite | Mesh<MeshGeometry>,
  item: PreparedSlotCommon,
): void {
  if (item.darkMatrix !== null) {
    if (!entry.darkFilter) {
      entry.darkFilter = new ColorMatrixFilter();
    }
    if (entry.darkFilter.matrix !== item.darkMatrix) entry.darkFilter.matrix = item.darkMatrix;
    if (entry.darkFilter.blendMode !== item.blendMode) entry.darkFilter.blendMode = item.blendMode;
    if (view.tint !== 0xffffff) view.tint = 0xffffff;
    if (view.alpha !== 1) view.alpha = 1;
    if (view.blendMode !== 'normal') view.blendMode = 'normal';
    if (!entry.darkApplied || view.filters?.[0] !== entry.darkFilter || view.filters.length !== 1) {
      view.filters = [entry.darkFilter];
    }
    entry.darkApplied = true;
  } else {
    if (entry.darkApplied) {
      if (view.filters && view.filters.length > 0) {
        view.filters = [];
      }
      entry.darkApplied = false;
    }
    if (view.tint !== item.color) view.tint = item.color;
    if (view.alpha !== item.alpha) view.alpha = item.alpha;
    if (view.blendMode !== item.blendMode) view.blendMode = item.blendMode;
  }
}
