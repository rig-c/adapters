import { fixtureModelUrl } from '@rig-c/adapters-shared/fixtures';
import { loadModel, type ModelAssets, type PosedFrame } from '@rig-c/play';
import { Container, Mesh, Sprite, type WebGLRenderer } from 'pixi.js';

import { directViewCounts, setDirectViewEnabled } from '../src/direct-view.ts';
import { getLivePageTextureCount, getPageRefCount, getSharedPageSource, PixiRig } from '../src/pixi.ts';
import { mapBatchSlots, readBatch } from './batch-readback.ts';
import { createWebGL, pngOnBackdrop, viewport } from './direct-view-harness.ts';

type Case = 'clip' | 'dark' | 'skin' | 'poser';
type Route = 'direct' | 'stock';
type TimelineTarget = { name: string; timelines: Array<{ name: string; keys: unknown[] }> };
type FixtureModel = {
  slots: Array<{ name: string; setup: string | null; dark?: string }>;
  skins: Array<{ name: string; attachments: Record<string, Record<string, unknown>> }>;
  animations: Array<{ name: string; slots: TimelineTarget[]; bones: TimelineTarget[] }>;
  editorOrder: { skins: Array<{ name: string; slots: string[] }>; animations: string[] };
};

const ON = 0.25;
const OFF = 0.75;
const FLIPS = 100;
const INHERIT = 'routing-walk-inherit';
const POSITION_TOLERANCE = 1e-6;

const fixtureNames = {
  clip: 'figure/mask with keyed clip visibility',
  dark: 'duo/shift with keyed dark mesh visibility',
  skin: 'figure/walk with an alt-only clip',
  poser: 'figure/walk and routing-walk-inherit',
};

function required<T>(value: T | null | undefined, label: string): T {
  if (value == null) throw new Error(`PIXI_ROUTING_FIXTURE ${label}: required in the public recipe`);
  return value;
}

function visibility(attachment: string) {
  return { name: 'attachment', keys: [
    { time: 0, name: null }, { time: ON, name: attachment }, { time: OFF, name: null },
  ] };
}

function variant(kind: Case, model: FixtureModel) {
  if (kind === 'clip') {
    const mask = required(model.animations.find(animation => animation.name === 'mask'), 'figure/mask');
    const clip = required(mask.slots.find(slot => slot.name === 'clip'), 'figure/mask/clip');
    clip.timelines = [visibility('mask')];
  } else if (kind === 'dark') {
    const shift = required(model.animations.find(animation => animation.name === 'shift'), 'duo/shift');
    const swatch = required(model.slots.find(slot => slot.name === 'swatch'), 'duo/swatch');
    const sheet = required(model.slots.find(slot => slot.name === 'sheet'), 'duo/sheet');
    const keyedSheet = required(shift.slots.find(slot => slot.name === 'sheet'), 'duo/shift/sheet');
    // Dark is a slot property in play. Keep the ordinary swatch visible and
    // key the dark mesh attachment in and out, retaining its public rgb2 keys.
    delete swatch.dark;
    sheet.setup = null;
    shift.slots = [{ ...keyedSheet, timelines: [...keyedSheet.timelines, visibility('sheet')] }];
  } else if (kind === 'skin') {
    const base = required(model.skins.find(skin => skin.name === 'default'), 'figure/default');
    const alt = required(model.skins.find(skin => skin.name === 'alt'), 'figure/alt');
    const clip = required(model.slots.find(slot => slot.name === 'clip'), 'figure/clip');
    const altOrder = required(model.editorOrder.skins.find(skin => skin.name === 'alt'), 'figure/alt editor order');
    // Reuse the public window polygon. Only alt resolves this setup attachment.
    clip.setup = 'routing-window';
    alt.attachments.clip = { 'routing-window': required(base.attachments.clip?.window, 'figure/window clip') };
    altOrder.slots.push('clip');
  } else {
    const walk = required(model.animations.find(animation => animation.name === 'walk'), 'figure/walk');
    const inherit = structuredClone(walk);
    inherit.name = INHERIT;
    const head = required(inherit.bones.find(bone => bone.name === 'head'), 'figure/walk/head');
    // The bundled runtime refuses a keyed inherit mode for that animation;
    // the same model can still run the original walk on the runtime poser.
    head.timelines.push({ name: 'inherit', keys: [{ time: 0, inherit: 'onlyTranslation' }] });
    model.animations.push(inherit);
    model.editorOrder.animations.push(INHERIT);
  }
}

function loadFixture(kind: Case): Promise<ModelAssets> {
  return loadModel({
    modelUrl: fixtureModelUrl(kind === 'dark' ? 'duo' : 'figure'),
    regions: 'none',
    setsUrl: null,
    async fetch(input, init) {
      const response = await fetch(input, init);
      if (!response.ok) return response;
      const model = await response.json() as FixtureModel;
      variant(kind, model);
      return new Response(JSON.stringify(model));
    },
  });
}

type Step = {
  animation: string;
  time: number;
  apply: (rig: PixiRig) => void;
};

function play(animation: string): Step {
  return { animation, time: 0, apply: rig => rig.play(animation, { loop: false }) };
}

function advance(animation: string, from: number, time: number): Step {
  return { animation, time, apply: rig => rig.advance(time - from) };
}

function steps(kind: Case): Step[] {
  if (kind === 'clip' || kind === 'dark') {
    const animation = kind === 'clip' ? 'mask' : 'shift';
    return [play(animation), advance(animation, 0, ON), advance(animation, ON, OFF)];
  }
  if (kind === 'skin') {
    return [
      play('walk'), advance('walk', 0, 0.5),
      { animation: 'walk', time: 0.5, apply: rig => { rig.skin = 'alt'; } },
      advance('walk', 0.5, OFF),
      { animation: 'walk', time: OFF, apply: rig => { rig.skin = undefined; } },
    ];
  }
  return [
    play('walk'), advance('walk', 0, ON),
    play(INHERIT), advance(INHERIT, 0, ON),
    play('walk'), advance('walk', 0, OFF),
  ];
}

function stockLayout(frame: PosedFrame) {
  return frame.order.map(slot => ({ slot: slot.slot, kind: slot.kind }));
}

function children(rig: PixiRig) {
  const result = {
    total: rig.children.length,
    direct: 0,
    stock: [] as ReturnType<typeof stockLayout>,
    invalid: [] as string[],
  };
  for (const child of rig.children) {
    if (child.destroyed || !child.visible || !child.renderable) result.invalid.push(child.label);
    if (child.renderPipeId === 'rigDirect') result.direct++;
    if (child instanceof Sprite || child instanceof Mesh) {
      result.stock.push({ slot: child.label, kind: child instanceof Sprite ? 'region' : 'mesh' });
      if (child.texture.destroyed || child.texture.source.destroyed) result.invalid.push(child.label);
    }
  }
  return result;
}

function resources(assets: ModelAssets) {
  return {
    ...directViewCounts(),
    pageSources: getLivePageTextureCount(),
    pageRefs: Array.from(assets.pageImages.values(), getPageRefCount),
  };
}

function pageWitness(assets: ModelAssets) {
  return Array.from(assets.pageImages, ([name, image]) => {
    const source = getSharedPageSource(image);
    return { name, image, source };
  }).filter(page => page.source !== undefined);
}

function damagedPages(witness: ReturnType<typeof pageWitness>) {
  return witness.filter(({ source, image }) => source?.destroyed || getSharedPageSource(image) !== source)
    .map(page => page.name);
}

function maxDelta(a: readonly number[], b: readonly number[]) {
  if (a.length !== b.length) return Infinity;
  let max = 0;
  for (let i = 0; i < a.length; i++) {
    const delta = Math.abs(a[i] - b[i]);
    if (!Number.isFinite(delta)) return Infinity;
    max = Math.max(max, delta);
  }
  return max;
}

function compareBatch(baseline: ReturnType<typeof readBatch>, candidate: ReturnType<typeof readBatch>, frame: PosedFrame) {
  const indexLayout = frame.order.map(slot => ({
    slot: slot.slot, indexCount: slot.kind === 'region' ? 6 : slot.triangles.length,
  }));
  const a = mapBatchSlots(baseline, indexLayout);
  const b = mapBatchSlots(candidate, indexLayout);
  const errors = new Set<string>();
  let positionDelta = 0;
  let clipDelta = 0;
  if (!a.complete || !b.complete) errors.add('count');
  for (const [slot, { draws }] of a.slots.entries()) {
    const other = b.slots[slot].draws;
    if (draws.length !== other.length) {
      errors.add('count');
      continue;
    }
    for (const [i, { vertex, span }] of draws.entries()) {
      const target = other[i];
      if (vertex.index - draws[0].vertex.index !== target.vertex.index - other[0].vertex.index) errors.add('indices');
      positionDelta = Math.max(positionDelta, maxDelta(vertex.position, target.vertex.position));
      if (maxDelta(vertex.uv, target.vertex.uv) !== 0) errors.add('uv');
      if (maxDelta(vertex.rgba, target.vertex.rgba) !== 0) errors.add('tint');
      if (span.page !== target.span.page || span.page.destroyed || target.span.page.destroyed) errors.add('page');
      if (span.pma !== target.span.pma) errors.add('pma');
      if (span.blend !== target.span.blend) errors.add('blend');
      const clip = target.span.clip;
      if (span.clip && clip) {
        clipDelta = Math.max(clipDelta, maxDelta(span.clip.polygon, clip.polygon));
        if (span.clip.inverse !== clip.inverse) errors.add('clip');
      } else if (span.clip !== clip) errors.add('clip');
      const finish = target.span.finish;
      if (span.finish && finish) {
        if (span.finish.blend !== finish.blend || maxDelta(span.finish.matrix, finish.matrix) !== 0) errors.add('dark');
      } else if (span.finish !== finish) errors.add('dark');
    }
  }
  if (positionDelta > POSITION_TOLERANCE) errors.add('position');
  if (clipDelta > POSITION_TOLERANCE) errors.add('clip');
  return {
    errors: [...errors], positionDelta, clipDelta, baselineIndices: a.indexCount, candidateIndices: b.indexCount,
    baselineClips: baseline.filter(span => span.clip).length, candidateClips: candidate.filter(span => span.clip).length,
    baselineFinishes: baseline.filter(span => span.finish).length, candidateFinishes: candidate.filter(span => span.finish).length,
  };
}

function capture(gl: WebGLRenderer, stage: Container) {
  const batch = readBatch(gl, stage);
  return { batch, png: pngOnBackdrop(gl.canvas) };
}

function place(gl: WebGLRenderer, stages: Container[], frame: PosedFrame) {
  const bounds = viewport(frame);
  gl.resize(bounds.width, bounds.height, 1);
  for (const stage of stages) stage.position.set(-bounds.x, bounds.y + bounds.height);
}

async function withPair<T>(kind: Case, sample: (pair: {
  assets: ModelAssets;
  gl: WebGLRenderer;
  current: PixiRig;
  switched: PixiRig;
  currentStage: Container;
  switchedStage: Container;
}) => T) {
  const assets = await loadFixture(kind);
  const before = resources(assets);
  const currentStage = new Container();
  const switchedStage = new Container();
  let gl: WebGLRenderer | undefined;
  let result: T;
  try {
    gl = await createWebGL(128, 128);
    const current = currentStage.addChild(new PixiRig(assets, { ticker: null, autoUpdate: false }));
    const switched = switchedStage.addChild(new PixiRig(assets, { ticker: null, autoUpdate: false }));
    setDirectViewEnabled(switched, true, gl);
    result = sample({ assets, gl, current, switched, currentStage, switchedStage });
  } finally {
    try {
      switchedStage.destroy({ children: true });
      currentStage.destroy({ children: true });
    } finally {
      gl?.destroy();
      assets.dispose();
    }
  }
  return { before, result, after: resources(assets) };
}

async function transitions(kind: Case) {
  const { result } = await withPair(kind, ({ assets, gl, current, switched, currentStage, switchedStage }) =>
    steps(kind).map(step => {
      step.apply(current);
      const frame = current.posedFrame();
      const witness = pageWitness(assets);
      step.apply(switched);
      const immediate = children(switched);
      const damagedOnSwitch = damagedPages(witness);
      place(gl, [currentStage, switchedStage], frame);
      const baseline = capture(gl, currentStage);
      const candidate = capture(gl, switchedStage);
      return {
        step: { animation: step.animation, time: step.time },
        baselineState: { animation: current.current, time: current.time, skin: current.skin, poser: current.player.poser },
        candidateState: { animation: switched.current, time: switched.time, skin: switched.skin, poser: switched.player.poser },
        stockLayout: stockLayout(frame),
        clipSlots: frame.order.filter(slot => slot.clip).map(slot => slot.slot),
        darkSlots: frame.order.filter(slot => slot.dark).map(slot => slot.slot),
        baselineChildren: children(current), immediate, submitted: children(switched),
        watchedPages: witness.map(page => page.name),
        damagedPages: [...new Set([...damagedOnSwitch, ...damagedPages(witness)])],
        batch: compareBatch(baseline.batch, candidate.batch, frame),
        baselinePng: baseline.png, candidatePng: candidate.png,
      };
    }),
  );
  return { fixture: fixtureNames[kind], samples: result };
}

async function lifetime() {
  return withPair('clip', ({ assets, gl, current, switched, currentStage, switchedStage }) => {
    current.play('mask', { loop: false });
    current.seek(OFF);
    const keeperFrame = current.posedFrame();
    place(gl, [currentStage, switchedStage], keeperFrame);
    const keeperBatch = readBatch(gl, currentStage);
    const witness = pageWitness(assets);
    const refsWithKeeper = resources(assets);
    switched.play('mask', { loop: false });

    const sample = (route: Route, time: number) => {
      switched.seek(time);
      const state = children(switched);
      const frame = switched.posedFrame();
      const expected = route === 'direct'
        ? { total: 1, direct: 1, stock: [], invalid: [] }
        : { total: frame.order.length, direct: 0, stock: stockLayout(frame), invalid: [] };
      if (JSON.stringify(state) !== JSON.stringify(expected)) {
        throw new Error(`PIXI_ROUTING_LIFETIME ${route}@${time}: expected ${JSON.stringify(expected)}, found ${JSON.stringify(state)}`);
      }
      // Check before the host can rebuild or rebind a destroyed resource.
      const broken = damagedPages(witness);
      if (broken.length) throw new Error(`PIXI_ROUTING_LIFETIME ${route}: shared pages lost ${broken.join(', ')}`);
      gl.render({ container: switchedStage });
      const error = gl.gl.getError();
      if (error !== gl.gl.NO_ERROR) throw new Error(`PIXI_ROUTING_LIFETIME ${route}: WebGL error ${error}`);
      return { counts: resources(assets), perSlot: switched.resourceCounts() };
    };

    // Warm each route before taking its starting counts. A host pipe or an
    // inactive pool can be intentionally retained at the route boundary.
    sample('stock', ON);
    const startDirect = sample('direct', OFF);
    const startStock = sample('stock', ON);
    sample('direct', OFF);
    const drifts: Array<{ flip: number; route: Route; actual: ReturnType<typeof sample> }> = [];
    let end = startDirect;
    for (let flip = 1; flip <= FLIPS; flip++) {
      const stock = flip % 2 === 1;
      const route = stock ? 'stock' : 'direct';
      end = sample(route, stock ? ON : OFF);
      const start = stock ? startStock : startDirect;
      if (JSON.stringify(end) !== JSON.stringify(start)) drifts.push({ flip, route, actual: end });
    }

    switched.destroy();
    const afterSwitched = {
      counts: resources(assets), perSlot: switched.resourceCounts(), damagedPages: damagedPages(witness),
    };
    const keeper = compareBatch(keeperBatch, readBatch(gl, currentStage), keeperFrame);
    current.destroy();
    return {
      flips: FLIPS, startDirect, startStock, end, drifts, refsWithKeeper, afterSwitched, keeper,
      afterRigs: { counts: resources(assets), perSlot: current.resourceCounts() },
    };
  });
}

const harness = { transitions, lifetime };

declare global {
  interface Window {
    rigAdaptersRoutingHarness: typeof harness;
  }
}

window.rigAdaptersRoutingHarness = harness;
