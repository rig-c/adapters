import { expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';

// Keep the browser bindings and clock local to each probe. Exercise the same
// functions on both revisions without importing engines or patching Bun modules.
function harness(file, names) {
  const source = readFileSync(new URL(`../../bench/${file}.ts`, import.meta.url), 'utf8');
  const body = source.replace(/^import [^;]+;/gm, '').replace(/^export /gm, '');
  const js = new Bun.Transpiler({ loader: 'ts' }).transformSync(body);
  return bindings => new Function(...Object.keys(bindings), `"use strict";\n${js}\nreturn { ${names} };`)(...Object.values(bindings));
}

const hot = harness('adapter-hot-path', 'runAdapterHotPath, capture, copyLive, liveReplay, median, summarize, measure, sequence');
const checks = harness('checks', 'checkCorrectness, measureLoadToFirstFrame, checkDrawCallMutants');
const { runAdapterHotPath, copyLive, liveReplay, median, summarize, sequence } = hot({ window: {}, crossOriginIsolated: false });

for (const [field, value] of [['host', 'constructor'], ['control', 'stale'], ['baselineUrl', ' ']]) {
  test(`RED210 hot option-${field}`, async () => {
    const options = { host: 'three', control: 'none', baselineUrl: 'baseline.ts', [field]: value };
    await expect(runAdapterHotPath(options)).rejects.toThrow(new RegExp(`ADAPTER_204_ARGS:.*${field}`));
  });
}
test('hot valid options reach the isolation gate before loading a host', async () => {
  await expect(runAdapterHotPath({ host: 'three', control: 'none', baselineUrl: 'baseline.ts' }))
    .rejects.toThrow('ADAPTER_204_TIMER');
});

function live(generation) {
  return {
    generation, count: 1, drawOrder: new Int32Array([0]), vertices: new Float32Array([generation, 0]),
    tint: new Float32Array([1, 1, 1, 1]),
    attachments: [{ slotIndex: 0, offset: 0, count: 2, dark: null, clip: null }],
  };
}

for (const [field, value] of [['generation', NaN], ['count', 2], ['drawOrder', new Int32Array([-1])],
  ['vertices', new Float32Array([0, NaN])], ['tint', new Float32Array([1, 1, 1, Infinity])]]) {
  test(`RED210 hot live-${field}`, () => {
    expect(() => copyLive({ ...live(1), [field]: value })).toThrow(new RegExp(`ADAPTER_204_RUNTIME:.*${field}`));
  });
}
test('RED210 hot live-range', () => {
  expect(() => copyLive({ ...live(1), vertices: new Float32Array(1) })).toThrow(/ADAPTER_204_RUNTIME:.*vertices range/);
});
test('RED210 hot live-slot-index', () => {
  const frame = live(1);
  frame.tint = new Float32Array(8);
  frame.attachments[0].slotIndex = 0.25;
  expect(() => copyLive(frame)).toThrow(/ADAPTER_204_RUNTIME:.*slotIndex/);
});
test('RED210 hot live-table', () => {
  expect(() => copyLive({ ...live(1), attachments: null })).toThrow(/ADAPTER_204_RUNTIME:.*attachments/);
});
test('hot spare buffer capacity does not describe visible draws', () => {
  const frame = { ...live(1), vertices: new Float32Array([1, 2, NaN]), drawOrder: new Int32Array([0, -1]) };
  expect(copyLive(frame).count).toBe(1);
});

function tape({ step = 1, lag = 0, x = 1 } = {}) {
  class RigPlayer {
    poser = 'runtime';
    generation = 1;
    play() {}
    advance() { this.generation += step; }
    liveFrame() { return live(this.generation); }
    posedFrame() {
      return { generation: this.generation - lag, order: [{ kind: 'mesh', vertices: [x, 0, 2, 1], blend: 'Normal', page: 'a' }] };
    }
    dispose() {}
  }
  const { capture } = hot({ window: {}, document: { createElement() {} }, RigPlayer });
  return capture({ animations: [{ name: 'walk', duration: 1 }] }, { rig: 'raptor', animation: 'walk', mode: 'moving-live' });
}

test('RED210 hot repeated-generation', () => {
  expect(() => tape({ step: 0 })).toThrow(/ADAPTER_204_RUNTIME:.*generation/);
});
test('RED210 hot stale-snapshot', () => {
  expect(() => tape({ lag: 1 })).toThrow(/ADAPTER_204_RUNTIME:.*snapshot generation/);
});
test('RED210 hot viewport', () => {
  expect(() => tape({ x: NaN })).toThrow(/ADAPTER_204_FIXTURE:.*finite viewport/);
});
test('hot replay reuses the held object and updates its buffers on a new pose', () => {
  const { frames } = tape();
  const replay = liveReplay();
  const first = replay(frames[0]);
  const generation = first.generation;
  const buffer = first.vertices;
  expect(replay(frames[0])).toBe(first);
  expect(first.generation).toBe(generation);
  expect(replay(frames[1])).toBe(first);
  expect(first.generation).toBe(generation + 1);
  expect(first.vertices).toBe(buffer);
  expect(buffer[0]).toBe(frames[1].vertices[0]);
});

function blocks(a1 = 1, a2 = 1, b = 1) {
  const values = { A1: a1, A2: a2, B: b };
  return sequence.map(order => order.map(arm => {
    const p50 = { adapterMs: values[arm] };
    return { arm, p50, raw: Array(48).fill({ ...p50 }) };
  }));
}

test('RED210 hot empty-median', () => {
  expect(() => median([])).toThrow('ADAPTER_204_METRIC');
});
test('RED210 hot invalid-median', () => {
  for (const series of [[0, NaN], [0, Infinity], Array(2), [Number.MAX_VALUE, Number.MAX_VALUE]]) {
    expect(() => median(series)).toThrow('ADAPTER_204_METRIC');
  }
});
test('RED210 hot incomplete-blocks', () => {
  expect(() => summarize(blocks().slice(1), 'adapterMs')).toThrow('ADAPTER_204_PROTOCOL');
});
test('RED210 hot wrong-order', () => {
  const rows = blocks();
  rows[0].reverse();
  expect(() => summarize(rows, 'adapterMs')).toThrow('ADAPTER_204_PROTOCOL');
});
test('RED210 hot short-block', () => {
  const rows = blocks();
  rows[2][1].raw.pop();
  expect(() => summarize(rows, 'adapterMs')).toThrow(/ADAPTER_204_PROTOCOL:.*47 samples/);
});
test('RED210 hot invalid-p50', () => {
  for (const value of [NaN, Infinity, -1]) {
    const rows = blocks();
    rows[0][0].p50.adapterMs = value;
    expect(() => summarize(rows, 'adapterMs')).toThrow(/ADAPTER_204_METRIC:.*adapterMs/);
  }
});
test('RED210 hot gain-overflow', () => {
  expect(() => summarize(blocks(Number.MIN_VALUE, Number.MIN_VALUE, 1), 'adapterMs')).toThrow(/ADAPTER_204_METRIC:.*gainPercent/);
});
test('hot gains must strictly exceed the paired spread and timer floor', () => {
  const result = (...args) => summarize(blocks(...args), 'adapterMs');
  expect(result(0, 0, 0.01)).toMatchObject({ gainPercent: null, verdict: 'within-noise' });
  expect(result(3, 1, 0).verdict).toBe('within-noise');
  expect(result(2, 2, 1).verdict).toBe('improvement-above-aa');
  expect(result(2, 2, 3).verdict).toBe('regression-above-aa');
});

// A single synthetic pixel identifies the pose. No real clock, host or GL.
function sample({ ticks = [], constant = false, corrupt = false, control = false, length = 24 } = {}) {
  let reads = 0, pixel = 0, drawsB = 0;
  const { measure } = hot({ window: {}, performance: { now: () => { const i = reads++; return ticks[i] ?? i; } } });
  const views = new Map(['A1', 'A2', 'B'].map(arm => [arm, {
    show() {},
    adapter: { render(frame) {
      pixel = constant ? 1 : frame.vertices[0];
      // B primes once, then visits checkpoints 0, 1, 12, 23 before replaying 0.
      if (arm === 'B' && ++drawsB === (control ? 3 : 6) && corrupt) pixel = 200;
    } },
  }]));
  const gl = {
    NO_ERROR: 0, getError: () => 0, getParameter: () => 'synthetic', getExtension() {}, finish() {},
    readPixels(x, y, w, h, format, type, out) { out[0] = pixel; out[3] = 255; },
  };
  return measure({ gl, submit() {} }, views, Array.from({ length }, (_, i) => live(i)), 'moving', control);
}

test('RED210 hot short-tape', () => {
  expect(() => sample({ length: 23 })).toThrow(/ADAPTER_204_PROTOCOL:.*23 frames/);
});
test('hot held tape skips the moving-only control', () => {
  expect(sample({ length: 1 }).staleGenerationControl).toBe('not-applicable');
});
test('RED210 hot stale-wrong-pose', () => {
  expect(() => sample({ corrupt: true })).toThrow(/ADAPTER_204_CONTROL_INVALID:.*frame 0/);
});
test('RED210 hot forced-wrong-pose', () => {
  expect(() => sample({ control: true, corrupt: true })).toThrow(/ADAPTER_204_CONTROL_INVALID:.*frame 0/);
});
test('RED210 hot stale-survived', () => {
  expect(() => sample({ control: true, constant: true })).toThrow('ADAPTER_204_CONTROL_SURVIVED');
});
test('RED210 hot raw-timer', () => {
  for (const ticks of [[0, NaN, 2, 3], [0, 1, 2, Infinity], [0, 1, 3, 2]]) {
    expect(() => sample({ ticks })).toThrow(/ADAPTER_204_TIMER:.*sample 0/);
  }
});
test('hot moving parity detects a genuine stale pose and rejects an insensitive fixture', () => {
  const result = sample();
  expect(result.staleGenerationControl).toBe('detected');
  expect(result.checkpoints).toEqual([0, 1, 12, 23]);
  expect(result.blocks.map(block => block.map(row => row.arm))).toEqual(sequence);
  expect(result.blocks[0][0].raw).toHaveLength(48);
  expect(() => sample({ control: true })).toThrow(/ADAPTER_204_PARITY:.*frame 1 differs in B/);
  expect(() => sample({ constant: true })).toThrow('ADAPTER_204_CONTROL_SURVIVED');
});

const diff = {
  wholeCanvasMae: 2, contentUnionMae: 6, badRatio: 0.005, contentMismatch: 0.02,
  maxDelta: 10, bad: 0, rawBad: 0, contentA: 5001, contentB: 5001, contentUnion: 5001,
};

function pixi({ metrics = {}, omit, elapsed = 1.23456, draws = [1] } = {}) {
  class Container {
    addChild() {}
    removeChildren() {}
    destroy() {}
  }
  class PixiRig extends Container {
    renderer = {};
    children = [];
    position = { set() {} };
    scale = { set() {} };
    play() {}
  }
  let index = 0, clock = 0;
  const calls = [];
  const placement = { animation: 'walk' };
  const api = checks({
    Container, PixiRig, CANVAS_WIDTH: 900, CANVAS_HEIGHT: 640,
    SKELETON_PLACEMENT: { raptor: placement, spineboy: placement },
    computePlacementGrid: (_, count) => Array.from({ length: count }, () => ({})),
    WHOLE_CANVAS_MAE_LIMIT: 2, CONTENT_UNION_MAE_LIMIT: 6, BAD_RATIO_LIMIT: 0.005, CONTENT_MISMATCH_LIMIT: 0.02,
    verifyAssets: async () => { calls.push('verify'); },
    getRenderer: async () => {
      calls.push('renderer');
      return {
        renderer: { render() {}, gl: { finish() {} } },
        counters: { reset() {}, get drawCalls() { return draws[index++]; } },
      };
    },
    loadSpineOfficial: async () => ({ dispose() {} }),
    loadRigPlayModel: async () => ({}), getCachedRigPlayModel: async () => ({}),
    createOfficialInstance: () => new Container(),
    createRigInstance: (assets, animation, x, y, scale, time, seek, arm) => {
      calls.push([arm, time]);
      return new Container();
    },
    readPixelsTopDown() {},
    comparePixelBuffers() {
      const result = { ...diff, ...metrics };
      if (omit) delete result[omit];
      return result;
    },
    performance: { now: () => clock++ === 0 ? 0 : elapsed },
  });
  return { ...api, calls };
}

for (const [name, options, reason] of [
  ['null-options', null, 'BENCH_WORKLOAD: options'],
  ['array-options', [], 'BENCH_WORKLOAD: options'],
  ['empty-times', { times: [] }, 'times'],
  ['sparse-times', { times: Array(1) }, 'times[0]'],
  ['nonfinite-time', { times: [0, NaN] }, 'times[1]'],
  ['negative-time', { times: [-1] }, 'times[0]'],
  ['no-offset', { times: [Number.MAX_VALUE], mutant: 'time-offset' }, 'time-offset'],
  ['candidate', { arm: 'spine-pixi-v8' }, 'BENCH_ARM_UNKNOWN'],
  ['mutant', { mutant: 'time-shift' }, 'BENCH_WORKLOAD: mutant'],
]) {
  test(`RED210 hot ${name}`, async () => {
    const { checkCorrectness, calls } = pixi();
    await expect(checkCorrectness('raptor', options)).rejects.toThrow(reason);
    expect(calls).toEqual([]);
  });
}
test('RED210 hot times-snapshot', async () => {
  const times = [0];
  const result = pixi().checkCorrectness('raptor', { times });
  times.pop();
  expect((await result).samples).toHaveLength(1);
});
test('RED210 hot invalid-diff', async () => {
  for (const metrics of [{ badRatio: NaN }, { wholeCanvasMae: -1 }, { maxDelta: Infinity }]) {
    await expect(pixi({ metrics }).checkCorrectness('raptor', { mutant: 'time-offset' })).rejects.toThrow('BENCH_METRIC');
  }
});
test('RED210 hot missing-diff', async () => {
  const { checkCorrectness } = pixi({ omit: 'contentUnionMae' });
  await expect(checkCorrectness('raptor')).rejects.toThrow(/BENCH_METRIC:.*contentUnionMae/);
});
test('RED210 hot empty-offset', async () => {
  for (const metrics of [{ contentA: 0 }, { contentB: 0 }]) {
    await expect(pixi({ metrics }).checkCorrectness('raptor', { mutant: 'time-offset' })).rejects.toThrow(/BENCH_METRIC:.*content/);
  }
});
test('hot pixel limits are inclusive except for the content minimum', async () => {
  const { checkCorrectness, calls } = pixi();
  const result = await checkCorrectness('raptor', { times: [0], arm: 'rig-c-pixi-compare', mutant: 'time-offset' });
  expect(result.pass).toBe(true);
  expect(calls.at(-1)).toEqual(['rig-c-pixi-compare', 0.15]);
  for (const metrics of [{ contentUnion: 5000 }, { wholeCanvasMae: 2.001 }, { contentUnionMae: 6.001 },
    { badRatio: 0.005001 }, { contentMismatch: 0.020001 }]) {
    expect((await pixi({ metrics }).checkCorrectness('raptor')).pass).toBe(false);
  }
});

for (const [name, args, reason] of [
  ['load-skeleton', ['constructor', 'rig-c-pixi'], 'BENCH_SKELETON_UNKNOWN'],
  ['load-arm', ['raptor', 'constructor'], 'BENCH_ARM_UNKNOWN'],
  ['load-index', ['raptor', 'rig-c-pixi', Number.MAX_SAFE_INTEGER + 1], 'BENCH_WORKLOAD: runIndex'],
]) {
  test(`RED210 hot ${name}`, async () => {
    const { measureLoadToFirstFrame, calls } = pixi();
    await expect(measureLoadToFirstFrame(...args)).rejects.toThrow(reason);
    expect(calls).toEqual([]);
  });
}
for (const arm of ['spine-pixi-v8', 'rig-c-pixi', 'rig-c-pixi-compare']) {
  test(`RED210 hot load-time-${arm}`, async () => {
    for (const elapsed of [-0.0001, NaN, Infinity]) {
      await expect(pixi({ elapsed }).measureLoadToFirstFrame('raptor', arm)).rejects.toThrow(/BENCH_METRIC:.*loadMs/);
    }
  });
  test(`hot first frame keeps millisecond rounding and draw counts for ${arm}`, async () => {
    expect(await pixi().measureLoadToFirstFrame('raptor', arm)).toEqual({ skeleton: 'raptor', arm, loadMs: 1.235, drawCalls: 1 });
  });
}
test('RED210 hot missing-draw', async () => {
  for (const count of [0, NaN, 1.5]) {
    await expect(pixi({ draws: [count] }).measureLoadToFirstFrame('raptor', 'rig-c-pixi')).rejects.toThrow(/BENCH_METRIC:.*drawCalls/);
  }
});
test('RED210 hot invalid-mutant-count', async () => {
  for (const draws of [[NaN, 201, 300], [100, Infinity, 300], [100, 201, 0]]) {
    await expect(pixi({ draws }).checkDrawCallMutants()).rejects.toThrow(/BENCH_METRIC:.*drawCalls/);
  }
});
test('hot draw controls require all three exact counts', async () => {
  expect((await pixi({ draws: [100, 201, 300] }).checkDrawCallMutants()).pass).toBe(true);
  for (const draws of [[99, 201, 300], [100, 200, 300], [100, 201, 299]]) {
    expect((await pixi({ draws }).checkDrawCallMutants()).pass).toBe(false);
  }
});
