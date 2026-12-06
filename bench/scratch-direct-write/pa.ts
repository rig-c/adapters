// Paired WebGL timing instrument for rig-c/adapters#138.
import { loadModel, RigPlayer, type LiveFrame, type ModelAssets } from '@rig-c/play';
import { PixiRig, PixiRenderer } from '@rig-c/pixi';
import { Container, ImageSource, VERSION, WebGLRenderer } from 'pixi.js';
import {
  AtlasAttachmentLoader, Physics, type SkeletonData, SkeletonJson, Spine, SpineTexture, TextureAtlas,
} from '../../tests/oracle/pixi-spine-bridge.ts';
import { DirectView } from './direct-view.ts';

type Skel = 'spineboy' | 'raptor';
type Control = 'none' | 'drop-view' | 'shift-views';
type Kind = 'off' | 'off-staged' | 'ours' | 'ours-plain' | 'direct' | 'direct-plain';
interface Stage { name: string; fn: (dt: number) => void }
interface Arm {
  container: Container;
  stages: Stage[];
  info: Record<string, unknown>;
  frames?: LiveFrame[];
}
interface DirectArm extends Arm {
  views: DirectView[];
}

const W = 900, H = 640;
const DT = 1 / 60;
const POSITION_TOLERANCE_PX = 0.001;
const SNAPSHOT_FRAME = 0;
const PLACE: Record<Skel, { x: number; y: number; scale: number }> = {
  spineboy: { x: 450, y: 560, scale: 0.65 },
  raptor: { x: 480, y: 560, scale: 0.42 },
};
function grid(skel: Skel, count: number) {
  const base = PLACE[skel];
  if (count === 1) return [{ ...base, phase: 0 }];
  const cols = Math.ceil(Math.sqrt(count * (W / H)));
  const rows = Math.ceil(count / cols);
  const cellW = (W - 120) / Math.max(1, cols);
  const cellH = (H - 100) / Math.max(1, rows);
  const scale = base.scale * Math.min(1, Math.max(0.22, 1.8 / Math.sqrt(count)));
  const items: Array<{ x: number; y: number; scale: number; phase: number }> = [];
  for (let i = 0; i < count; i++) {
    items.push({
      x: 60 + ((i % cols) + 0.5) * cellW,
      y: 80 + (Math.floor(i / cols) + 0.85) * cellH,
      scale,
      phase: Number(((i * 0.07) % 1.0).toFixed(4)),
    });
  }
  return items;
}

let renderer: WebGLRenderer;
async function getRenderer(): Promise<WebGLRenderer> {
  if (renderer) return renderer;
  const r = new WebGLRenderer();
  await r.init({
    width: W, height: H, resolution: 1, antialias: false, backgroundAlpha: 0,
    preserveDrawingBuffer: true, clearBeforeRender: true, powerPreference: 'high-performance',
  });
  if (typeof r.gl.getBufferSubData !== 'function') throw new Error('PA_WEBGL2_REQUIRED');
  const host = document.getElementById('bench-host');
  if (!host) throw new Error('PA_HOST_MISSING');
  host.appendChild(r.canvas);
  renderer = r;
  return r;
}

async function environment() {
  const { gl } = await getRenderer();
  const debug = gl.getExtension('WEBGL_debug_renderer_info');
  return {
    renderer: debug ? gl.getParameter(debug.UNMASKED_RENDERER_WEBGL) : gl.getParameter(gl.RENDERER),
    vendor: debug ? gl.getParameter(debug.UNMASKED_VENDOR_WEBGL) : gl.getParameter(gl.VENDOR),
    webgl: gl.getParameter(gl.VERSION),
    pixi: VERSION,
    ua: navigator.userAgent,
    isolated: crossOriginIsolated,
  };
}

async function fetchText(url: string) {
  const response = await fetch(url);
  if (!response.ok) throw new Error(`PA_FIXTURE_FETCH: ${url}: HTTP ${response.status}`);
  return response.text();
}

const officialCache = new Map<Skel, SkeletonData>();
async function official(skel: Skel): Promise<SkeletonData> {
  const hit = officialCache.get(skel);
  if (hit) return hit;
  const dir = `/bench/${skel}`;
  const [jsonText, atlasText] = await Promise.all([
    fetchText(`${dir}/${skel}-pro.json`),
    fetchText(`${dir}/${skel}.atlas`),
  ]);
  const atlas = new TextureAtlas(atlasText);
  for (const page of atlas.pages) {
    const img = new Image();
    img.src = `${dir}/${page.name}`;
    await img.decode();
    const source = new ImageSource({
      resource: img, alphaMode: page.pma ? 'premultiplied-alpha' : 'premultiply-alpha-on-upload',
      scaleMode: 'linear', addressMode: 'clamp-to-edge', autoGenerateMipmaps: false,
    });
    page.setTexture(SpineTexture.from(source));
  }
  const data = new SkeletonJson(new AtlasAttachmentLoader(atlas)).readSkeletonData(JSON.parse(jsonText));
  officialCache.set(skel, data);
  return data;
}

const modelCache = new Map<Skel, ModelAssets>();
async function model(skel: Skel): Promise<ModelAssets> {
  const hit = modelCache.get(skel);
  if (hit) return hit;
  const assets = await loadModel({ modelUrl: `/bench/${skel}/skeleton.model.json`, regions: 'none', setsUrl: null });
  modelCache.set(skel, assets);
  return assets;
}

// The staged official denominator moves Spine's lazy attachment work out of Pixi.
type OfficialStages = {
  hasNeverUpdated: boolean;
  updateSlotObjects(): void;
  onViewUpdate(): void;
  _stateChanged: boolean;
};
function officialStages(spines: Spine[]): Stage[] {
  return [
    { name: 'anim', fn: dt => {
      for (let i = 0; i < spines.length; i++) {
        const s = spines[i];
        (s as unknown as OfficialStages).hasNeverUpdated = false;
        s.state.update(dt);
        s.skeleton.update(dt);
        s.state.apply(s.skeleton);
      }
    } },
    { name: 'world+constraints', fn: () => {
      for (let i = 0; i < spines.length; i++) {
        const s = spines[i];
        s.skeletonPhysics?.applyTransformMovement?.();
        s.beforeUpdateWorldTransforms(s);
        s.skeleton.updateWorldTransform(Physics.update);
        s.afterUpdateWorldTransforms(s);
      }
    } },
    { name: 'glue', fn: () => {
      for (let i = 0; i < spines.length; i++) {
        const s = spines[i];
        const internals = s as unknown as OfficialStages;
        internals.updateSlotObjects();
        internals._stateChanged = true;
        internals.onViewUpdate();
      }
    } },
    { name: 'vertices', fn: () => {
      for (let i = 0; i < spines.length; i++) spines[i]._validateAndTransformAttachments();
    } },
  ];
}

async function makeOfficial(skel: Skel, n: number, staged: boolean): Promise<Arm> {
  const data = await official(skel);
  const container = new Container();
  const spines: Spine[] = [];
  for (const slot of grid(skel, n)) {
    const spine = new Spine({ skeletonData: data, autoUpdate: false });
    spine.position.set(slot.x, slot.y);
    spine.scale.set(slot.scale);
    spine.skeleton.setupPose();
    spine.state.setAnimation(0, 'walk', true);
    spine.update(0);
    spine.skeleton.updateWorldTransform(Physics.reset);
    if (slot.phase > 0) spine.update(slot.phase);
    spines.push(spine);
    container.addChild(spine);
  }
  const stages = staged ? officialStages(spines) : [
    { name: 'update', fn: (dt: number) => {
      for (let i = 0; i < spines.length; i++) spines[i].update(dt);
    } },
  ];
  const sk = spines[0].skeleton;
  return { container, stages, info: { bones: sk.bones.length, slots: sk.slots.length, constraints: sk.constraints.length } };
}

function plainMetadata() {
  const cache = new WeakMap<LiveFrame, LiveFrame>();
  return (live: LiveFrame): LiveFrame => {
    let hit = cache.get(live);
    if (!hit) {
      hit = Object.freeze({
        get generation() { return live.generation; },
        get count() { return live.count; },
        drawOrder: live.drawOrder, vertices: live.vertices, tint: live.tint,
        attachments: Object.freeze(live.attachments.map(a => Object.freeze({
          slot: a.slot, slotIndex: a.slotIndex, attachment: a.attachment, skin: a.skin,
          placeholder: a.placeholder, kind: a.kind, region: a.region, page: a.page,
          pma: a.pma, blend: a.blend, offset: a.offset, count: a.count, uvs: a.uvs,
          triangles: a.triangles, dark: a.dark, clip: null,
        }))),
      });
      cache.set(live, hit);
    }
    return hit;
  };
}

function liveStages(instances: { player: Pick<RigPlayer, 'advance' | 'liveFrame'> }[], frames: LiveFrame[], usePlain: boolean): Stage[] {
  const plain = plainMetadata();
  return [
    { name: 'advance', fn: dt => {
      for (let i = 0; i < instances.length; i++) instances[i].player.advance(dt);
    } },
    { name: 'liveFrame', fn: () => {
      for (let i = 0; i < instances.length; i++) {
        const live = instances[i].player.liveFrame();
        frames[i] = usePlain ? plain(live) : live;
      }
    } },
  ];
}

type CurrentDrawStages = {
  renderer: PixiRenderer;
  retainedRuntimeFrame: { capture(frame: LiveFrame, seed: () => ReturnType<RigPlayer['posedFrame']>): void };
  snapshotSeed: () => ReturnType<RigPlayer['posedFrame']>;
  lastDrawnFrame: ReturnType<RigPlayer['posedFrame']> | null;
};

function requireRuntime(player: Pick<RigPlayer, 'poser'>) {
  if (player.poser !== 'runtime') throw new Error(`PA_RUNTIME_REQUIRED: got ${player.poser}`);
}

async function makeCurrent(skel: Skel, n: number, usePlain: boolean): Promise<Arm> {
  const assets = await model(skel);
  const container = new Container();
  const rigs: PixiRig[] = [];
  const frames: LiveFrame[] = new Array(n);
  for (const slot of grid(skel, n)) {
    const rig = new PixiRig(assets, { ticker: null, autoUpdate: false, liveFrameChecks: false });
    rig.position.set(slot.x, slot.y);
    rig.scale.set(slot.scale);
    rig.play('walk', { loop: true });
    if (slot.phase > 0) rig.advance(slot.phase);
    requireRuntime(rig.player);
    rigs.push(rig);
    container.addChild(rig);
  }
  const stages: Stage[] = [
    ...liveStages(rigs, frames, usePlain),
    { name: 'adapter.render', fn: () => {
      for (let i = 0; i < rigs.length; i++) {
        (rigs[i] as unknown as CurrentDrawStages).renderer.render(frames[i]);
      }
    } },
    { name: 'adapter.retain', fn: () => {
      for (let i = 0; i < rigs.length; i++) {
        const rig = rigs[i] as unknown as CurrentDrawStages;
        rig.retainedRuntimeFrame.capture(frames[i], rig.snapshotSeed);
        rig.lastDrawnFrame = null;
      }
    } },
  ];
  return { container, stages, frames, info: { poser: rigs[0].player.poser, retain: true, plainMetadata: usePlain } };
}

async function makeDirect(skel: Skel, n: number, usePlain: boolean): Promise<DirectArm> {
  const assets = await model(skel);
  const container = new Container();
  const instances: Array<{ player: RigPlayer; view: DirectView }> = [];
  const frames: LiveFrame[] = new Array(n);
  for (const slot of grid(skel, n)) {
    const player = new RigPlayer(document.createElement('div'), assets, { mode: 'canvas', liveFrameChecks: false });
    const view = new DirectView(assets);
    view.position.set(slot.x, slot.y);
    view.scale.set(slot.scale);
    player.play('walk', { loop: true });
    requireRuntime(player);
    view.fill(player.liveFrame());
    if (slot.phase > 0) {
      player.advance(slot.phase);
      view.fill(player.liveFrame());
    }
    instances.push({ player, view });
    container.addChild(view);
  }
  container.once('destroyed', () => {
    for (const { player } of instances) player.dispose();
  });
  const stages: Stage[] = [
    ...liveStages(instances, frames, usePlain),
    { name: 'adapter.fill', fn: () => {
      for (let i = 0; i < instances.length; i++) instances[i].view.fill(frames[i]);
    } },
  ];
  return {
    container, stages, frames, views: instances.map(instance => instance.view),
    info: { poser: instances[0].player.poser, retain: false, plainMetadata: usePlain },
  };
}

const arms = new Map<string, Arm>();
const factories: Record<Kind, (skel: Skel, n: number) => Promise<Arm>> = {
  off: (skel, n) => makeOfficial(skel, n, false),
  'off-staged': (skel, n) => makeOfficial(skel, n, true),
  ours: (skel, n) => makeCurrent(skel, n, false),
  'ours-plain': (skel, n) => makeCurrent(skel, n, true),
  direct: (skel, n) => makeDirect(skel, n, false),
  'direct-plain': (skel, n) => makeDirect(skel, n, true),
};

async function setup(skel: Skel, n: number, names: string[]) {
  await getRenderer();
  for (const arm of arms.values()) arm.container.destroy({ children: true });
  arms.clear();
  const info: Record<string, Arm['info']> = {};
  for (const name of names) {
    const kind = name.replace(/#.*$/, '') as Kind;
    if (!Object.hasOwn(factories, kind)) throw new Error(`PA_UNKNOWN_ARM: ${name}`);
    const arm = await factories[kind](skel, n);
    arms.set(name, arm);
    info[name] = arm.info;
  }
  return info;
}

function getArm(name: string): Arm {
  const arm = arms.get(name);
  if (!arm) throw new Error(`PA_ARM_NOT_SETUP: ${name}`);
  return arm;
}

function frameOf(arm: Arm, acc: Float64Array): number {
  const start = performance.now();
  let t = start;
  for (let s = 0; s < arm.stages.length; s++) {
    arm.stages[s].fn(DT);
    const now = performance.now();
    acc[s] = now - t;
    t = now;
  }
  renderer.render({ container: arm.container });
  let now = performance.now();
  acc[arm.stages.length] = now - t;
  t = now;
  renderer.gl.finish();
  now = performance.now();
  acc[arm.stages.length + 1] = now - t;
  return now - start;
}

function orderAt(f: number, warmup: number, k: number, j: number): number {
  const rot = ((f % k) + k) % k;
  const reverse = (Math.floor((f + warmup) / k) % 2) === 1;
  return reverse ? (rot + k - 1 - j) % k : (rot + j) % k;
}

function run(names: string[], frames: number, warmup: number) {
  const list = names.map(getArm);
  const k = list.length;
  const per = list.map(a => ({
    stages: [...a.stages.map(s => s.name), 'pixi.render', 'gl.finish'],
    rows: [] as number[][],
    total: [] as number[],
  }));
  const scratch = list.map(a => new Float64Array(a.stages.length + 2));
  renderer.gl.finish();
  for (let f = -warmup; f < frames; f++) {
    for (let j = 0; j < k; j++) {
      const i = orderAt(f, warmup, k, j);
      const total = frameOf(list[i], scratch[i]);
      if (f >= 0) {
        per[i].rows.push(Array.from(scratch[i]));
        per[i].total.push(total);
      }
    }
  }
  return { names, frames, warmup, dt: DT, finish: true, isolated: crossOriginIsolated, per };
}

function advance(arm: Arm) {
  for (const stage of arm.stages) stage.fn(DT);
}

function untimedFrame(arm: Arm) {
  advance(arm);
  renderer.render({ container: arm.container });
  renderer.gl.finish();
}

type Method = (this: unknown, ...args: unknown[]) => unknown;
function observeMethod(target: object, key: string, before: (args: unknown[]) => void) {
  const original = Reflect.get(target, key) as Method;
  const own = Object.getOwnPropertyDescriptor(target, key);
  Object.defineProperty(target, key, {
    configurable: true, writable: true, value: function (this: unknown, ...args: unknown[]) {
      before(args);
      return original.apply(this, args);
    },
  });
  return () => {
    if (own) Object.defineProperty(target, key, own);
    else Reflect.deleteProperty(target, key);
  };
}

function bufferBytes(args: unknown[], sourceIndex: number) {
  const source = args[sourceIndex];
  if (typeof source === 'number') return { uploaded: 0, allocated: source };
  if (!(source instanceof ArrayBuffer) && !ArrayBuffer.isView(source)) return { uploaded: 0, allocated: 0 };
  const elementSize = (source as { BYTES_PER_ELEMENT?: number }).BYTES_PER_ELEMENT ?? 1;
  const offset = typeof args[3] === 'number' ? args[3] : 0;
  const length = args[4];
  const remaining = source.byteLength - offset * elementSize;
  return {
    uploaded: typeof length === 'number' && length !== 0 ? length * elementSize : remaining,
    allocated: 0,
  };
}

function counters(name: string, frames = 4) {
  const arm = getArm(name);
  const { gl, renderPipes } = renderer;
  for (let f = 0; f < 3; f++) untimedFrame(arm);
  const calls: Record<string, number> = {};
  const pipeCalls: Record<string, number> = {};
  const restore: Array<() => void> = [];
  let bytes = 0, allocated = 0, triangles = 0, draws = 0;
  try {
    const methods = new Set<string>();
    for (let proto = Object.getPrototypeOf(gl); proto !== Object.prototype; proto = Object.getPrototypeOf(proto)) {
      for (const key of Object.getOwnPropertyNames(proto)) {
        if (key !== 'constructor' && typeof Object.getOwnPropertyDescriptor(proto, key)?.value === 'function') methods.add(key);
      }
    }
    for (const key of methods) {
      restore.push(observeMethod(gl, key, args => {
        calls[key] = (calls[key] ?? 0) + 1;
        if (key === 'bufferData' || key === 'bufferSubData') {
          const size = bufferBytes(args, key === 'bufferData' ? 1 : 2);
          bytes += size.uploaded;
          allocated += size.allocated;
        }
        if (key.startsWith('draw')) {
          draws++;
          if (args[0] === gl.TRIANGLES) {
            const indexed = key.startsWith('drawElements') || key === 'drawRangeElements';
            const count = Number(args[key === 'drawRangeElements' ? 3 : indexed ? 1 : 2]);
            const instances = key.endsWith('Instanced') ? Number(args[indexed ? 4 : 3]) : 1;
            triangles += Math.floor(count / 3) * instances;
          }
        }
      }));
    }
    for (const [pipeName, pipe] of Object.entries(renderPipes)) {
      for (const key of ['addRenderable', 'updateRenderable', 'validateRenderable', 'addToBatch', 'buildStart', 'upload', 'execute']) {
        if (pipe && typeof Reflect.get(pipe, key) === 'function') {
          const label = `${pipeName}.${key}`;
          restore.push(observeMethod(pipe, key, () => { pipeCalls[label] = (pipeCalls[label] ?? 0) + 1; }));
        }
      }
    }
    for (let f = 0; f < frames; f++) untimedFrame(arm);
  } finally {
    for (const undo of restore.reverse()) undo();
  }
  let nodes = 0, renderables = 0;
  const walk = (container: Container) => {
    nodes++;
    if ('renderPipeId' in container && container.renderPipeId) renderables++;
    for (const child of container.children) walk(child);
  };
  walk(arm.container);
  const per = (counts: Record<string, number>) => Object.fromEntries(
    Object.entries(counts).sort((a, b) => b[1] - a[1]).map(([key, value]) => [key, value / frames]),
  );
  return {
    name, frames, glCallsPerFrame: per(calls), glTotalPerFrame: Object.values(calls).reduce((a, b) => a + b, 0) / frames,
    drawCallsPerFrame: draws / frames, uploadBytesPerFrame: bytes / frames, allocationBytesPerFrame: allocated / frames,
    trianglesPerFrame: triangles / frames, pipeCallsPerFrame: per(pipeCalls), sceneNodes: nodes, renderables,
    instructionSetSize: arm.container.renderGroup?.instructionSet.instructionSize ?? null,
  };
}

interface SubmittedDraw {
  indices: Uint16Array | Uint32Array;
  positions: Float32Array;
  base: number;
  stride: number;
}

// Inspect indexed draw ranges and the aPosition buffer from the active WebGL VAO.
function readDraw(gl: WebGL2RenderingContext, mode: number, count: number, type: number, offset: number): SubmittedDraw {
  if (mode !== gl.TRIANGLES || count <= 0 || count % 3 !== 0) {
    throw new Error(`PA_READBACK_TOPOLOGY: mode=${mode} count=${count}`);
  }
  if (type !== gl.UNSIGNED_SHORT && type !== gl.UNSIGNED_INT) throw new Error(`PA_READBACK_INDEX_TYPE: ${type}`);
  const indices = type === gl.UNSIGNED_SHORT ? new Uint16Array(count) : new Uint32Array(count);
  gl.getBufferSubData(gl.ELEMENT_ARRAY_BUFFER, offset, indices);
  let base = Infinity, last = -1;
  for (const index of indices) {
    base = Math.min(base, index);
    last = Math.max(last, index);
  }

  const program = gl.getParameter(gl.CURRENT_PROGRAM) as WebGLProgram | null;
  const attribute = program ? gl.getAttribLocation(program, 'aPosition') : -1;
  if (attribute < 0 || !gl.getVertexAttrib(attribute, gl.VERTEX_ATTRIB_ARRAY_ENABLED) ||
      gl.getVertexAttrib(attribute, gl.VERTEX_ATTRIB_ARRAY_SIZE) !== 2 ||
      gl.getVertexAttrib(attribute, gl.VERTEX_ATTRIB_ARRAY_TYPE) !== gl.FLOAT ||
      gl.getVertexAttrib(attribute, gl.VERTEX_ATTRIB_ARRAY_DIVISOR) !== 0) {
    throw new Error('PA_READBACK_POSITION: expected enabled float32x2 aPosition');
  }
  const strideBytes = (gl.getVertexAttrib(attribute, gl.VERTEX_ATTRIB_ARRAY_STRIDE) as number) || 8;
  const offsetBytes = gl.getVertexAttribOffset(attribute, gl.VERTEX_ATTRIB_ARRAY_POINTER);
  const buffer = gl.getVertexAttrib(attribute, gl.VERTEX_ATTRIB_ARRAY_BUFFER_BINDING) as WebGLBuffer | null;
  if (!buffer || strideBytes % 4 !== 0 || strideBytes < 8) throw new Error('PA_READBACK_POSITION_BUFFER');
  const previous = gl.getParameter(gl.COPY_READ_BUFFER_BINDING) as WebGLBuffer | null;
  const stride = strideBytes / Float32Array.BYTES_PER_ELEMENT;
  const positions = new Float32Array((last - base) * stride + 2);
  try {
    gl.bindBuffer(gl.COPY_READ_BUFFER, buffer);
    gl.getBufferSubData(gl.COPY_READ_BUFFER, offsetBytes + base * strideBytes, positions);
  } finally {
    gl.bindBuffer(gl.COPY_READ_BUFFER, previous);
  }
  const error = gl.getError();
  if (error !== gl.NO_ERROR) throw new Error(`PA_READBACK_GL_ERROR: ${error}`);
  return { indices, positions, base, stride };
}

function renderWithReadback(arm: Arm, snapshot: boolean) {
  const { gl } = renderer;
  const draws: SubmittedDraw[] = [];
  const restore = [
    observeMethod(gl, 'drawElements', ([mode, count, type, offset]) => {
      draws.push(readDraw(gl, Number(mode), Number(count), Number(type), Number(offset)));
    }),
    ...['drawArrays', 'drawArraysInstanced', 'drawElementsInstanced', 'drawRangeElements'].map(key =>
      observeMethod(gl, key, () => { throw new Error(`PA_READBACK_UNSUPPORTED_DRAW: ${key}`); })),
  ];
  try {
    renderer.render({ container: arm.container });
    gl.finish();
    return {
      draws,
      png: snapshot ? renderer.canvas.toDataURL('image/png').replace(/^data:image\/png;base64,/, '') : null,
    };
  } finally {
    for (const undo of restore.reverse()) undo();
  }
}

interface SlotLayout {
  label: string;
  region: boolean;
  indices: number;
  vertices: number;
}
function slotLayout(frames: LiveFrame[]): SlotLayout[] {
  const slots: SlotLayout[] = [];
  for (let rig = 0; rig < frames.length; rig++) {
    const frame = frames[rig];
    for (let i = 0; i < frame.count; i++) {
      const a = frame.attachments[frame.drawOrder[i]];
      if (a.kind === 'none') continue;
      const label = `rig ${rig}, slot ${a.slot}, attachment ${a.attachment}`;
      if (a.clip || a.dark || a.pma || a.blend !== 'Normal') throw new Error(`PA_READBACK_SCOPE: ${label}`);
      const region = a.kind === 'region';
      const vertices = region ? 4 : new Set(Array.from(a.triangles)).size;
      slots.push({ label, region, indices: region ? 6 : a.triangles.length, vertices });
    }
  }
  return slots;
}

function readSlots(draws: SubmittedDraw[], layout: SlotLayout[], arm: string) {
  let d = 0, start = 0;
  let previousVertex = -1;
  const slots: number[][] = [];
  for (const slot of layout) {
    if (draws[d] && start === draws[d].indices.length) {
      d++;
      start = 0;
      previousVertex = -1;
    }
    const draw = draws[d];
    if (!draw || start + slot.indices > draw.indices.length) {
      throw new Error(`PA_READBACK_INDEX_COUNT: ${arm}: ${slot.label} needs ${slot.indices} indices in draw ${d}`);
    }
    const ids = [...new Set(draw.indices.subarray(start, start + slot.indices))].sort((a, b) => a - b);
    if (ids.length !== slot.vertices || ids[0] <= previousVertex) {
      throw new Error(`PA_READBACK_VERTEX_RANGE: ${arm}: ${slot.label} expected ${slot.vertices} new vertices, found ${ids.length}`);
    }
    previousVertex = ids[ids.length - 1];
    const positions = ids.flatMap(id => {
      const index = (id - draw.base) * draw.stride;
      return [draw.positions[index], draw.positions[index + 1]];
    });
    if (!positions.every(Number.isFinite)) throw new Error(`PA_READBACK_NONFINITE: ${arm}: ${slot.label}`);
    slots.push(positions);
    start += slot.indices;
  }
  if (d !== draws.length - 1 || start !== draws[d]?.indices.length) {
    throw new Error(`PA_READBACK_EXTRA_INDICES: ${arm}: draw ${d}, offset ${start}, draws ${draws.length}`);
  }
  return slots;
}

const checksumWord = new DataView(new ArrayBuffer(4));
function hashPositions(hash: number, values: number[]) {
  for (const value of values) {
    checksumWord.setFloat32(0, value, true);
    for (let byte = 0; byte < 4; byte++) {
      hash = Math.imul(hash ^ checksumWord.getUint8(byte), 0x01000193);
    }
  }
  return hash;
}

function positionComparison(reference: SubmittedDraw[], candidate: SubmittedDraw[], layout: SlotLayout[], arm: string) {
  const draws = { current: reference.length, direct: candidate.length };
  const indices = {
    current: reference.reduce((sum, draw) => sum + draw.indices.length, 0),
    direct: candidate.reduce((sum, draw) => sum + draw.indices.length, 0),
  };
  try {
    if (layout.length === 0) throw new Error('PA_READBACK_EMPTY_LAYOUT');
    const expected = readSlots(reference, layout, 'ours');
    const actual = readSlots(candidate, layout, arm);
    let expectedHash = 0x811c9dc5, actualHash = 0x811c9dc5, comparedFloats = 0;
    let maxAbsPx = 0, mismatchedFloats = 0;
    let firstMismatch: { slot: string; component: number; current: number; direct: number } | null = null;
    for (let s = 0; s < layout.length; s++) {
      const a = expected[s];
      // Pixi Sprite packs UL, UR, BR, BL. DirectView packs BL, UL, UR, BR.
      const b = layout[s].region ? [...actual[s].slice(2), ...actual[s].slice(0, 2)] : actual[s];
      expectedHash = hashPositions(expectedHash, a);
      actualHash = hashPositions(actualHash, b);
      comparedFloats += a.length;
      for (let i = 0; i < a.length; i++) {
        const delta = Math.abs(a[i] - b[i]);
        maxAbsPx = Math.max(maxAbsPx, delta);
        if (delta <= POSITION_TOLERANCE_PX) continue;
        mismatchedFloats++;
        firstMismatch ??= { slot: layout[s].label, component: i, current: a[i], direct: b[i] };
      }
    }
    return {
      pass: mismatchedFloats === 0, draws, indices, slots: layout.length, comparedFloats, maxAbsPx,
      mismatchedFloats, firstMismatch, fnv1aFloat32LE: { current: expectedHash >>> 0, direct: actualHash >>> 0 },
    };
  } catch (error) {
    return { pass: false, draws, indices, error: String(error) };
  }
}

async function correctness(skel: Skel, n: number, names: string[], frames: number, warmup: number, control: Control) {
  await setup(skel, n, names);
  const list = names.map(getArm);
  const reference = getArm('ours');
  const candidates = names.filter(name => name === 'direct' || name === 'direct-plain');
  if (!reference.frames || candidates.length === 0) throw new Error('PA_READBACK_ARMS_REQUIRED');
  for (const name of candidates) {
    const { views } = getArm(name) as DirectArm;
    if (control === 'drop-view') views[views.length - 1].visible = false;
    if (control === 'shift-views') for (const view of views) view.x += 8;
  }

  const samples = [];
  const pngs: Record<string, string> = {};
  const inspected = new Set(['ours', ...candidates]);
  for (let f = -warmup; f < frames; f++) {
    const readbacks = new Map<string, ReturnType<typeof renderWithReadback>>();
    for (let j = 0; j < list.length; j++) {
      const i = orderAt(f, warmup, list.length, j);
      if (f < 0 || !inspected.has(names[i])) {
        untimedFrame(list[i]);
      } else {
        advance(list[i]);
        const readback = renderWithReadback(list[i], f === SNAPSHOT_FRAME);
        readbacks.set(names[i], readback);
        if (readback.png !== null) pngs[names[i]] = readback.png;
      }
    }
    if (f < 0) continue;
    const layout = slotLayout(reference.frames);
    const current = readbacks.get('ours')!;
    samples.push({
      frame: f,
      elapsedSecFromPhase: (warmup + f + 1) * DT,
      comparisons: Object.fromEntries(candidates.map(name => [
        name, positionComparison(current.draws, readbacks.get(name)!.draws, layout, name),
      ])),
    });
  }
  return { control, positionTolerancePx: POSITION_TOLERANCE_PX, snapshotFrame: SNAPSHOT_FRAME, samples, pngs };
}

const pa = { setup, environment, run, counters, correctness, ready: true };
declare global {
  interface Window { __pa: typeof pa }
}
window.__pa = pa;
