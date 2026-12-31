import { assertTimingProtocolRows } from '../../bench/timing-protocol.ts';
import { computePairedFrameTable, median, quantile } from './statistics.mjs';

export async function collectFrames(page, arms, { skeletons, instanceCounts, runs, warmupFrames, measuredFrames, timingProtocol, checkRepro }) {
  // Pre-warm V8 TurboFan JIT and WebGL batcher buffer pools up to max instance count
  const maxWarmInstances = Math.max(...instanceCounts);
  for (const skeleton of skeletons) {
    for (const arm of arms) {
      await page.evaluate(
        ({ s, a, maxCount }) => window.__rigBench.prepareBenchmarkStage(s, a, maxCount, 90),
        { s: skeleton, a: arm, maxCount: maxWarmInstances },
      );
      await page.evaluate((protocol) => window.__rigBench.runPreparedFrames(90, protocol), timingProtocol);
      await page.evaluate(() => window.__rigBench.disposePreparedStage());
    }
  }

  const toRowSummary = (
    skeleton,
    arm,
    instances,
    runP50s,
    runP95s,
    runMeans,
    runPoseP50s,
    runDrawP50s,
    drawCallsPerFrame,
    trianglesPerFrame,
  ) => ({
    timingProtocol,
    interleaving: 'ABAB',
    skeleton,
    arm,
    instances,
    runs,
    warmupFrames,
    measuredFrames,
    durationSeconds: Number((measuredFrames / 60).toFixed(2)),
    p50Ms: median(runP50s),
    p95Ms: median(runP95s),
    meanMs: median(runMeans),
    poseP50Ms: median(runPoseP50s),
    drawP50Ms: median(runDrawP50s),
    runP50sMs: runP50s,
    runP95sMs: runP95s,
    drawCallsPerFrame,
    trianglesPerFrame,
    heapUsedBytes: 0,
    heapDeltaBytes: 0,
  });

  // Pass 1: Frame time & draw calls across instance counts (ABAB interleaved per skeleton x instance row)
  const frameRows = [];
  const secondFrameRows = checkRepro ? [] : null;
  for (const skeleton of skeletons) {
    for (const instances of instanceCounts) {
      const collectedByArm = new Map(
        arms.map((arm) => [arm, { set1: [], set2: [] }]),
      );
      for (const arm of arms) {
        await page.evaluate(
          ({ s, a, count, warmup }) =>
            window.__rigBench.prepareBenchmarkStage(s, a, count, warmup, '/bench', {
              keepPrepared: true,
            }),
          { s: skeleton, a: arm, count: instances, warmup: warmupFrames },
        );
      }
      for (let r = 0; r < runs; r++) {
        for (const arm of arms) {
          const { set1, set2 } = await page.evaluate(
            ({ a, frames, repro, protocol }) =>
              window.__rigBench.runInterleavedArmBatch(a, frames, repro, protocol),
            {
              a: arm,
              frames: measuredFrames,
              repro: Boolean(secondFrameRows),
              protocol: timingProtocol,
            },
          );
          assertTimingProtocolRows(timingProtocol, set1);
          if (secondFrameRows) assertTimingProtocolRows(timingProtocol, set2);
          const bucket = collectedByArm.get(arm);
          bucket.set1.push(...set1);
          if (secondFrameRows) bucket.set2.push(...set2);
        }
      }
      await page.evaluate(() => window.__rigBench.disposePreparedStage());

      for (const arm of arms) {
        const { set1, set2 } = collectedByArm.get(arm);
        const run1P50s = set1.map((b) => b.p50Ms);
        const run1P95s = set1.map((b) => b.p95Ms);
        const run1Means = set1.map((b) => b.meanMs);
        const run1PoseP50s = set1.map((b) => b.poseP50Ms);
        const run1DrawP50s = set1.map((b) => b.drawP50Ms);
        const drawCallsPerFrame = set1[0]?.drawCallsPerFrame ?? 0;
        const trianglesPerFrame = set1[0]?.trianglesPerFrame ?? 0;

        frameRows.push(
          toRowSummary(
            skeleton,
            arm,
            instances,
            run1P50s,
            run1P95s,
            run1Means,
            run1PoseP50s,
            run1DrawP50s,
            drawCallsPerFrame,
            trianglesPerFrame,
          ),
        );
        if (secondFrameRows) {
          const run2P50s = set2.map((b) => b.p50Ms);
          const run2P95s = set2.map((b) => b.p95Ms);
          const run2Means = set2.map((b) => b.meanMs);
          const run2PoseP50s = set2.map((b) => b.poseP50Ms);
          const run2DrawP50s = set2.map((b) => b.drawP50Ms);
          secondFrameRows.push(
            toRowSummary(
              skeleton,
              arm,
              instances,
              run2P50s,
              run2P95s,
              run2Means,
              run2PoseP50s,
              run2DrawP50s,
              drawCallsPerFrame,
              trianglesPerFrame,
            ),
          );
        }
      }
    }
  }

  const pairedFrameTable = computePairedFrameTable(frameRows, arms);
  const secondPairedFrameTable = secondFrameRows
    ? computePairedFrameTable(secondFrameRows, arms)
    : null;
  return { frameRows, secondFrameRows, pairedFrameTable, secondPairedFrameTable };
}

export async function collectLoads(page, arms, skeletons, runs) {
  // Pass 2: Load time to first frame (cold network + PNG decode + WebGL upload, interleaved ABAB)
  const loadResults = [];
  for (const skeleton of skeletons) {
    const loadByArm = new Map(
      arms.map((arm) => [arm, { samples: [], drawCalls: 0 }]),
    );
    for (let r = 0; r < runs; r++) {
      for (const arm of arms) {
        const res = await page.evaluate(
          ({ s, a, idx }) => window.__rigBench.measureLoadToFirstFrame(s, a, idx),
          { s: skeleton, a: arm, idx: r },
        );
        const entry = loadByArm.get(arm);
        entry.samples.push(res.loadMs);
        entry.drawCalls = res.drawCalls;
      }
    }
    for (const arm of arms) {
      const entry = loadByArm.get(arm);
      loadResults.push({
        skeleton,
        arm,
        runs,
        p50Ms: median(entry.samples),
        p95Ms: quantile(entry.samples, 0.95),
        samplesMs: entry.samples,
        firstFrameDrawCalls: entry.drawCalls,
      });
    }
  }
  return loadResults;
}
