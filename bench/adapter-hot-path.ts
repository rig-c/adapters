import { loadModel, RigPlayer, type LiveClip, type LiveFrame, type ModelAssets, type PosedFrame } from '@rig-c/play';
import Phaser from 'phaser';
import { Group, OrthographicCamera, Scene, WebGLRenderer } from 'three';
import { PhaserRenderer } from '../packages/phaser/src/phaser.ts';
import { ThreeRenderer } from '../packages/three/src/renderer.ts';

type NumericBuffer = Int8Array | Uint8Array | Uint8ClampedArray | Int16Array | Uint16Array |
  Int32Array | Uint32Array | Float32Array | Float64Array;
type RuntimeFrame = {
  generation: number; count: number;
  drawOrder: NumericBuffer; vertices: NumericBuffer; tint: NumericBuffer;
  attachments: LiveFrame['attachments'];
};
type Frame = RuntimeFrame | PosedFrame;
type Arm = 'A1' | 'A2' | 'B';
type HostKind = 'phaser' | 'three';
type Options = { host: HostKind; baselineUrl: string; control: 'none' | 'stale-generation' };
type Adapter = { render(frame: Frame): void; dispose(): void };
type View = { adapter: Adapter; show(visible: boolean): void };
type Box = { x: number; y: number; half: number };
type Host = {
  gl: WebGLRenderingContext | WebGL2RenderingContext;
  mount(arm: Arm, assets: ModelAssets): View;
  submit(): void;
  dispose(): void;
};

const size = 256;
const tapeLength = 24;
const warmup = 24;
const samples = 48;
const timingFloorMs = 0.01;
const arms: readonly Arm[] = ['A1', 'A2', 'B'];
const sequence: readonly (readonly Arm[])[] = [
  ['A1', 'A2', 'B'], ['A2', 'B', 'A1'], ['B', 'A1', 'A2'],
  ['B', 'A2', 'A1'], ['A2', 'A1', 'B'], ['A1', 'B', 'A2'],
];
const cases = [
  { rig: 'raptor', url: '/bench/raptor/skeleton.model.json', animation: 'walk', mode: 'moving-live' },
  { rig: 'raptor', url: '/bench/raptor/skeleton.model.json', animation: 'walk', mode: 'held-live' },
  { rig: 'figure', url: '/rigs/figure/skeleton.model.json', animation: 'mask', mode: 'snapshot', coverage: 'clip' },
  { rig: 'duo', url: '/rigs/duo/skeleton.model.json', animation: 'shift', mode: 'snapshot', coverage: 'dark' },
  { rig: 'glow', url: '/rigs/glow/skeleton.model.json', animation: 'burn', mode: 'snapshot', coverage: 'Additive' },
] as const;
type Workload = typeof cases[number];

async function hostFactory(options: Options): Promise<(box: Box) => Promise<Host>> {
  if (options.host === 'phaser') {
    const baseline: { PhaserRenderer: typeof PhaserRenderer } = await import(/* @vite-ignore */ options.baselineUrl);
    if (typeof baseline.PhaserRenderer !== 'function') throw new Error('ADAPTER_204_BASELINE: expected PhaserRenderer export');
    return async (box) => {
      const { game, scene } = await new Promise<{ game: Phaser.Game; scene: Phaser.Scene }>((done, fail) => {
        const deadline = setTimeout(() => fail(new Error('ADAPTER_204_WEBGL: Phaser scene did not start')), 15_000);
        const game = new Phaser.Game({
          type: Phaser.WEBGL, width: size, height: size, transparent: true,
          audio: { noAudio: true }, banner: false,
          render: { antialias: false, antialiasGL: false, roundPixels: false, preserveDrawingBuffer: true },
          scene: {
            create(this: Phaser.Scene) {
              queueMicrotask(() => { clearTimeout(deadline); game.loop.stop(); done({ game, scene: this }); });
            },
          },
        });
      });
      const native = game.renderer as Phaser.Renderer.WebGL.WebGLRenderer;
      const scale = size / (2 * box.half);
      return {
        gl: native.gl,
        mount(arm, assets) {
          const root = scene.add.container(size / 2 - box.x * scale, size / 2 + box.y * scale);
          root.setScale(scale).setVisible(false);
          const Renderer = arm === 'B' ? PhaserRenderer : baseline.PhaserRenderer;
          return { adapter: new Renderer(root, assets), show: (visible) => root.setVisible(visible) };
        },
        submit: () => game.step(0, 0),
        dispose() { game.destroy(true); game.step(0, 0); },
      };
    };
  }
  const baseline: { ThreeRenderer: typeof ThreeRenderer } = await import(/* @vite-ignore */ options.baselineUrl);
  if (typeof baseline.ThreeRenderer !== 'function') throw new Error('ADAPTER_204_BASELINE: expected ThreeRenderer export');
  return async ({ x, y, half }) => {
    const native = new WebGLRenderer({ alpha: true, premultipliedAlpha: true, antialias: false, preserveDrawingBuffer: true });
    native.setPixelRatio(1);
    native.setSize(size, size, false);
    native.setClearColor(0, 0);
    document.body.append(native.domElement);
    const scene = new Scene();
    const camera = new OrthographicCamera(x - half, x + half, y + half, y - half, 0.1, 2000);
    camera.position.z = 1000;
    return {
      gl: native.getContext(),
      mount(arm, assets) {
        const root = new Group();
        root.visible = false;
        scene.add(root);
        const Renderer = arm === 'B' ? ThreeRenderer : baseline.ThreeRenderer;
        return { adapter: new Renderer(root, assets, native), show: (visible) => { root.visible = visible; } };
      },
      submit: () => native.render(scene, camera),
      dispose() { native.dispose(); native.forceContextLoss(); native.domElement.remove(); },
    };
  };
}

function numericBuffer(value: unknown): value is NumericBuffer {
  return ArrayBuffer.isView(value) && !(value instanceof DataView || value instanceof BigInt64Array || value instanceof BigUint64Array);
}

function copyLive(frame: LiveFrame, previousGeneration = -1): RuntimeFrame {
  const { generation, count, vertices, tint, drawOrder, attachments } = frame;
  if (!numericBuffer(vertices) || !numericBuffer(tint) || !numericBuffer(drawOrder)) {
    throw new Error('ADAPTER_204_RUNTIME: raptor/walk needs native typed drawOrder, vertices and tint');
  }
  if (!Number.isSafeInteger(generation) || generation <= previousGeneration) {
    throw new Error(`ADAPTER_204_RUNTIME: raptor/walk generation ${generation}, expected a safe integer above ${previousGeneration}`);
  }
  if (!Number.isSafeInteger(count) || count < 1 || count > drawOrder.length) {
    throw new Error(`ADAPTER_204_RUNTIME: raptor/walk count ${count}, expected 1..${drawOrder.length}`);
  }
  if (!Array.isArray(attachments)) {
    throw new Error(`ADAPTER_204_RUNTIME: raptor/walk attachments found ${typeof attachments}, expected an array`);
  }
  for (let i = 0; i < count; i++) {
    const index = drawOrder[i];
    if (!Number.isSafeInteger(index) || index < 0 || index >= attachments.length || !attachments[index]) {
      throw new Error(`ADAPTER_204_RUNTIME: raptor/walk drawOrder[${i}] = ${index}, expected an attachment index`);
    }
    const entry = attachments[index];
    if (!Number.isSafeInteger(entry.slotIndex) || entry.slotIndex < 0) {
      throw new Error(`ADAPTER_204_RUNTIME: attachment ${index} slotIndex ${entry.slotIndex}, expected a nonnegative integer`);
    }
    for (const [name, buffer, offset, length] of [
      ['vertices', vertices, entry.offset, entry.count], ['tint', tint, entry.slotIndex * 4, 4],
    ] as const) {
      if (!Number.isSafeInteger(offset) || offset < 0 || !Number.isSafeInteger(length) || length < 1 || offset + length > buffer.length) {
        throw new Error(`ADAPTER_204_RUNTIME: attachment ${index} ${name} range ${offset}+${length} must fit ${buffer.length}`);
      }
      for (let j = offset; j < offset + length; j++) {
        if (!Number.isFinite(buffer[j])) {
          throw new Error(`ADAPTER_204_RUNTIME: attachment ${index} ${name}[${j}] = ${buffer[j]}, expected finite`);
        }
      }
    }
  }
  const clips = new Map<LiveClip, LiveClip>();
  const rows = attachments.map((entry) => {
    if (entry.dark === null && entry.clip === null) return entry;
    let clip = entry.clip && clips.get(entry.clip);
    if (entry.clip && !clip) {
      clip = { ...entry.clip, polygon: Float64Array.from(entry.clip.polygon) };
      clips.set(entry.clip, clip);
    }
    return Object.freeze({ ...entry, dark: entry.dark && Float64Array.from(entry.dark), clip: clip ?? null });
  });
  return {
    generation, count,
    vertices: structuredClone(vertices), tint: structuredClone(tint), drawOrder: structuredClone(drawOrder),
    attachments: rows.every((row, index) => row === attachments[index]) ? attachments : Object.freeze(rows),
  };
}

/** Reproduce the unchecked player's reused frame object and backing arrays. */
function liveReplay() {
  let current: RuntimeFrame | undefined;
  let previous: RuntimeFrame | undefined;
  let generation = 0;
  let count = 0;
  let attachments: LiveFrame['attachments'] = [];
  const load = (source: NumericBuffer, target: NumericBuffer) => {
    if (target.constructor !== source.constructor || target.length !== source.length) {
      throw new Error('ADAPTER_204_RUNTIME: moving fixture changed the type or size of a backing buffer');
    }
    target.set(source);
  };
  return (frame: Frame): Frame => {
    if ('order' in frame) return frame;
    if (!current) {
      current = Object.freeze({
        get generation() { return generation; },
        get count() { return count; },
        get attachments() { return attachments; },
        drawOrder: structuredClone(frame.drawOrder),
        vertices: structuredClone(frame.vertices),
        tint: structuredClone(frame.tint),
      });
    } else if (previous !== frame) {
      generation++;
      load(frame.drawOrder, current.drawOrder);
      load(frame.vertices, current.vertices);
      load(frame.tint, current.tint);
    }
    count = frame.count;
    attachments = frame.attachments;
    previous = frame;
    return current;
  };
}

function capture(assets: ModelAssets, workload: Workload) {
  const isLive = workload.mode !== 'snapshot';
  const animation = assets.animations.find(({ name }) => name === workload.animation);
  if (!animation || !(animation.duration >= 0) || (isLive && !animation.duration) || !Number.isFinite(animation.duration)) {
    throw new Error(`ADAPTER_204_FIXTURE: "${workload.rig}" needs a timed "${workload.animation}" animation`);
  }
  const player = new RigPlayer(document.createElement('div'), assets, {
    mode: 'canvas', poser: isLive ? 'auto' : 'oracle', liveFrameChecks: false,
  });
  try {
    player.play(animation.name, { loop: true });
    if (isLive && player.poser !== 'runtime') throw new Error(`ADAPTER_204_RUNTIME: "${workload.rig}" found poser "${player.poser}"; expected runtime`);
    const playback: Frame[] = [];
    const snapshots: PosedFrame[] = [];
    let previousGeneration = -1;
    for (let i = 0; i < tapeLength; i++) {
      player.advance(animation.duration / tapeLength);
      if (isLive) {
        const frame = copyLive(player.liveFrame(), previousGeneration);
        playback.push(frame);
        previousGeneration = frame.generation;
      }
      const snapshot = player.posedFrame();
      if (isLive && snapshot.generation !== previousGeneration) {
        throw new Error(`ADAPTER_204_RUNTIME: frame ${i} snapshot generation ${snapshot.generation}, expected ${previousGeneration}`);
      }
      snapshots.push(snapshot);
      if (!isLive) playback.push(snapshot);
    }
    const held = workload.mode === 'held-live';
    const played = held ? snapshots.slice(0, 1) : snapshots;
    const slots = played.flatMap((frame) => frame.order);
    const meshes = slots.filter(({ kind }) => kind === 'mesh').length;
    const clipped = slots.filter(({ clip }) => clip !== undefined).length;
    const dark = slots.filter((slot) => slot.dark !== undefined).length;
    const blends = [...new Set(slots.map(({ blend }) => blend))].sort();
    if (snapshots.some(({ order }) => order.length === 0) || (isLive && !meshes)) {
      throw new Error(`ADAPTER_204_FIXTURE: "${workload.rig}" needs visible slots and the live workload needs meshes`);
    }
    if ('coverage' in workload && ((workload.coverage === 'clip' && !clipped) ||
        (workload.coverage === 'dark' && !dark) || (workload.coverage === 'Additive' && !blends.includes('Additive')))) {
      throw new Error(`ADAPTER_204_FIXTURE: "${workload.rig}" is missing "${workload.coverage}" coverage`);
    }
    let left = Infinity, right = -Infinity, bottom = Infinity, top = -Infinity;
    for (const slot of snapshots.flatMap((frame) => frame.order)) {
      const coords = slot.kind === 'mesh' ? slot.vertices : slot.corners;
      for (let i = 0; i < coords.length; i += 2) {
        left = Math.min(left, coords[i]); right = Math.max(right, coords[i]);
        bottom = Math.min(bottom, coords[i + 1]); top = Math.max(top, coords[i + 1]);
      }
    }
    const box = { x: (left + right) / 2, y: (bottom + top) / 2, half: Math.max(1, right - left, top - bottom) * 0.625 };
    if (![box.x, box.y, box.half].every(Number.isFinite)) {
      throw new Error(`ADAPTER_204_FIXTURE: "${workload.rig}" bounds ${left},${bottom}..${right},${top}, expected a finite viewport`);
    }
    const first = playback[0];
    return {
      box,
      frames: held ? [first] : playback,
      coverage: {
        animation: animation.name, poser: player.poser, meshes, regions: slots.length - meshes, clipped, dark, blends,
        pages: [...new Set(slots.map(({ page }) => page))].sort(),
        typedBuffers: 'order' in first ? null : {
          drawOrder: first.drawOrder.constructor.name,
          vertices: first.vertices.constructor.name,
          tint: first.tint.constructor.name,
        },
      },
    };
  } finally {
    player.dispose();
  }
}

function median(values: readonly number[]): number {
  const sorted = [...values];
  if (!sorted.length || !sorted.every(Number.isFinite)) {
    throw new Error('ADAPTER_204_METRIC: median needs a nonempty series of finite values');
  }
  sorted.sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  const result = sorted.length % 2 === 0 ? (sorted[mid - 1] + sorted[mid]) / 2 : sorted[mid];
  if (!Number.isFinite(result)) throw new Error(`ADAPTER_204_METRIC: median ${result}, expected finite`);
  return result;
}

const metrics = ['adapterMs', 'hostMs', 'drawWithFenceMs'] as const;
type Metric = typeof metrics[number];
type Sample = Record<Metric, number>;
type Row = { arm: Arm; p50: Sample; raw: Sample[] };

function summarize(blocks: readonly Row[][], metric: Metric) {
  if (blocks.length !== sequence.length) {
    throw new Error(`ADAPTER_204_PROTOCOL: found ${blocks.length} blocks, expected ${sequence.length}`);
  }
  const medians: Record<Arm, number[]> = { A1: [], A2: [], B: [] };
  for (const [index, order] of sequence.entries()) {
    const block = blocks[index];
    if (block?.length !== order.length || order.some((arm, i) => block[i]?.arm !== arm)) {
      throw new Error(`ADAPTER_204_PROTOCOL: block ${index} found ${block?.map(row => row?.arm)}, expected ${order}`);
    }
    for (const row of block) {
      if (row.raw?.length !== samples) {
        throw new Error(`ADAPTER_204_PROTOCOL: block ${index} ${row.arm} found ${row.raw?.length} samples, expected ${samples}`);
      }
      const value = row.p50?.[metric];
      if (!Number.isFinite(value) || value < 0) {
        throw new Error(`ADAPTER_204_METRIC: block ${index} ${row.arm} ${metric} p50 ${value}, expected finite >= 0`);
      }
      medians[row.arm].push(value);
    }
  }
  const { A1: a1, A2: a2, B: b } = medians;
  const baseline = a1.map((value, index) => (value + a2[index]) / 2);
  const baselineP50Ms = median(baseline);
  const pairedGainMs = baseline.map((value, index) => value - b[index]);
  const aaSpreadMs = Math.max(...a1.map((value, index) => Math.abs(value - a2[index])));
  const noiseMs = Math.max(aaSpreadMs, timingFloorMs);
  const gainMs = median(pairedGainMs);
  const gainPercent = baselineP50Ms > 0 ? 100 * gainMs / baselineP50Ms : null;
  if (gainPercent !== null && !Number.isFinite(gainPercent)) {
    throw new Error(`ADAPTER_204_METRIC: ${metric} gainPercent ${gainPercent}, expected finite`);
  }
  const verdict = gainMs > noiseMs ? 'improvement-above-aa' : gainMs < -noiseMs ? 'regression-above-aa' : 'within-noise';
  return {
    a1P50Ms: median(a1), a2P50Ms: median(a2), bP50Ms: median(b), baselineP50Ms, pairedGainMs,
    gainMs, gainPercent, aaSpreadMs, noiseMs, verdict,
  };
}

function measure(host: Host, views: Map<Arm, View>, frames: readonly Frame[], label: string, control: boolean) {
  if (frames.length !== 1 && frames.length !== tapeLength) {
    throw new Error(`ADAPTER_204_PROTOCOL: ${label} found ${frames.length} frames, expected 1 or ${tapeLength}`);
  }
  const { gl } = host;
  const replay = new Map(arms.map((arm) => [arm, liveReplay()] as const));
  const input = (arm: Arm, frame: Frame) => replay.get(arm)!(control && arm === 'B' ? frames[0] : frame);
  const check = (phase: string) => {
    const code = gl.getError();
    if (code !== gl.NO_ERROR) throw new Error(`ADAPTER_204_WEBGL: ${label} ${phase} found error 0x${code.toString(16)}`);
  };
  const select = (arm: Arm) => { for (const [name, view] of views) view.show(name === arm); };
  const draw = (arm: Arm, frame: Frame) => {
    views.get(arm)!.adapter.render(input(arm, frame));
    host.submit();
  };
  const pixels = new Uint8Array(size * size * 4);
  const expected = new Uint8Array(pixels.length);
  const first = frames.length > 1 && !('order' in frames[0]) ? new Uint8Array(pixels.length) : null;
  const checkStale = () => {
    if (!first || pixels.some((value, offset) => value !== first[offset])) {
      throw new Error(`ADAPTER_204_CONTROL_INVALID: ${label} stale generation in B did not reproduce frame 0`);
    }
  };
  const checkpoints = frames.length === 1 ? [0] : [0, 1, Math.floor(frames.length / 2), frames.length - 1];
  const read = () => {
    gl.readPixels(0, 0, size, size, gl.RGBA, gl.UNSIGNED_BYTE, pixels);
    check('readback');
  };
  for (const arm of arms) {
    select(arm);
    draw(arm, frames[0]);
    gl.finish();
  }
  for (const index of checkpoints) {
    select('A1');
    draw('A1', frames[index]); read(); expected.set(pixels);
    if (!expected.some((value, offset) => offset % 4 === 3 && value > 0)) {
      throw new Error(`ADAPTER_204_PARITY: ${label} frame ${index} has empty A1 output`);
    }
    if (index === 0) first?.set(expected);
    for (const arm of ['A2', 'B'] as const) {
      select(arm);
      draw(arm, frames[index]); read();
      if (control && arm === 'B' && index > 0) checkStale();
      if (pixels.some((value, offset) => value !== expected[offset])) {
        throw new Error(`ADAPTER_204_PARITY: ${label} frame ${index} differs in ${arm}`);
      }
    }
  }
  if (control) throw new Error(`ADAPTER_204_CONTROL_SURVIVED: ${label} stale generation`);
  let stalePixelsDetected = false;
  if (first) {
    // The expected buffer still holds A1 at the final moving checkpoint.
    select('B');
    draw('B', frames[0]); read();
    checkStale();
    stalePixelsDetected = pixels.some((value, offset) => value !== expected[offset]);
    if (!stalePixelsDetected) throw new Error(`ADAPTER_204_CONTROL_SURVIVED: ${label} stale generation`);
  }
  const gpu = gl.getExtension('WEBGL_debug_renderer_info');
  const context = { version: gl.getParameter(gl.VERSION), renderer: gl.getParameter(gpu?.UNMASKED_RENDERER_WEBGL ?? gl.RENDERER) };
  const blocks = sequence.map((order) => order.map((arm): Row => {
    select(arm);
    for (let i = 0; i < warmup; i++) draw(arm, frames[i % frames.length]);
    gl.finish();
    const adapter = views.get(arm)!.adapter;
    const raw: Sample[] = [];
    for (let i = 0; i < samples; i++) {
      const frame = input(arm, frames[i % frames.length]);
      const start = performance.now();
      adapter.render(frame);
      const adapterEnd = performance.now();
      host.submit();
      const hostEnd = performance.now();
      gl.finish();
      const end = performance.now();
      if (!Number.isFinite(start) || !Number.isFinite(adapterEnd) || !Number.isFinite(hostEnd) || !Number.isFinite(end) ||
          start < 0 || start > adapterEnd || adapterEnd > hostEnd || hostEnd > end) {
        throw new Error(`ADAPTER_204_TIMER: ${label} ${arm} sample ${i} found ${start},${adapterEnd},${hostEnd},${end}, expected finite monotonic timestamps`);
      }
      raw.push({ adapterMs: adapterEnd - start, hostMs: hostEnd - adapterEnd, drawWithFenceMs: end - start });
    }
    check(arm);
    return { arm, raw, p50: {
      adapterMs: median(raw.map((row) => row.adapterMs)),
      hostMs: median(raw.map((row) => row.hostMs)),
      drawWithFenceMs: median(raw.map((row) => row.drawWithFenceMs)),
    } };
  }));
  return { context, checkpoints, staleGenerationControl: stalePixelsDetected ? 'detected' : 'not-applicable', blocks, metrics: Object.fromEntries(metrics.map((metric) => [metric, summarize(blocks, metric)])) };
}

async function runAdapterHotPath(options: Options) {
  if (options?.host !== 'phaser' && options?.host !== 'three') {
    throw new Error(`ADAPTER_204_ARGS: host ${options?.host}, expected phaser or three`);
  }
  if (options.control !== 'none' && options.control !== 'stale-generation') {
    throw new Error(`ADAPTER_204_ARGS: control ${options.control}, expected none or stale-generation`);
  }
  if (typeof options.baselineUrl !== 'string' || !options.baselineUrl.trim()) {
    throw new Error('ADAPTER_204_ARGS: expected a nonempty baselineUrl');
  }
  if (!crossOriginIsolated) throw new Error('ADAPTER_204_TIMER: expected cross-origin isolation');
  const createHost = await hostFactory(options);
  const results = [];
  for (const workload of cases) {
    if (options.control !== 'none' && workload.mode !== 'moving-live') continue;
    const assets = await loadModel({ modelUrl: workload.url, regions: 'none', setsUrl: null }).catch((cause: unknown) => {
      throw new Error(`ADAPTER_204_FIXTURE: "${workload.url}" failed to load; prepare public fixtures`, { cause });
    });
    try {
      const { box, frames, coverage } = capture(assets, workload);
      const host = await createHost(box);
      const views = new Map<Arm, View>();
      try {
        for (const arm of arms) views.set(arm, host.mount(arm, assets));
        const label = `${options.host}/${workload.rig}/${workload.mode}`;
        const measurement = measure(host, views, frames, label, options.control === 'stale-generation');
        results.push({ workload, coverage, frameCount: frames.length, ...measurement });
      } finally {
        try {
          for (const view of views.values()) view.adapter.dispose();
        } finally {
          host.dispose();
        }
      }
    } finally {
      assets.dispose();
    }
  }
  return { host: options.host, size, sequence, warmup, samples, timingFloorMs, results };
}

declare global {
  interface Window { runAdapterHotPath: typeof runAdapterHotPath }
}
window.runAdapterHotPath = runAdapterHotPath;
