import { fixtureModelUrl } from '@rig-c/adapters-shared/fixtures';
import { CanvasRenderer, loadModel, type ModelAssets, type PosedFrame } from '@rig-c/play';
import { CanvasRenderer as PixiCanvasRenderer, Container, Matrix, Mesh, RendererType, Sprite, type BLEND_MODES, type Texture, VERSION, WebGLRenderer } from 'pixi.js';

import { assertDirectRenderer, directViewCounts, setDirectViewEnabled } from '../src/direct-view.ts';
import { getLivePageTextureCount, getPageRefCount, getSharedPageSource, PixiRig, readMeshScreenVertices, readSpriteScreenCorners } from '../src/pixi.ts';
import { mapBatchSlots, readBatch } from './batch-readback.ts';
import { directViewCounters } from './direct-view-counters.ts';

type Spans = ReturnType<typeof readBatch>;
type Mutant = 'drop-attachment' | 'stale-position' | 'wrong-blend' | 'swap-page';
type SampleOptions = { rigName: string; animation?: string; time: number; pma?: boolean; mixedBlends?: boolean; mutant?: Mutant };

const POSITION_TOLERANCE = 1e-6;
const REGION_INDICES = [0, 1, 2, 0, 2, 3];
// Packed order UL, UR, BR, BL; the record stores BL, UL, UR, BR.
const REGION_CORNERS = [1, 2, 3, 0];
const BLENDS = { Normal: 'normal', Additive: 'add', Multiply: 'multiply', Screen: 'screen' };
const BACKDROP = '#14161a';

const assetsCache = new Map<string, Promise<ModelAssets>>();
function getAssets(name: string, pma = false, mixedBlends = false): Promise<ModelAssets> {
  const key = `${name}/${pma}/${mixedBlends}`;
  let pending = assetsCache.get(key);
  if (!pending) {
    pending = loadModel({
      modelUrl: fixtureModelUrl(name), regions: 'none', setsUrl: null,
      // The controlled variants keep the public fixture geometry. PMA also
      // replaces the source images with byte-premultiplied twins.
      fetch: pma || mixedBlends ? async (input, init) => {
        const response = await fetch(input, init);
        if (!response.ok) return response;
        const model = await response.json() as {
          pages: Array<{ pma: boolean }>;
          slots: Array<{ name: string; blend?: string }>;
        };
        if (pma) for (const page of model.pages) page.pma = true;
        if (mixedBlends) {
          for (const slot of model.slots) {
            if (slot.name === 'halo') slot.blend = 'normal';
            if (slot.name === 'body') slot.blend = 'multiply';
            if (slot.name === 'core') slot.blend = 'screen';
          }
        }
        return new Response(JSON.stringify(model), { headers: { 'Content-Type': 'application/json' } });
      } : undefined,
    }).then(async (assets) => {
      if (pma) for (const [name, image] of assets.pageImages) {
        assets.pageImages.set(name, await premultipliedImage(image));
      }
      return assets;
    });
    assetsCache.set(key, pending);
  }
  return pending;
}

function word(value: number): Uint8Array<ArrayBuffer> {
  const bytes = new Uint8Array(4);
  new DataView(bytes.buffer).setUint32(0, value);
  return bytes;
}

function pngChunk(name: string, data: Uint8Array<ArrayBuffer>): Uint8Array<ArrayBuffer> {
  const chunk = new Uint8Array(data.length + 12);
  chunk.set(word(data.length));
  chunk.set(new TextEncoder().encode(name), 4);
  chunk.set(data, 8);
  let crc = 0xffffffff;
  for (const byte of chunk.subarray(4, chunk.length - 4)) {
    crc ^= byte;
    for (let bit = 0; bit < 8; bit++) crc = (crc >>> 1) ^ (crc & 1 ? 0xedb88320 : 0);
  }
  chunk.set(word(crc ^ 0xffffffff), chunk.length - 4);
  return chunk;
}

async function premultipliedImage(source: HTMLImageElement): Promise<HTMLImageElement> {
  const { naturalWidth: width, naturalHeight: height } = source;
  const { canvas, ctx } = canvas2d(width, height);
  ctx.drawImage(source, 0, 0);
  const rgba = ctx.getImageData(0, 0, width, height).data;
  // Canvas PNG encoding would unpremultiply. Encode RGBA scanlines directly.
  const stride = width * 4 + 1;
  const raw = new Uint8Array(stride * height);
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    const src = (y * width + x) * 4;
    const dst = y * stride + 1 + x * 4;
    const alpha = rgba[src + 3];
    for (let i = 0; i < 3; i++) raw[dst + i] = Math.round(rgba[src + i] * alpha / 255);
    raw[dst + 3] = alpha;
  }
  canvas.width = 0;
  const compressed = new Blob([raw]).stream().pipeThrough(new CompressionStream('deflate'));
  const header = new Uint8Array(13);
  header.set(word(width), 0);
  header.set(word(height), 4);
  header.set([8, 6, 0, 0, 0], 8);
  const url = URL.createObjectURL(new Blob([
    new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]), pngChunk('IHDR', header),
    pngChunk('IDAT', new Uint8Array(await new Response(compressed).arrayBuffer())),
    pngChunk('IEND', new Uint8Array(0)),
  ], { type: 'image/png' }));
  try {
    const twin = new Image();
    twin.src = url;
    await twin.decode();
    return twin;
  } finally {
    URL.revokeObjectURL(url);
  }
}

function canvas2d(width: number, height: number) {
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  if (!ctx) throw new Error('DIRECT_EVIDENCE_CANVAS: expected a 2D context');
  return { canvas, ctx };
}

export function pngOnBackdrop(source: HTMLCanvasElement) {
  const { canvas, ctx } = canvas2d(source.width, source.height);
  ctx.fillStyle = BACKDROP;
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.drawImage(source, 0, 0);
  return canvas.toDataURL('image/png').split(',')[1];
}

export function viewport(frame: PosedFrame) {
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (const slot of frame.order) {
    const points = slot.kind === 'region' ? slot.corners : slot.vertices;
    for (let i = 0; i < points.length; i += 2) {
      minX = Math.min(minX, points[i]); maxX = Math.max(maxX, points[i]);
      minY = Math.min(minY, points[i + 1]); maxY = Math.max(maxY, points[i + 1]);
    }
  }
  if (!Number.isFinite(minX + minY + maxX + maxY)) throw new Error('DIRECT_EVIDENCE_POSE: expected finite, nonempty bounds');
  const x = Math.floor(minX) - 16;
  const y = Math.floor(minY) - 16;
  return { x, y, width: Math.ceil(maxX) + 16 - x, height: Math.ceil(maxY) + 16 - y };
}

function canvasPicture(frame: PosedFrame, assets: ModelAssets, bounds: ReturnType<typeof viewport>) {
  const reference = new CanvasRenderer(document.createElement('div'), assets.pageImages);
  try {
    reference.backend = 'webgl';
    reference.pixelRatio = 1;
    reference.viewport = bounds;
    reference.render(frame);
    return { png: pngOnBackdrop(reference.canvas), backend: reference.backendActive };
  } finally {
    reference.dispose();
  }
}

export async function createWebGL(width: number, height: number) {
  const renderer = new WebGLRenderer();
  await renderer.init({ width, height, resolution: 1, antialias: false,
    backgroundAlpha: 0, preserveDrawingBuffer: true, clearBeforeRender: true });
  return renderer;
}

let gl: WebGLRenderer | undefined;
async function getWebGL(width: number, height: number) {
  if (!gl) gl = await createWebGL(width, height);
  else gl.resize(width, height, 1);
  return gl;
}

function makeRig(stage: Container, assets: ModelAssets, poser: 'auto' | 'oracle' = 'auto') {
  return stage.addChild(new PixiRig(assets, { ticker: null, autoUpdate: false, poser }));
}

function playSeek(rig: PixiRig, animation: string, time: number) {
  rig.play(animation, { loop: false });
  rig.seek(time);
}

function point(matrix: Matrix, x: number, y: number) {
  return [matrix.a * x + matrix.c * y + matrix.tx, matrix.b * x + matrix.d * y + matrix.ty];
}

function validate(spans: Spans, frame: PosedFrame, assets: ModelAssets, world: Matrix, host?: Matrix) {
  const indexFor = (slot: PosedFrame['order'][number]) => slot.kind === 'region' ? REGION_INDICES : slot.triangles;
  const mapped = mapBatchSlots(spans, frame.order.map(slot => ({ slot: slot.slot, indexCount: indexFor(slot).length })));
  const errors = new Set<string>();
  let maxPositionDelta = 0;
  if (!mapped.complete) errors.add('count');
  for (const [i, slot] of frame.order.entries()) {
    const indices = indexFor(slot);
    const coords = slot.kind === 'region' ? slot.corners : slot.vertices;
    const rgba = [...slot.tint.slice(0, 3).map(c => Math.round(c * 255)), Math.trunc(slot.tint[3] * 255)];
    const { draws } = mapped.slots[i];
    const offset = draws.length ? draws[0].vertex.index - indices[0] : 0;
    if (draws.length !== indices.length) errors.add('count');
    for (const [j, { vertex, span }] of draws.entries()) {
      const index = indices[j];
      if (vertex.index !== offset + index) errors.add('indices');
      const at = (slot.kind === 'region' ? REGION_CORNERS[index] : index) * 2;
      const localX = Math.fround(coords[at]), localY = -Math.fround(coords[at + 1]);
      const packed = host ? point(host, localX, localY) : [localX, localY];
      const [x, y] = point(world, Math.fround(packed[0]), Math.fround(packed[1]));
      const delta = Math.max(Math.abs(x - vertex.position[0]), Math.abs(y - vertex.position[1]));
      maxPositionDelta = Math.max(maxPositionDelta, delta);
      if (!(delta <= POSITION_TOLERANCE)) errors.add('position');
      if (vertex.uv[0] !== Math.fround(slot.uvs[at]) || vertex.uv[1] !== Math.fround(slot.uvs[at + 1])) errors.add('uv');
      if (rgba.some((c, k) => c !== vertex.rgba[k])) errors.add('tint');
      if (span.page.resource !== assets.pageImages.get(slot.page)) errors.add('page');
      if (span.pma !== slot.pma) errors.add('pma');
      if (span.blend !== BLENDS[slot.blend]) errors.add('blend');
      if (span.clip || span.finish) errors.add('effect');
    }
  }
  return { errors: [...errors], maxPositionDelta, indices: mapped.indexCount, spans: spans.length };
}

function compare(direct: Spans, baseline: Spans) {
  const flatten = (spans: Spans) => spans.flatMap(span => span.vertices.map(vertex => ({ span, vertex })));
  const a = flatten(direct), b = flatten(baseline);
  const errors = new Set<string>();
  let maxPositionDelta = 0;
  if (a.length !== b.length) errors.add('count');
  for (let i = 0; i < Math.min(a.length, b.length); i++) {
    const { vertex: va, span: sa } = a[i];
    const { vertex: vb, span: sb } = b[i];
    const delta = Math.max(...va.position.map((v, j) => Math.abs(v - vb.position[j])));
    maxPositionDelta = Math.max(maxPositionDelta, delta);
    if (!(delta <= POSITION_TOLERANCE)) errors.add('position');
    if (va.uv.some((v, j) => v !== vb.uv[j])) errors.add('uv');
    if (va.rgba.some((v, j) => v !== vb.rgba[j])) errors.add('tint');
    if (sa.blend !== sb.blend) errors.add('blend');
    if (sa.page !== sb.page) errors.add('page');
    if (sa.pma !== sb.pma) errors.add('pma');
    if (sa.clip || sa.finish || sb.clip || sb.finish) errors.add('effect');
  }
  return { errors: [...errors], maxPositionDelta, noMoreSpans: direct.length <= baseline.length };
}

function read(renderer: WebGLRenderer, stage: Container) {
  const geometry = renderer.geometry;
  const draw = geometry.draw;
  let draws = 0;
  geometry.draw = function (...args) {
    draws++;
    return draw.apply(this, args);
  };
  try {
    return { spans: readBatch(renderer, stage), draws };
  } finally {
    geometry.draw = draw;
  }
}

function children(rig: PixiRig) {
  return rig.children.filter(child => child instanceof Sprite || child instanceof Mesh).length;
}

// Patch only the candidate view's CPU submission. The stock renderer,
// recorded pose, and shared texture sources are left intact.
interface MutableDraw {
  readonly positions: Float32Array;
  texture: Texture;
  blendMode: BLEND_MODES;
}
interface MutableDirectView {
  draws: MutableDraw[];
  layout: number;
  onViewUpdate(): void;
}

function directView(rig: PixiRig): MutableDirectView {
  const view = rig.children.find(child => child.renderPipeId === 'rigDirect') as (Container & MutableDirectView) | undefined;
  if (!view || !Array.isArray(view.draws) || typeof view.layout !== 'number' || typeof view.onViewUpdate !== 'function') {
    throw new Error('DIRECT_EVIDENCE_VIEW: expected the rigDirect view with writable draw data');
  }
  return view;
}

function plant(view: MutableDirectView, mutant: Mutant, stale: MutableDraw[] | undefined) {
  const { draws } = view;
  if (mutant === 'drop-attachment') {
    if (draws.length < 2) throw new Error('DIRECT_EVIDENCE_PLANT: drop needs two attachments');
    draws.splice(Math.floor(draws.length / 2), 1);
  } else if (mutant === 'stale-position') {
    let planted = 0;
    for (let i = 0; i < draws.length; i++) {
      const earlier = stale?.[i], current = draws[i];
      if (!earlier || earlier.texture !== current.texture || earlier.positions.length !== current.positions.length ||
          !earlier.positions.some((value, j) => current.positions[j] !== value)) continue;
      current.positions.set(earlier.positions);
      planted++;
    }
    if (!planted) throw new Error('DIRECT_EVIDENCE_PLANT: stale position needs a different compatible pose');
  } else if (mutant === 'wrong-blend') {
    const target = draws.find(draw => draw.blendMode === 'add');
    if (!target) throw new Error('DIRECT_EVIDENCE_PLANT: blend needs an additive attachment');
    target.blendMode = 'normal';
  } else {
    const a = draws[0];
    const b = draws.find(draw => draw.texture.source !== a?.texture.source);
    if (!a || !b) throw new Error('DIRECT_EVIDENCE_PLANT: swap needs two distinct pages');
    [a.texture, b.texture] = [b.texture, a.texture];
  }
  view.layout++;
  view.onViewUpdate();
}

async function sample(options: SampleOptions) {
  const assets = await getAssets(options.rigName, options.pma, options.mixedBlends);
  const animation = options.animation ?? assets.animations[0].name;
  const defaultStage = new Container();
  const directStage = new Container();
  const baseline = makeRig(defaultStage, assets);
  try {
    playSeek(baseline, animation, options.time);
    const frame = baseline.posedFrame();
    const coverage = {
      poser: baseline.player.poser,
      slots: frame.order.length,
      regions: frame.order.filter(slot => slot.kind === 'region').length,
      meshes: frame.order.filter(slot => slot.kind === 'mesh').length,
      pages: new Set(frame.order.map(slot => slot.page)).size,
      blends: [...new Set(frame.order.map(slot => slot.blend))],
      clips: frame.order.filter(slot => Boolean(slot.clip)).length,
      darks: frame.order.filter(slot => Boolean(slot.dark)).length,
      premultiplied: frame.order.filter(slot => slot.pma).length,
    };
    // Determine eligibility from the input and poser, never from a render
    // exception or from the candidate's outputs.
    if (coverage.clips || coverage.darks || coverage.poser !== 'runtime') {
      return { kind: 'ineligible' as const, coverage, animation };
    }

    const before = directViewCounts();
    const direct = makeRig(directStage, assets);
    playSeek(direct, animation, 0);
    const initiallyDefault = children(direct);
    const bounds = viewport(frame);
    const renderer = await getWebGL(bounds.width, bounds.height);
    setDirectViewEnabled(direct, true, renderer);
    direct.play(animation, { loop: false });
    const stale = options.mutant === 'stale-position'
      ? directView(direct).draws.map(draw => ({ ...draw, positions: draw.positions.slice() })) : undefined;
    direct.seek(options.time);
    if (options.mutant) plant(directView(direct), options.mutant, stale);

    const viewX = -bounds.x, viewY = bounds.y + bounds.height;
    defaultStage.position.set(viewX, viewY);
    directStage.position.set(viewX, viewY);
    const world = defaultStage.getGlobalTransform();
    const reference = read(renderer, defaultStage);
    const currentPng = pngOnBackdrop(renderer.canvas);
    const candidate = read(renderer, directStage);
    const pixi = pngOnBackdrop(renderer.canvas);
    const canvas = canvasPicture(frame, assets, bounds);

    // Bake no transform into the record. Instead, apply the same nonidentity
    // global transform to each render group and check both indexed streams.
    const transform = new Matrix(0.87, 0.23, -0.14, 1.12, viewX + 0.25, viewY - 0.5);
    defaultStage.setFromMatrix(transform);
    directStage.setFromMatrix(transform);
    // The tiny public fixture also tests the rig's nonidentity transform
    // *inside* the packed batch, with exactly representable coefficients.
    const host = options.rigName === 'turned' ? new Matrix(2, 0, 0, 0.5, 4, -2) : undefined;
    if (host) {
      baseline.setFromMatrix(host);
      direct.setFromMatrix(host);
    }
    const worldTransformed = defaultStage.getGlobalTransform();
    const referenceTransformed = read(renderer, defaultStage);
    const candidateTransformed = read(renderer, directStage);
    return {
      kind: 'sample' as const, coverage, animation, initiallyDefault, directChildren: children(direct),
      viewsAdded: directViewCounts().views - before.views,
      indexed: {
        default: validate(reference.spans, frame, assets, world),
        direct: validate(candidate.spans, frame, assets, world),
        pair: compare(candidate.spans, reference.spans),
        defaultDraws: reference.draws,
        directDraws: candidate.draws,
      },
      transformed: {
        default: validate(referenceTransformed.spans, frame, assets, worldTransformed, host),
        direct: validate(candidateTransformed.spans, frame, assets, worldTransformed, host),
        pair: compare(candidateTransformed.spans, referenceTransformed.spans),
        defaultDraws: referenceTransformed.draws,
        directDraws: candidateTransformed.draws,
        matrix: [worldTransformed.a, worldTransformed.b, worldTransformed.c,
          worldTransformed.d, worldTransformed.tx, worldTransformed.ty],
      },
      canvasBackend: canvas.backend, canvasPng: canvas.png, currentPng, directPng: pixi,
    };
  } finally {
    directStage.destroy({ children: true });
    defaultStage.destroy({ children: true });
  }
}

function resources() {
  return { ...directViewCounts(), pages: getLivePageTextureCount() };
}

async function defaultPipeFootprint() {
  const assets = await getAssets('walk');
  const renderer = await createWebGL(128, 128);
  const stage = new Container();
  const directPipe = () => typeof Reflect.get(renderer.renderPipes, 'rigDirect');
  try {
    const afterInit = directPipe();
    const rig = makeRig(stage, assets);
    playSeek(rig, 'walk', 0.5);
    const submitted = read(renderer, stage);
    return { afterInit, afterDefaultDraw: directPipe(), draws: submitted.draws };
  } finally {
    try {
      stage.destroy({ children: true });
    } finally {
      renderer.destroy();
    }
  }
}

async function lifecycle(leak: boolean) {
  const assets = await getAssets('walk');
  const countsBefore = resources();
  const renderer = await createWebGL(128, 128);
  const ready = resources();
  const stage = new Container();
  const keeper = makeRig(stage, assets);
  const anchor = makeRig(stage, assets);
  let held: PixiRig | undefined;
  let rendererDestroyed = false;
  try {
    playSeek(keeper, 'walk', 0.5);
    const page = assets.pageImages.get(keeper.posedFrame().order[0].page);
    if (!page) throw new Error('DIRECT_EVIDENCE_PAGE: expected the keeper’s first page');
    const source = getSharedPageSource(page);
    const defaultChildren = children(keeper);
    setDirectViewEnabled(anchor, true, renderer);
    playSeek(anchor, 'walk', 0.5);
    renderer.render({ container: stage });
    const anchored = resources();
    const refs = getPageRefCount(page);
    const failures: number[] = [];
    let peaks = anchored;
    let peakRefs = refs;
    let isolated = true;
    for (let i = 0; i < 100; i++) {
      held = makeRig(stage, assets);
      setDirectViewEnabled(held, true, renderer);
      playSeek(held, 'walk', 0.5);
      renderer.render({ container: stage });
      const active = resources();
      peaks = { views: Math.max(peaks.views, active.views), pipes: Math.max(peaks.pipes, active.pipes),
        pages: Math.max(peaks.pages, active.pages) };
      peakRefs = Math.max(peakRefs, getPageRefCount(page));
      if (!leak || i < 99) {
        held.destroy();
        held = undefined;
      }
      const current = resources();
      if (current.views !== anchored.views || current.pipes !== anchored.pipes || current.pages !== anchored.pages ||
          getPageRefCount(page) !== refs) failures.push(i);
      isolated &&= children(keeper) === defaultChildren && getSharedPageSource(page) === source &&
        source !== undefined && !source.destroyed;
    }
    held?.destroy();
    held = undefined;
    anchor.destroy();
    const afterAnchor = resources();
    const keeperRefs = getPageRefCount(page);
    const keeperIntact = children(keeper) === defaultChildren && getSharedPageSource(page) === source;
    keeper.destroy();
    const afterRigs = resources();
    stage.destroy({ children: true });
    rendererDestroyed = true;
    renderer.destroy();
    return { cycles: 100, countsBefore, ready, anchored, peaks, afterAnchor, afterRigs, after: resources(), refs,
      peakRefs, keeperRefs, failures, isolated, keeperIntact, defaultChildren };
  } finally {
    held?.destroy();
    if (!stage.destroyed) stage.destroy({ children: true });
    if (!rendererDestroyed) renderer.destroy();
  }
}

function waitEvent(canvas: HTMLCanvasElement, event: 'webglcontextlost' | 'webglcontextrestored') {
  return new Promise<void>((resolve, reject) => {
    const onEvent = (received: Event) => {
      if (event === 'webglcontextlost') received.preventDefault();
      clearTimeout(timeout);
      resolve();
    };
    const timeout = window.setTimeout(() => {
      canvas.removeEventListener(event, onEvent);
      reject(new Error(`DIRECT_EVIDENCE_CONTEXT: no ${event} event`));
    }, 8_000);
    canvas.addEventListener(event, onEvent, { once: true });
  });
}

async function contextRestore(stale: boolean) {
  const assets = await getAssets('flex');
  const stage = new Container();
  const rig = makeRig(stage, assets);
  const nextStage = new Container();
  const next = makeRig(nextStage, assets);
  let renderer: WebGLRenderer | undefined;
  try {
    playSeek(next, 'wave', 0.5);
    const expected = next.posedFrame();
    const bounds = viewport(expected);
    renderer = await createWebGL(bounds.width, bounds.height);
    const context = renderer.gl.getExtension('WEBGL_lose_context');
    if (!context) return { status: 'SKIP' as const, reason: 'WEBGL_lose_context unavailable' };
    document.body.appendChild(renderer.canvas);
    stage.position.set(-bounds.x, bounds.y + bounds.height);
    nextStage.position.copyFrom(stage.position);
    setDirectViewEnabled(rig, true, renderer);
    playSeek(rig, 'wave', 0);
    const initial = read(renderer, stage);
    const lostEvent = waitEvent(renderer.canvas, 'webglcontextlost');
    const restoredEvent = waitEvent(renderer.canvas, 'webglcontextrestored');
    // Pixi schedules the real extension restore after the loss event dispatch.
    renderer.context.forceContextLoss();
    await lostEvent;
    const lost = renderer.gl.isContextLost();
    await restoredEvent;
    const restored = !renderer.gl.isContextLost();
    if (!stale) rig.seek(0.5);
    const first = read(renderer, stage);
    const directPng = pngOnBackdrop(renderer.canvas);
    const reference = read(renderer, nextStage);
    const baselinePng = pngOnBackdrop(renderer.canvas);
    const world = stage.getGlobalTransform();
    return {
      status: 'observed' as const, lost, restored, directChildren: children(rig),
      initial: validate(initial.spans, expected, assets, world),
      next: validate(first.spans, expected, assets, world),
      pair: compare(first.spans, reference.spans), directPng, baselinePng,
    };
  } finally {
    nextStage.destroy({ children: true });
    stage.destroy({ children: true });
    if (renderer) {
      renderer.canvas.remove();
      renderer.destroy();
    }
  }
}

type Change = 'skin' | 'filter' | 'off-on-off';
async function reconfigure(change: Change, plantOmission: boolean) {
  const rigName = change === 'skin' ? 'figure' : 'walk';
  const assets = await getAssets(rigName);
  const directStage = new Container(), defaultStage = new Container();
  const direct = makeRig(directStage, assets), baseline = makeRig(defaultStage, assets);
  try {
    playSeek(baseline, 'walk', 0.5);
    playSeek(direct, 'walk', 0.5);
    const renderer = await getWebGL(256, 256);
    const before = resources();
    const record = (stage: Container) => read(renderer, stage).spans;
    const initial = record(directStage);
    const initialChildren = children(direct);
    const beforeSlots = baseline.posedFrame().order.map(slot => slot.slot);
    setDirectViewEnabled(direct, true, renderer);
    direct.seek(0.5);
    const enabled = resources();
    const onChildren = children(direct);
    const on = compare(record(directStage), initial);
    if (change === 'skin') {
      baseline.skin = 'alt';
      if (!plantOmission) direct.skin = 'alt';
    } else if (change === 'filter') {
      const filter = beforeSlots.slice(0, 2);
      baseline.slots = filter;
      if (!plantOmission) direct.slots = filter;
    } else {
      if (!plantOmission) setDirectViewEnabled(direct, false);
      // The next submit must actually switch back to the default renderer.
      direct.seek(0.5);
    }
    const expected = baseline.posedFrame();
    const candidate = record(directStage);
    const pair = compare(candidate, record(defaultStage));
    return {
      before, enabled, after: resources(), initialChildren, onChildren, finalChildren: children(direct),
      beforeSlots, afterSlots: expected.order.map(slot => slot.slot), poser: direct.player.poser, on, pair,
      final: validate(candidate, expected, assets, directStage.getGlobalTransform()),
    };
  } finally {
    defaultStage.destroy({ children: true });
    directStage.destroy({ children: true });
  }
}

type Refusal = 'clip' | 'dark' | 'oracle' | 'backend' | 'version';
function refusal(kind: 'backend' | 'version', bypass: boolean) {
  const type = kind === 'backend' && !bypass ? RendererType.WEBGPU : RendererType.WEBGL;
  const version = kind === 'version' && !bypass ? '8.21.0' : VERSION;
  let message = '';
  try { assertDirectRenderer(type, version); }
  catch (error) { message = error instanceof Error ? error.message : String(error); }
  return { message, found: kind === 'backend' ? RendererType[type] : version };
}

function stockChildren(rig: PixiRig) {
  return rig.children.map(child => {
    if (!(child instanceof Sprite || child instanceof Mesh)) return { unexpected: child.renderPipeId };
    return {
      slot: child.label,
      points: child instanceof Sprite ? readSpriteScreenCorners(child) : readMeshScreenVertices(child),
      tint: child.tint,
      alpha: child.alpha,
      blend: child.blendMode,
      pma: child.texture.source.alphaMode,
    };
  });
}

async function fallback(kind: Refusal) {
  const name = kind === 'clip' ? 'figure' : kind === 'dark' ? 'duo' : 'turned';
  const assets = await getAssets(name);
  const animation = kind === 'clip' ? 'mask' : assets.animations[0].name;
  const referenceStage = new Container(), candidateStage = new Container();
  const poser = kind === 'oracle' ? 'oracle' : 'auto';
  const reference = makeRig(referenceStage, assets, poser);
  const candidate = makeRig(candidateStage, assets, poser);
  const host = kind === 'backend' ? new PixiCanvasRenderer() : new WebGLRenderer();
  try {
    playSeek(reference, animation, 0.5);
    const frame = reference.posedFrame();
    const bounds = viewport(frame);
    await host.init({ width: bounds.width, height: bounds.height, resolution: 1, backgroundAlpha: 0,
      preserveDrawingBuffer: true, clearBeforeRender: true, antialias: false });
    referenceStage.position.set(-bounds.x, bounds.y + bounds.height);
    candidateStage.position.copyFrom(referenceStage.position);
    const webgl = host instanceof WebGLRenderer && kind !== 'version' ? host : null;
    function capture(stage: Container) {
      const spans = webgl ? readBatch(webgl, stage) : null;
      if (!webgl) host.render({ container: stage });
      const batch = spans?.map(({ page, ...span }) => ({
        ...span, page: [...assets.pageImages].find(([, image]) => image === page.resource)?.[0] ?? '<unknown>',
      }));
      return { batch, picture: pngOnBackdrop(host.canvas) };
    }
    const expected = capture(referenceStage);
    const before = resources();
    setDirectViewEnabled(candidate, true, host, kind === 'version' ? '8.21.0' : VERSION);
    playSeek(candidate, animation, 0.5);
    const actual = capture(candidateStage);
    return {
      name, animation, time: 0.5, poser: candidate.player.poser,
      clip: frame.order.some(slot => slot.clip !== undefined),
      dark: frame.order.some(slot => slot.dark !== undefined),
      expected, actual, before, after: resources(),
      slots: frame.order.map(slot => slot.slot),
      referenceChildren: stockChildren(reference),
      candidateChildren: stockChildren(candidate),
    };
  } finally {
    candidateStage.destroy({ children: true });
    referenceStage.destroy({ children: true });
    host.destroy();
  }
}

async function lossRouting() {
  const assets = await getAssets('flex');
  const referenceStage = new Container(), candidateStage = new Container();
  const reference = makeRig(referenceStage, assets);
  const candidate = makeRig(candidateStage, assets);
  let host: WebGLRenderer | undefined;
  try {
    playSeek(reference, 'wave', 0.5);
    const bounds = viewport(reference.posedFrame());
    host = await createWebGL(bounds.width, bounds.height);
    if (!host.gl.getExtension('WEBGL_lose_context')) {
      return { status: 'SKIP' as const, reason: 'WEBGL_lose_context unavailable' };
    }
    document.body.appendChild(host.canvas);
    referenceStage.position.set(-bounds.x, bounds.y + bounds.height);
    candidateStage.position.copyFrom(referenceStage.position);
    setDirectViewEnabled(candidate, true, host);
    playSeek(candidate, 'wave', 0);
    reference.seek(0);
    const renderer = host;
    function capture(time: number) {
      const expected = read(renderer, referenceStage).spans;
      const referencePng = pngOnBackdrop(renderer.canvas);
      const actual = read(renderer, candidateStage).spans;
      return {
        time, pair: compare(actual, expected), indices: actual.reduce((n, span) => n + span.vertices.length, 0),
        referencePng, candidatePng: pngOnBackdrop(renderer.canvas),
        children: candidate.children.map(child => child.renderPipeId),
      };
    }
    const initial = capture(0);
    const lost = waitEvent(host.canvas, 'webglcontextlost');
    const restored = waitEvent(host.canvas, 'webglcontextrestored');
    host.context.forceContextLoss();
    await lost;
    reference.advance(0.25);
    candidate.advance(0.25);
    const duringLoss = {
      time: 0.25, contextLost: host.gl.isContextLost(),
      referenceChildren: stockChildren(reference), candidateChildren: stockChildren(candidate),
      evidence: 'not available: WebGL context is lost',
    };
    await restored;
    reference.advance(0.25);
    candidate.advance(0.25);
    return { status: 'observed' as const, initial, duringLoss, restored: capture(0.5) };
  } finally {
    candidateStage.destroy({ children: true });
    referenceStage.destroy({ children: true });
    host?.canvas.remove();
    host?.destroy();
  }
}

const harness = { sample, defaultPipeFootprint, lifecycle, contextRestore, reconfigure, refusal, directViewCounters,
  fallback, lossRouting };
declare global {
  interface Window {
    rigAdaptersDirectViewHarness: typeof harness;
  }
}
window.rigAdaptersDirectViewHarness = harness;
