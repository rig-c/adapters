import { clamp01, isImmutableSpan } from '@rig-c/adapters-shared';
import type { LiveFrame, LiveNumbers, PosedFrame } from '@rig-c/play';
import * as Pixi from 'pixi.js';
import {
  LiveDrawViews, numberCount, numberOffset, numberSource, type DrawSlot,
} from './live.ts';

const version = '8.22.0';
const pixiVersion = String(Pixi.VERSION);
const pipeId = 'rigDirect';
const enabledRigs = new WeakMap<Pixi.Container, WeakRef<Pixi.WebGLRenderer> | null>();
let views = 0;
let pipes = 0;

/** Internal experiment switch. The next rig draw applies the change. */
export function setDirectViewEnabled(
  rig: Pixi.Container,
  enabled: boolean,
  host?: Pixi.Renderer,
  hostVersion = pixiVersion,
): void {
  if (!enabled) {
    enabledRigs.delete(rig);
    return;
  }
  // A Pixi container has no renderer until its host submits it. The internal
  // opt-in can identify that host before the first synchronous rig draw.
  enabledRigs.set(rig, host?.type === Pixi.RendererType.WEBGL &&
    hostVersion === version && pixiVersion === version
    ? new WeakRef(host as Pixi.WebGLRenderer) : null);
}

export function isDirectViewEnabled(rig: Pixi.Container): boolean {
  return enabledRigs.has(rig);
}

export function canDrawDirect(rig: Pixi.Container, frame: LiveFrame | PosedFrame): boolean {
  const host = enabledRigs.get(rig)?.deref();
  if (!host?.gl || host.gl.isContextLost()) return false;
  if ('order' in frame) {
    return Array.isArray(frame.order) && !frame.order.some(slot => slot?.clip != null || slot?.dark != null);
  }
  const { count, drawOrder, attachments } = frame;
  if (!Number.isInteger(count) || count < 0 || count > drawOrder.length) return false;
  for (let i = 0; i < count; i++) {
    const attachment = attachments[drawOrder[i]];
    if (attachment?.clip != null || attachment?.dark != null) return false;
  }
  return true;
}

export function directViewCounts(): { views: number; pipes: number } {
  return { views, pipes };
}

export function assertDirectRenderer(type: Pixi.RendererType, actualVersion: string): void {
  if (actualVersion !== version) {
    throw new Error(`PIXI_DIRECT_VERSION: found PixiJS ${actualVersion}; expected ${version}`);
  }
  if (type !== Pixi.RendererType.WEBGL) {
    throw new Error(`PIXI_DIRECT_BACKEND: found ${Pixi.RendererType[type] ?? type}; expected WEBGL`);
  }
}

type PageTexture = (slot: DrawSlot, ordinal: number) => Pixi.Texture;
interface DirectView extends Pixi.ViewContainer<Pixi.GPUData> {
  readonly draws: DirectDraw[];
  layout: number;
  fill(frame: LiveFrame | PosedFrame, textureFor: PageTexture, blends: Blends, liveChecks: boolean): void;
}
type Blends = Readonly<Record<string, Pixi.BLEND_MODES | undefined>>;

const regionIndices = [0, 1, 2, 0, 2, 3];
// The record stores BL, UL, UR, BR. The stock Pixi index payload uses UL, UR, BR, BL.
const regionOffsets = [2, 4, 6, 0];

function refuse(code: string, ordinal: number, slot: string, detail: string): never {
  throw new Error(`PIXI_DIRECT_${code}: drawOrder[${ordinal}] slot "${slot}" ${detail}`);
}

class DirectDraw {
  readonly positions: Float32Array;
  readonly uvs: Float32Array;
  readonly indices: Uint32Array;
  uvToken = 0;
  indexToken = 0;
  tint = 0xffffff;
  alpha = 1;

  constructor(
    readonly kind: DrawSlot['kind'],
    size: number,
    indexCount: number,
    public texture: Pixi.Texture,
    public blendMode: Pixi.BLEND_MODES,
  ) {
    this.positions = new Float32Array(size);
    this.uvs = new Float32Array(size);
    this.indices = new Uint32Array(indexCount);
  }
}

class BatchElement implements Pixi.DefaultBatchableMeshElement {
  readonly batcherName = 'default';
  readonly topology = 'triangle-list';
  readonly packAsQuad = false;
  readonly indexOffset = 0;
  readonly attributeOffset = 0;
  roundPixels: 0 | 1 = 0;
  color = 0xffffffff;
  transform!: Pixi.Matrix;

  _textureId = 0;
  _attributeStart = 0;
  _indexStart = 0;
  _batcher!: Pixi.Batcher;
  _batch!: Pixi.Batch;

  constructor(private readonly draw: DirectDraw) {}

  get positions() { return this.draw.positions; }
  get uvs() { return this.draw.uvs; }
  get indices() { return this.draw.indices; }
  get texture() { return this.draw.texture; }
  get blendMode() { return this.draw.blendMode; }
  get attributeSize() { return this.positions.length / 2; }
  get indexSize() { return this.indices.length; }

  update(view: DirectView, roundPixels: 0 | 1): void {
    this.transform = view.groupTransform;
    this.color = ((this.draw.alpha * view.groupAlpha * 255) << 24) |
      Pixi.multiplyColors(this.draw.tint, view.groupColor);
    this.roundPixels = roundPixels;
  }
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
          if (!Number.isFinite(positions[start + i])) {
            refuse('GEOMETRY', ordinal, slot.slot, `expected a finite ${pointField}[${i}]`);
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
          if (!Number.isFinite(slot.uvs[i])) refuse('UV', ordinal, slot.slot, `expected finite uvs[${i}]`);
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

interface PackedView {
  layout: number;
  elements: BatchElement[];
}

const instructionOwners = new WeakMap<Pixi.InstructionSet, DirectPipe>();

class DirectPipe implements Pixi.RenderPipe<DirectView> {
  private readonly submissions = new WeakMap<Pixi.InstructionSet, WeakMap<DirectView, PackedView>>();
  private readonly instructionSets = new Map<number, WeakRef<Pixi.InstructionSet>>();
  private destroyed = false;

  constructor(private readonly renderer: Pixi.WebGLRenderer) {
    pipes++;
  }

  prepare(view: DirectView): void {
    const group = view.renderGroup ?? view.parentRenderGroup;
    if (!group) return;
    const instructions = group.instructionSet;
    const owner = instructionOwners.get(instructions);
    if (owner !== this) {
      owner?.destroyInstructionSet(instructions);
      instructionOwners.set(instructions, this);
      group.structureDidChange = true;
    }
  }

  validateRenderable(view: DirectView): boolean {
    assertDirectRenderer(this.renderer.type, pixiVersion);
    return this.packed(view)?.layout !== view.layout;
  }

  addRenderable(view: DirectView, instructions: Pixi.InstructionSet): void {
    assertDirectRenderer(this.renderer.type, pixiVersion);
    let entries = this.submissions.get(instructions);
    if (!entries) {
      entries = new WeakMap();
      this.submissions.set(instructions, entries);
      this.instructionSets.set(instructions.uid, new WeakRef(instructions));
    }
    let entry = entries.get(view);
    if (entry?.layout !== view.layout) {
      entry = { layout: view.layout, elements: view.draws.map((draw) => new BatchElement(draw)) };
      entries.set(view, entry);
    }
    const batch = this.renderer.renderPipes.batch;
    const roundPixels = (this.renderer._roundPixels | view._roundPixels) as 0 | 1;
    let blend: Pixi.BLEND_MODES = 'normal';
    for (const element of entry.elements) {
      element.update(view, roundPixels);
      // Break explicitly at blend boundaries. The 8.22 batcher assigns the
      // first texture's tick before its implicit break changes the tick.
      if (element.blendMode !== blend) {
        batch.break(instructions);
        blend = element.blendMode;
      }
      batch.addToBatch(element, instructions);
      // Pixi chooses index width by index count. A sparse mesh can still
      // reference a packed vertex above the Uint16 range.
      const batcher = element._batcher;
      if (element._attributeStart / 6 + element.attributeSize > 65536 &&
          batcher.indexBuffer instanceof Uint16Array) {
        const indices = new Uint32Array(Math.max(65536, batcher.indexSize));
        indices.set(batcher.indexBuffer);
        batcher.indexBuffer = indices;
      }
    }
    if (blend !== 'normal') batch.break(instructions);
  }

  updateRenderable(view: DirectView): void {
    assertDirectRenderer(this.renderer.type, pixiVersion);
    const entry = this.packed(view);
    if (entry?.layout !== view.layout) return;
    const roundPixels = (this.renderer._roundPixels | view._roundPixels) as 0 | 1;
    for (const element of entry.elements) {
      element.update(view, roundPixels);
      element._batcher.updateElement(element);
    }
  }

  destroyInstructionSet(instructions: Pixi.InstructionSet): void {
    if (!this.instructionSets.delete(instructions.uid)) return;
    this.submissions.delete(instructions);
    this.renderer.renderPipes.batch.destroyInstructionSet(instructions);
    if (instructionOwners.get(instructions) === this) instructionOwners.delete(instructions);
  }

  destroy(): void {
    if (this.destroyed) return;
    this.destroyed = true;
    for (const reference of this.instructionSets.values()) {
      const instructions = reference.deref();
      if (instructions) this.destroyInstructionSet(instructions);
    }
    this.instructionSets.clear();
    pipes--;
  }

  private packed(view: DirectView): PackedView | undefined {
    const instructions = (view.renderGroup ?? view.parentRenderGroup)?.instructionSet;
    return instructions && this.submissions.get(instructions)?.get(view);
  }
}

function directPipeFor(renderer: Pixi.Renderer): DirectPipe {
  assertDirectRenderer(renderer.type, pixiVersion);
  const webgl = renderer as Pixi.WebGLRenderer;
  const renderPipes = webgl.renderPipes as typeof webgl.renderPipes & { rigDirect?: DirectPipe };
  // Only a switched view reaching this renderer needs a pipe.
  if (!renderPipes.rigDirect) {
    const pipe = new DirectPipe(webgl);
    renderPipes.rigDirect = pipe;
    webgl.runners.destroy.add(pipe);
  }
  return renderPipes.rigDirect;
}
