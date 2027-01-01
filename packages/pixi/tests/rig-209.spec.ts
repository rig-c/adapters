import { resolve } from 'node:path';
import { expect, test } from '@playwright/test';
import { build } from 'vite';

declare const lifecycle: typeof import('./rig-209.ts');
let script: string;

test.beforeAll(async () => {
  const entry = resolve('packages/pixi/tests/rig-209.ts');
  const output = await build({
    configFile: false, logLevel: 'error',
    build: { write: false, lib: { entry, formats: ['iife'], name: 'lifecycle' } },
  });
  const result = Array.isArray(output) ? output[0] : output;
  if (!('output' in result)) throw new Error('Expected an in-memory lifecycle bundle');
  script = result.output[0].code;
});

test.beforeEach(async ({ page }) => {
  // Give the isolated bundle the same origin as the public fixture files.
  await page.route('**/rig-209.html', route => route.fulfill({ contentType: 'text/html', body: '<!doctype html><body>' }));
  await page.goto('/rig-209.html');
  await page.addScriptTag({ content: script });
});

test('a refused draw preserves the last successful snapshot and scene', async ({ page }) => {
  expect(await page.evaluate(() => lifecycle.refusedSnapshot())).toEqual({
    message: expect.stringContaining('missing from assets.pageImages'), retained: true, recovered: true,
  });
});

test('ticker startup failure and host-first destruction release all holds', async ({ page }) => {
  const result = await page.evaluate(() => lifecycle.tickerLifetime());
  expect(result.message).toContain('START_FAILED');
  expect(result.destroyedTicker).toContain('PixiRig: ticker.add failed');
  expect(result.rollback).toEqual([0, 0]);
  expect(result.mounted[0]).toBe(1);
  expect(result.mounted[1]).toBeGreaterThan(0);
  expect(result.destroyed).toBe(true);
  expect(result.released).toEqual([0, 0, 0]);
});

test('a completion listener can destroy the rig before the next draw', async ({ page }) => {
  expect(await page.evaluate(() => lifecycle.completion())).toEqual({
    calls: 1, enabled: false, optedIn: true, after: false, listeners: 0, destroyed: true, pages: 0, unguarded: [],
  });
});

test('a disposed renderer stops the ticker and refuses manual steps before mutation', async ({ page }) => {
  expect(await page.evaluate(() => lifecycle.disposedRenderer())).toEqual({
    message: expect.stringContaining('disposed PixiRenderer'), held: true, listeners: 0, pages: 0,
  });
});

test('direct fills invalidate only changed payloads and cannot revive a destroyed view', async ({ page }) => {
  expect(await page.evaluate(() => lifecycle.direct())).toEqual({
    updates: [0, 1, 1, 0, 1, 1, 1, 0], roundUpdates: 1, stable: true,
    packed: [-2, Math.fround(0.3), 0xff80ff, 0.25, 2, 1, 0],
    message: expect.stringContaining('PIXI_DIRECT_FRAME'), stale: [0, 0], draws: 0, views: 0,
  });
});

test('direct snapshots reject inherited and shadowed data before acquiring a page', async ({ page }) => {
  const result = await page.evaluate(() => lifecycle.directInputs());
  expect(result.acquisitions).toBe(1);
  expect(result.unchanged).toBe(true);
  expect(result.messages).toHaveLength(24);
  for (const message of result.messages) expect(message).toMatch(/^Error: PIXI_DIRECT_/);
});
