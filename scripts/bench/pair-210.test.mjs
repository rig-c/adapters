import { expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import * as placement from '../../bench/placement.ts';

// Run the entry functions with local host doubles, without importing browser
// dependencies or replacing modules shared with other tests in this process.
function section(file, first, last) {
  const source = readFileSync(new URL(`../../bench/${file}`, import.meta.url), 'utf8');
  const start = source.indexOf(first);
  const end = source.indexOf(last, start);
  if (start < 0 || end < start) throw Error(`Missing ${file} boundary`);
  return source.slice(start, end).replaceAll('export ', '');
}
const body = new Bun.Transpiler({ loader: 'ts' }).transformSync(
  section('stage-setup.ts', 'export function validateStage(', 'export async function prepareOfficial(') +
  section('main.ts', 'export async function prepareBenchmarkStage(', 'export interface RigBenchHarness'),
);
function harness(host) {
  const bindings = { ...placement, createPoseSplitRunner: () => {}, ...host };
  return new Function(...Object.keys(bindings), `${body}
    return { runSameFramePair, runIsolatedCompletionPair, prepareBenchmarkStage };`)(...Object.values(bindings));
}

const primary = 'rig-c-pixi';
const compare = 'rig-c-pixi-compare';
const pair = [primary, compare];
const runners = {
  same: (bench, { skeleton = 'raptor', arms = pair, instances = 1, ...options }) =>
    bench.runSameFramePair(skeleton, arms, instances, { warmupFrames: 0, measuredFrames: 2, ...options }),
  isolated: (bench, { skeleton = 'raptor', arms = pair, instances = 1, warmupFrames = 0, measuredFrames = 2 }) =>
    bench.runIsolatedCompletionPair(skeleton, arms, instances, warmupFrames, measuredFrames),
};

// Refuse before touching the previous stage. Stop immediately at disposal so
// even a regressed warm-up bound cannot start an unsafe loop.
async function refused(invoke, field) {
  let disposals = 0;
  const bench = harness({ disposePreparedStage() { disposals++; throw Error('unexpected disposal'); } });
  const error = await invoke(bench).catch(reason => reason);
  expect(disposals).toBe(0);
  expect(error).toBeInstanceOf(Error);
  expect(error.message).toMatch(/^BENCH_/);
  expect(error.message).toContain(field);
}
const unsafe = Number.MAX_SAFE_INTEGER + 1;
for (const [mode, run] of Object.entries(runners)) {
  for (const [id, input, field] of [
    ['single', { arms: [primary] }, 'arms'],
    ['extra', { arms: [...pair, 'spine-pixi-v8'] }, 'arms'],
    ['sparse', { arms: [primary, ,] }, 'arms'],
    ['non-array', { arms: null }, 'arms'],
    ['skeleton', { skeleton: 'constructor' }, 'skeleton'],
    ['instances', { instances: unsafe }, 'instances'],
    ['warmup', { warmupFrames: unsafe }, 'warmupFrames'],
    ['measured', { measuredFrames: unsafe }, 'measuredFrames'],
  ]) {
    test(`RED210 pair ${mode}-${id}`, () => refused(bench => run(bench, input), field));
  }
  test(`pair ${mode} rejects duplicates and negative warm-up`, async () => {
    await refused(bench => run(bench, { arms: [primary, primary] }), 'arms');
    await refused(bench => run(bench, { warmupFrames: -1 }), mode === 'same' ? 'BENCH_SAME_FRAME' : 'BENCH_ISOLATED');
  });
}
test('RED210 pair isolated-unknown', () =>
  refused(bench => runners.isolated(bench, { arms: [primary, 'constructor'] }), 'arms'));
test('RED210 pair same-options', () =>
  refused(bench => bench.runSameFramePair('raptor', pair, 1, null), 'options'));
for (const [field, value] of [['busyArm', ''], ['busyMs', null], ['warmupFrames', null], ['measuredFrames', null]]) {
  test(`RED210 pair same-invalid-${field}`, () =>
    refused(bench => runners.same(bench, { [field]: value }), field));
}
test('pair same refuses unknown arms and nonfinite busy timing', async () => {
  await refused(bench => runners.same(bench, { arms: [primary, 'constructor'] }), 'arms');
  await refused(bench => runners.same(bench, { busyMs: Infinity }), 'busyMs');
});

// Only the rig-backed pair is needed to exercise setup, draw and disposal.
function rigHost(fail) {
  const stages = new Map();
  const state = { containers: 0, rigs: 0, queries: 0, active: false, scissor: false, draws: 0 };
  class Container {
    constructor() { state.containers++; }
    addChild() {}
    removeChildren() {}
    destroy() { state.containers--; }
  }
  class GL {
    getExtension() { return fail === 'draw' || fail === 'begin' ? { TIME_ELAPSED_EXT: 1 } : null; }
    createQuery() { state.queries++; return {}; }
    beginQuery() {
      if (fail === 'begin') throw Error('query failed');
      state.active = true;
    }
    endQuery() { state.active = false; }
    deleteQuery() { state.queries--; }
    enable() { state.scissor = true; }
    disable() { state.scissor = false; }
    clearColor() {}
    clear() {}
    scissor() {}
    finish() {}
  }
  const renderer = {
    gl: new GL(),
    resize(width) { state.width = width; },
    render() {
      state.draws++;
      if (fail === 'warm' || state.active) throw Error('draw failed');
    },
  };
  const bench = harness({
    window: {}, Container, Matrix: class {}, WebGL2RenderingContext: GL,
    getRenderer: async () => ({ renderer, counters: { reset() {}, drawCalls: 1, triangles: 1 } }),
    beginPreparation() {}, rigConstructor: () => class {},
    async getCachedRigPlayModel() {
      if (fail === 'assets') throw Error('assets failed');
      return {};
    },
    createRigInstance() {
      if (fail === 'create' && state.rigs) throw Error('creation failed');
      state.rigs++;
      return {
        drawnFrame() {}, player: { play() {}, advance() {}, posedFrame() {} }, renderer: { render() {} },
        destroy() { state.rigs--; },
      };
    },
    storePreparedStage: stage => stages.set(stage.arm, stage),
    getPreparedStage: arm => stages.get(arm),
    async disposePreparedStage() {
      for (const stage of stages.values()) stage.dispose();
      stages.clear();
      if (fail === 'dispose' && state.width) throw Error('disposal failed');
    },
    checkHalves: () => [], quantile: values => values[0],
  });
  return { bench, state };
}
for (const [mode, run] of Object.entries(runners)) {
  test(`pair ${mode} preserves both arms, warm-up and alternating order`, async () => {
    const { bench, state } = rigHost();
    const result = await run(bench, { warmupFrames: 1 });
    expect(result.frames.map(row => row.order)).toEqual([pair, [compare, primary]]);
    expect(result.frames.map(row => row.arms.map(sample => sample.arm))).toEqual([pair, pair]);
    // One setup draw, one warm-up and two measured draws per arm.
    expect(state.draws).toBe(8);
    expect(state.rigs).toBe(0);
    expect(state.containers).toBe(0);
  });
  test(`RED210 pair ${mode}-snapshot`, async () => {
    const { bench } = rigHost();
    const arms = [...pair];
    const pending = run(bench, { arms });
    arms.reverse();
    expect((await pending).frames[0].order).toEqual(pair);
  });
}
for (const [fail, reason] of [['assets', 'assets failed'], ['create', 'creation failed'], ['warm', 'draw failed']]) {
  test(`RED210 pair dispose-${fail}`, async () => {
    const { bench, state } = rigHost(fail);
    await expect(bench.prepareBenchmarkStage('raptor', primary, 2, 1)).rejects.toThrow(reason);
    expect(state.rigs).toBe(0);
    expect(state.containers).toBe(0);
  });
}
for (const [fail, reason] of [['begin', 'query failed'], ['draw', 'draw failed']]) {
  test(`RED210 pair dispose-query-${fail}`, async () => {
    const { bench, state } = rigHost(fail);
    await expect(runners.same(bench, {})).rejects.toThrow(reason);
    expect(state.active).toBe(false);
    expect(state.queries).toBe(0);
  });
}
test('RED210 pair dispose-scissor', async () => {
  const { bench, state } = rigHost('draw');
  await expect(runners.same(bench, {})).rejects.toThrow('draw failed');
  expect(state.scissor).toBe(false);
});
test('RED210 pair dispose-viewport', async () => {
  const { bench, state } = rigHost('dispose');
  await expect(runners.same(bench, {})).rejects.toThrow('disposal failed');
  expect(state.width).toBe(placement.CANVAS_WIDTH);
});
