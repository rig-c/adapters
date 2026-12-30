import { expect, test } from '@playwright/test';
import { BAD_RATIO_LIMIT, CONTENT_MISMATCH_LIMIT, diffBase64InPage } from './pixelDiff.ts';

const coordinateLimit = 0.0001;

for (const host of ['pixi', 'phaser', 'three'] as const) {
  test(`${host} layered mesh clip, blend and order transitions`, async ({ page }) => {
    await page.goto('/packages/shared/tests/harness.html');
    const rows = await page.evaluate(name => window.stress(name), host);
    expect(rows.map(row => row.name)).toEqual(['layered', 'reset', 'restored', 'no-clip', 'shift', 'stale-order']);
    for (const row of rows) {
      expect(row.backend).toBe('webgl');
      expect(row.count).toBeGreaterThan(0);
      expect(row.count).toBe(row.expectedCount);
      expect(Number.isFinite(row.error)).toBe(true);
      if (row.name === 'stale-order') {
        expect(row.names).toEqual([...row.expectedNames].reverse());
        continue;
      }
      expect(row.names).toEqual(row.expectedNames);
      if (row.name === 'shift') {
        expect(row.error).toBeGreaterThan(coordinateLimit);
        continue;
      }
      expect(row.error).toBeLessThanOrEqual(coordinateLimit);
      const m = await diffBase64InPage(page, row.reference, row.png);
      expect(Math.min(m.contentA, m.contentB)).toBeGreaterThan(0);
      const bad = m.bad / m.contentUnion;
      const mismatch = Math.abs(m.contentA - m.contentB) / Math.max(m.contentA, m.contentB);
      console.log('[layers]', host, row.name, { bad, mismatch, error: row.error, coordinates: row.count });
      if (row.name === 'no-clip') {
        expect(bad > BAD_RATIO_LIMIT || mismatch > CONTENT_MISMATCH_LIMIT).toBe(true);
      } else {
        expect(bad).toBeLessThanOrEqual(BAD_RATIO_LIMIT);
        expect(mismatch).toBeLessThanOrEqual(CONTENT_MISMATCH_LIMIT);
      }
    }
  });
}
