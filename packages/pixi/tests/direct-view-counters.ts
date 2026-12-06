import { loadModel, type ModelAssets } from '@rig-c/play';
import { Container, VERSION, WebGLRenderer, type InstructionSet, type RenderGroup } from 'pixi.js';

import { setDirectViewEnabled } from '../src/direct-view.ts';
import { PixiRig } from '../src/pixi.ts';

type RigName = 'spineboy' | 'raptor';

interface Counters {
  sceneNodes: number;
  renderables: number;
  drawCalls: number;
  uploadBytes: number;
}

const INSTANCES = 100;
const WIDTH = 900;
const HEIGHT = 640;
const WARMUP_FRAMES = 8;
const STEP = 1 / 60;

function replaceMethod(target: object, name: string, method: unknown): () => void {
  const original = Object.getOwnPropertyDescriptor(target, name);
  Object.defineProperty(target, name, { configurable: true, writable: true, value: method });
  return () => {
    if (original) Object.defineProperty(target, name, original);
    else Reflect.deleteProperty(target, name);
  };
}

// WebGL2 offsets and lengths are in elements of the supplied view. A zero
// length takes the remaining elements. DataView offsets are already bytes.
function payloadBytes(source: AllowSharedBufferSource | number | null, offset = 0, length = 0): number {
  if (source === null || typeof source === 'number') return 0;
  const stride = 'BYTES_PER_ELEMENT' in source && typeof source.BYTES_PER_ELEMENT === 'number'
    ? source.BYTES_PER_ELEMENT
    : 1;
  return length ? length * stride : source.byteLength - offset * stride;
}

function countGl(gl: WebGLRenderer['gl'], draw: () => void): Pick<Counters, 'drawCalls' | 'uploadBytes'> {
  let drawCalls = 0;
  let uploadBytes = 0;
  const restore: Array<() => void> = [];
  try {
    // Pixi forwards its WebGL 1 instancing fallback through the same names.
    for (const name of ['drawArrays', 'drawElements', 'drawArraysInstanced', 'drawElementsInstanced'] as const) {
      const native = gl[name];
      if (typeof native !== 'function') continue;
      restore.push(replaceMethod(gl, name, (...args: number[]) => {
        Reflect.apply(native, gl, args);
        drawCalls++;
      }));
    }
    const bufferData = gl.bufferData;
    const bufferSubData = gl.bufferSubData;
    restore.push(replaceMethod(gl, 'bufferData', (...args: [
      number, AllowSharedBufferSource | number | null, number, number?, number?,
    ]) => {
      Reflect.apply(bufferData, gl, args);
      uploadBytes += payloadBytes(args[1], args[3], args[4]);
    }));
    restore.push(replaceMethod(gl, 'bufferSubData', (...args: [
      number, number, AllowSharedBufferSource, number?, number?,
    ]) => {
      Reflect.apply(bufferSubData, gl, args);
      uploadBytes += payloadBytes(args[2], args[3], args[4]);
    }));
    draw();
    return { drawCalls, uploadBytes };
  } finally {
    for (const undo of restore.reverse()) undo();
  }
}

function countSceneNodes(container: Container): number {
  return container.children.reduce((count, child) => count + 1 + countSceneNodes(child), 0);
}

function rebuild(group: RenderGroup): void {
  group.structureDidChange = true;
  for (const child of group.renderGroupChildren) rebuild(child);
}

function countHostRenderables(renderer: WebGLRenderer, stage: Container): number {
  // Read the sampled pose through Pixi's real instruction collection. A
  // rebuild is necessary even when the sampled draw reused instructions.
  const group = stage.renderGroup;
  if (!group) throw new Error('DIRECT_VIEW_COUNTERS stage.renderGroup: expected an initialized render group');
  const submitted = new Set<object>();
  const restore: Array<() => void> = [];
  const pipes = Object.values(renderer.renderPipes) as Array<{
    addRenderable?: (view: object, instructions: InstructionSet) => void;
  }>;
  try {
    for (const pipe of pipes) {
      const native = pipe.addRenderable;
      if (typeof native !== 'function') continue;
      restore.push(replaceMethod(pipe, 'addRenderable', (view: object, instructions: InstructionSet) => {
        native.call(pipe, view, instructions);
        submitted.add(view);
      }));
    }
    rebuild(group);
    renderer.render({ container: stage });
    return submitted.size;
  } finally {
    for (const undo of restore.reverse()) undo();
  }
}

async function measureArm(assets: ModelAssets, rigName: RigName, direct: boolean, mutant: boolean): Promise<Counters> {
  const renderer = new WebGLRenderer();
  const stage = new Container();
  try {
    await renderer.init({
      width: WIDTH,
      height: HEIGHT,
      resolution: 1,
      antialias: false,
      backgroundAlpha: 0,
      preserveDrawingBuffer: true,
      clearBeforeRender: true,
      powerPreference: 'high-performance',
    });

    const columns = Math.ceil(Math.sqrt(INSTANCES * WIDTH / HEIGHT));
    const rows = Math.ceil(INSTANCES / columns);
    const cellWidth = (WIDTH - 120) / columns;
    const cellHeight = (HEIGHT - 100) / rows;
    const scale = (rigName === 'spineboy' ? 0.65 : 0.42) * 0.22;
    const rigs: PixiRig[] = [];
    for (let i = 0; i < INSTANCES; i++) {
      const rig = new PixiRig(assets, { ticker: null, autoUpdate: false, liveFrameChecks: false });
      stage.addChild(rig);
      rigs.push(rig);
      rig.position.set(60 + (i % columns + 0.5) * cellWidth, 80 + (Math.floor(i / columns) + 0.85) * cellHeight);
      rig.scale.set(scale);
      rig.play('walk', { loop: true });
      if (direct) setDirectViewEnabled(rig, true, renderer);
    }

    const render = () => renderer.render({ container: stage });
    const step = () => {
      for (const rig of rigs) rig.advance(STEP);
      render();
    };
    for (let frame = 0; frame < WARMUP_FRAMES; frame++) step();
    const gl = renderer.gl;
    gl.finish();
    const gpu = countGl(gl, () => {
      step();
      if (mutant) render();
    });
    gl.finish();
    const error = gl.getError();
    if (error !== gl.NO_ERROR || gl.isContextLost()) {
      throw new Error(`DIRECT_VIEW_COUNTERS ${rigName} ${direct ? 'direct' : 'current'} WebGL error ${error}`);
    }
    const counters = {
      sceneNodes: countSceneNodes(stage),
      renderables: countHostRenderables(renderer, stage),
      ...gpu,
    };
    for (const [name, value] of Object.entries(counters)) {
      if (!(value > 0)) {
        throw new Error(`DIRECT_VIEW_COUNTERS ${rigName} ${direct ? 'direct' : 'current'} ${name}: found ${value}; needed a positive sample`);
      }
    }
    return counters;
  } finally {
    try {
      stage.destroy({ children: true });
    } finally {
      if (renderer.gl) renderer.destroy();
    }
  }
}

/**
 * Bar 6: attached scene descendants, distinct objects accepted by host pipes,
 * and WebGL draw calls and buffer payload bytes during one warmed frame per arm.
 * Atlas texture loading and the instruction-collection pass are outside the sample.
 */
export async function directViewCounters(rigName: RigName, mutant = false): Promise<{ current: Counters; direct: Counters }> {
  const version = String(VERSION);
  if (version !== '8.22.0') throw new Error(`DIRECT_VIEW_COUNTERS Pixi VERSION: found ${version}; needed 8.22.0`);
  const assets = await loadModel({ modelUrl: `/bench/${rigName}/skeleton.model.json`, regions: 'none', setsUrl: null });
  try {
    const current = await measureArm(assets, rigName, false, false);
    const direct = await measureArm(assets, rigName, true, mutant);
    return { current, direct };
  } finally {
    assets.dispose();
  }
}
