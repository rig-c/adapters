import type { LiveAttachment, LiveFrame, ModelAssets } from '@rig-c/play';
import {
  ExtensionType, ImageSource, RendererType, Texture, ViewContainer, extensions, multiplyColors,
  type Batch, type Batcher, type DefaultBatchableMeshElement, type DestroyOptions,
  type InstructionSet, type Renderer, type RenderPipe,
} from 'pixi.js';

const pipeId = 'rigDirect';
const regionIndices = new Uint16Array([0, 1, 2, 0, 2, 3]);

interface PageTextures {
  users: number;
  textures: Map<string, Texture>;
}

const sharedPages = new WeakMap<ModelAssets, PageTextures>();

class DirectElement implements DefaultBatchableMeshElement {
  readonly batcherName = 'default';
  readonly blendMode = 'normal';
  readonly topology = 'triangle-list';
  readonly packAsQuad = false;
  readonly indexOffset = 0;
  readonly attributeOffset = 0;
  readonly positions: Float32Array;
  readonly uvs: Float32Array;
  readonly indices: Uint16Array | Uint32Array;
  readonly attributeSize: number;
  readonly indexSize: number;
  readonly offset: number;
  readonly tintOffset: number;
  roundPixels: 0 | 1 = 0;
  tint = 0xffffff;
  alpha = 1;

  // Written by the Pixi batcher when building the instruction set.
  _textureId = 0;
  _attributeStart = 0;
  _indexStart = 0;
  _batcher!: Batcher;
  _batch!: Batch;

  constructor(
    private readonly view: DirectView,
    meta: LiveAttachment,
    kind: 'region' | 'mesh',
    readonly texture: Texture,
  ) {
    this.offset = meta.offset;
    this.tintOffset = meta.slotIndex * 4;
    this.attributeSize = meta.count / 2;
    this.positions = new Float32Array(meta.count);
    this.uvs = Float32Array.from(meta.uvs);
    this.indices = kind === 'region' ? regionIndices : meshIndices(meta);
    this.indexSize = this.indices.length;
  }

  get transform() {
    return this.view.groupTransform;
  }

  get color(): number {
    const alpha = this.alpha * this.view.groupAlpha;
    return ((alpha * 255) << 24) | multiplyColors(this.tint, this.view.groupColor);
  }
}

function refuse(meta: LiveAttachment, found: string, expected: string): never {
  throw new Error(`DirectView: slot "${meta.slot}" attachment "${meta.attachment}" has ${found}, expected ${expected}`);
}

function meshIndices(meta: LiveAttachment): Uint16Array | Uint32Array {
  const triangles = meta.triangles;
  if (triangles.length < 3 || triangles.length % 3 !== 0) {
    refuse(meta, `${triangles.length} triangle indices`, 'a positive multiple of three');
  }
  const vertices = meta.count / 2;
  const indices = vertices > 65536 ? new Uint32Array(triangles.length) : new Uint16Array(triangles.length);
  for (let i = 0; i < triangles.length; i++) {
    const index = triangles[i];
    if (!Number.isInteger(index) || index < 0 || index >= vertices) {
      refuse(meta, `triangles[${i}]=${index}`, `an integer in 0..${vertices - 1}`);
    }
    indices[i] = index;
  }
  return indices;
}

function unit(value: number): number {
  return Math.max(0, Math.min(1, value));
}

/** A batch-only view over borrowed Play frames. Import before initializing the renderer. */
export class DirectView extends ViewContainer {
  readonly renderPipeId = pipeId;
  readonly batched = true;

  private readonly pages: PageTextures;
  private readonly elements = new WeakMap<LiveAttachment, DirectElement>();
  private draws: DirectElement[] = [];
  private pending: DirectElement[] = [];
  private layoutDirty = true;
  private packedRenderer: Renderer | null = null;

  constructor(private readonly assets: ModelAssets) {
    super({});
    let pages = sharedPages.get(assets);
    if (!pages) {
      pages = { users: 0, textures: new Map() };
      sharedPages.set(assets, pages);
    }
    this.pages = pages;
    pages.users++;
  }

  fill(frame: LiveFrame): void {
    if (this.destroyed) throw new Error('DirectView: fill requires a live view');
    const { count, drawOrder, attachments, vertices, tint } = frame;
    if (!Number.isInteger(count) || count < 0 || count > drawOrder.length) {
      throw new Error(`DirectView: frame count=${count}, expected an integer in 0..${drawOrder.length}`);
    }

    const vertexLength = vertices.length;
    const tintLength = tint.length;
    const next = this.pending;
    next.length = count;
    let layoutChanged = count !== this.draws.length;
    // Refuse unsupported slots before modifying the currently submitted elements.
    for (let i = 0; i < count; i++) {
      const index = drawOrder[i];
      const meta = attachments[index];
      if (!meta) throw new Error(`DirectView: drawOrder[${i}]=${index}, expected a frame attachment index`);
      // Clip is frame-dependent even when Play reuses the attachment metadata.
      if (meta.clip !== null) refuse(meta, 'clip', 'an unclipped attachment');
      let element = this.elements.get(meta);
      if (!element) {
        element = this.createElement(meta);
        this.elements.set(meta, element);
      }
      if (element.offset + element.positions.length > vertexLength || element.tintOffset + 4 > tintLength) {
        refuse(meta, 'a vertex or tint span outside the frame buffers', 'valid LiveFrame spans');
      }
      next[i] = element;
      layoutChanged ||= element !== this.draws[i];
    }

    for (let i = 0; i < count; i++) {
      const element = next[i];
      const { positions, offset, tintOffset } = element;
      for (let p = 0; p < positions.length; p += 2) {
        positions[p] = vertices[offset + p];
        positions[p + 1] = -vertices[offset + p + 1];
      }
      const r = Math.round(unit(tint[tintOffset]) * 255);
      const g = Math.round(unit(tint[tintOffset + 1]) * 255);
      const b = Math.round(unit(tint[tintOffset + 2]) * 255);
      element.tint = r | (g << 8) | (b << 16);
      element.alpha = unit(tint[tintOffset + 3]);
    }

    this.pending = this.draws;
    this.draws = next;
    this.layoutDirty ||= layoutChanged;
    this.onViewUpdate();
  }

  /** @internal Used by the Pixi render pipe. */
  needsBatchRebuild(renderer: Renderer): boolean {
    return this.layoutDirty || this.packedRenderer !== renderer;
  }

  /** @internal Used by the Pixi render pipe. */
  addToBatch(renderer: Renderer, instructions: InstructionSet): void {
    this.checkRenderer(renderer);
    const roundPixels = (renderer._roundPixels | this._roundPixels) as 0 | 1;
    const batch = renderer.renderPipes.batch;
    for (const element of this.draws) {
      element.roundPixels = roundPixels;
      batch.addToBatch(element, instructions);
    }
    this.layoutDirty = false;
    this.packedRenderer = renderer;
  }

  /** @internal Used by the Pixi render pipe. */
  updateBatch(renderer: Renderer): void {
    this.checkRenderer(renderer);
    if (this.needsBatchRebuild(renderer)) return;
    const roundPixels = (renderer._roundPixels | this._roundPixels) as 0 | 1;
    for (const element of this.draws) {
      element.roundPixels = roundPixels;
      element._batcher.updateElement(element);
    }
  }

  protected updateBounds(): void {
    this._bounds.clear();
    for (const { positions } of this.draws) {
      this._bounds.addVertexData(positions, 0, positions.length);
    }
  }

  override destroy(options?: DestroyOptions): void {
    if (this.destroyed) return;
    super.destroy(options);
    this.draws.length = 0;
    this.pending.length = 0;
    this.packedRenderer = null;
    if (--this.pages.users === 0) {
      for (const texture of this.pages.textures.values()) texture.destroy(true);
      this.pages.textures.clear();
      sharedPages.delete(this.assets);
    }
  }

  private createElement(meta: LiveAttachment): DirectElement {
    const { kind, count, offset, slotIndex, page, pma, blend, dark, uvs } = meta;
    if (kind !== 'region' && kind !== 'mesh') refuse(meta, `kind=${kind}`, 'a region or mesh');
    if (blend !== 'Normal') refuse(meta, `blend=${blend}`, 'Normal blend');
    if (dark !== null) refuse(meta, 'dark tint', 'light tint only');
    if (pma !== false) refuse(meta, `pma=${pma}`, 'a straight-alpha atlas page');
    if (!Number.isInteger(count) || (kind === 'region' ? count !== 8 : count < 6 || count % 2 !== 0)
      || !Number.isInteger(offset) || offset < 0 || !Number.isInteger(slotIndex) || slotIndex < 0
      || uvs.length !== count) {
      refuse(meta, 'invalid position, UV, or tint layout', 'matching XY/UV spans and a valid slot index');
    }
    if (page === null) refuse(meta, 'page=null', 'a named atlas page');

    let texture = this.pages.textures.get(page);
    if (!texture) {
      const image = this.assets.pageImages.get(page);
      if (!image || !(image.naturalWidth > 0 && image.naturalHeight > 0)) {
        refuse(meta, `missing or undecoded page "${page}"`, 'a decoded image in assets.pageImages');
      }
      texture = new Texture({ source: new ImageSource({
        resource: image,
        alphaMode: 'premultiply-alpha-on-upload',
        scaleMode: 'linear',
        addressMode: 'clamp-to-edge',
        autoGenerateMipmaps: false,
      }) });
      this.pages.textures.set(page, texture);
    }

    return new DirectElement(this, meta, kind, texture);
  }

  private checkRenderer(renderer: Renderer): void {
    if (renderer.type === RendererType.CANVAS) {
      throw new Error('DirectView: Canvas renderer is unsupported, expected WebGL or WebGPU');
    }
    if (this.groupBlendMode !== 'normal') {
      throw new Error(`DirectView: view group blend=${this.groupBlendMode}, expected normal blend`);
    }
  }
}

class DirectPipe implements RenderPipe<DirectView> {
  static readonly extension = {
    type: [ExtensionType.WebGLPipes, ExtensionType.WebGPUPipes, ExtensionType.CanvasPipes],
    name: pipeId,
  };

  constructor(private readonly renderer: Renderer) {}

  validateRenderable(view: DirectView): boolean {
    return view.needsBatchRebuild(this.renderer);
  }

  addRenderable(view: DirectView, instructions: InstructionSet): void {
    view.addToBatch(this.renderer, instructions);
  }

  updateRenderable(view: DirectView): void {
    view.updateBatch(this.renderer);
  }
}

extensions.add(DirectPipe);
