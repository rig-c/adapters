import { expect, test, type Page } from '@playwright/test';
import {
  BAD_RATIO_LIMIT, CHANNEL_TOLERANCE, CONTENT_MISMATCH_LIMIT, diffBase64InPage,
} from '@rig-c/adapters-shared/parity';

const HARNESS_URL = '/packages/pixi/tests/direct-view.html';
const POSITION_TOLERANCE = 1e-6;
const PLANTED_RED = process.env.PIXI_DIRECT_PLANTED_RED === '1';
type SampleOptions = Parameters<Window['rigAdaptersDirectViewHarness']['sample']>[0];

const fixtures: Array<Omit<SampleOptions, 'time' | 'mutant'> & { times: number[] }> = [
  ...['walk', 'flex', 'ride'].map(rigName => ({ rigName, times: [0, 0.5, 1.2] })),
  ...['walk', 'mask', 'tilted', 'window', 'inverse', 'nested'].map(animation => ({
    rigName: 'figure', animation, times: [0, 0.5, 1.0],
  })),
  ...['glow', 'turned', 'duo'].map(rigName => ({ rigName, times: [0, 0.5, 1.0] })),
  { rigName: 'glow', animation: 'burn', pma: true, times: [0.5] },
  { rigName: 'glow', animation: 'burn', mixedBlends: true, times: [0.5] },
];

async function picture(page: Page, reference: string, candidate: string) {
  const diff = await diffBase64InPage(page, reference, candidate);
  return {
    ...diff,
    channelTolerance: CHANNEL_TOLERANCE,
    badRatio: diff.bad / Math.max(1, diff.contentUnion),
    contentMismatch: Math.abs(diff.contentA - diff.contentB) / Math.max(1, diff.contentA, diff.contentB),
  };
}

function picturePasses(result: Awaited<ReturnType<typeof picture>>) {
  return result.contentA > 0 && result.contentB > 0
    && result.badRatio <= BAD_RATIO_LIMIT && result.contentMismatch <= CONTENT_MISMATCH_LIMIT;
}

test.describe('Pixi direct view (#147)', () => {
  test.beforeEach(async ({ page }) => {
    const response = await page.goto(HARNESS_URL);
    expect(response?.status(), 'standalone Vite harness entry').toBe(200);
    await page.waitForFunction(() => Boolean(window.rigAdaptersDirectViewHarness));
  });

  for (const { times, ...fixture } of fixtures) {
    const name = [fixture.rigName, fixture.animation, fixture.pma && 'pma', fixture.mixedBlends && 'mixed-blends'].filter(Boolean).join('/');
    test(`bars 1–3: ${name} indexed record, paired submission and pictures`, async ({ page }, info) => {
      const skipped: string[] = [];
      for (const time of times) {
        const input = { ...fixture, time };
        const result = await page.evaluate(options => window.rigAdaptersDirectViewHarness.sample(options), input);
        if (result.kind === 'ineligible') {
          const { clips, darks, poser } = result.coverage;
          const reason = `clip=${clips}; dark=${darks}; poser=${poser}`;
          console.log(`[direct:${info.project.name}] ${name}@${time} SKIP ${reason}`);
          skipped.push(`${time}: ${reason}`);
          // These controls must exercise the actual path, never an empty cohort.
          if (fixture.pma || ['walk', 'flex', 'turned', 'glow'].includes(fixture.rigName)) {
            expect.soft(result.kind, `${name}@${time} must exercise direct submission`).toBe('sample');
          }
          continue;
        }

        const { canvasPng, currentPng, directPng, ...receipt } = result;
        const metrics = await picture(page, canvasPng, directPng);
        const pairedPicture = await picture(page, currentPng, directPng);
        console.log(`[direct:${info.project.name}] ${name}@${time} ${JSON.stringify({ ...receipt, metrics, pairedPicture })}`);
        expect.soft(receipt.initiallyDefault, 'first animation draw uses the default path').toBeGreaterThan(0);
        expect.soft(receipt.directChildren, 'no per-slot Sprite/Mesh on the direct path').toBe(0);
        expect.soft(receipt.viewsAdded, 'direct view actually attached').toBe(1);
        expect.soft(receipt.coverage.slots).toBeGreaterThan(0);
        if (fixture.pma) expect.soft(receipt.coverage.premultiplied).toBe(receipt.coverage.slots);
        else expect.soft(receipt.coverage.premultiplied).toBe(0);
        if (fixture.mixedBlends) expect.soft([...receipt.coverage.blends].sort()).toEqual(['Additive', 'Multiply', 'Normal', 'Screen']);

        for (const [lane, indexed] of [['translated', result.indexed], ['affine', result.transformed]] as const) {
          const label = `${name}@${time} ${lane}`;
          expect.soft(indexed.default.indices, `${label} default nonempty`).toBeGreaterThan(0);
          expect.soft(indexed.direct.indices, `${label} direct nonempty`).toBeGreaterThan(0);
          expect.soft(indexed.default.errors, `${label} default vs record`).toEqual([]);
          expect.soft(indexed.direct.errors, `${label} direct vs record`).toEqual([]);
          expect.soft(indexed.pair.errors, `${label} direct vs default indexed`).toEqual([]);
          expect.soft(indexed.direct.maxPositionDelta, `${label} direct position delta`).toBeLessThanOrEqual(POSITION_TOLERANCE);
          expect.soft(indexed.pair.maxPositionDelta, `${label} paired position delta`).toBeLessThanOrEqual(POSITION_TOLERANCE);
          expect.soft(indexed.pair.noMoreSpans, `${label} direct spans <= default spans`).toBe(true);
          expect.soft(indexed.directDraws, `${label} direct WebGL draws`).toBeGreaterThan(0);
          expect.soft(indexed.directDraws, `${label} direct draws <= default draws`).toBeLessThanOrEqual(indexed.defaultDraws);
        }
        expect.soft(result.transformed.matrix[1]).not.toBe(0);
        expect.soft(result.transformed.matrix[2]).not.toBe(0);
        expect.soft(receipt.canvasBackend).toBe('webgl');
        expect.soft(metrics.contentA).toBeGreaterThan(0);
        expect.soft(metrics.contentB).toBeGreaterThan(0);
        if (fixture.rigName === 'turned') {
          expect.soft(metrics.contentUnion).toBeGreaterThanOrEqual(2);
          expect.soft(metrics.maxDelta).toBe(0);
        } else {
          expect.soft(metrics.contentUnion).toBeGreaterThan(5000);
        }
        expect.soft(metrics.badRatio).toBeLessThanOrEqual(BAD_RATIO_LIMIT);
        expect.soft(metrics.contentMismatch).toBeLessThanOrEqual(CONTENT_MISMATCH_LIMIT);
        expect.soft(picturePasses(pairedPicture), 'direct vs current Pixi picture').toBe(true);
      }
      const required = fixture.pma || ['walk', 'flex', 'turned', 'glow'].includes(fixture.rigName);
      if (!required) test.skip(skipped.length === times.length, skipped.join(' | '));
    });
  }

  const mutants = [
    { rigName: 'turned', mutant: 'drop-attachment', field: 'count' },
    { rigName: 'flex', mutant: 'stale-position', field: 'position' },
    { rigName: 'glow', animation: 'burn', mixedBlends: true, mutant: 'wrong-blend', field: 'blend' },
    { rigName: 'walk', mutant: 'swap-page', field: 'page' },
  ] as const;
  for (const { field, ...options } of mutants) {
    test(`bar 4: planted ${options.mutant} is detected`, async ({ page }, info) => {
      const result = await page.evaluate(input => window.rigAdaptersDirectViewHarness.sample(input), { ...options, time: 0.5 });
      expect(result.kind, 'control must submit through the direct path').toBe('sample');
      if (result.kind !== 'sample') return;

      const { canvasPng, currentPng, directPng, ...receipt } = result;
      const metrics = await picture(page, canvasPng, directPng);
      const pairedPicture = await picture(page, currentPng, directPng);
      console.log(`[direct:${info.project.name}] ${options.mutant} ${JSON.stringify({ ...receipt, metrics, pairedPicture })}`);
      expect.soft(receipt.viewsAdded).toBe(1);
      expect.soft(receipt.indexed.default.errors).toEqual([]);
      for (const indexed of [receipt.indexed, receipt.transformed]) {
        if (PLANTED_RED) {
          expect.soft(indexed.direct.errors, 'planted record failure').toEqual([]);
          expect.soft(indexed.pair.errors, 'planted indexed pair failure').toEqual([]);
        } else {
          expect.soft(indexed.direct.errors).toContain(field);
          expect.soft(indexed.pair.errors).toContain(field);
        }
      }
      if (options.mutant === 'drop-attachment') {
        expect.soft(picturePasses(metrics) && metrics.maxDelta === 0).toBe(PLANTED_RED);
        expect.soft(picturePasses(pairedPicture)).toBe(PLANTED_RED);
      }
    });
  }

  test('bar 7: a default WebGL renderer has no direct pipe before or after drawing', async ({ page }, info) => {
    const footprint = await page.evaluate(() => window.rigAdaptersDirectViewHarness.defaultPipeFootprint());
    console.log(`[direct:${info.project.name}] default pipe footprint ${JSON.stringify(footprint)}`);
    expect(footprint.draws).toBeGreaterThan(0);
    expect.soft(footprint.afterInit, 'default renderer initialization').toBe('undefined');
    expect.soft(footprint.afterDefaultDraw, 'default rig submission').toBe('undefined');
  });

  test('bar 5: 100 cycle resource baselines with resident direct and default rigs', async ({ page }, info) => {
    for (const leak of [false, true]) {
      const result = await page.evaluate(value => window.rigAdaptersDirectViewHarness.lifecycle(value), leak);
      console.log(`[direct:${info.project.name}] lifecycle leak=${leak} ${JSON.stringify(result)}`);
      expect.soft(result.cycles).toBe(100);
      expect.soft(result.defaultChildren).toBeGreaterThan(0);
      expect.soft(result.anchored.views).toBe(result.countsBefore.views + 1);
      expect.soft(result.ready.pipes).toBe(result.countsBefore.pipes);
      expect.soft(result.anchored.pipes).toBe(result.ready.pipes + 1);
      expect.soft(result.anchored.pages).toBeGreaterThan(result.countsBefore.pages);
      expect.soft(result.peaks.views).toBe(result.anchored.views + 1);
      expect.soft(result.peakRefs).toBeGreaterThan(result.refs);
      expect.soft(result.keeperRefs).toBe(1);
      expect.soft(result.afterAnchor.views).toBe(result.countsBefore.views);
      expect.soft(result.afterRigs).toEqual({ ...result.ready, pipes: result.anchored.pipes });
      expect.soft(result.after).toEqual(result.countsBefore);
      expect.soft(result.isolated).toBe(true);
      expect.soft(result.keeperIntact).toBe(true);
      expect.soft(result.failures).toEqual(leak && !PLANTED_RED ? [99] : []);
    }
  });

  test('bar 5: first frame after WebGL context restoration (with stale control)', async ({ page }, info) => {
    for (const stale of [false, true]) {
      const result = await page.evaluate(value => window.rigAdaptersDirectViewHarness.contextRestore(value), stale);
      if (result.status === 'SKIP') {
        console.log(`[direct:${info.project.name}] restore SKIP ${result.reason}`);
        test.skip(true, result.reason);
        return;
      }
      const { directPng, baselinePng, ...receipt } = result;
      const metrics = await picture(page, baselinePng, directPng);
      console.log(`[direct:${info.project.name}] restore stale=${stale} ${JSON.stringify({ ...receipt, metrics })}`);
      expect.soft(result.lost).toBe(true);
      expect.soft(result.restored).toBe(true);
      expect.soft(result.directChildren).toBe(0);
      expect.soft(result.initial.errors, 'the next pose must differ').toContain('position');
      expect.soft(result.next.indices).toBeGreaterThan(0);
      if (stale && !PLANTED_RED) {
        expect.soft(result.next.errors).toContain('position');
        expect.soft(result.pair.errors).toContain('position');
      } else {
        expect.soft(result.next.errors).toEqual([]);
        expect.soft(result.pair.errors).toEqual([]);
        expect.soft(picturePasses(metrics)).toBe(true);
      }
    }
  });

  for (const change of ['skin', 'filter', 'off-on-off'] as const) {
    test(`bar 5: ${change} affects the next submission (with omission control)`, async ({ page }, info) => {
      for (const omit of [false, true]) {
        const result = await page.evaluate(input =>
          window.rigAdaptersDirectViewHarness.reconfigure(input.change, input.omit), { change, omit });
        console.log(`[direct:${info.project.name}] ${change} omit=${omit} ${JSON.stringify(result)}`);
        expect.soft(result.initialChildren).toBeGreaterThan(0);
        expect.soft(result.onChildren).toBe(0);
        expect.soft(result.enabled.views).toBe(result.before.views + 1);
        expect.soft(result.on.errors).toEqual([]);
        expect.soft(result.final.indices).toBeGreaterThan(0);
        const red = omit && !PLANTED_RED;
        if (change === 'off-on-off') {
          expect.soft(result.pair.errors).toEqual([]);
          expect.soft(result.final.errors).toEqual([]);
          expect.soft(result.finalChildren).toBe(red ? 0 : result.initialChildren);
          expect.soft(result.after.views).toBe(red ? result.enabled.views : result.before.views);
        } else {
          expect.soft(result.poser).toBe('runtime');
          expect.soft(result.afterSlots).not.toEqual(result.beforeSlots);
          expect.soft(result.finalChildren).toBe(0);
          if (red) {
            expect.soft(result.final.errors).not.toEqual([]);
            expect.soft(result.pair.errors).not.toEqual([]);
          } else {
            expect.soft(result.final.errors).toEqual([]);
            expect.soft(result.pair.errors).toEqual([]);
          }
        }
      }
    });
  }

  const refusals = [
    ['backend', 'PIXI_DIRECT_BACKEND'],
    ['version', 'PIXI_DIRECT_VERSION'],
  ] as const;
  for (const [kind, field] of refusals) {
    test(`bar 8: direct names the unsupported ${kind} (with bypass control)`, async ({ page }, info) => {
      for (const bypass of [false, true]) {
        const result = await page.evaluate(input =>
          window.rigAdaptersDirectViewHarness.refusal(input.kind, input.bypass), { kind, bypass });
        console.log(`[direct:${info.project.name}] refusal ${kind} bypass=${bypass} ${JSON.stringify(result)}`);
        if (bypass && !PLANTED_RED) {
          expect.soft(result.message).toBe('');
        } else {
          expect.soft(result.message).toMatch(field);
          if (result.found && !bypass) expect.soft(result.message).toContain(result.found);
        }
      }
    });
  }

  for (const kind of ['clip', 'dark', 'oracle', 'backend', 'version'] as const) {
    test(`#152 routes ${kind} through the per-slot renderer`, async ({ page }, info) => {
      const { expected, actual, ...route } = await page.evaluate(value =>
        window.rigAdaptersDirectViewHarness.fallback(value), kind);
      const metrics = await picture(page, expected.picture, actual.picture);
      console.log(`[routing:${info.project.name}] ${kind} ${JSON.stringify({
        ...route, indices: actual.batch?.reduce((n, span) => n + span.vertices.length, 0), metrics,
      })}`);
      if (kind === 'clip' || kind === 'dark') {
        expect(route[kind]).toBe(true);
        expect(route.poser).toBe('runtime');
      }
      if (kind === 'oracle') expect(route.poser).toContain('oracle:');
      expect(route.slots.length).toBeGreaterThan(0);
      expect(route.candidateChildren).toEqual(route.referenceChildren);
      expect(route.candidateChildren.map(child => 'slot' in child ? child.slot : child.unexpected)).toEqual(route.slots);
      expect(route.after).toEqual(route.before);
      if (kind !== 'backend' && kind !== 'version') {
        expect(expected.batch?.length).toBeGreaterThan(0);
        expect(actual.batch).toEqual(expected.batch);
      }
      expect(picturePasses(metrics)).toBe(true);
    });
  }

  test('#152 routes around actual WebGL context loss and back on restore', async ({ page }, info) => {
    const result = await page.evaluate(() => window.rigAdaptersDirectViewHarness.lossRouting());
    if (result.status === 'SKIP') {
      console.log(`[routing:${info.project.name}] loss SKIP ${result.reason}`);
      test.skip(true, result.reason);
      return;
    }
    const { duringLoss } = result;
    console.log(`[routing:${info.project.name}] loss@0.25 ${JSON.stringify(duringLoss)}`);
    expect(duringLoss.contextLost).toBe(true);
    expect(duringLoss.referenceChildren.length).toBeGreaterThan(0);
    expect(duringLoss.candidateChildren).toEqual(duringLoss.referenceChildren);
    for (const { referencePng, candidatePng, ...step } of [result.initial, result.restored]) {
      const metrics = await picture(page, referencePng, candidatePng);
      console.log(`[routing:${info.project.name}] flex/wave@${step.time} ${JSON.stringify({ ...step, metrics })}`);
      expect(step.children).toEqual(['rigDirect']);
      expect(step.indices).toBeGreaterThan(0);
      expect(step.pair.errors).toEqual([]);
      expect(picturePasses(metrics)).toBe(true);
    }
  });
});
