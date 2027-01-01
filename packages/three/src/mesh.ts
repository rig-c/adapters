import { isImmutableSpan, numberCount, numberOffset, numberSource } from '@rig-c/adapters-shared';
import type { BlendMode, LiveNumbers, PosedSlot } from '@rig-c/play';
import {
  AddEquation, BufferAttribute, BufferGeometry, DataTexture, DstColorFactor, DynamicDrawUsage,
  FloatType, Mesh, NearestFilter, OneFactor, OneMinusSrcAlphaFactor, OneMinusSrcColorFactor,
  RGBAFormat, Vector3, type Camera, type ShaderMaterial,
} from 'three';
import { REGION_INDICES, type Prepared } from './prepare.ts';

export interface ThreeSlotMesh extends Mesh<BufferGeometry, ShaderMaterial> { posedSlot: PosedSlot }
export type Entry = {
  mesh: ThreeSlotMesh;
  polygon: DataTexture | null;
  polygonValues: number[];
  uvs: LiveNumbers | null;
  indices: LiveNumbers | null;
  light: [number, number, number, number];
  dark: [number, number, number];
  inverse: boolean;
  blend: BlendMode;
  live: boolean;
};

export function createEntry(item: Prepared, material: ShaderMaterial): Entry {
  const geometry = new BufferGeometry();
  const mesh = new Mesh(geometry, material) as ThreeSlotMesh;
  mesh.frustumCulled = false; mesh.name = item.slot.slot;
  const entry: Entry = {
    mesh,
    polygon: null,
    polygonValues: [],
    uvs: null,
    indices: null,
    light: [1, 1, 1, 1],
    dark: [0, 0, 0],
    inverse: false,
    blend: item.slot.blend,
    live: false,
  };
  mesh.onBeforeRender = () => {
    const material = mesh.material;
    // A page material is shared by successive meshes. Compare against the
    // values actually bound on that material, never the last draw of this slot.
    const u = material.uniforms;
    const light: number[] = u.light.value, dark: number[] = u.dark.value;
    let changed = false;
    for (let i = 0; i < 4; i++) {
      if (light[i] !== entry.light[i]) { light[i] = entry.light[i]; changed = true; }
    }
    for (let i = 0; i < 3; i++) {
      if (dark[i] !== entry.dark[i]) { dark[i] = entry.dark[i]; changed = true; }
    }
    const polygon = entry.polygon ?? u.page.value;
    const points = entry.polygonValues.length / 2;
    if (u.polygon.value !== polygon) { u.polygon.value = polygon; changed = true; }
    if (u.points.value !== points) { u.points.value = points; changed = true; }
    if (u.inverse.value !== entry.inverse) { u.inverse.value = entry.inverse; changed = true; }
    if (changed) material.uniformsNeedUpdate = true;
    const src = entry.blend === 'Multiply' ? DstColorFactor : OneFactor;
    const dst = entry.blend === 'Additive' ? OneFactor : entry.blend === 'Screen' ? OneMinusSrcColorFactor : OneMinusSrcAlphaFactor;
    if (material.blendEquation !== AddEquation) material.blendEquation = AddEquation;
    if (material.blendEquationAlpha !== AddEquation) material.blendEquationAlpha = AddEquation;
    if (material.blendSrc !== src) material.blendSrc = src;
    if (material.blendDst !== dst) material.blendDst = dst;
    if (material.blendSrcAlpha !== OneFactor) material.blendSrcAlpha = OneFactor;
    if (material.blendDstAlpha !== dst) material.blendDstAlpha = dst;
  };
  return entry;
}

interface Uploads {
  alwaysReuploadGeometry: boolean;
  positionUploadCount: number;
  uvUploadCount: number;
  triangleUploadCount: number;
}

export function updateEntry(entry: Entry, item: Prepared, indexed: boolean, uploads: Uploads): void {
  const { mesh } = entry;
  const { slot } = item;
  const positions = slot.kind === 'region' ? slot.corners : slot.vertices;
  const indices = slot.kind === 'region' ? REGION_INDICES : slot.triangles;
  const positionCount = numberCount(positions), posLength = positionCount / 2 * 3;
  let posAttr = mesh.geometry.getAttribute('position') as BufferAttribute | undefined;
  let uvAttr = mesh.geometry.getAttribute('uv') as BufferAttribute | undefined;
  let index = mesh.geometry.getIndex();
  let wide = false;
  if (positionCount / 2 > 65535 && !item.reuseIndex) {
    for (let i = 0; i < indices.length; i++) if (indices[i] >= 65535) { wide = true; break; }
  }
  if ((posAttr && posAttr.array.length !== posLength) || (uvAttr && uvAttr.array.length !== slot.uvs.length) ||
      (index && (index.count !== indices.length || (wide && !(index.array instanceof Uint32Array))))) {
    // Three deletes the old GPU buffers only while they are still attached.
    mesh.geometry.dispose(); mesh.geometry = new BufferGeometry();
    posAttr = uvAttr = undefined; index = null;
    entry.uvs = entry.indices = null;
  }
  const tint = numberSource(slot.tint), offset = numberOffset(slot.tint);
  for (let i = 0; i < 4; i++) {
    const value = tint[offset + i];
    if (entry.light[i] !== value) entry.light[i] = value;
  }
  for (let i = 0; i < 3; i++) {
    const value = slot.dark?.[i] ?? 0;
    if (entry.dark[i] !== value) entry.dark[i] = value;
  }
  const inverse = slot.clip?.inverse ?? false;
  if (entry.inverse !== inverse) entry.inverse = inverse;
  if (entry.blend !== slot.blend) entry.blend = slot.blend;
  if (!indexed) {
    mesh.posedSlot = item.slot as PosedSlot;
  } else {
    const prior = mesh.posedSlot as Partial<PosedSlot> | undefined;
    if (!entry.live || !prior || (prior.kind === 'region' && slot.kind === 'region' && prior.region !== slot.region) || prior.slot !== item.slot.slot || prior.page !== item.slot.page || prior.pma !== item.slot.pma || prior.kind !== item.slot.kind || prior.blend !== item.slot.blend) {
      mesh.posedSlot = (item.slot.kind === 'region'
        ? { kind: 'region', slot: item.slot.slot, z: 0, page: item.slot.page, region: item.slot.region, pma: item.slot.pma, blend: item.slot.blend, corners: [], uvs: [], tint: entry.light }
        : { kind: 'mesh', slot: item.slot.slot, z: 0, page: item.slot.page, pma: item.slot.pma, blend: item.slot.blend, vertices: [], uvs: [], triangles: [], sequence: 0, tint: entry.light }) as PosedSlot;
    }
  }
  entry.live = indexed;
  let posChanged = uploads.alwaysReuploadGeometry || !posAttr;
  if (!posAttr) {
    posAttr = new BufferAttribute(new Float32Array(posLength), 3).setUsage(DynamicDrawUsage);
    mesh.geometry.setAttribute('position', posAttr);
  }
  const posArray = posAttr.array as Float32Array;
  const posSource = numberSource(positions), posOffset = numberOffset(positions);
  // Separate the packed runtime load site from snapshots and checked leases.
  if (posSource instanceof Float64Array) {
    for (let i = posOffset, out = 0; out < posLength; i += 2, out += 3) {
      const x = Math.fround(posSource[i]), y = Math.fround(posSource[i + 1]);
      if (posArray[out] !== x || posArray[out + 1] !== y || posArray[out + 2] !== 0) {
        posArray[out] = x; posArray[out + 1] = y; posArray[out + 2] = 0;
        posChanged = true;
      }
    }
  } else {
    for (let i = 0, out = 0; i < positionCount; i += 2, out += 3) {
      const x = Math.fround(posSource[posOffset + i]), y = Math.fround(posSource[posOffset + i + 1]);
      if (posArray[out] !== x || posArray[out + 1] !== y || posArray[out + 2] !== 0) {
        posArray[out] = x; posArray[out + 1] = y; posArray[out + 2] = 0;
        posChanged = true;
      }
    }
  }
  if (posChanged) { posAttr.needsUpdate = true; uploads.positionUploadCount++; }

  if (!item.reuseUV || !uvAttr) {
    const uvs = slot.uvs;
    let changed = !uvAttr || uploads.alwaysReuploadGeometry;
    if (!uvAttr) {
      uvAttr = new BufferAttribute(new Float32Array(uvs.length), 2).setUsage(DynamicDrawUsage);
      mesh.geometry.setAttribute('uv', uvAttr);
    }
    const target = uvAttr.array as Float32Array;
    if (changed && ArrayBuffer.isView(uvs)) target.set(uvs);
    else {
      for (let i = 0; i < uvs.length; i++) {
        const v = Math.fround(uvs[i]);
        if (target[i] !== v) { target[i] = v; changed = true; }
      }
    }
    if (changed) { uvAttr.needsUpdate = true; uploads.uvUploadCount++; }
    entry.uvs = isImmutableSpan(uvs, indexed) ? uvs : null;
  }
  if (!item.reuseIndex || !index) {
    let changed = !index || uploads.alwaysReuploadGeometry;
    if (!index) {
      index = new BufferAttribute(wide ? new Uint32Array(indices.length) : new Uint16Array(indices.length), 1);
      mesh.geometry.setIndex(index);
    }
    const target = index.array;
    for (let i = 0; i < indices.length; i++) {
      const v = indices[i];
      if (target[i] !== v) { target[i] = v; changed = true; }
    }
    if (changed) { index.needsUpdate = true; uploads.triangleUploadCount++; }
    entry.indices = isImmutableSpan(indices, indexed) ? indices : null;
  }
  if (item.polygon !== null && (entry.polygon === null || item.polygon.length !== entry.polygonValues.length || item.polygon.some((v, i) => v !== entry.polygonValues[i]))) {
    const data = new Float32Array(item.polygon.length * 2);
    for (let i = 0; i < item.polygon.length; i += 2) { data[i * 2] = item.polygon[i]; data[i * 2 + 1] = item.polygon[i + 1]; }
    entry.polygon?.dispose();
    entry.polygon = new DataTexture(data, item.polygon.length / 2, 1, RGBAFormat, FloatType);
    entry.polygon.minFilter = entry.polygon.magFilter = NearestFilter; entry.polygon.needsUpdate = true;
    entry.polygonValues = item.polygon;
  } else if (item.polygon === null && entry.polygon !== null) { entry.polygon.dispose(); entry.polygon = null; entry.polygonValues = []; }
}

/** Read native float32 positions through the application's world and camera mapping. */
export function readMeshScreenVertices(mesh: ThreeSlotMesh, camera: Camera, width: number, height: number): number[] {
  if (!Number.isFinite(width) || width <= 0 || !Number.isFinite(height) || height <= 0) {
    throw new Error(`readMeshScreenVertices: mesh "${mesh.name}" width=${width} height=${height} (expected positive finite dimensions)`);
  }
  mesh.updateWorldMatrix(true, false); camera.updateWorldMatrix(true, false);
  const positions = mesh.geometry.getAttribute('position'), result: number[] = [];
  for (let i = 0; i < positions.count; i++) {
    const p = new Vector3().fromBufferAttribute(positions, i).applyMatrix4(mesh.matrixWorld).project(camera);
    result.push((p.x + 1) * width / 2, (1 - p.y) * height / 2);
  }
  return result;
}
