import { expect, test } from '@playwright/test';

function exactStages(stages: Array<{ label: string; actual: unknown; expected: unknown; glError: number }>) {
  for (const { label, actual, expected, glError } of stages) {
    expect(actual, label).toEqual(expected);
    expect(glError, label).toBe(0);
  }
}

test.beforeEach(async ({ page }) => {
  await page.goto('/packages/phaser/tests/harness.html');
  await page.waitForFunction(() => Boolean(window.phaserDirtyHarness));
});

test('Phaser dirty snapshots consume edits to the same arrays and rebuild slot resources', async ({ page }) => {
  const result = await page.evaluate(() => window.phaserDirtyHarness.posedDirtyProbe());
  exactStages(result.stages);
  expect(result.reorderedViewRetained).toBe(true);
  expect(result.removalReleased).toBe(true);
  expect(result.readdedIsNew).toBe(true);
  expect(result.disposedClean).toBe(true);
  expect(result.disposedMessage).toMatch(/PhaserRenderer: render called after dispose .*expected a live renderer/);
  expect(result.recreatedWithNewResources).toBe(true);
});

test('Phaser dirty live frames consume reused spans, metadata and order and recover from an invalid span', async ({ page }) => {
  const result = await page.evaluate(() => window.phaserDirtyHarness.liveDirtyProbe());
  exactStages(result.stages);
  expect(result.refusalMessage).toMatch(/PhaserRenderer: live slot "mesh".*invalid vertex span.*needs spans/);
  expect(result.after).toEqual(result.before);
  expect(result.retained).toBe(true);
  expect(result.detached).toBe(true);
});

test('Phaser validates dirty cached inputs before touching an accepted native scene', async ({ page }) => {
  const result = await page.evaluate(() => window.phaserDirtyHarness.refusalDirtyProbe());
  const named: Record<string, RegExp> = {
    uvs: /non-finite uvs\[0\]=NaN .*expected finite number/,
    'triangle index': /triangle index 4 .*expected integer in 0\.\.3/,
    tint: /non-finite tint\[3\]=Infinity .*expected finite number/,
    dark: /non-finite dark\[1\]=NaN .*expected finite number/,
    clip: /invalid clip: non-finite vertex 1 .*expected a finite simple nondegenerate polygon/,
    'missing page': /missing from assets\.pageImages .*expected loaded page/,
    'undecoded page': /naturalWidth=0 naturalHeight=0 .*expected decoded page/,
    'duplicate slot': /repeats a slot name .*expected unique names/,
  };
  expect(result.refusals.map(({ label }) => label)).toEqual(Object.keys(named));
  for (const { label, message, unchanged, actual } of result.refusals) {
    expect(message, label).toContain('PhaserRenderer: slot "candidate" on page "white"');
    expect(message, label).toMatch(named[label]);
    expect(unchanged, label).toBe(true);
    expect(actual, label).toEqual(result.before);
  }
  exactStages([{ label: 'recovery with the same candidate objects', ...result.recovered }]);
  expect(result.acceptedRecovery).toBe(true);
});

test('Phaser invalidates a reused clip polygon, inverse and convex state and redraws visible slots', async ({ page }) => {
  const result = await page.evaluate(() => window.phaserDirtyHarness.clipDirtyProbe());
  const white = [255, 255, 255, 255], clear = [0, 0, 0, 0], red = [255, 0, 0, 255], blue = [0, 0, 255, 255];
  const magenta = [255, 0, 255, 255];
  const clipped = ['open', 'clipped', 'close', 'unclipped'], bare = ['clipped', 'unclipped'];
  const stage = (label: string, layout: string[], left: number[], right: number[], notch: number[]) =>
    ({ label, layout, left, right, notch, outside: white, glError: 0 });
  expect(result.stages).toEqual([
    stage('initial', clipped, white, clear, clear),
    stage('held', clipped, white, clear, clear),
    stage('same polygon moved', clipped, clear, white, white),
    stage('same clip became inverse', clipped, white, clear, clear),
    stage('same polygon became concave', clipped, white, white, clear),
    stage('same clip enabled convex hull', clipped, white, white, white),
    stage('clip removed and alpha became zero', bare, clear, clear, clear),
    stage('alpha recovered on new page', bare, red, red, red),
    stage('same UV array sampled the other texel', bare, blue, blue, blue),
    stage('dark tuple initialized', bare, blue, blue, blue),
    stage('same dark tuple changed the shader output', bare, magenta, magenta, magenta),
    stage('same index array removed the upper triangle', bare, blue, clear, blue),
    stage('native view hidden', bare, clear, clear, clear),
    stage('native view visible again', bare, blue, clear, blue),
  ]);
  expect(result.reusedHelpers).toBe(true);
});

test('Phaser held frames skip redundant native setters, placement and uploads', async ({ page }) => {
  const normal = await page.evaluate(() => window.phaserDirtyHarness.heldDirtyProbe(false));
  exactStages([{ label: 'held frame', ...normal }]);
  expect(normal.retained).toBe(true);
  expect(normal.missingBlend).toMatch(/HARNESS_BLEND: native blend \d+ has no factors/);
  expect(normal.calls).toEqual({ alpha: 0, blend: 0, placement: 0, position: 0, uv: 0, index: 0 });

  const forced = await page.evaluate(() => window.phaserDirtyHarness.heldDirtyProbe(true));
  exactStages([{ label: 'forced native uploads', ...forced }]);
  expect(forced.calls.uv).toBeGreaterThan(0);
  expect(forced.calls.index).toBeGreaterThan(0);
});
