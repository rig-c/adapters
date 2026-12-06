import {
  ColorMatrixFilter, Graphics, Matrix, Polygon, RendererType, VERSION, WebGLRenderer,
  type Batch, type Container, type TextureSource,
} from 'pixi.js';

interface Clip {
  polygon: number[];
  inverse: boolean;
}

interface DrawVertex {
  index: number;
  /** Pixi world coordinates, Y down, before render-target projection. */
  position: [number, number];
  uv: [number, number];
  rgba: [number, number, number, number];
}

interface Finish {
  blend: string;
  matrix: number[];
}

interface DrawSpan {
  vertices: DrawVertex[];
  page: TextureSource;
  pma: boolean;
  blend: string;
  clip: Clip | null;
  finish: Finish | null;
}

function refuse(field: string, found: unknown, needed: string): never {
  throw new Error(`PIXI_BATCH_READBACK ${field}: found ${String(found)}; needed ${needed}.`);
}

function need<T>(value: T | null | undefined, field: string, needed: string): T {
  if (value == null) refuse(field, value, needed);
  return value;
}

function point(matrix: Matrix, x: number, y: number): [number, number] {
  return [matrix.a * x + matrix.c * y + matrix.tx, matrix.b * x + matrix.d * y + matrix.ty];
}

function readClip(mask: unknown, inverse: boolean, world: Matrix): Clip {
  if (!(mask instanceof Graphics)) refuse('StencilMask.mask', mask, 'Graphics');
  if (typeof inverse !== 'boolean') refuse('StencilMaskInstruction.inverse', inverse, 'boolean');
  const instructions = need(mask.context.instructions, 'GraphicsContext.instructions', 'fill instructions');
  const fill = instructions[0];
  if (instructions.length !== 1 || fill?.action !== 'fill') {
    refuse('GraphicsContext.instructions', instructions.map((i) => i.action), 'one fill');
  }
  const primitives = need(fill.data.path.shapePath.shapePrimitives, 'ShapePath.shapePrimitives', 'polygon primitives');
  const primitive = primitives[0];
  const shape = primitive?.shape;
  if (primitives.length !== 1 || !(shape instanceof Polygon)) {
    refuse('GraphicsContext fill shape', [primitives.length, shape?.type], 'one Polygon');
  }
  const { transform } = primitive;
  const maskTransform = need(mask.relativeGroupTransform, 'Graphics.relativeGroupTransform', 'Matrix');
  const polygon: number[] = [];
  for (let i = 0; i < shape.points.length; i += 2) {
    const xy = [shape.points[i], shape.points[i + 1]] as const;
    const [x, y] = point(maskTransform, ...(transform ? point(transform, ...xy) : xy));
    polygon.push(...point(world, x, y));
  }
  return { polygon, inverse };
}

function readSpans(batch: Batch, world: Matrix, clip: Clip | null): DrawSpan[] {
  const batcher = need(batch.batcher, 'Batch.batcher', 'the default batcher');
  if (batcher.name !== 'default') refuse('Batch.batcher.name', batcher.name, 'default');
  const geometry = need(batcher.geometry, 'Batcher.geometry', 'BatchGeometry');
  const fields = [
    ['aPosition', 'float32x2', 0],
    ['aUV', 'float32x2', 8],
    ['aColor', 'unorm8x4', 16],
    ['aTextureIdAndRound', 'uint16x2', 20],
  ] as const;
  const packed = need(geometry.attributes?.aPosition?.buffer, 'BatchGeometry.aPosition.buffer', 'vertex buffer');
  for (const [name, format, offset] of fields) {
    const a = geometry.attributes[name];
    if (a?.format !== format || a.stride !== 24 || a.offset !== offset || a.buffer !== packed) {
      refuse(`BatchGeometry.${name}`, a && [a.format, a.stride, a.offset], `${format} at byte ${offset} in the shared 24-byte vertex`);
    }
  }
  const data = packed.data;
  const indices = geometry.indexBuffer?.data;
  if (!(data instanceof Float32Array)) refuse('BatchGeometry vertex data', data?.constructor.name, 'Float32Array');
  if (!(indices instanceof Uint16Array || indices instanceof Uint32Array)) {
    refuse('BatchGeometry index data', indices?.constructor.name, 'Uint16Array or Uint32Array');
  }
  const { start, size, topology } = batch;
  if (topology !== 'triangle-list' || !Number.isInteger(start) || start < 0 ||
      !Number.isInteger(size) || size <= 0 || size % 3 || start + size > indices.length) {
    refuse('Batch indexed draw range', [topology, start, size], 'an in-range triangle list');
  }
  const textures = need(batch.textures?.textures, 'Batch.textures.textures', 'texture binding table');
  if (typeof batch.blendMode !== 'string') refuse('Batch.blendMode', batch.blendMode, 'blend mode');
  const bytes = new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
  const words = new Uint16Array(data.buffer, data.byteOffset, data.byteLength / 2);
  const spans: DrawSpan[] = [];
  let span: DrawSpan | undefined;
  for (let i = start; i < start + size; i++) {
    const index = indices[i];
    const at = index * 6;
    if (at + 6 > data.length) refuse('BatchGeometry vertex index', index, 'an in-range packed vertex');
    if (words[at * 2 + 10] !== 0) refuse('BatchGeometry aTextureIdAndRound.round', words[at * 2 + 10], '0');
    const id = words[at * 2 + 11];
    const page = id < batch.textures.count ? textures[id] : undefined;
    if (!page) refuse('Batch texture binding', id, 'a bound texture source');
    const { alphaMode } = page;
    if (alphaMode !== 'premultiplied-alpha' && alphaMode !== 'premultiply-alpha-on-upload') {
      refuse('TextureSource.alphaMode', alphaMode, 'premultiplied-alpha or premultiply-alpha-on-upload');
    }
    if (!span || span.page !== page) {
      if ((i - start) % 3) refuse('Batch triangle texture', id, 'one page per triangle');
      span = { vertices: [], page, pma: alphaMode === 'premultiplied-alpha', blend: batch.blendMode, clip, finish: null };
      spans.push(span);
    }
    const color = at * 4 + 16;
    span.vertices.push({
      index,
      position: point(world, data[at], data[at + 1]),
      uv: [data[at + 2], data[at + 3]],
      rgba: [bytes[color], bytes[color + 1], bytes[color + 2], bytes[color + 3]],
    });
  }
  return spans;
}

/**
 * Observe one isolated batch-only rig render. No batch element or slot display
 * object is consulted. Offscreen colour-matrix input and its composite are
 * recorded together; stencil writes are excluded from the colour draw stream.
 */
export function readBatch(renderer: unknown, stage: Container, version: string = VERSION): DrawSpan[] {
  if (version !== '8.22.0') refuse('Pixi VERSION', version, '8.22.0');
  if (!(renderer instanceof WebGLRenderer)) {
    const type = (renderer as { type?: RendererType } | null)?.type;
    refuse('Pixi renderer backend', type === undefined ? type : RendererType[type], 'WebGLRenderer');
  }
  const pipes = need(renderer.renderPipes, 'WebGLRenderer.renderPipes', 'initialized render pipes');
  const batch = need(pipes.batch, 'renderPipes.batch', 'BatcherPipe');
  const stencil = need(pipes.stencilMask, 'renderPipes.stencilMask', 'StencilMaskPipe');
  const filter = need(pipes.filter, 'renderPipes.filter', 'FilterPipe');
  const mesh = need(pipes.mesh, 'renderPipes.mesh', 'MeshPipe');
  const graphics = need(pipes.graphics, 'renderPipes.graphics', 'GraphicsPipe');
  const alphaMask = need(pipes.alphaMask, 'renderPipes.alphaMask', 'AlphaMaskPipe');
  const filterSystem = need(renderer.filter, 'WebGLRenderer.filter', 'FilterSystem');
  const methods = [
    ['BatcherPipe.execute', batch.execute], ['StencilMaskPipe.execute', stencil.execute],
    ['FilterPipe.execute', filter.execute], ['MeshPipe.execute', mesh.execute],
    ['GraphicsPipe.execute', graphics.execute], ['AlphaMaskPipe.execute', alphaMask.execute],
    ['FilterSystem.applyFilter', filterSystem.applyFilter],
  ] as const;
  for (const [name, method] of methods) {
    if (typeof method !== 'function') refuse(name, typeof method, 'function');
  }
  const globals = need(renderer.globalUniforms, 'WebGLRenderer.globalUniforms', 'GlobalUniformSystem');
  const world = () => {
    const matrix = globals.globalUniformData?.worldTransformMatrix;
    if (!(matrix instanceof Matrix)) refuse('GlobalUniformSystem.globalUniformData.worldTransformMatrix', matrix, 'Matrix');
    return matrix;
  };

  const spans: DrawSpan[] = [];
  let clip: Clip | null = null;
  let stencilWriting = false;
  let filtering: { start: number; finish: Finish | null } | null = null;
  const batchExecute = batch.execute;
  const stencilExecute = stencil.execute;
  const filterExecute = filter.execute;
  const applyFilter = filterSystem.applyFilter;
  const meshExecute = mesh.execute;
  const graphicsExecute = graphics.execute;
  const alphaMaskExecute = alphaMask.execute;

  batch.execute = function (instruction) {
    if (!stencilWriting) {
      spans.push(...readSpans(instruction, world(), clip));
    }
    batchExecute.call(this, instruction);
  };
  stencil.execute = function (instruction) {
    switch (instruction.action) {
      case 'pushMaskBegin':
        if (clip || stencilWriting) refuse('StencilMaskPipe nesting', instruction.action, 'one active polygon');
        stencilWriting = true;
        break;
      case 'pushMaskEnd':
        if (!stencilWriting) refuse('StencilMaskPipe action', instruction.action, 'pushMaskBegin first');
        clip = readClip(instruction.mask?.mask, instruction.inverse, world());
        stencilWriting = false;
        break;
      case 'popMaskBegin':
        if (!clip || stencilWriting) refuse('StencilMaskPipe action', instruction.action, 'active polygon');
        stencilWriting = true;
        break;
      case 'popMaskEnd':
        if (!clip || !stencilWriting) refuse('StencilMaskPipe action', instruction.action, 'popMaskBegin first');
        clip = null;
        stencilWriting = false;
        break;
      default:
        refuse('StencilMaskPipe action', instruction.action, 'stencil push or pop');
    }
    stencilExecute.call(this, instruction);
  };
  filter.execute = function (instruction) {
    if (instruction.action === 'pushFilter') {
      if (filtering) refuse('FilterPipe nesting', instruction.action, 'one colour matrix');
      filtering = { start: spans.length, finish: null };
      filterExecute.call(this, instruction);
    } else if (instruction.action === 'popFilter' && filtering) {
      filterExecute.call(this, instruction);
      if (!filtering.finish || spans.length === filtering.start) {
        refuse('FilterPipe composite', filtering.finish, 'submitted colour matrix and input vertices');
      }
      for (let i = filtering.start; i < spans.length; i++) spans[i].finish = filtering.finish;
      filtering = null;
    } else {
      refuse('FilterPipe action', instruction.action, 'balanced filter push and pop');
    }
  };
  filterSystem.applyFilter = function (current, input, output, clear) {
    if (!filtering || filtering.finish || !(current instanceof ColorMatrixFilter) ||
        current.alpha !== 1 || current.matrix?.length !== 20) {
      refuse('FilterSystem.applyFilter', current?.constructor.name, 'one full-strength 4x5 ColorMatrixFilter');
    }
    filtering.finish = { blend: current.blendMode, matrix: Array.from(current.matrix, Math.fround) };
    applyFilter.call(this, current, input, output, clear);
  };
  mesh.execute = () => refuse('MeshPipe.execute', 'unbatched mesh', 'packed batch');
  graphics.execute = function (instruction) {
    if (!stencilWriting) refuse('GraphicsPipe.execute', 'colour graphics draw', 'packed rig batch');
    graphicsExecute.call(this, instruction);
  };
  alphaMask.execute = () => refuse('AlphaMaskPipe.execute', 'alpha mask', 'Graphics stencil polygon');
  try {
    renderer.render({ container: stage });
    if (clip || stencilWriting || filtering) refuse('render end', 'open mask or filter', 'balanced effects');
    return spans;
  } finally {
    batch.execute = batchExecute;
    stencil.execute = stencilExecute;
    filter.execute = filterExecute;
    filterSystem.applyFilter = applyFilter;
    mesh.execute = meshExecute;
    graphics.execute = graphicsExecute;
    alphaMask.execute = alphaMaskExecute;
  }
}

/** Split multi-slot spans using only the record's index counts in draw order. */
export function mapBatchSlots(spans: readonly DrawSpan[], layout: readonly { slot: string; indexCount: number }[]) {
  const stream = spans.flatMap((span) => span.vertices.map((vertex) => ({ span, vertex })));
  let cursor = 0;
  const slots = layout.map(({ slot, indexCount }) => {
    const start = cursor;
    cursor += indexCount;
    return { slot, draws: stream.slice(start, cursor) };
  });
  return { slots, indexCount: stream.length, complete: cursor === stream.length };
}
