import { resolve } from 'node:path';
import { expect, test } from '@playwright/test';
import { build } from 'vite';

declare const validation: typeof import('../src/validation.ts');
let script: string;

test.beforeAll(async () => {
  const entry = resolve('packages/pixi/src/validation.ts');
  const output = await build({
    configFile: false, logLevel: 'error',
    build: { write: false, lib: { entry, formats: ['iife'], name: 'validation' } },
  });
  const result = Array.isArray(output) ? output[0] : output;
  if (!('output' in result)) throw new Error('Expected an in-memory validation bundle');
  script = result.output[0].code;
});

test.beforeEach(async ({ page }) => {
  await page.addScriptTag({ content: script });
});

test('sparse numbers and inherited clip fields cannot supply missing data', async ({ page }) => {
  const messages = await page.evaluate(() => {
    const { assertFiniteTuple, assertFiniteEvenArray, validateClip } = validation;
    const context = ['face', 'atlas'] as const;
    const polygon = [0, 0, 2, 0, 0, 2];
    const clip = { polygon, inverse: false, convex: true };
    const sparse = polygon.slice();
    delete sparse[2];
    Object.setPrototypeOf(sparse, { 2: 2, hasOwnProperty: () => true });
    const invalid = { ...polygon, length: '6' } as unknown as import('@rig-c/play').LiveNumbers;
    return [
      () => assertFiniteTuple(sparse, 6, 'uvs', ...context),
      () => assertFiniteEvenArray(sparse, 6, 'vertices', ...context),
      () => assertFiniteEvenArray(invalid, 6, 'vertices', ...context, true),
      () => assertFiniteTuple([0, Object.create(null), 0], 3, 'dark', ...context),
      () => validateClip({ ...clip, polygon: sparse }, ...context),
      () => validateClip({ ...clip, polygon: invalid }, ...context, true),
      () => validateClip({ ...clip, polygon: polygon.slice(0, 4) }, ...context),
      () => validateClip({ ...clip, polygon: [1e200, 1e200, 2e200, 2e200, 3e200, 3e200] }, ...context),
      ...(['inverse', 'convex', 'polygon'] as const).map(field => () => {
        const inherited = { ...clip };
        Reflect.deleteProperty(inherited, field);
        Object.setPrototypeOf(inherited, clip);
        validateClip(inherited, ...context);
      }),
    ].map(run => {
      try { run(); } catch (error) { return String(error); }
      return 'accepted';
    });
  });
  const reasons = [
    'uvs[2]', 'vertices[2]', 'invalid vertices length', 'dark[1]', 'clip.polygon[2]', 'invalid length',
    'fewer than 3 vertices', 'non-finite clip polygon double area', 'inverse=undefined', 'convex=undefined', 'clip polygon',
  ];
  expect(messages).toHaveLength(reasons.length);
  for (const [i, reason] of reasons.entries()) {
    expect.soft(messages[i], reason).toContain('slot "face" on page "atlas"');
    expect.soft(messages[i]).toContain(reason);
  }
});

test('clip checks and screen output share one read of each borrowed coordinate', async ({ page }) => {
  const result = await page.evaluate(() => {
    const coordinates = [1, 1, 3, 1, 1, 3];
    const reads = coordinates.map(() => 0);
    const polygon = coordinates.slice();
    coordinates.forEach((value, i) => {
      Object.defineProperty(polygon, i, { get: () => ++reads[i] === 1 ? value : NaN });
    });
    const clip = { polygon: Object.freeze(polygon), inverse: true, convex: true };
    const plan = validation.validateClip(clip, 'face', 'atlas', true);
    return { reads, plan };
  });
  expect(result.reads).toEqual([1, 1, 1, 1, 1, 1]);
  expect(result.plan).toEqual({ screenPolygon: [1, -1, 3, -1, 1, -3], inverse: true });
});

test('public color helpers reject invalid channels before clamping or packing', async ({ page }) => {
  const result = await page.evaluate(() => {
    const { tintToPixi, darkTintColorMatrix } = validation;
    const tint = new Float64Array([2, 0.5, -1, 0.75]);
    const dark = [0.25, 0, 0.5];
    const sparse = dark.slice();
    delete sparse[1];
    Object.setPrototypeOf(sparse, { 1: 0 });
    const messages = [
      () => tintToPixi([NaN, 0, 0, 1]),
      () => tintToPixi([1, 0, 0, Infinity]),
      () => darkTintColorMatrix([1, 1, -Infinity, 1], dark),
      () => darkTintColorMatrix(tint, sparse),
      () => darkTintColorMatrix(tint, [0, 0]),
    ].map(run => {
      try { run(); } catch (error) { return String(error); }
      return 'accepted';
    });
    return { messages, packed: tintToPixi(tint), matrix: darkTintColorMatrix(tint, dark) };
  });
  expect(result.messages).toEqual([
    expect.stringMatching(/tintToPixi.*tint\[0\]=NaN/),
    expect.stringMatching(/tintToPixi.*tint\[3\]=Infinity/),
    expect.stringMatching(/darkTintColorMatrix.*tint\[2\]=-Infinity/),
    expect.stringMatching(/darkTintColorMatrix.*dark\[1\]/),
    expect.stringMatching(/darkTintColorMatrix.*dark\[2\]/),
  ]);
  expect(result.packed).toEqual({ color: 0xff8000, alpha: 0.75 });
  expect(result.matrix).toEqual([
    0.75, 0, 0, 0, 0.25,
    0, 0.5, 0, 0, 0,
    0, 0, -0.5, 0, 0.5,
    0, 0, 0, 0.75, 0,
  ]);
});
