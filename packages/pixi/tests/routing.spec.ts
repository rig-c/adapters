import { expect, test } from '@playwright/test';
import {
  BAD_RATIO_LIMIT, CHANNEL_TOLERANCE, CONTENT_MISMATCH_LIMIT, diffBase64InPage,
} from '@rig-c/adapters-shared/parity';

const HARNESS_URL = '/packages/pixi/tests/direct-view.html';
const POSITION_TOLERANCE = 1e-6;

const cases = [
  { kind: 'clip', routes: ['direct', 'stock', 'direct'], times: [0, 0.25, 0.75] },
  { kind: 'dark', routes: ['direct', 'stock', 'direct'], times: [0, 0.25, 0.75] },
  { kind: 'skin', routes: ['direct', 'direct', 'stock', 'stock', 'direct'], times: [0, 0.5, 0.5, 0.75, 0.75] },
  { kind: 'poser', routes: ['direct', 'direct', 'stock', 'stock', 'direct', 'direct'], times: [0, 0.25, 0, 0.25, 0, 0.75] },
] as const;

test.describe('Pixi frame routing (#152)', () => {
  test.beforeEach(async ({ page }) => {
    const response = await page.goto(HARNESS_URL);
    expect(response?.status(), 'direct-view Vite harness entry').toBe(200);
    await page.waitForFunction(() => Boolean(window.rigAdaptersRoutingHarness));
  });

  for (const { kind, routes, times } of cases) {
    test(`bars 1–3: ${kind} routes and submits the same frame as switch-off`, async ({ page }, info) => {
      const { fixture, samples } = await page.evaluate(kind => window.rigAdaptersRoutingHarness.transitions(kind), kind);
      expect(samples).toHaveLength(routes.length);
      for (const [i, sample] of samples.entries()) {
        const { baselinePng, candidatePng, ...receipt } = sample;
        const label = `${fixture} ${sample.step.animation}@${times[i]} step ${i}`;
        const stock = routes[i] === 'stock';
        const showsClip = stock && (kind === 'clip' || kind === 'skin');
        const showsDark = stock && kind === 'dark';
        const usesOracle = stock && kind === 'poser';
        const expectedAnimation = kind === 'clip' ? 'mask' : kind === 'dark' ? 'shift'
          : usesOracle ? 'routing-walk-inherit' : 'walk';
        const expectedStock = { total: sample.stockLayout.length, direct: 0, stock: sample.stockLayout, invalid: [] };
        const expectedDirect = { total: 1, direct: 1, stock: [], invalid: [] };

        expect.soft(sample.baselineState.time, `${label} baseline clock`).toBe(times[i]);
        expect.soft(sample.baselineState.animation, `${label} baseline animation`).toBe(expectedAnimation);
        expect.soft(sample.baselineState.skin, `${label} active skin`).toBe(kind === 'skin' && stock ? 'alt' : undefined);
        expect.soft(sample.candidateState, `${label} playback and poser agree`).toEqual(sample.baselineState);
        if (usesOracle) {
          expect.soft(sample.baselineState.poser, `${label} keyed inherit requires the oracle`).toMatch(/^oracle:.*inherit/i);
        } else {
          expect.soft(sample.baselineState.poser, `${label} runtime poser`).toBe('runtime');
        }
        expect.soft(sample.clipSlots.length > 0, `${label} clipped slots`).toBe(showsClip);
        expect.soft(sample.darkSlots, `${label} two-colour slots`).toEqual(showsDark ? ['sheet'] : []);
        expect.soft(sample.stockLayout.length, `${label} nonempty stock frame`).toBeGreaterThan(0);
        expect.soft(sample.baselineChildren, `${label} switch-off children`).toEqual(expectedStock);
        expect.soft(sample.immediate, `${label} exclusive children before any host submit`).toEqual(stock ? expectedStock : expectedDirect);
        expect.soft(sample.submitted, `${label} exclusive children after host submit`).toEqual(stock ? expectedStock : expectedDirect);
        expect.soft(sample.watchedPages.length, `${label} shared page witness`).toBeGreaterThan(0);
        expect.soft(sample.damagedPages, `${label} pages retained by the switched-off rig`).toEqual([]);
        expect.soft(sample.batch.baselineIndices, `${label} baseline submitted indices`).toBeGreaterThan(0);
        expect.soft(sample.batch.candidateIndices, `${label} candidate submitted indices`).toBe(sample.batch.baselineIndices);
        expect.soft(sample.batch.baselineClips > 0, `${label} stencil submitted`).toBe(showsClip);
        expect.soft(sample.batch.candidateClips > 0, `${label} candidate stencil submitted`).toBe(showsClip);
        expect.soft(sample.batch.baselineFinishes > 0, `${label} colour-matrix composite submitted`).toBe(showsDark);
        expect.soft(sample.batch.candidateFinishes > 0, `${label} candidate colour-matrix composite submitted`).toBe(showsDark);
        expect.soft(sample.batch.errors, `${label} paired #145 batch fields`).toEqual([]);
        expect.soft(sample.batch.positionDelta, `${label} Max position delta`).toBeLessThanOrEqual(POSITION_TOLERANCE);
        expect.soft(sample.batch.clipDelta, `${label} Max clip delta`).toBeLessThanOrEqual(POSITION_TOLERANCE);

        const pixels = await diffBase64InPage(page, baselinePng, candidatePng);
        const badRatio = pixels.bad / Math.max(1, pixels.contentUnion);
        const contentMismatch = Math.abs(pixels.contentA - pixels.contentB) / Math.max(1, pixels.contentA, pixels.contentB);
        console.log(`[routing:${info.project.name}] ${label} ${JSON.stringify({
          ...receipt, route: routes[i], pixels, channelTolerance: CHANNEL_TOLERANCE, badRatio, contentMismatch,
        })}`);
        expect.soft(pixels.contentA, `${label} baseline picture content`).toBeGreaterThan(0);
        expect.soft(pixels.contentB, `${label} candidate picture content`).toBeGreaterThan(0);
        expect.soft(badRatio, `${label} shift-tolerant bad pixel ratio`).toBeLessThanOrEqual(BAD_RATIO_LIMIT);
        expect.soft(contentMismatch, `${label} picture content mismatch`).toBeLessThanOrEqual(CONTENT_MISMATCH_LIMIT);
      }
    });
  }

  test('bar 5: 100 route flips on one live rig and shared resource cleanup', async ({ page }, info) => {
    const { before, result, after } = await page.evaluate(() => window.rigAdaptersRoutingHarness.lifetime());
    console.log(`[routing:${info.project.name}] lifetime ${JSON.stringify({ before, ...result, after })}`);
    const emptyPools = { sprites: 0, meshes: 0, geometries: 0, masks: 0, filters: 0, textureViews: 0, retainedPages: 0 };

    expect(result.flips).toBe(100);
    expect(result.startDirect.counts.views - before.views, 'one direct view').toBe(1);
    expect(result.startDirect.counts.pipes - before.pipes, 'one WebGL pipe').toBe(1);
    expect(result.startDirect.counts.pageSources, 'shared atlas is live').toBeGreaterThan(before.pageSources);
    expect(result.startStock.perSlot.sprites + result.startStock.perSlot.meshes, 'live stock pool').toBeGreaterThan(0);
    expect(result.startStock.perSlot.masks, 'clip uses stock mask resources').toBeGreaterThan(0);
    expect(result.drifts, 'each route returns to its starting resource counts').toEqual([]);
    expect(result.end, 'the hundredth flip returns to the starting route and counts').toEqual(result.startDirect);

    expect(result.afterSwitched.perSlot).toMatchObject(emptyPools);
    expect(result.afterSwitched.counts).toMatchObject({
      views: result.refsWithKeeper.views,
      pageSources: result.refsWithKeeper.pageSources,
      pageRefs: result.refsWithKeeper.pageRefs,
    });
    expect(result.afterSwitched.damagedPages).toEqual([]);
    expect(result.keeper.baselineIndices, 'keeper submitted before flips').toBeGreaterThan(0);
    expect(result.keeper.candidateIndices, 'keeper still submits after candidate destroy').toBe(result.keeper.baselineIndices);
    expect(result.keeper.errors).toEqual([]);
    expect(result.afterRigs.perSlot).toMatchObject(emptyPools);
    expect(result.afterRigs.counts).toMatchObject({
      views: before.views, pageSources: before.pageSources, pageRefs: before.pageRefs,
    });
    expect(after, 'rigs and host release all tracked resources').toEqual(before);
  });
});
