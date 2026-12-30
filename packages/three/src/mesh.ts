import { numberCount, numberOffset, numberSource } from '@rig-c/adapters-shared';
import type { BlendMode, LiveNumbers, PosedSlot } from '@rig-c/play';
import {
  AddEquation, BufferAttribute, BufferGeometry, DataTexture, DstColorFactor, DynamicDrawUsage,
  FloatType, Mesh, NearestFilter, OneFactor, OneMinusSrcAlphaFactor, OneMinusSrcColorFactor,
  RGBAFormat, Vector3, type Camera, type ShaderMaterial,
} from 'three';
import type { Prepared } from './prepare.ts';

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
  needsWideIndex: boolean;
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
    light: item.light,
    dark: item.dark,
    inverse: item.inverse,
    blend: item.blend,
    needsWideIndex: false,
  };
  mesh.onBeforeRender = () => {
    const material = mesh.material;
    material.uniforms.light.value = entry.light; material.uniforms.dark.value = entry.dark;
    material.uniforms.polygon.value = entry.polygon ?? material.uniforms.page.value;
    material.uniforms.points.value = entry.polygon === null ? 0 : entry.polygonValues.length / 2;
    material.uniforms.inverse.value = entry.inverse;
    material.blendEquation = material.blendEquationAlpha = AddEquation;
    material.blendSrc = entry.blend === 'Multiply' ? DstColorFactor : OneFactor;
    material.blendDst = entry.blend === 'Additive' ? OneFactor : entry.blend === 'Screen' ? OneMinusSrcColorFactor : OneMinusSrcAlphaFactor;
    material.blendSrcAlpha = OneFactor; material.blendDstAlpha = material.blendDst;
    material.uniformsNeedUpdate = true;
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
  const positionCount = numberCount(item.positions);
  const oldPositions = mesh.geometry.getAttribute('position'), oldUVs = mesh.geometry.getAttribute('uv'), oldIndex = mesh.geometry.getIndex();
  let needsWideIndex = entry.needsWideIndex;
  if (uploads.alwaysReuploadGeometry || entry.indices !== item.indices || !oldIndex) {
    needsWideIndex = false;
    if (positionCount / 2 > 65535) {
      for (let i = 0; i < item.indices.length; i++) if (item.indices[i] >= 65535) { needsWideIndex = true; break; }
    }
    entry.needsWideIndex = needsWideIndex;
  }
  if ((oldPositions && oldPositions.array.length !== positionCount / 2 * 3) || (oldUVs && oldUVs.array.length !== item.slot.uvs.length) || (oldIndex && (oldIndex.count !== item.indices.length || (needsWideIndex && !(oldIndex.array instanceof Uint32Array))))) {
    // Dispose while the old attributes are still attached, so Three deletes every old GPU buffer.
    mesh.geometry.dispose(); mesh.geometry = new BufferGeometry(); entry.uvs = entry.indices = null;
  }
  entry.light = item.light;
  entry.dark = item.dark;
  entry.inverse = item.inverse;
  entry.blend = item.blend;
  if (!indexed) {
    mesh.posedSlot = item.slot as PosedSlot;
  } else {
    const prior = mesh.posedSlot as Partial<PosedSlot> | undefined;
    if (!prior || prior.slot !== item.slot.slot || prior.page !== item.slot.page || prior.pma !== item.slot.pma || prior.kind !== item.slot.kind || prior.blend !== item.slot.blend) {
      mesh.posedSlot = (item.slot.kind === 'region'
        ? { kind: 'region', slot: item.slot.slot, z: 0, page: item.slot.page, region: item.slot.region, pma: item.slot.pma, blend: item.slot.blend, corners: [], uvs: [], tint: item.light }
        : { kind: 'mesh', slot: item.slot.slot, z: 0, page: item.slot.page, pma: item.slot.pma, blend: item.slot.blend, vertices: [], uvs: [], triangles: [], sequence: 0, tint: item.light }) as PosedSlot;
    }
  }
  const posLength = (positionCount / 2) * 3;
  let posAttr = mesh.geometry.getAttribute('position') as BufferAttribute | undefined;
  let posChanged = uploads.alwaysReuploadGeometry || !posAttr || posAttr.array.length !== posLength;
  if (!posAttr || posAttr.array.length !== posLength) {
    posAttr = new BufferAttribute(new Float32Array(posLength), 3).setUsage(DynamicDrawUsage);
    mesh.geometry.setAttribute('position', posAttr);
  }
  const posArray = posAttr.array as Float32Array;
  const posSource = numberSource(item.positions), posOffset = numberOffset(item.positions);
  for (let i = 0, out = 0; i < positionCount; i += 2, out += 3) {
    const x = Math.fround(posSource[posOffset + i]), y = Math.fround(posSource[posOffset + i + 1]);
    if (posArray[out] !== x || posArray[out + 1] !== y || posArray[out + 2] !== 0) {
      posArray[out] = x; posArray[out + 1] = y; posArray[out + 2] = 0;
      posChanged = true;
    }
  }
  if (posChanged) { posAttr.needsUpdate = true; uploads.positionUploadCount++; }

  if (uploads.alwaysReuploadGeometry || entry.uvs !== item.slot.uvs) {
    const uvs = item.slot.uvs;
    let uvAttr = mesh.geometry.getAttribute('uv') as BufferAttribute | undefined;
    let uvChanged = true;
    if (!uvAttr || uvAttr.array.length !== uvs.length) {
      uvAttr = new BufferAttribute(new Float32Array(uvs.length), 2).setUsage(DynamicDrawUsage);
      mesh.geometry.setAttribute('uv', uvAttr);
    }
    const uvArray = uvAttr.array as Float32Array;
    for (let i = 0; i < uvs.length; i++) {
      const v = Math.fround(uvs[i]);
      if (uvArray[i] !== v) { uvArray[i] = v; uvChanged = true; }
    }
    if (uvChanged) { uvAttr.needsUpdate = true; uploads.uvUploadCount++; }
    entry.uvs = uvs;
  }
  if (uploads.alwaysReuploadGeometry || entry.indices !== item.indices) {
    const before = mesh.geometry.getIndex();
    if (before && before.count === item.indices.length) {
      for (let i = 0; i < item.indices.length; i++) before.setX(i, item.indices[i]);
      before.needsUpdate = true;
    } else {
      const copied = new Array<number>(item.indices.length);
      for (let i = 0; i < item.indices.length; i++) copied[i] = item.indices[i];
      mesh.geometry.setIndex(copied);
    }
    uploads.triangleUploadCount++; entry.indices = item.indices;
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
