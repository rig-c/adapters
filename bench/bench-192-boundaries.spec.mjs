import { test, expect } from '@playwright/test';

test.describe('benchmark boundaries', () => {
  test.beforeEach(async ({ page }) => {
    await page.goto('/bench/index.html');
    await page.waitForFunction(() => Boolean(window.__rigBench));
  });

  for (const key of ['constructor', '__proto__', 'toString']) {
    test(`reject shadowed asset, stage and bundle names: ${key}`, async ({ page }) => {
      await expect(page.evaluate(k => window.__rigBench.verifyAssets(k), key)).rejects.toThrow('BENCH_SKELETON_UNKNOWN');
      await expect(page.evaluate(k => window.__rigBench.activatePreparedStage(k), key)).rejects.toThrow('BENCH_STAGE_NOT_PREPARED');
      await expect(page.evaluate(k => window.__rigBench.registerCompareBundle({
        label: k, moduleCode: `export function ${k}() {}`,
      }), key)).rejects.toThrow('must export functions');
    });

    test(`unknown arm cannot run the primary rig: ${key}`, async ({ page }) => {
      await expect(page.evaluate(k => window.__rigBench.prepareBenchmarkStage('spineboy', k, 1, 0), key))
        .rejects.toThrow(`BENCH_ARM_UNKNOWN: ${key}`);
    });
  }

  test('inherited module code cannot register a bundle', async ({ page }) => {
    await expect(page.evaluate(() => window.__rigBench.registerCompareBundle(Object.create({
      moduleCode: 'export function loadModel() {} export class PixiRig {}',
    })))).rejects.toThrow('missing moduleUrl or moduleCode');
  });

  test('truncated module revokes its URL and a missing export cannot register', async ({ page }) => {
    await page.evaluate(() => {
      const revoke = URL.revokeObjectURL;
      window.revoked = [];
      URL.revokeObjectURL = url => { window.revoked.push(url); revoke(url); };
    });
    for (const moduleCode of ['export const x =', 'export function loadModel() {}']) {
      await expect(page.evaluate(code => window.__rigBench.registerCompareBundle({ moduleCode: code }), moduleCode))
        .rejects.toThrow('BENCH_COMPARE_BUNDLE');
    }
    expect(await page.evaluate(() => new Set(window.revoked).size)).toBe(2);
  });

  test('failed fetch and empty image dimensions are refused by name', async ({ page }) => {
    await page.evaluate(() => {
      let first = true;
      window.__rigBench.useVerifiedFixtures({
        fetch: async () => {
          if (first) { first = false; throw Error('offline'); }
          return new Response('{}');
        },
        imageUrl: url => url,
      });
      window.Image = class { naturalWidth = 0; naturalHeight = 1; async decode() {} };
    });
    for (const reason of ['network failure: offline', 'decoded empty image']) {
      await expect(page.evaluate(() => window.__rigBench.verifyAssets('raptor'))).rejects.toThrow(reason);
    }
  });

  test('truncated skeleton JSON releases allocated texture sources', async ({ page }) => {
    await page.route('**/spineboy-pro.json', route => route.fulfill({ body: '{"bones":' }));
    await page.evaluate(() => {
      const proto = window.__rigBenchPixi.ImageSource.prototype;
      const destroy = proto.destroy;
      window.destroyed = 0;
      proto.destroy = function (...args) { window.destroyed++; return destroy.apply(this, args); };
    });
    await expect(page.evaluate(() => window.__rigBench.prepareBenchmarkStage('spineboy', 'spine-pixi-v8', 1, 0)))
      .rejects.toThrow(/JSON/);
    expect(await page.evaluate(() => window.destroyed)).toBeGreaterThan(0);
  });

  test('failed replacement clears disposed active stage and permits recovery', async ({ page }) => {
    await page.evaluate(async () => {
      const b = window.__rigBench;
      await b.prepareBenchmarkStage('spineboy', 'rig-c-pixi', 1, 0);
      await b.registerPrimaryBundle({ label: 'abort', moduleCode: 'export class PixiRig {} export function loadModel(){ throw Error("abort"); }' });
    });
    await expect(page.evaluate(() => window.__rigBench.prepareBenchmarkStage('raptor', 'rig-c-pixi', 1, 0, '/bench', { keepPrepared: true })))
      .rejects.toThrow('abort');
    await expect(page.evaluate(() => window.__rigBench.runPreparedFrames(1))).rejects.toThrow('BENCH_STAGE_NOT_PREPARED');
    await page.evaluate(async () => {
      await window.__rigBench.prepareBenchmarkStage('raptor', 'spine-pixi-v8', 1, 0);
      await window.__rigBench.disposePreparedStage();
    });
  });

  test('bad warmup and nonfinite busy timing cannot start work', async ({ page }) => {
    await expect(page.evaluate(() => window.__rigBench.runSameFramePair('raptor', ['rig-c-pixi', 'spine-pixi-v8'], 1, { busyMs: Infinity })))
      .rejects.toThrow('busyMs');
    await expect(page.evaluate(() => window.__rigBench.prepareBenchmarkStage('raptor', 'rig-c-pixi', 1, NaN)))
      .rejects.toThrow('warmupFrames');
  });

  test('Pixi host namespace and poser result keys do not inherit object members', async ({ page }) => {
    const counts = await page.evaluate(async () => {
      const b = window.__rigBench;
      const keys = ['constructor', '__proto__', 'toString'];
      const host = window.__rigBenchPixi;
      for (const key of keys) if (host[key] !== undefined) throw Error('unexpected host export ' + key);
      await b.registerPrimaryBundle({
        label: 'poser keys',
        moduleCode: `
          const keys = ${JSON.stringify(keys)};
          export function loadModel() { return {}; }
          export class PixiRig extends window.__rigBenchPixi.Container {
            player = { poser: keys.shift(), advance() {}, posedFrame() {} };
            renderer = { render() {} };
            drawnFrame() {}
            play() {}
            advance() {}
          }`,
      });
      await b.prepareBenchmarkStage('spineboy', 'rig-c-pixi', keys.length, 0);
      const stages = await import('/bench/stages.ts');
      const result = stages.activePreparedStage.poserCounts();
      await b.disposePreparedStage();
      return Object.entries(result).sort();
    });
    expect(counts).toEqual([['__proto__', 1], ['constructor', 1], ['toString', 1]]);
  });

  for (const [name, args] of [
    ['runs', [0, 1, false]],
    ['settleFrames', [1, 1, false, 'gpu-complete-v2', { skipPreWarmup: true, settleFrames: -1 }]],
    ['measuredFrames', [1, 0, false]],
  ]) {
    test(`invalid batch ${name} cannot return empty or misleading results`, async ({ page }) => {
      await page.evaluate(() => window.__rigBench.prepareBenchmarkStage('spineboy', 'rig-c-pixi', 1, 0));
      await expect(page.evaluate(params => window.__rigBench.collectPreparedRuns(...params), args))
        .rejects.toThrow(`BENCH_WORKLOAD: ${name}`);
    });
  }
});
