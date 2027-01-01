import { fixtureModelUrl } from '@rig-c/adapters-shared/fixtures';
import { loadModel, type PosedMesh } from '@rig-c/play';
import { Texture, Ticker, WebGLRenderer } from 'pixi.js';
import { BLEND_PIXI, getLivePageTextureCount, PixiRig } from '../src/index.ts';
import {
  createDirectView, directViewCounts, isDirectViewEnabled, setDirectViewEnabled,
} from '../src/direct-view.ts';

function refusal(run: () => void): string {
  try { run(); } catch (error) { return String(error); }
  return '';
}

function loadFlex() {
  return loadModel({ modelUrl: fixtureModelUrl('flex'), regions: 'none', setsUrl: null });
}

export async function refusedSnapshot() {
  const assets = await loadFlex();
  const rig = new PixiRig(assets, { ticker: null });
  try {
    rig.play('wave');
    const before = rig.drawnFrame();
    const children = rig.children.slice();
    rig.player.advance(0.25);
    const page = before.order[0].page;
    const image = assets.pageImages.get(page)!;
    assets.pageImages.delete(page);
    const message = refusal(() => rig.draw());
    assets.pageImages.set(page, image);
    const retained = rig.drawnFrame() === before && children.length === rig.children.length &&
      children.every((child, i) => child === rig.children[i]);
    const recovered = rig.draw();
    return { message, retained, recovered: recovered !== before && rig.drawnFrame() === recovered };
  } finally { rig.destroy(); assets.dispose(); }
}

export async function tickerLifetime() {
  const assets = await loadFlex();
  class FailingTicker extends Ticker {
    override start(): void { throw new Error('START_FAILED'); }
  }
  const failed = new FailingTicker();
  failed.autoStart = true;
  const message = refusal(() => new PixiRig(assets, { ticker: failed }));
  const rollback = [failed.count, getLivePageTextureCount()];
  failed.destroy();
  const destroyedTicker = refusal(() => new PixiRig(assets, { ticker: failed }));
  const ticker = new Ticker();
  const rig = new PixiRig(assets, { ticker });
  try {
    rig.play('wave');
    rig.play('wave');
    const mounted = [ticker.count, rig.resourceCounts().retainedPages];
    ticker.destroy();
    rig.destroy();
    rig.destroy();
    return { message, destroyedTicker, rollback, mounted, destroyed: rig.destroyed,
      released: [rig.children.length, rig.resourceCounts().retainedPages, getLivePageTextureCount()] };
  } finally { rig.destroy(); assets.dispose(); }
}

export async function completion() {
  const assets = await loadFlex();
  const ticker = new Ticker();
  const rig = new PixiRig(assets, { ticker });
  try {
    rig.play('wave', { loop: false });
    const enabled = isDirectViewEnabled(rig);
    setDirectViewEnabled(rig, true);
    const optedIn = isDirectViewEnabled(rig);
    let calls = 0;
    rig.onRigEvent('complete', () => { calls++; rig.destroy(); });
    rig.advance(assets.animations.find(a => a.name === 'wave')!.duration + 0.01);
    const keys = ['time', 'current', 'timescale', 'timeScale', 'skin', 'slots', 'color', 'adjust', 'composed'] as const;
    return { calls, enabled, optedIn, after: isDirectViewEnabled(rig), listeners: ticker.count,
      destroyed: rig.destroyed, pages: rig.resourceCounts().retainedPages,
      unguarded: keys.filter(key => !refusal(() => rig[key]).includes('destroyed PixiRig')) };
  } finally { rig.destroy(); ticker.destroy(); assets.dispose(); }
}

export async function disposedRenderer() {
  const assets = await loadFlex();
  const ticker = new Ticker();
  const rig = new PixiRig(assets, { ticker });
  try {
    rig.play('wave');
    const before = rig.player.time;
    rig.renderer.dispose();
    const message = refusal(() => rig.advance(0.25));
    ticker.lastTime = 0;
    ticker.update(20);
    return { message, held: rig.player.time === before, listeners: ticker.count, pages: rig.resourceCounts().retainedPages };
  } finally { rig.destroy(); ticker.destroy(); assets.dispose(); }
}

export async function direct() {
  const host = new WebGLRenderer();
  await host.init({ width: 16, height: 16 });
  let refreshes = 0, acquisitions = 0;
  const view = createDirectView(() => { refreshes++; return false; });
  const mesh: PosedMesh = {
    slot: 'cloth', page: 'a', kind: 'mesh', z: 0, sequence: 0, pma: false, blend: 'Normal',
    vertices: [0, 0, 1, 0, 0, 1], uvs: [0, 0, 1, 0, 0, 1], triangles: [0, 1, 2], tint: [1, 1, 1, 1],
  };
  const fill = () => view.fill({ order: [mesh] }, () => { acquisitions++; return Texture.WHITE; }, BLEND_PIXI, true);
  const submit = view.onRender!;
  const updates: number[] = [];
  function step() {
    const before = view._didViewChangeTick;
    fill();
    submit(host);
    updates.push(view._didViewChangeTick - before);
  }
  try {
    fill();
    const draw = view.draws[0];
    step();
    mesh.vertices[5] = 2;
    step();
    mesh.uvs[5] = 0.3;
    step();
    step();
    mesh.tint[1] = 0.5;
    step();
    mesh.tint[3] = 0.25;
    step();
    mesh.triangles.reverse();
    step();
    step();
    const beforeRound = view._didViewChangeTick;
    view.roundPixels = true;
    submit(host);
    submit(host);
    const roundUpdates = view._didViewChangeTick - beforeRound;
    const stable = view.draws[0] === draw;
    const packed = [draw.positions[5], draw.uvs[5], draw.tint, draw.alpha, ...draw.indices];
    view.destroy();
    const before = [acquisitions, refreshes];
    const message = refusal(fill);
    submit(host);
    return { updates, roundUpdates, stable, packed, message, stale: [acquisitions - before[0], refreshes - before[1]],
      draws: view.draws.length, views: directViewCounts().views };
  } finally { view.destroy(); host.destroy(); }
}

export function directInputs() {
  const view = createDirectView(() => false);
  let acquisitions = 0;
  const mesh: PosedMesh = {
    slot: 'constructor', page: '__proto__', kind: 'mesh', z: 0, sequence: 0, pma: false, blend: 'Normal',
    vertices: [0, 0, 1, 0, 0, 1], uvs: [0, 0, 1, 0, 0, 1], triangles: [0, 1, 2], tint: [1, 1, 1, 1],
  };
  const frame = { order: [mesh] };
  const fill = (input: typeof frame) => view.fill(input, () => { acquisitions++; return Texture.WHITE; }, BLEND_PIXI, true);
  function inherited<T extends object>(value: T, key: PropertyKey): T {
    const copy = Array.isArray(value) ? value.slice() : { ...value };
    Reflect.deleteProperty(copy, key);
    return Object.setPrototypeOf(copy, value);
  }
  try {
    fill(frame);
    const tick = view._didViewChangeTick;
    const messages = [
      refusal(() => fill(inherited(frame, 'order'))),
      refusal(() => fill({ order: inherited(frame.order, 0) })),
    ];
    const check = (slot: PosedMesh) => messages.push(refusal(() => fill({ order: [slot] })));
    for (const key of ['slot', 'page', 'kind', 'blend', 'pma', 'sequence', 'vertices', 'uvs', 'triangles', 'tint']) {
      check(inherited(mesh, key));
    }
    for (const key of ['vertices', 'uvs', 'triangles', 'tint'] as const) {
      check({ ...mesh, [key]: inherited(mesh[key], 0) });
      const values = mesh[key].slice();
      values[0] = Object.create(null);
      check({ ...mesh, [key]: values });
    }
    for (const key of ['slot', 'page', 'blend']) check({ ...mesh, [key]: Object.create(null) });
    check({ ...mesh, blend: ['Normal'] } as unknown as PosedMesh);
    return { messages, acquisitions, unchanged: view._didViewChangeTick === tick };
  } finally { view.destroy(); }
}
