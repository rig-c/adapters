import type { LiveFrame, PosedFrame } from '@rig-c/play';
import * as Pixi from 'pixi.js';
import type { DrawSlot } from './live.ts';
import { assertDirectRenderer, pixiVersion } from './direct-routing.ts';

let pipes = 0;

export function directPipeCount(): number {
  return pipes;
}

export type PageTexture = (slot: DrawSlot, ordinal: number) => Pixi.Texture;
export interface DirectView extends Pixi.ViewContainer<Pixi.GPUData> {
  readonly draws: DirectDraw[];
  layout: number;
  fill(frame: LiveFrame | PosedFrame, textureFor: PageTexture, blends: Blends, liveChecks: boolean): void;
}
export type Blends = Readonly<Record<string, Pixi.BLEND_MODES | undefined>>;

export class DirectDraw {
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
  readonly positions: Float32Array;
  readonly uvs: Float32Array;
  readonly indices: Uint32Array;
  readonly attributeSize: number;
  readonly indexSize: number;
  roundPixels: 0 | 1 = 0;
  color = 0xffffffff;
  transform!: Pixi.Matrix;

  _textureId = 0;
  _attributeStart = 0;
  _indexStart = 0;
  _batcher!: Pixi.Batcher;
  _batch!: Pixi.Batch;

  constructor(private readonly draw: DirectDraw) {
    this.positions = draw.positions;
    this.uvs = draw.uvs;
    this.indices = draw.indices;
    this.attributeSize = draw.positions.length / 2;
    this.indexSize = draw.indices.length;
  }

  get texture() { return this.draw.texture; }
  get blendMode() { return this.draw.blendMode; }

  update(transform: Pixi.Matrix, groupAlpha255: number, groupColor: number, roundPixels: 0 | 1): void {
    this.transform = transform;
    const draw = this.draw;
    const rgb = groupColor === 0xffffff ? draw.tint : Pixi.multiplyColors(draw.tint, groupColor);
    this.color = ((draw.alpha * groupAlpha255) << 24) | rgb;
    this.roundPixels = roundPixels;
  }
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
    const transform = view.groupTransform;
    const groupAlpha255 = view.groupAlpha * 255;
    const groupColor = view.groupColor;
    const elements = entry.elements;
    let blend: Pixi.BLEND_MODES = 'normal';
    for (let i = 0, len = elements.length; i < len; i++) {
      const element = elements[i];
      element.update(transform, groupAlpha255, groupColor, roundPixels);
      // Break explicitly at blend boundaries. The 8.22 batcher assigns the
      // first texture's tick before its implicit break changes the tick.
      const elementBlend = element.blendMode;
      if (elementBlend !== blend) {
        batch.break(instructions);
        blend = elementBlend;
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
    const transform = view.groupTransform;
    const groupAlpha255 = view.groupAlpha * 255;
    const groupColor = view.groupColor;
    const elements = entry.elements;
    for (let i = 0, len = elements.length; i < len; i++) {
      const element = elements[i];
      element.update(transform, groupAlpha255, groupColor, roundPixels);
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

export function directPipeFor(renderer: Pixi.Renderer): DirectPipe {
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
