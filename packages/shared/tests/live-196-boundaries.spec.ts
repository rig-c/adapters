import { expect, test } from '@playwright/test';

for (const host of ['phaser', 'three'] as const) {
  test(`${host} live harness releases page textures across repeated checked leases`, async ({ page }) => {
    await page.goto(`/packages/${host}/tests/harness.html`);
    const result = await page.evaluate(async name => {
      const harness = name === 'phaser' ? window.phaserLiveHarness : window.threeHarness;
      const count = name === 'phaser'
        ? await window.phaserBoundaries.gameFor().then(({ game }) => () =>
            window.phaserBoundaries.getPhaserLivePageTextureCount(game.renderer as Phaser.Renderer.WebGL.WebGLRenderer))
        : window.threeBoundaries.getLivePageTextureCount;
      const baseline = count();
      const samples = [];
      for (const rig of ['glow', 'figure', 'glow']) {
        const probe = await harness.oracleRetentionProbe(rig);
        samples.push([probe.nestedStale, probe.unchangedScene, probe.nextEqualCurrent, count() - baseline]);
      }
      return samples;
    }, host);
    expect(result).toEqual(Array(3).fill([true, true, true, 0]));
  });
}
