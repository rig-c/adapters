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
