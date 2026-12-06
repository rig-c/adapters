import { expect, test } from '@playwright/test';

for (const rigName of ['spineboy', 'raptor'] as const) {
  test(`direct view host counters for ${rigName}`, async ({ page }, info) => {
    await page.goto('/packages/pixi/tests/direct-view.html');
    await page.waitForFunction(() => Boolean(window.rigAdaptersDirectViewHarness));
    const result = await page.evaluate(
      ({ name, mutant }) => window.rigAdaptersDirectViewHarness.directViewCounters(name, mutant),
      { name: rigName, mutant: process.env.PIXI_DIRECT_COUNTERS_RED === '1' },
    );
    console.log(`[direct-counters:${info.project.name}] ${rigName} ${JSON.stringify(result)}`);
    const { current, direct } = result;
    expect(current.sceneNodes).toBeGreaterThan(direct.sceneNodes);
    expect(current.renderables).toBeGreaterThan(direct.renderables);
    expect(direct.renderables).toBe(100);
    expect(direct.drawCalls).toBeGreaterThan(0);
    expect(direct.uploadBytes).toBeGreaterThan(0);
    expect.soft(direct.drawCalls, 'submitted WebGL draws').toBeLessThanOrEqual(current.drawCalls);
    expect.soft(direct.uploadBytes, 'WebGL buffer upload bytes').toBeLessThanOrEqual(current.uploadBytes);
  });
}
