import { resolve } from 'node:path';
import { expect, test } from '@playwright/test';
import { build } from 'vite';

declare const dirty: typeof import('./pixi-206-dirty.ts');
let script: string;

test.beforeAll(async () => {
  const entry = resolve('packages/pixi/tests/pixi-206-dirty.ts');
  const output = await build({
    configFile: false, logLevel: 'error',
    build: { write: false, lib: { entry, formats: ['iife'], name: 'dirty' } },
  });
  const result = Array.isArray(output) ? output[0] : output;
  if (!('output' in result)) throw new Error('Expected an in-memory Pixi probe bundle');
  script = result.output[0].code;
});

test.beforeEach(async ({ page }) => {
  await page.addScriptTag({ content: script });
});

function verify(rows: Awaited<ReturnType<typeof dirty.fields>>) {
  expect(rows.length).toBeGreaterThan(0);
  for (const { field, stale, actual, replay, expected } of rows) {
    expect.soft(stale, field + ' skipped submission mutant').not.toEqual(expected);
    expect.soft(actual, field).toEqual(expected);
    expect.soft(replay, field + ' replay').toEqual(expected);
  }
}

test('mutable snapshot fields invalidate independently, including shared source PMA', async ({ page }) => {
  verify(await page.evaluate(() => dirty.fields()));
});

test('mutable clips move between child masks and the root mask', async ({ page }) => {
  verify(await page.evaluate(() => dirty.clips()));
});

test('membership, replacement and duplicate names keep the correct pooled views', async ({ page }) => {
  const result = await page.evaluate(() => dirty.membership());
  verify(result.rows);
  expect(result.names).toEqual([['long', 'long'], ['x', 'x'], ['long', 'long']]);
  expect(result.unique).toBe(4);
  expect(result.restored).toEqual([true, true]);
});

test('replays and sibling changes skip filter, matrix, mask and buffer writes', async ({ page }) => {
  const result = await page.evaluate(() => dirty.skips());
  const clean = { stable: true, clears: 0, updates: [0, 0, 0], uploads: [1, 1, 1] };
  expect(result.held).toEqual(clean);
  expect(result.sibling).toEqual(clean);
  expect(result.changedTint).toBe(0x40ffff);
  expect(result.forced.stable).toBe(false);
  expect(result.forced.clears).toBeGreaterThan(0);
  for (const updates of result.forced.updates) expect(updates).toBeGreaterThan(0);
  expect(result.forced.uploads).toEqual([2, 2, 2]);
});

for (const checked of [false, true]) {
  test(`live generations reuse mutable buffers with checks=${checked}`, async ({ page }) => {
    const result = await page.evaluate(value => dirty.live(value), checked);
    verify(result.rows);
    expect(result.retained).toBe(true);
    expect(result.heldUploads).toBe(0);
    expect(result.uploads).toBe(2);
  });
}

test('fixed live topology reuses preparation while moving and invalidates on edits', async ({ page }) => {
  const result = await page.evaluate(() => dirty.fixedLive());
  verify(result.rows);
  expect(result.steady).toEqual([1, 3]);
  expect(result.forced).toEqual([5, 4]);
});

test('dispose releases the last hold and recreation starts with fresh views', async ({ page }) => {
  const result = await page.evaluate(() => dirty.lifetime());
  expect(result).toEqual({
    mounted: [1, 1], released: [0, 0], empty: 0, refusal: expect.stringContaining('disposed PixiRenderer'),
    recreated: [1, 1], fresh: true, labels: ['tile', 'cloth'], final: [0, 0], destroyed: [true, true, true, true],
  });
});

test('warm caches still refuse invalid edits in place and recover', async ({ page }) => {
  const cases = await page.evaluate(() => dirty.refusals());
  const reasons = [
    /slot "tile".*uvs\[4\]/, /slot "cloth".*uvs\[6\]/,
    /slot "cloth".*triangles\[5\]/, /slot "tile".*clip\.polygon\[4\]/,
  ];
  expect(cases).toHaveLength(reasons.length);
  for (const [i, reason] of reasons.entries()) {
    expect.soft(cases[i].message).toMatch(reason);
    expect.soft(cases[i].retained).toBe(true);
  }
});
