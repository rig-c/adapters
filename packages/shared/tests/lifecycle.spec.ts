import { expect, test } from '@playwright/test';
import { BAD_RATIO_LIMIT, CONTENT_MISMATCH_LIMIT, diffBase64InPage } from './pixelDiff.ts';

test('play DOM reference releases its mounted nodes', async ({ page }) => {
  await page.goto('/packages/shared/tests/harness.html');
  const samples = await page.evaluate(() => window.domCycles());
  console.log('[dom]', JSON.stringify(samples));
  for (const row of samples) {
    expect(row.mounted).toBeGreaterThan(0);
    expect(row.remaining).toBe(0);
  }
});

for (const host of ['pixi', 'phaser', 'three'] as const) {
  test(host + ' concurrent rigs, cleanup and context restore', async ({ page }) => {
    const errors: string[] = [];
    page.on('pageerror', error => errors.push(error.message));
    page.on('console', m => { if (m.type() === 'error') console.log(host, m.text().slice(0, 200)); });
    await page.goto('/packages/shared/tests/harness.html');
    const result = await page.evaluate(name => window.lifecycle(name), host);
    await page.requestGC();
    const detached = await page.evaluate(() => window.detached());
    console.log('[detached]', host, detached);
    expect.soft(detached.created).toBeGreaterThan(0);
    expect.soft(detached.retained).toBe(0);
    const { samples, planted, released, stale, rows, missing, refused, supported } = result;
    console.log('[cycles]', host, JSON.stringify({ samples, planted, released, refused, supported, errors }));
    expect.soft(errors).toEqual([]);
    expect.soft(refused).toBe(88);
    const baseline = samples[0];
    const clean = (s: typeof baseline) => s.textures === baseline.textures && s.buffers === baseline.buffers &&
      s.added - s.removed === baseline.added - baseline.removed && s.pending === baseline.pending &&
      s.subscriptionsOrRoots === baseline.subscriptionsOrRoots && s.nodes === baseline.nodes;
    expect.soft(samples.every(clean)).toBe(true);
    expect.soft(clean(released)).toBe(true);
    for (const key of ['textures', 'buffers', 'added', 'pending'] as const) {
      expect.soft(clean({ ...baseline, [key]: planted[key] }), key).toBe(false);
    }
    expect.soft(planted.textures).toBe(samples[10].textures + 1);
    for (const { name, reference, actual } of rows) {
      const exact = await diffBase64InPage(page, reference, actual, { tolerance: 0 });
      const m = await diffBase64InPage(page, reference, actual);
      const bad = m.bad / m.contentUnion;
      const mismatch = Math.abs(m.contentA - m.contentB) / Math.max(m.contentA, m.contentB);
      console.log('[audit]', host, name, JSON.stringify({
        rawBad: exact.rawBad, total: exact.width * exact.height, maxDelta: exact.maxDelta, bad, mismatch,
      }));
      expect.soft(Math.min(m.contentA, m.contentB)).toBeGreaterThan(0);
      expect.soft(bad).toBeLessThanOrEqual(BAD_RATIO_LIMIT);
      expect.soft(mismatch).toBeLessThanOrEqual(CONTENT_MISMATCH_LIMIT);
    }
    const control = await diffBase64InPage(page, rows[0].reference, missing);
    console.log('[missing]', host, control.rawBad, control.contentB);
    expect(control.contentB).toBe(0);
    expect(control.bad / control.contentUnion).toBeGreaterThan(BAD_RATIO_LIMIT);
    test.skip(!supported, 'WEBGL_lose_context unavailable');
    const frozen = await diffBase64InPage(page, rows[3].reference, stale);
    console.log('[stale]', host, frozen.bad, frozen.contentUnion);
    expect(frozen.bad / frozen.contentUnion).toBeGreaterThan(BAD_RATIO_LIMIT);
    expect(rows.map(row => row.name)).toEqual(['multi', 'siblings', 'remount', 'restored']);
  });
}
