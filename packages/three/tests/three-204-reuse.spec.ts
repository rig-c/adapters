import { expect, test } from '@playwright/test';
import { AddEquation, DstColorFactor, OneFactor, OneMinusSrcAlphaFactor, OneMinusSrcColorFactor } from 'three';

for (const ingress of ['posed', 'live'] as const) {
  test(`three reuse draws in-place edits to the same ${ingress} input`, async ({ page }) => {
    await page.goto('/packages/three/tests/harness.html');
    const r = await page.evaluate((kind) => window.threeReuse.mutableReuse(kind), ingress);
    expect(r.first).toMatchObject({
      positions: [4, 4, 0, 4, 24, 0, 24, 24, 0, 24, 4, 0],
      uvs: [0, 1, 0, 0, 1, 0, 1, 1], indices: [0, 1, 2, 2, 3, 0],
      light: [1, 0.5, 0.25, 0.75], dark: [0.25, 0.125, 0.5], points: 5, inverse: false,
      clip: [4, 4, 24, 4, 24, 24, 12, 12, 4, 24], premultiplyAlpha: true, clipUsesPage: false,
      blend: [AddEquation, AddEquation, OneFactor, OneMinusSrcAlphaFactor, OneFactor, OneMinusSrcAlphaFactor],
    });
    expect(r.edited).toEqual({
      ...r.first, positions: [6.125, 4, 0, 4, 24, 0, 24, 24, 0, 24, 4, 0],
      uvs: [0.25, 1, 0, 0, 1, 0, 1, 1], indices: [0, 1, 3, 1, 2, 3],
      light: [1, 0.875, 0.25, 0.375], dark: [0.25, 0.125, 0.75], clip: [4, 4, 20, 4, 24, 24, 12, 12, 4, 24],
      blend: [AddEquation, AddEquation, DstColorFactor, OneMinusSrcAlphaFactor, OneFactor, OneMinusSrcAlphaFactor],
    });
    expect(r.invalid).toContain('ThreeRenderer: slot "mutable" on page "primary": uvs[1]=Infinity (expected finite float32)');
    expect(r.afterInvalid).toEqual(r.edited);
    expect(r.convex).toEqual({
      ...r.edited, clip: [4, 4, 20, 4, 24, 24, 4, 24], points: 4, premultiplyAlpha: false, texture: r.convex.texture,
      blend: [AddEquation, AddEquation, OneFactor, OneMinusSrcColorFactor, OneFactor, OneMinusSrcColorFactor],
    });
    expect(r.convex.texture).not.toBe(r.first.texture);
    expect(r.correctPage).toBe(true);
    expect(r.inverse).toEqual({ ...r.convex, inverse: true });
    expect(r.cleared).toEqual({
      ...r.inverse, dark: [0, 0, 0], clip: [], points: 0, inverse: false, clipUsesPage: true,
      blend: [AddEquation, AddEquation, OneFactor, OneFactor, OneFactor, OneFactor],
    });
    expect(r.frozen).toEqual({
      ...r.cleared, uvs: [0.75, 1, 0, 0, 1, 0, 1, 1], indices: [0, 1, 2, 2, 3, 0],
    });
    expect(r.sameMesh).toBe(true);
    expect(r.sameBuffers).toBe(true);
    expect(r.uploaded).toEqual([true, true, true]);
    expect(r.glError).toBe(0);
  });
}

test('three reuse refuses late invalid rows atomically and accepts the repaired input', async ({ page }) => {
  await page.goto('/packages/three/tests/harness.html');
  const refusals = await page.evaluate(() => window.threeReuse.reuseRefusals());
  expect(refusals).toHaveLength(9);
  for (const { page: pageName, field, message, atomic, recovered } of refusals) {
    expect(message, field).toContain('ThreeRenderer: slot "late"');
    expect(message, field).toContain(`page "${pageName}"`);
    expect(message, field).toContain(field);
    expect(atomic, field).toBe(true);
    expect(recovered, field).toBe(true);
  }
});

test('three reuse orders duplicate slots through shrink and regrow, then disposes and recreates', async ({ page }) => {
  await page.goto('/packages/three/tests/harness.html');
  const r = await page.evaluate(() => window.threeReuse.reuseLifecycle());
  expect(r.initial).toEqual({
    children: [['duplicate', 4], ['duplicate', 8], ['other', 12]],
    drawn: [['duplicate', 4, 0, 0.75, 5], ['duplicate', 8, 1, 0.25, 5], ['other', 12, 2, 0.75, 0]],
  });
  expect(r.steady).toEqual({ placements: 0, uploads: 0, buffers: true });
  expect(r.hidden).toEqual([['duplicate', 4, 0, 0.75, 5], ['other', 12, 2, 0.75, 0]]);
  expect(r.reordered).toEqual({
    children: [['other', 12], ['duplicate', 8], ['duplicate', 4]],
    drawn: [['other', 12, 0, 0.75, 0], ['duplicate', 8, 1, 0.25, 5], ['duplicate', 4, 2, 0.75, 5]],
  });
  expect(r.shrunk).toEqual({ children: [['other', 12]], drawn: [['other', 12, 0, 0.75, 0]] });
  expect(r.empty).toEqual({ children: [], drawn: [] });
  expect(r.regrown).toEqual({
    children: [['other', 28], ['duplicate', 4]], drawn: [['other', 28, 0, 0.75, 0], ['duplicate', 4, 1, 0.75, 5]],
  });
  expect(r.identities).toBe(true);
  expect(r.regionIndices).toEqual([0, 1, 2, 2, 3, 0]);
  expect(r.disposed).toMatchObject({
    isDisposed: true, siblings: true, siblingRemovals: 0, refs: 0,
    resources: { meshes: 0, geometries: 0, materials: 0, clipTextures: 0, retainedPages: 0, livePageTextures: r.disposed.pageBaseline },
    released: ['clip 0', 'clip 1', 'geometry 0', 'geometry 1', 'geometry 2', 'material', 'page'],
  });
  expect(r.disposed.message).toContain('ThreeRenderer: render called after dispose (expected active renderer)');
  expect(r.freshDraw).toEqual(r.regrown.drawn);
  expect(r.freshResources).toBe(true);
  expect(r.glError).toBe(0);
});

test('three reuse steady upload guard detects forced geometry uploads', async ({ page }) => {
  await page.goto('/packages/three/tests/harness.html');
  const { steady } = await page.evaluate(() => window.threeReuse.reuseLifecycle(true));
  expect(steady.uploads).toBeGreaterThan(0);
  expect(steady.buffers).toBe(false);
});

test('three reuse widens the native index buffer after editing the same triangle array', async ({ page }) => {
  await page.goto('/packages/three/tests/harness.html');
  const r = await page.evaluate(() => window.threeHarness.bufferBoundary(true));
  expect(r.transition).toEqual({ initialType: 'Uint16Array', finalType: 'Uint32Array', lastIndex: 65535, pixel: [255, 255, 255, 255] });
  expect(r.active.liveBuffers).toBe(3);
  expect(r.destroyed.liveBuffers).toBe(0);
  expect(r.destroyed.deleted).toBe(r.destroyed.buffers);
  expect(r.glError).toBe(0);
});
