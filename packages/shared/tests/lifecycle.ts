import { CanvasRenderer, DomRenderer, RigPlayer, type ModelAssets } from '@rig-c/play';
import { Container, Ticker } from 'pixi.js';
import Phaser from 'phaser';
import { OrthographicCamera, Scene, WebGLRenderer } from 'three';
import { PhaserRig } from '../../phaser/src/index.ts';
import { PixiRig } from '../../pixi/src/index.ts';
import { ThreeRig } from '../../three/src/index.ts';
import { getAssets, getPixiGl } from '../../pixi/tests/probes/context.ts';
import { compositeOnBackdrop, computeFrameBounds } from '../../pixi/tests/probes/frames.ts';

type Host = 'pixi' | 'phaser' | 'three';
type Rig = PixiRig | PhaserRig | ThreeRig;
const tile = 704, width = tile * 3, height = tile;

async function open(host: Host) {
  if (host === 'pixi') {
    const gl = await getPixiGl(width, height), stage = new Container(), ticker = new Ticker();
    return {
      canvas: gl.canvas as HTMLCanvasElement,
      mount(assets: ModelAssets, x: number, y: number) {
        const rig = stage.addChild(new PixiRig(assets, { ticker }));
        rig.position.set(x, y);
        return rig;
      },
      subscriptionsOrRoots: () => ticker.count,
      flush: () => gl.render({ container: stage }),
      close() { stage.destroy({ children: true }); ticker.destroy(); gl.destroy(); },
    };
  }
  if (host === 'phaser') {
    const scene = await new Promise<Phaser.Scene>(resolve => {
      new Phaser.Game({
        type: Phaser.WEBGL, width, height, transparent: true, banner: false,
        audio: { noAudio: true },
        render: { antialias: false, antialiasGL: false, roundPixels: false, preserveDrawingBuffer: true },
        scene: { create(this: Phaser.Scene) { queueMicrotask(() => resolve(this)); } },
      });
    });
    const game = scene.game;
    game.loop.stop();
    return {
      canvas: game.canvas,
      mount(assets: ModelAssets, x: number, y: number) {
        const rig = new PhaserRig(scene, assets);
        scene.add.existing(rig);
        rig.setPosition(x, y);
        return rig;
      },
      subscriptionsOrRoots: () => ['update', 'shutdown', 'destroy'].reduce((n, k) => n + scene.sys.events.listenerCount(k), 0),
      flush: () => game.step(0, 0),
      close() { game.destroy(true); game.step(0, 0); },
    };
  }
  const gl = new WebGLRenderer({ alpha: true, antialias: false, preserveDrawingBuffer: true });
  gl.setSize(width, height);
  const scene = new Scene(), camera = new OrthographicCamera(0, width, 0, -height, 0.1, 2000);
  camera.position.z = 1000;
  return {
    canvas: gl.domElement,
    mount(assets: ModelAssets, x: number, y: number) {
      const rig = new ThreeRig(assets, { renderer: gl });
      scene.add(rig);
      rig.position.set(x, -y, 0);
      return rig;
    },
    subscriptionsOrRoots: () => scene.children.length,
    flush: () => gl.render(scene, camera),
    close() { gl.dispose(); },
  };
}

// Count only the host context, excluding the independent play reference.
function track(gl: WebGLRenderingContext) {
  const textures = new Set<WebGLTexture>(), buffers = new Set<WebGLBuffer>();
  const texture = gl.createTexture.bind(gl), buffer = gl.createBuffer.bind(gl);
  const freeTexture = gl.deleteTexture.bind(gl), freeBuffer = gl.deleteBuffer.bind(gl);
  let madeT = 0, madeB = 0, freedT = 0, freedB = 0;
  gl.createTexture = () => {
    const value = texture();
    if (value) { textures.add(value); madeT++; }
    return value;
  };
  gl.createBuffer = () => {
    const value = buffer();
    if (value) { buffers.add(value); madeB++; }
    return value;
  };
  gl.deleteTexture = value => {
    if (value && textures.delete(value)) freedT++;
    freeTexture(value);
  };
  gl.deleteBuffer = value => {
    if (value && buffers.delete(value)) freedB++;
    freeBuffer(value);
  };
  return () => ({ madeT, freedT, madeB, freedB, textures: textures.size, buffers: buffers.size });
}

// Observe registrations on the two long-lived targets during rig churn.
// Keep weak references so the probe itself cannot retain detached player roots.
function monitor(canvas: HTMLCanvasElement) {
  const nodes: WeakRef<HTMLElement>[] = [];
  let mounting = false;
  const create = document.createElement.bind(document);
  const request = window.requestAnimationFrame.bind(window);
  const cancel = window.cancelAnimationFrame.bind(window);
  const pending = new Set<number>();
  let added = 0, removed = 0, scheduled = 0, cancelled = 0;
  const restore = [window, canvas].map((target: EventTarget) => {
    const add = target.addEventListener, remove = target.removeEventListener;
    target.addEventListener = (...args) => { added++; add.apply(target, args); };
    target.removeEventListener = (...args) => { removed++; remove.apply(target, args); };
    return () => { target.addEventListener = add; target.removeEventListener = remove; };
  });
  document.createElement = (tag: string, options?: ElementCreationOptions) => {
    const element = create(tag, options);
    if (mounting && (tag === 'canvas' || tag === 'div')) nodes.push(new WeakRef(element));
    return element;
  };
  window.requestAnimationFrame = callback => {
    const id = request(time => { pending.delete(id); callback(time); });
    scheduled++; pending.add(id);
    return id;
  };
  window.cancelAnimationFrame = id => {
    if (pending.delete(id)) cancelled++;
    cancel(id);
  };
  window.detached = () => {
    const retained = nodes.map(ref => ref.deref()).filter(node => node && !node.isConnected);
    return { created: nodes.length, retained: retained.length, canvases: retained.filter(n => n instanceof HTMLCanvasElement).length };
  };
  return {
    mount<T>(make: () => T) {
      mounting = true;
      try { return make(); } finally { mounting = false; }
    },
    counts: () => ({ added, removed, scheduled, cancelled, pending: pending.size }),
    stop() {
      for (const reset of restore) reset();
      document.createElement = create;
      window.requestAnimationFrame = request;
      window.cancelAnimationFrame = cancel;
    },
  };
}

async function lifecycle(host: Host) {
  const [figure, glow] = await Promise.all([getAssets('figure'), getAssets('glow')]);
  const target = await open(host), canvas = target.canvas;
  const gl = canvas.getContext('webgl2') ?? canvas.getContext('webgl');
  if (!gl) throw new Error(host + ': missing WebGL context');
  const resources = track(gl);
  const fixtures = [figure, glow, figure].map((assets, i) => {
    const player = new RigPlayer(document.createElement('div'), assets);
    const animation = i === 1 ? 'burn' : 'walk';
    player.play(animation);
    const box = computeFrameBounds([player.posedFrame()]);
    if (box.width > tile || box.height > tile) throw new Error(animation + ': exceeds tile ' + JSON.stringify(box));
    const x = tile * i + Math.floor((tile - box.width) / 2) - box.left;
    const y = Math.floor((tile - box.height) / 2) + box.topWorld;
    const oracle = new CanvasRenderer(document.createElement('div'), assets.pageImages);
    oracle.backend = 'webgl';
    oracle.pixelRatio = 1;
    oracle.viewport = { x: tile * i - x, y: y - height, width: tile, height };
    return { assets, player, animation, oracle, x, y };
  });
  const live = new Map<number, Rig>();
  function mount(i: number) {
    const { assets, animation, player, x, y } = fixtures[i];
    const rig = watch.mount(() => target.mount(assets, x, y));
    live.set(i, rig);
    for (const p of [rig, player]) { p.play(animation); p.seek(i / 8); }
  }
  function step() {
    for (const [i, rig] of live) {
      rig.advance(1 / 32);
      fixtures[i].player.advance(1 / 32);
    }
  }
  let refused = 0;
  function remove(i: number) {
    const rig = live.get(i)!;
    live.delete(i);
    rig.destroy();
    rig.destroy();
    rig.renderer.dispose();
    for (const call of [() => rig.advance(1), () => rig.draw()]) {
      try { call(); } catch (error) {
        if (!/Rig:.*destroy/.test(String(error))) throw error;
        refused++;
        continue;
      }
      throw new Error(host + ': destroyed rig accepted work');
    }
  }
  const png = () => compositeOnBackdrop(canvas, width, height);
  function capture(name: string) {
    target.flush();
    const out = document.createElement('canvas');
    out.width = width; out.height = height;
    const ctx = out.getContext('2d')!;
    for (const [i, rig] of live) {
      const { oracle, player } = fixtures[i];
      const frame = player.posedFrame();
      if (JSON.stringify(rig.drawnFrame().order.map(s => s.slot)) !== JSON.stringify(frame.order.map(s => s.slot))) {
        throw new Error(host + ': wrong slot order in tile ' + i);
      }
      oracle.render(frame);
      if (oracle.backendActive !== 'webgl') throw new Error('Expected WebGL reference');
      ctx.drawImage(oracle.canvas, tile * i, 0);
    }
    return { name, reference: compositeOnBackdrop(out, width, height), actual: png() };
  }
  const watch = monitor(canvas);
  function sample() {
    return { ...resources(), ...watch.counts(), subscriptionsOrRoots: target.subscriptionsOrRoots(), nodes: document.querySelectorAll('*').length };
  }
  const rows = [], samples = [];
  try {
    for (let cycle = 0; cycle <= 10; cycle++) {
      [0, 1, 2].forEach(mount);
      step(); target.flush();
      if (cycle === 10) rows.push(capture('multi'));
      remove(0);
      step(); target.flush();
      if (cycle === 10) rows.push(capture('siblings'));
      mount(0); step(); target.flush();
      if (cycle === 10) rows.push(capture('remount'));
      [2, 0, 1].forEach(remove);
      target.flush();
      samples.push(sample());
    }
    const missing = png();
    const texture = gl.createTexture(), buffer = gl.createBuffer();
    const retained = () => {};
    canvas.addEventListener('webglcontextlost', retained);
    const handle = requestAnimationFrame(retained);
    const planted = sample();
    cancelAnimationFrame(handle);
    canvas.removeEventListener('webglcontextlost', retained);
    gl.deleteTexture(texture);
    gl.deleteBuffer(buffer);
    const released = sample();
    watch.stop();
    [0, 1, 2].forEach(mount);
    step(); target.flush();
    const stale = png();
    const ext = gl.getExtension('WEBGL_lose_context');
    if (ext) {
      const event = (name: string) => new Promise<void>((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error(host + ': missing ' + name)), 5000);
        canvas.addEventListener(name, () => { clearTimeout(timer); resolve(); }, { once: true });
      });
      const lost = event('webglcontextlost');
      ext.loseContext();
      await lost;
      if (!gl.isContextLost()) throw new Error('Expected lost context');
      step();
      await new Promise(resolve => setTimeout(resolve, 100));
      const restored = event('webglcontextrestored');
      ext.restoreContext();
      await restored;
      if (gl.isContextLost()) throw new Error('Expected restored context');
      step();
      rows.push(capture('restored'));
    }
    return { rows, samples, planted, released, stale, missing, refused, supported: !!ext };
  } finally {
    watch.stop();
    for (const rig of live.values()) rig.destroy();
    for (const { player, oracle } of fixtures) { player.dispose(); oracle.dispose(); }
    target.close();
  }
}

function domCycle(assets: ModelAssets) {
  const root = document.createElement('div');
  const dom = new DomRenderer(root, assets.regionImages, assets.pageImages, assets.atlasRegions);
  const player = new RigPlayer(document.createElement('div'), assets);
  player.play('walk');
  dom.render(player.posedFrame());
  const mounted = root.childElementCount;
  dom.dispose();
  player.dispose();
  return { mounted, remaining: root.childElementCount };
}

declare global {
  interface Window {
    detached: () => { created: number; retained: number; canvases: number };
    lifecycle: typeof lifecycle;
    domCycles: () => Promise<ReturnType<typeof domCycle>[]>;
  }
}
window.lifecycle = lifecycle;
window.domCycles = async () => {
  const assets = await getAssets('figure');
  return Array.from({ length: 10 }, () => domCycle(assets));
};
