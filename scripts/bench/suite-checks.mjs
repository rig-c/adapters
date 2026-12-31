import { evaluateBar1DrawCalls } from './statistics.mjs';

export async function checkBrowser(page, skeletons, compareBundleInfo) {
  // Bar 3 browser-level missing asset mutant
  const browserRefusalMutant = await page.evaluate(async () => {
    try {
      await window.__rigBench.verifyAssets('spineboy', '/bench-missing-dir');
      return { pass: false, message: 'did not throw' };
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      return {
        pass: message.includes('BENCH_ASSET_MISSING: spineboy'),
        message,
      };
    }
  });
  if (!browserRefusalMutant.pass) {
    throw new Error(
      `BENCH_MUTANT_SURVIVED: browser verifyAssets mutant did not refuse by name (${browserRefusalMutant.message})`,
    );
  }

  // Bar 1: Correctness check first + negative control mutant
  const correctness = {};
  for (const skeleton of skeletons) {
    const positive = await page.evaluate(
      (s) => window.__rigBench.checkCorrectness(s, { times: [0, 0.35, 0.7], mutant: 'none', arm: 'rig-c-pixi' }),
      skeleton,
    );
    if (!positive.pass) {
      throw new Error(
        `BENCH_CORRECTNESS_FAILED: ${skeleton} failed Bar 1 correctness check before benchmark: ${JSON.stringify(positive)}`,
      );
    }
    const mutant = await page.evaluate(
      (s) => window.__rigBench.checkCorrectness(s, { times: [0, 0.35, 0.7], mutant: 'time-offset', arm: 'rig-c-pixi' }),
      skeleton,
    );
    if (mutant.pass) {
      throw new Error(
        `BENCH_MUTANT_SURVIVED: ${skeleton} time-offset mutant passed Bar 1 correctness check: ${JSON.stringify(mutant)}`,
      );
    }
    let comparePositive = null;
    if (compareBundleInfo) {
      comparePositive = await page.evaluate(
        (s) =>
          window.__rigBench.checkCorrectness(s, {
            times: [0, 0.35, 0.7],
            mutant: 'none',
            arm: 'rig-c-pixi-compare',
          }),
        skeleton,
      );
      if (!comparePositive.pass) {
        throw new Error(
          `BENCH_CORRECTNESS_FAILED: ${skeleton} (rig-c-pixi-compare) failed Bar 1 correctness check before benchmark: ${JSON.stringify(comparePositive)}`,
        );
      }
    }
    correctness[skeleton] = comparePositive
      ? { positive, mutant, comparePositive }
      : { positive, mutant };
  }
  return { browserRefusalMutant, correctness };
}

export async function checkDrawCalls(page, frameRows, skeletons) {
  // Issue #41 Bar 1: Assert unmutated rig-c-pixi draw calls first (spineboy === 1, raptor <= 3)
  const bar1DrawCalls = evaluateBar1DrawCalls(frameRows, skeletons);
  if (!bar1DrawCalls.pass) {
    throw new Error(
      `BENCH_BAR1_DRAW_CALLS_FAILED: unmutated rig-c-pixi exceeded Bar 1 draw-call limits: ${bar1DrawCalls.violations.join('; ')}`,
    );
  }
  const bar1SyntheticMutant = evaluateBar1DrawCalls(
    frameRows.map((r) =>
      r.arm === 'rig-c-pixi' || r.arm === 'rig-c-pixi-compare'
        ? { ...r, drawCallsPerFrame: r.drawCallsPerFrame + 10 } : r,
    ),
    skeletons,
  );
  if (bar1SyntheticMutant.pass) {
    throw new Error(
      'BENCH_MUTANT_SURVIVED: evaluateBar1DrawCalls passed when +10 draw calls were injected into rig-c-pixi rows',
    );
  }

  // Negative control mutants for Issue #41 Bar 1 (per-instance RenderGroup & MeshGeometry batchMode 'auto')
  const drawCallMutants = await page.evaluate(() => window.__rigBench.checkDrawCallMutants());
  if (!drawCallMutants.pass) {
    throw new Error(
      `BENCH_MUTANT_SURVIVED: draw-call mutants did not break batching as expected: ${JSON.stringify(drawCallMutants)}`,
    );
  }
  return drawCallMutants;
}
