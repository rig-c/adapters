import { clamp01, isImmutableSpan } from '@rig-c/adapters-shared';
import type { LiveFrame, LiveNumbers, PosedFrame } from '@rig-c/play';
import * as Pixi from 'pixi.js';
import {
  LiveDrawViews, numberCount, numberOffset, numberSource, type DrawSlot,
} from './live.ts';
import { pixiVersion, version } from './direct-routing.ts';
import {
  DirectDraw, directPipeCount, directPipeFor, type Blends, type DirectView, type PageTexture,
} from './direct-pipe.ts';

export { assertDirectRenderer, canDrawDirect, isDirectViewEnabled, setDirectViewEnabled } from './direct-routing.ts';

const pipeId = 'rigDirect';
let views = 0;

export function directViewCounts(): { views: number; pipes: number } {
  return { views, pipes: directPipeCount() };
}

const commonFields = ['kind', 'slot', 'page', 'blend', 'pma', 'tint', 'uvs'];
const meshFields = [...commonFields, 'vertices', 'triangles', 'sequence'];
const regionFields = [...commonFields, 'corners'];
const regionIndices = [0, 1, 2, 0, 2, 3];
// The record stores BL, UL, UR, BR. The stock Pixi index payload uses UL, UR, BR, BL.

function refuse(code: string, ordinal: number, slot: string, detail: string): never {
  throw new Error(`PIXI_DIRECT_${code}: drawOrder[${ordinal}] slot "${slot}" ${detail}`);
}

// Both buffers narrow JS numbers to Float32. Check before committing the draw.
function fitsFloat32(value: number): boolean {
  return Number.isFinite(value) && Number.isFinite(Math.fround(value));
}

// Keep the named refusal even when the value shadows conversion methods.
function describeNumber(value: unknown): string {
  return typeof value === 'number' ? String(value) : typeof value;
}

interface DrawPlan {
  blendMode: Pixi.BLEND_MODES;
  texture: Pixi.Texture;
  uvToken: number;
  indexToken: number;
  indexChanged: boolean;
  pointsSource: LiveNumbers;
  pointsOffset: number;
  pointsCount: number;
  tintSource: LiveNumbers;
  tintOffset: number;
}

// Leave the class body and version-sensitive named exports untouched on older peers.
const DirectViewClass: (new (refreshPages: () => boolean) => DirectView) | null = pixiVersion === version ? class extends Pixi.ViewContainer<Pixi.GPUData> implements DirectView {
  readonly renderPipeId = pipeId;
  readonly batched = true;
  // CPU-side frame data, also inspected by the isolated batch negative controls.
  readonly draws: DirectDraw[] = [];
  layout = 0;
  private readonly liveViews = new LiveDrawViews('PIXI_DIRECT_LIVE');
  private readonly plans: DrawPlan[] = [];
  private readonly spanTokens = new WeakMap<LiveNumbers, number>();
  private nextSpanToken = 1;
  private submittedRoundPixels = 0;

  constructor(refreshPages: () => boolean) {
    super({ blendMode: 'normal', autoGarbageCollect: false });
    this.onRender = (renderer) => {
      if (this.destroyed) return;
      const pipe = directPipeFor(renderer);
      const pagesChanged = refreshPages();
      if (pagesChanged) this.layout++;
      // Pixi's roundPixels setter does not mark the view dirty.
      if (pagesChanged || this.submittedRoundPixels !== this._roundPixels) {
        this.submittedRoundPixels = this._roundPixels;
        this.onViewUpdate();
      }
      pipe.prepare(this);
    };
    views++;
  }

  fill(
    frame: LiveFrame | PosedFrame,
    textureFor: PageTexture,
    blends: Blends,
    liveChecks: boolean,
  ): void {
    if (this.destroyed) {
      throw new Error('PIXI_DIRECT_FRAME: cannot fill a destroyed direct view (expected an active view)');
    }
    if ('order' in frame) {
      if (!Object.hasOwn(frame, 'order')) throw new Error('PIXI_DIRECT_FRAME: expected an own frame.order array');
      this.fillOrder(frame.order, textureFor, blends, false, true);
      return;
    }
    try {
      this.fillOrder(this.liveViews.read(frame), textureFor, blends, true, liveChecks);
    } finally {
      this.liveViews.release();
    }
  }

  // Cache only frozen numeric arrays. Checked lease wrappers are read by index.
  private spanToken(span: LiveNumbers, indexed: boolean): number {
    if (!indexed) return 0;
    let token = this.spanTokens.get(span);
    if (token === undefined) {
      token = isImmutableSpan(span, false) ? this.nextSpanToken++ : 0;
      this.spanTokens.set(span, token);
    }
    return token;
  }

  private fillOrder(
    order: readonly DrawSlot[],
    textureFor: PageTexture,
    blends: Blends,
    indexed: boolean,
    checkDynamic: boolean,
  ): void {
    if (!Array.isArray(order)) {
      throw new Error('PIXI_DIRECT_FRAME: expected an array in frame.order');
    }
    const draws = this.draws;
    const plans = this.plans;
    let layoutChanged = order.length !== draws.length;

    // Validate slot kinds before acquiring any render resources.
    for (let ordinal = 0; ordinal < order.length; ordinal++) {
      if (!indexed && !Object.hasOwn(order, ordinal)) {
        refuse('SLOT', ordinal, '<unnamed>', 'expected an own frame.order entry');
      }
      const slot: DrawSlot = order[ordinal];
      const slotName = typeof slot?.slot === 'string' ? slot.slot : '<unnamed>';
      if (!slot || (slot.kind !== 'region' && slot.kind !== 'mesh')) {
        refuse('SLOT', ordinal, slotName, 'expected a region or mesh');
      }
      if (!indexed) {
        if (typeof slot.slot !== 'string' || typeof slot.page !== 'string') {
          refuse('SLOT', ordinal, slotName, 'expected string slot and page names');
        }
        for (const field of slot.kind === 'mesh' ? meshFields : regionFields) {
          if (!Object.hasOwn(slot, field)) refuse('SLOT', ordinal, slotName, `expected an own ${field} field`);
        }
      }
    }

    // Resolve the full frame before changing any currently submitted draw data.
    // Cache the last resolved (page, pma) texture for this single call only so
    // warm-page dimension changes are still caught on the very next frame.
    let lastPage = '';
    let lastPma = false;
    let lastTexture: Pixi.Texture | null = null;
    for (let ordinal = 0; ordinal < order.length; ordinal++) {
      const slot = order[ordinal];
      const blendName = slot.blend;
      if (typeof blendName !== 'string') refuse('BLEND', ordinal, slot.slot, `found ${typeof blendName}; expected a blend name`);
      let blendMode: Pixi.BLEND_MODES | undefined;
      switch (blendName) {
        case 'Normal': blendMode = blends.Normal; break;
        case 'Additive': blendMode = blends.Additive; break;
        case 'Multiply': blendMode = blends.Multiply; break;
        case 'Screen': blendMode = blends.Screen; break;
        default: blendMode = Object.hasOwn(blends, blendName) ? blends[blendName] : undefined;
      }
      if (blendMode === undefined) refuse('BLEND', ordinal, slot.slot, `found ${blendName}; expected Normal, Additive, Multiply, or Screen`);
      if (typeof slot.pma !== 'boolean') refuse('PMA', ordinal, slot.slot, 'expected a boolean page alpha mode');

      const isRegion = slot.kind === 'region';
      const points = isRegion ? slot.corners : slot.vertices;
      const count = numberCount(points);
      const pointField = isRegion ? 'corners' : 'vertices';
      if ((!indexed && !Array.isArray(points)) ||
          (isRegion ? count !== 8 : count < 6 || count % 2 !== 0)) {
        refuse('GEOMETRY', ordinal, slot.slot, `found ${count} ${pointField} values; expected ${isRegion ? '8' : 'at least 6 in XY pairs'}`);
      }
      if ((!indexed && !Array.isArray(slot.tint)) || numberCount(slot.tint) !== 4) {
        refuse('TINT', ordinal, slot.slot, 'expected four tint values');
      }
      const pointsSource = numberSource(points);
      const pointsOffset = numberOffset(points);
      const tintSource = numberSource(slot.tint);
      const tintOffset = numberOffset(slot.tint);
      if (checkDynamic) {
        for (let i = 0; i < count; i++) {
          if (!indexed && !Object.hasOwn(pointsSource, i)) refuse('GEOMETRY', ordinal, slot.slot, `missing ${pointField}[${i}]; expected an own coordinate`);
          const value = pointsSource[pointsOffset + i];
          if (!fitsFloat32(value)) {
            refuse('GEOMETRY', ordinal, slot.slot, `found ${pointField}[${i}]=${describeNumber(value)}; expected a finite Float32`);
          }
        }
        for (let i = 0; i < 4; i++) {
          if (!indexed && !Object.hasOwn(tintSource, i)) refuse('TINT', ordinal, slot.slot, `missing tint[${i}]; expected an own channel`);
          if (!Number.isFinite(tintSource[tintOffset + i])) refuse('TINT', ordinal, slot.slot, `expected finite tint[${i}]`);
        }
      }
      if (!slot.uvs || (!indexed && !Array.isArray(slot.uvs)) || slot.uvs.length !== count) {
        refuse('UV', ordinal, slot.slot, `expected ${count} page UV values`);
      }
      const old = draws[ordinal];
      const uvToken = this.spanToken(slot.uvs, indexed);
      if (uvToken === 0 || old?.uvToken !== uvToken) {
        for (let i = 0; i < count; i++) {
          if (!indexed && !Object.hasOwn(slot.uvs, i)) refuse('UV', ordinal, slot.slot, `missing uvs[${i}]; expected an own coordinate`);
          const value = slot.uvs[i];
          if (!fitsFloat32(value)) refuse('UV', ordinal, slot.slot, `found uvs[${i}]=${describeNumber(value)}; expected a finite Float32`);
        }
      }

      const indices = isRegion ? regionIndices : slot.triangles;
      if (!indices || (!indexed && !Array.isArray(indices)) || indices.length < 3 || indices.length % 3 !== 0) {
        refuse('INDEX', ordinal, slot.slot, 'expected a nonempty triangle list');
      }
      if (!isRegion && !indexed && !Number.isInteger(slot.sequence)) {
        refuse('GEOMETRY', ordinal, slot.slot, 'expected an integer mesh sequence');
      }
      const indexToken = isRegion ? -1 : this.spanToken(indices, indexed);
      let indexChanged = old?.indices.length !== indices.length;
      if (indexToken === 0 || old?.indexToken !== indexToken || old.positions.length !== count) {
        for (let i = 0; i < indices.length; i++) {
          if (!indexed && !isRegion && !Object.hasOwn(indices, i)) refuse('INDEX', ordinal, slot.slot, `missing triangles[${i}]; expected an own index`);
          const index = indices[i];
          if (!Number.isInteger(index) || index < 0 || index >= count / 2) {
            refuse('INDEX', ordinal, slot.slot, `found triangles[${i}]=${describeNumber(index)}; expected an integer in 0..${count / 2 - 1}`);
          }
          indexChanged ||= old.indices[i] !== index;
        }
      }

      let texture: Pixi.Texture;
      if (lastTexture !== null && lastPage === slot.page && lastPma === slot.pma) {
        texture = lastTexture;
      } else {
        texture = textureFor(slot, ordinal);
        lastPage = slot.page;
        lastPma = slot.pma;
        lastTexture = texture;
      }
      const plan = plans[ordinal];
      if (plan) {
        plan.texture = texture;
        plan.blendMode = blendMode;
        plan.uvToken = uvToken;
        plan.indexToken = indexToken;
        plan.indexChanged = indexChanged;
        plan.pointsSource = pointsSource;
        plan.pointsOffset = pointsOffset;
        plan.pointsCount = count;
        plan.tintSource = tintSource;
        plan.tintOffset = tintOffset;
      } else {
        plans[ordinal] = {
          texture, blendMode, uvToken, indexToken, indexChanged,
          pointsSource, pointsOffset, pointsCount: count, tintSource, tintOffset,
        };
      }
      layoutChanged ||= indexChanged || old?.kind !== slot.kind ||
        old.positions.length !== count || old.texture !== texture || old.blendMode !== blendMode;
    }

    // Compare the actual Float32 payload while copying. Mutable inputs can
    // change in place, and repeated doubles can narrow to the same value.
    let dirty = layoutChanged;
    for (let ordinal = 0; ordinal < order.length; ordinal++) {
      const slot = order[ordinal];
      const plan = plans[ordinal];
      const { texture, blendMode, uvToken, indexToken, indexChanged, pointsSource, pointsOffset, pointsCount, tintSource, tintOffset } = plan;
      const isRegion = slot.kind === 'region';
      const indices = isRegion ? regionIndices : slot.triangles;
      let draw = draws[ordinal];
      if (!draw || draw.kind !== slot.kind || draw.positions.length !== pointsCount || draw.indices.length !== indices.length) {
        draw = draws[ordinal] = new DirectDraw(slot.kind, pointsCount, indices.length, texture, blendMode);
        draw.indices.set(indices);
      } else if (indexChanged) {
        draw.indices.set(indices);
      }
      draw.texture = texture;
      draw.blendMode = blendMode;
      draw.indexToken = indexToken;

      const dstPos = draw.positions;
      if (isRegion) {
        const px0 = Math.fround(pointsSource[pointsOffset + 2]);
        const py0 = Math.fround(-pointsSource[pointsOffset + 3]);
        const px1 = Math.fround(pointsSource[pointsOffset + 4]);
        const py1 = Math.fround(-pointsSource[pointsOffset + 5]);
        const px2 = Math.fround(pointsSource[pointsOffset + 6]);
        const py2 = Math.fround(-pointsSource[pointsOffset + 7]);
        const px3 = Math.fround(pointsSource[pointsOffset]);
        const py3 = Math.fround(-pointsSource[pointsOffset + 1]);
        if (dstPos[0] !== px0 || dstPos[1] !== py0 || dstPos[2] !== px1 || dstPos[3] !== py1 ||
            dstPos[4] !== px2 || dstPos[5] !== py2 || dstPos[6] !== px3 || dstPos[7] !== py3) {
          dstPos[0] = px0; dstPos[1] = py0;
          dstPos[2] = px1; dstPos[3] = py1;
          dstPos[4] = px2; dstPos[5] = py2;
          dstPos[6] = px3; dstPos[7] = py3;
          dirty = true;
        }
      } else {
        for (let i = 0; i < pointsCount; i += 2) {
          const px = Math.fround(pointsSource[pointsOffset + i]);
          const py = Math.fround(-pointsSource[pointsOffset + i + 1]);
          if (dstPos[i] !== px || dstPos[i + 1] !== py) {
            dstPos[i] = px;
            dstPos[i + 1] = py;
            dirty = true;
          }
        }
      }
      if (uvToken === 0 || draw.uvToken !== uvToken) {
        const dstUvs = draw.uvs;
        const srcUvs = slot.uvs;
        if (isRegion) {
          const u0 = Math.fround(srcUvs[2]), v0 = Math.fround(srcUvs[3]);
          const u1 = Math.fround(srcUvs[4]), v1 = Math.fround(srcUvs[5]);
          const u2 = Math.fround(srcUvs[6]), v2 = Math.fround(srcUvs[7]);
          const u3 = Math.fround(srcUvs[0]), v3 = Math.fround(srcUvs[1]);
          if (dstUvs[0] !== u0 || dstUvs[1] !== v0 || dstUvs[2] !== u1 || dstUvs[3] !== v1 ||
              dstUvs[4] !== u2 || dstUvs[5] !== v2 || dstUvs[6] !== u3 || dstUvs[7] !== v3) {
            dstUvs[0] = u0; dstUvs[1] = v0;
            dstUvs[2] = u1; dstUvs[3] = v1;
            dstUvs[4] = u2; dstUvs[5] = v2;
            dstUvs[6] = u3; dstUvs[7] = v3;
            dirty = true;
          }
        } else {
          for (let i = 0; i < pointsCount; i += 2) {
            const u = Math.fround(srcUvs[i]);
            const v = Math.fround(srcUvs[i + 1]);
            if (dstUvs[i] !== u || dstUvs[i + 1] !== v) {
              dstUvs[i] = u;
              dstUvs[i + 1] = v;
              dirty = true;
            }
          }
        }
      }
      draw.uvToken = uvToken;

      const r = Math.round(clamp01(tintSource[tintOffset]) * 255);
      const g = Math.round(clamp01(tintSource[tintOffset + 1]) * 255);
      const b = Math.round(clamp01(tintSource[tintOffset + 2]) * 255);
      const color = r | (g << 8) | (b << 16);
      const alpha = clamp01(tintSource[tintOffset + 3]);
      dirty ||= draw.tint !== color || draw.alpha !== alpha;
      draw.tint = color;
      draw.alpha = alpha;
    }

    draws.length = order.length;
    plans.length = order.length;
    if (layoutChanged) this.layout++;
    if (dirty) this.onViewUpdate();
  }

  protected updateBounds(): void {
    this._bounds.clear();
    for (const { positions } of this.draws) this._bounds.addVertexData(positions, 0, positions.length);
  }

  override destroy(options?: Pixi.DestroyOptions): void {
    if (this.destroyed) return;
    this.onRender = null;
    super.destroy(options);
    this.draws.length = 0;
    this.plans.length = 0;
    views--;
  }
} : null;

export function createDirectView(refreshPages: () => boolean): DirectView {
  if (!DirectViewClass) {
    throw new Error(`PIXI_DIRECT_VERSION: found PixiJS ${pixiVersion}; expected ${version}`);
  }
  return new DirectViewClass(refreshPages);
}
