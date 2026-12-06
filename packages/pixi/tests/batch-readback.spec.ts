import { expect, test, type Page } from '@playwright/test';

async function openHarness(page: Page) {
  await page.goto('/packages/pixi/tests/harness.html');
  await page.waitForFunction(() => Boolean(window.rigAdaptersHarness));
}

type Options = Parameters<Window['rigAdaptersHarness']['batchProbe']>[0];
const fixtures: Array<Omit<Options, 'time'> & { times: number[] }> = [
  ...['walk', 'flex', 'ride'].map((rigName) => ({ rigName, times: [0, 0.5, 1.2] })),
  ...['walk', 'mask', 'tilted', 'window', 'inverse', 'nested'].map((animation) => ({
    rigName: 'figure', animation, times: [0, 0.5, 1.0],
  })),
  ...['glow', 'turned', 'duo'].map((rigName) => ({ rigName, times: [0, 0.5, 1.0] })),
  { rigName: 'glow', animation: 'burn', pma: true, times: [0.5] },
];

for (const { times, ...fixture } of fixtures) {
  const name = [fixture.rigName, fixture.animation, fixture.pma && 'pma'].filter(Boolean).join('/');
  test(`batch and children agree for ${name}`, async ({ page }, info) => {
    await openHarness(page);
    for (const time of times) {
      const result = await page.evaluate((options) => window.rigAdaptersHarness.batchProbe(options), { ...fixture, time });
      console.log(`[batch:${info.project.name}] ${name}@${time} ${JSON.stringify(result)}`);
      expect.soft(result.indices).toBeGreaterThan(0);
      expect.soft(result.batchErrors, 'batch').toEqual([]);
      expect.soft(result.childErrors, 'children').toEqual([]);
      if (fixture.pma) expect.soft(result.premultiplied).toBe(result.slots);
    }
  });
}

const defects = [
  ['glow', 'burn', 'shift-vertex', 'position', 'position'],
  ['figure', 'walk', 'swap-order', 'position', 'order'],
  ['glow', 'burn', 'drop-tint', 'tint', 'tint'],
  ['glow', 'burn', 'additive-as-normal', 'blend', 'blend'],
  ['figure', 'mask', 'ignore-clip', 'clip', 'clip'],
  ['duo', 'shift', 'drop-dark', 'dark', 'dark'],
] as const;

for (const [rigName, animation, mutant, batchError, childError] of defects) {
  test(`batch and children reject ${mutant}`, async ({ page }, info) => {
    await openHarness(page);
    const result = await page.evaluate((options) => window.rigAdaptersHarness.batchProbe(options),
      { rigName, animation, mutant, time: 0.5 });
    console.log(`[batch:${info.project.name}] ${mutant} ${JSON.stringify(result)}`);
    if (process.env.PIXI_BATCH_PLANTED_RED === '1') {
      expect.soft(result.batchErrors, 'planted batch failure').toEqual([]);
      expect.soft(result.childErrors, 'planted child failure').toEqual([]);
    } else {
      expect.soft(result.batchErrors, 'batch').toContain(batchError);
      expect.soft(result.childErrors, 'children').toContain(childError);
    }
  });
}

const textureDefects = [
  [{ rigName: 'walk', mutant: 'offset-uv' }, 'uv'],
  [{ rigName: 'walk', mutant: 'other-page', pagePair: true }, 'page'],
  [{ rigName: 'glow', animation: 'burn', mutant: 'flip-pma', pma: true }, 'pma'],
] as const;

for (const [options, field] of textureDefects) {
  test(`batch and children reject only ${field}`, async ({ page }, info) => {
    await openHarness(page);
    const probe = (input: Options) => page.evaluate((value) => window.rigAdaptersHarness.batchProbe(value), input);
    const clean = await probe({ ...options, mutant: 'none', time: 0.5 });
    expect(clean.batchErrors).toEqual([]);
    expect(clean.childErrors).toEqual([]);

    const result = await probe({ ...options, time: 0.5 });
    console.log(`[batch:${info.project.name}] ${options.mutant} ${JSON.stringify(result)}`);
    expect(result.positionDelta).toBe(clean.positionDelta);
    expect(result.childDelta).toBe(clean.childDelta);
    const expected = process.env.PIXI_BATCH_PLANTED_RED === '1' ? [] : [field];
    expect.soft(result.batchErrors, 'batch texture fields').toEqual(expected);
    expect.soft(result.childErrors, 'child texture fields').toEqual(expected);
  });
}

test('batch readback refuses unsupported Pixi internals by name', async ({ page }, info) => {
  await openHarness(page);
  const cases = [
    ['version', 'PIXI_BATCH_READBACK Pixi VERSION: found 8.21.0; needed 8.22.0.'],
    ['backend', 'PIXI_BATCH_READBACK Pixi renderer backend: found WEBGPU; needed WebGLRenderer.'],
    ['missing', 'PIXI_BATCH_READBACK BatcherPipe.execute: found undefined; needed function.'],
  ] as const;
  for (const [kind, expected] of cases) {
    const result = await page.evaluate((input) => window.rigAdaptersHarness.batchRefusalProbe(input), kind);
    console.log(`[batch:${info.project.name}] ${kind} ${result}`);
    expect.soft(result).toBe(expected);
  }
});
