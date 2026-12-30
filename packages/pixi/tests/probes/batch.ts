import { type PosedFrame, type PosedSlot } from '@rig-c/play';
import { ColorMatrixFilter, Container, Mesh, Sprite, Texture, WebGPURenderer } from 'pixi.js';
import {
  BLEND_PIXI,
  PixiRenderer,
  readMeshScreenVertices,
  readSpriteScreenCorners,
  tintToPixi,
  worldToScreenCorners,
  worldToScreenVertices,
} from '../../src/index.ts';
import { mapBatchSlots, readBatch } from '.././batch-readback.ts';
import { getAssets, getPixiGl, poseAt } from './context.ts';
import { computeFrameBounds, mutateFrame } from './frames.ts';
import { getPmaTwinPages } from './pma.ts';

type TextureMutant = 'offset-uv' | 'other-page' | 'flip-pma';
type BatchMutant = 'none' | 'shift-vertex' | 'swap-order' | 'drop-tint' | 'additive-as-normal' |
  'ignore-clip' | 'drop-dark' | TextureMutant;
interface BatchProbeOptions {
  rigName: string;
  animation?: string;
  time: number;
  mutant?: BatchMutant;
  pma?: boolean;
  pagePair?: boolean;
}

const BATCH_POSITION_TOLERANCE = 1e-6;
const REGION_INDICES = [0, 1, 2, 0, 2, 3];
// Pixi packs UL, UR, BR, BL. The record stores BL, UL, UR, BR.
const REGION_CORNERS = [1, 2, 3, 0];

function maxDelta(a: readonly number[], b: readonly number[]): number {
  if (a.length !== b.length) return Infinity;
  let max = 0;
  for (let i = 0; i < a.length; i++) {
    const d = Math.abs(a[i] - b[i]);
    if (!Number.isFinite(d)) return Infinity;
    max = Math.max(max, d);
  }
  return max;
}

function expectedColorMatrix(slot: PosedSlot): number[] {
  const dark = slot.dark!;
  return [
    slot.tint[0] - dark[0], 0, 0, 0, dark[0],
    0, slot.tint[1] - dark[1], 0, 0, dark[1],
    0, 0, slot.tint[2] - dark[2], 0, dark[2],
    0, 0, 0, slot.tint[3], 0,
  ].map(Math.fround);
}

function twoPageFrame(frame: PosedFrame): PosedFrame {
  const first = frame.order.find((slot) => slot.kind === 'region');
  const second = frame.order.find((slot) => slot.kind === 'region' && slot.page !== first?.page);
  if (!first || !second) throw new Error('page control needs regions from two distinct pages');
  return { order: [first, second] };
}

function plantTextureDefect(mutant: TextureMutant, root: Container, frame: PosedFrame) {
  const sprite = root.children[0];
  if (!(sprite instanceof Sprite)) throw new Error(`${mutant} control needs a first region`);
  const original = sprite.texture;
  const source = original.source;
  const slot = frame.order[0];
  if (mutant === 'flip-pma') {
    if (!slot.pma || source.alphaMode !== 'premultiplied-alpha') {
      throw new Error('flip-pma control needs a premultiplied page');
    }
    source.alphaMode = 'premultiply-alpha-on-upload';
    source.update();
    return {
      detail: { slot: slot.slot, page: slot.page, alphaMode: source.alphaMode },
      restore: () => { source.alphaMode = 'premultiplied-alpha'; source.update(); },
    };
  }

  const alternate = mutant === 'other-page' ? root.children[1] : sprite;
  if (!(alternate instanceof Sprite) || (mutant === 'other-page' && alternate.texture.source === source)) {
    throw new Error('other-page control needs two region textures on different pages');
  }
  const replacement = new Texture({
    source: alternate.texture.source, frame: original.frame, orig: original.orig, trim: original.trim,
    rotate: original.rotate, defaultAnchor: original.defaultAnchor,
  });
  const { x0, y0, x1, y1, x2, y2, x3, y3 } = original.uvs;
  const du = mutant === 'offset-uv' ? 1 / source.pixelWidth : 0;
  Object.assign(replacement.uvs, { x0: x0 + du, y0, x1: x1 + du, y1, x2: x2 + du, y2, x3: x3 + du, y3 });
  sprite.texture = replacement;
  return {
    detail: { slot: slot.slot, page: slot.page, submittedPage: mutant === 'other-page' ? frame.order[1].page : slot.page, du },
    restore: () => { sprite.texture = original; replacement.destroy(); },
  };
}

export async function batchProbe(options: BatchProbeOptions) {
  const baseAssets = await getAssets(options.rigName);
  const { frame: baseFrame } = poseAt(baseAssets, options.time, options.animation);
  const assets = options.pma ? {
    ...baseAssets,
    pageImages: await getPmaTwinPages(options.rigName, baseAssets),
  } : baseAssets;
  const chosen = options.pagePair ? twoPageFrame(baseFrame) : baseFrame;
  const frame = options.pma ? { order: chosen.order.map((slot) => ({ ...slot, pma: true })) } : chosen;
  const mutant = options.mutant ?? 'none';
  const textureMutant = mutant === 'offset-uv' || mutant === 'other-page' || mutant === 'flip-pma';
  const submitted = mutant === 'shift-vertex' || textureMutant ? frame : mutateFrame(frame, mutant);
  const bounds = computeFrameBounds([frame]);
  const gl = await getPixiGl(bounds.width, bounds.height);
  const stage = new Container();
  const root = new Container();
  // Put the viewport shift on the outer group so packed positions stay rig-local
  // and the filter pass has a full viewport around the rig.
  const x = -bounds.left;
  const y = bounds.topWorld;
  stage.position.set(x, y);
  stage.addChild(root);
  const pixi = new PixiRenderer(root, assets);
  let plant: ReturnType<typeof plantTextureDefect> | undefined;
  try {
    pixi.render(submitted);
    if (textureMutant) plant = plantTextureDefect(mutant, root, frame);
    if (mutant === 'shift-vertex') {
      const target = root.children.find((child) => child instanceof Mesh);
      if (!(target instanceof Mesh)) throw new Error('shift-vertex control needs a mesh');
      target.geometry.positions[0] += 1;
      target.geometry.getBuffer('aPosition').update();
    }

    const spans = readBatch(gl, stage);
    const mapped = mapBatchSlots(spans, frame.order.map((slot) => ({
      slot: slot.slot,
      indexCount: slot.kind === 'region' ? REGION_INDICES.length : slot.triangles.length,
    })));
    const batchErrors = new Set<string>();
    const childErrors = new Set<string>();
    let positionDelta = 0;
    let childDelta = 0;
    let clipped = 0;
    let dark = 0;
    let premultiplied = 0;
    for (const [slotIndex, slot] of frame.order.entries()) {
      const child = root.children[slotIndex];
      if (child?.label !== slot.slot) childErrors.add('order');
      const region = slot.kind === 'region';
      const coordinates = region ? slot.corners : slot.vertices;
      const tint = slot.dark ? [255, 255, 255, 255] : [
        ...slot.tint.slice(0, 3).map((c) => Math.round(c * 255)),
        Math.trunc(slot.tint[3] * 255),
      ];
      const matrix = slot.dark ? expectedColorMatrix(slot) : null;
      const blend = BLEND_PIXI[slot.blend];
      const pageImage = assets.pageImages.get(slot.page);
      const expectedClip = slot.clip ? slot.clip.polygon.map((v, i) => i % 2 ? y - v : x + v) : null;
      if (slot.clip) clipped++;
      if (matrix) dark++;
      if (slot.pma) premultiplied++;

      if (child instanceof Sprite || child instanceof Mesh) {
        const actual = child instanceof Sprite ? readSpriteScreenCorners(child) : readMeshScreenVertices(child);
        const expected = region ? worldToScreenCorners(slot.corners, root) : worldToScreenVertices(slot.vertices, root, true);
        const delta = maxDelta(actual, expected);
        childDelta = Math.max(childDelta, delta);
        if (delta > BATCH_POSITION_TOLERANCE) childErrors.add('position');
        const expectedTint = tintToPixi(slot.tint);
        if (child.tint !== (matrix ? 0xffffff : expectedTint.color) ||
            child.alpha !== (matrix ? 1 : expectedTint.alpha)) childErrors.add('tint');
        const darkFilter = child.filters?.[0];
        if ((darkFilter?.blendMode ?? child.blendMode) !== blend) childErrors.add('blend');
        if (matrix ? !(darkFilter instanceof ColorMatrixFilter) ||
            maxDelta(Array.from(darkFilter.matrix, Math.fround), matrix) !== 0 : Boolean(darkFilter)) {
          childErrors.add('dark');
        }
        if (Boolean(root.mask || child.mask) !== Boolean(slot.clip)) childErrors.add('clip');
        const source = child.texture.source;
        if (source.resource !== pageImage) childErrors.add('page');
        if ((source.alphaMode === 'premultiplied-alpha') !== slot.pma) childErrors.add('pma');
        if (child instanceof Sprite) {
          const { x0, y0, x1, y1, x2, y2, x3, y3 } = child.texture.uvs;
          const uvs = [x3, y3, x0, y0, x1, y1, x2, y2];
          if (maxDelta(uvs.map(Math.fround), Array.from(slot.uvs, Math.fround)) !== 0) childErrors.add('uv');
        }
      } else {
        childErrors.add('count');
      }

      // A Pixi batch may merge adjacent slots. Consume the record's index
      // counts in order, then check the local index pattern and its payload.
      const indices = region ? REGION_INDICES : slot.triangles;
      const { draws } = mapped.slots[slotIndex];
      const base = draws.length ? draws[0].vertex.index - indices[0] : 0;
      const seen = new Set<(typeof spans)[number]>();
      for (const [i, { span, vertex }] of draws.entries()) {
        const index = indices[i];
        if (vertex.index !== base + index) batchErrors.add('indices');
        const at = (region ? REGION_CORNERS[index] : index) * 2;
        const delta = maxDelta(vertex.position, [x + Math.fround(coordinates[at]), y - Math.fround(coordinates[at + 1])]);
        positionDelta = Math.max(positionDelta, delta);
        if (delta > BATCH_POSITION_TOLERANCE) batchErrors.add('position');
        if (vertex.uv[0] !== Math.fround(slot.uvs[at]) || vertex.uv[1] !== Math.fround(slot.uvs[at + 1])) {
          batchErrors.add('uv');
        }
        if (maxDelta(vertex.rgba, tint) !== 0) batchErrors.add('tint');
        if (!seen.has(span)) {
          seen.add(span);
          if (span.page.resource !== pageImage) batchErrors.add('page');
          if (span.pma !== slot.pma) batchErrors.add('pma');
          if ((span.finish?.blend ?? span.blend) !== blend || (span.finish && span.blend !== 'normal')) {
            batchErrors.add('blend');
          }
          if (matrix ? !span.finish || maxDelta(span.finish.matrix, matrix) !== 0 : Boolean(span.finish)) {
            batchErrors.add('dark');
          }
          if (expectedClip ? !span.clip || span.clip.inverse !== slot.clip?.inverse ||
              maxDelta(span.clip.polygon, expectedClip) > BATCH_POSITION_TOLERANCE : Boolean(span.clip)) {
            batchErrors.add('clip');
          }
        }
      }
    }
    if (!mapped.complete) batchErrors.add('count');
    if (root.children.length !== frame.order.length) childErrors.add('count');
    return {
      batchErrors: [...batchErrors], childErrors: [...childErrors], positionDelta, childDelta,
      plant: plant?.detail,
      slots: frame.order.length, indices: mapped.indexCount, spans: spans.length, clipped, dark, premultiplied,
    };
  } finally {
    plant?.restore();
    pixi.dispose();
    stage.destroy({ children: true });
  }
}

export async function batchRefusalProbe(kind: 'version' | 'backend' | 'missing') {
  const gl = await getPixiGl(32, 32);
  const backend = kind === 'backend' ? new WebGPURenderer() : gl;
  const stage = new Container();
  const batch = gl.renderPipes.batch;
  const execute = batch.execute;
  try {
    if (kind === 'missing') Reflect.set(batch, 'execute', undefined);
    readBatch(backend, stage, kind === 'version' ? '8.21.0' : undefined);
    return '';
  } catch (error) {
    return String((error as Error).message);
  } finally {
    batch.execute = execute;
    stage.destroy();
  }
}
