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

const regionIndices = [0, 1, 2, 0, 2, 3];
// The record stores BL, UL, UR, BR. The stock Pixi index payload uses UL, UR, BR, BL.
const regionOffsets = [2, 4, 6, 0];

function refuse(code: string, ordinal: number, slot: string, detail: string): never {
  throw new Error(`PIXI_DIRECT_${code}: drawOrder[${ordinal}] slot "${slot}" ${detail}`);
}

// Both buffers narrow JS numbers to Float32. Check before committing the draw.
function fitsFloat32(value: number): boolean {
  return Number.isFinite(value) && Number.isFinite(Math.fround(value));
}

interface DrawPlan {
  blendMode: Pixi.BLEND_MODES;
  texture: Pixi.Texture;
  uvToken: number;
  indexToken: number;
  indexChanged: boolean;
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

  constructor(refreshPages: () => boolean) {
    super({ blendMode: 'normal', autoGarbageCollect: false });
    this.onRender = (renderer) => {
      const pipe = directPipeFor(renderer);
      if (refreshPages()) {
        this.layout++;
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
    try {
      if ('order' in frame) this.fillOrder(frame.order, textureFor, blends, false, true);
      else this.fillOrder(this.liveViews.read(frame), textureFor, blends, true, liveChecks);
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
      const slot: DrawSlot = order[ordinal];
      const slotName = typeof slot?.slot === 'string' ? slot.slot : '<unnamed>';
      if (!slot || (slot.kind !== 'region' && slot.kind !== 'mesh')) {
        refuse('SLOT', ordinal, slotName, 'expected a region or mesh');
      }
    }

    // Resolve the full frame before changing any currently submitted draw data.
    for (let ordinal = 0; ordinal < order.length; ordinal++) {
      const slot = order[ordinal];
      const blendMode = Object.hasOwn(blends, slot.blend) ? blends[slot.blend] : undefined;
      if (blendMode === undefined) refuse('BLEND', ordinal, slot.slot, `found ${slot.blend}; expected Normal, Additive, Multiply, or Screen`);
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
      if (checkDynamic) {
        const positions = numberSource(points);
        const start = numberOffset(points);
        for (let i = 0; i < count; i++) {
          if (!fitsFloat32(positions[start + i])) {
            refuse('GEOMETRY', ordinal, slot.slot, `found ${pointField}[${i}]=${positions[start + i]}; expected a finite Float32`);
          }
        }
        const tint = numberSource(slot.tint);
        const tintOffset = numberOffset(slot.tint);
        for (let i = 0; i < 4; i++) {
          if (!Number.isFinite(tint[tintOffset + i])) refuse('TINT', ordinal, slot.slot, `expected finite tint[${i}]`);
        }
      }
      if (!slot.uvs || (!indexed && !Array.isArray(slot.uvs)) || slot.uvs.length !== count) {
        refuse('UV', ordinal, slot.slot, `expected ${count} page UV values`);
      }
      const old = draws[ordinal];
      const uvToken = this.spanToken(slot.uvs, indexed);
      if (uvToken === 0 || old?.uvToken !== uvToken) {
        for (let i = 0; i < count; i++) {
          if (!fitsFloat32(slot.uvs[i])) refuse('UV', ordinal, slot.slot, `found uvs[${i}]=${slot.uvs[i]}; expected a finite Float32`);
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
          const index = indices[i];
          if (!Number.isInteger(index) || index < 0 || index >= count / 2) {
            refuse('INDEX', ordinal, slot.slot, `found triangles[${i}]=${index}; expected an integer in 0..${count / 2 - 1}`);
          }
          indexChanged ||= old.indices[i] !== index;
        }
      }

      const texture = textureFor(slot, ordinal);
      const plan = plans[ordinal];
      if (plan) {
        plan.texture = texture;
        plan.blendMode = blendMode;
        plan.uvToken = uvToken;
        plan.indexToken = indexToken;
        plan.indexChanged = indexChanged;
      } else {
        plans[ordinal] = { texture, blendMode, uvToken, indexToken, indexChanged };
      }
      layoutChanged ||= indexChanged || old?.kind !== slot.kind ||
        old.positions.length !== count || old.texture !== texture || old.blendMode !== blendMode;
    }

    for (let ordinal = 0; ordinal < order.length; ordinal++) {
      const slot = order[ordinal];
      const { texture, blendMode, uvToken, indexToken, indexChanged } = plans[ordinal];
      const isRegion = slot.kind === 'region';
      const points = isRegion ? slot.corners : slot.vertices;
      const count = numberCount(points);
      const indices = isRegion ? regionIndices : slot.triangles;
      let draw = draws[ordinal];
      if (!draw || draw.kind !== slot.kind || draw.positions.length !== count || draw.indices.length !== indices.length) {
        draw = draws[ordinal] = new DirectDraw(slot.kind, count, indices.length, texture, blendMode);
        draw.indices.set(indices);
      } else if (indexChanged) {
        draw.indices.set(indices);
      }
      draw.texture = texture;
      draw.blendMode = blendMode;
      draw.indexToken = indexToken;

      const positions = numberSource(points);
      const start = numberOffset(points);
      for (let i = 0; i < count; i += 2) {
        const offset = isRegion ? regionOffsets[i / 2] : i;
        draw.positions[i] = positions[start + offset];
        draw.positions[i + 1] = -positions[start + offset + 1];
      }
      if (uvToken === 0 || draw.uvToken !== uvToken) {
        for (let i = 0; i < count; i += 2) {
          const offset = isRegion ? regionOffsets[i / 2] : i;
          draw.uvs[i] = slot.uvs[offset];
          draw.uvs[i + 1] = slot.uvs[offset + 1];
        }
      }
      draw.uvToken = uvToken;

      const tint = numberSource(slot.tint);
      const offset = numberOffset(slot.tint);
      const r = Math.round(clamp01(tint[offset]) * 255);
      const g = Math.round(clamp01(tint[offset + 1]) * 255);
      const b = Math.round(clamp01(tint[offset + 2]) * 255);
      draw.tint = r | (g << 8) | (b << 16);
      draw.alpha = clamp01(tint[offset + 3]);
    }

    draws.length = order.length;
    plans.length = order.length;
    if (layoutChanged) this.layout++;
    this.onViewUpdate();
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
