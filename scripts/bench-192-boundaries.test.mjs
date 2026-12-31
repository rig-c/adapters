import { expect, test } from 'bun:test';
import { runBenchmarkSuite } from './bench/suite.mjs';

for (const key of ['constructor', '__proto__', 'toString']) {
  test(`suite refuses ${key} before disk and correctness result indexing`, async () => {
    await expect(runBenchmarkSuite({ skeletons: [key] })).rejects.toThrow(`BENCH_SKELETON_UNKNOWN: ${key}`);
  });
}

for (const [name, value] of [
  ['measuredFrames', NaN], ['warmupFrames', -1], ['runs', Infinity],
  ['instanceCounts', [1, 0]], ['instanceCounts', []],
]) {
  test(`reject invalid ${name}=${value} before setup`, async () => {
    await expect(runBenchmarkSuite({ [name]: value })).rejects.toThrow(`BENCH_WORKLOAD: ${name}`);
  });
}

// Keep the process, server and browser doubles out of all other Bun tests.
async function interruptedSuite(failure) {
  const { mock } = await import('bun:test');
  const { EventEmitter } = await import('node:events');
  const events = [];
  // Bun treats node:child_process as a built-in even under mock.module.
  Bun.plugin({
    name: 'suite-process-double',
    setup(build) {
      build.onLoad({ filter: /scripts\/bench\/.*\.mjs$/ }, async ({ path }) => ({
        contents: (await Bun.file(path).text()).replaceAll("'node:child_process'", "'suite-process'"),
        loader: 'js',
      }));
    },
  });
  mock.module('suite-process', () => ({
    spawnSync: () => ({ status: 0 }),
    spawn(name) {
      const child = new EventEmitter();
      child.stdout = new EventEmitter();
      if (name === 'git') queueMicrotask(() => child.emit('close', 0));
      else child.kill = signal => events.push(signal);
      return child;
    },
  }));
  globalThis.fetch = async () => new Response('ready');
  mock.module('./scripts/bench/disk.mjs', () => ({
    verifyBenchDiskAssets: () => ({}), verifyRefusalMutantOnDisk: () => ({}),
  }));
  mock.module('@playwright/test', () => ({
    chromium: {
      async launch() {
        events.push('launch');
        if (failure === 'launch') throw Error('launch');
        return {
          newContext() { throw Error('context'); },
          async close() {
            events.push('close');
            if (failure === 'close') throw Error('close');
          },
        };
      },
    },
  }));
  const suite = await import('./scripts/bench/suite.mjs');
  try {
    await suite.runBenchmarkSuite({ poseSplit: true });
  } catch (error) {
    events.push(error.message);
  }
  console.log(JSON.stringify(events));
}

for (const failure of ['launch', 'context', 'close']) {
  test(`partial suite failure during ${failure} always stops Vite`, () => {
    const child = Bun.spawnSync([process.execPath, '-e', `(${interruptedSuite})(${JSON.stringify(failure)})`]);
    expect(child.exitCode, child.stderr.toString()).toBe(0);
    expect(JSON.parse(child.stdout.toString())).toEqual([
      'launch', ...(failure === 'launch' ? [] : ['close']), 'SIGTERM', failure,
    ]);
  });
}
