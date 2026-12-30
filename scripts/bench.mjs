import { parseTimingProtocol, parseTimingProtocolArgs, assertTimingProtocolRows } from '../bench/timing-protocol.ts';
import { writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { root } from './workspaces.mjs';
import { parseCompareBundleArgs } from './bench/bundles.mjs';
import { formatResultsMarkdown, formatSameFrameMarkdown } from './bench/markdown.mjs';
import { evaluatePairedReproducibility } from './bench/statistics.mjs';
import { runBenchmarkSuite } from './bench/suite.mjs';

export { parseCompareBundleArgs, formatResultsMarkdown, formatSameFrameMarkdown, evaluatePairedReproducibility, runBenchmarkSuite };
export { prepareCompareBundle } from './bench/bundles.mjs';
export { verifyBenchDiskAssets, verifyRefusalMutantOnDisk } from './bench/disk.mjs';
export { compareSameFrameReports, computePairedFrameTable, evaluateBar1DrawCalls } from './bench/statistics.mjs';
export { BENCH_CHROMIUM_ARGS } from './bench/suite.mjs';

// bench-repro.test.mjs reads this function here to mutate the denominator in memory.
export function evaluateReproducibility(run1Rows, run2Rows, maxRelDelta = 0.05) {
  const protocol = run1Rows[0]?.timingProtocol;
  if (protocol === undefined) throw new Error('BENCH_TIMING_PROTOCOL: reproducibility rows have no protocol');
  const expectedProtocol = parseTimingProtocol(protocol);
  assertTimingProtocolRows(expectedProtocol, run1Rows);
  assertTimingProtocolRows(expectedProtocol, run2Rows);
  const comparisons = [];
  for (const r1 of run1Rows) {
    const r2 = run2Rows.find(
      (item) =>
        item.skeleton === r1.skeleton &&
        item.arm === r1.arm &&
        item.instances === r1.instances,
    );
    if (!r2) {
      throw new Error(
        `BENCH_REPRO_MISSING_ROW: ${r1.skeleton} ${r1.arm} ${r1.instances}x missing in second run`,
      );
    }
    if (!Number.isFinite(r1.p50Ms) || r1.p50Ms <= 0 || !Number.isFinite(r2.p50Ms) || r2.p50Ms < 0) {
      throw new Error(`BENCH_REPRO_INVALID_P50: ${r1.skeleton} ${r1.arm} ${r1.instances}x found ${r1.p50Ms}/${r2.p50Ms}; expected finite p50s, run1 > 0 and run2 >= 0`);
    }
    const absDeltaMs = Math.abs(r2.p50Ms - r1.p50Ms);
    const relDelta = absDeltaMs / r1.p50Ms;
    const pass = relDelta <= maxRelDelta;
    comparisons.push({
      skeleton: r1.skeleton,
      arm: r1.arm,
      instances: r1.instances,
      run1P50Ms: r1.p50Ms,
      run2P50Ms: r2.p50Ms,
      absDeltaMs,
      relDelta,
      pass,
    });
  }
  return {
    maxRelDelta: Math.max(...comparisons.map((c) => c.relDelta)),
    pass: comparisons.every((c) => c.pass),
    comparisons,
  };
}

async function main() {
  const args = process.argv.slice(2);
  if (args.includes('--pose-split') && (args.includes('--same-frame') || args.includes('--check-repro') || args.some(arg => arg.startsWith('--compare-bundle')))) {
    throw new Error('BENCH_POSE_SPLIT: pose split cannot be combined with same-frame, repro or compare-bundle modes');
  }
  const timingProtocol = parseTimingProtocolArgs(args);
  const compareBundle = parseCompareBundleArgs(args);
  if (args.includes('--compare-control') && !compareBundle) throw new Error('BENCH_COMPARE_CONTROL: --compare-control needs --compare-bundle');
  if (args.includes('--official-control') && (!compareBundle || args.includes('--compare-control'))) throw new Error('BENCH_OFFICIAL_CONTROL: needs --compare-bundle without --compare-control');
  if (args.includes('--same-frame') && (args.includes('--check-repro') || args.some(a => a.startsWith('--timing-protocol')))) throw new Error('BENCH_SAME_FRAME: --check-repro and --timing-protocol do not apply; use two independent invocations');
  const isSmoke = args.includes('--smoke');
  const isJson = args.includes('--json');
  const checkRepro = args.includes('--check-repro');
  const writeResultsIdx = args.indexOf('--write-results');
  const writeResultsPath =
    writeResultsIdx !== -1 && args[writeResultsIdx + 1] && !args[writeResultsIdx + 1].startsWith('--')
      ? resolve(root, args[writeResultsIdx + 1])
      : args.includes('--write-results')
        ? resolve(root, 'bench/RESULTS.md')
        : null;

  const runsIdx = args.indexOf('--runs');
  const runs =
    runsIdx !== -1 && args[runsIdx + 1]
      ? Number(args[runsIdx + 1])
      : isSmoke
        ? 2
        : 7;

  const instancesIdx = args.indexOf('--instances');
  const instanceCounts =
    instancesIdx !== -1 && args[instancesIdx + 1]
      ? args[instancesIdx + 1].split(',').map((n) => Number(n.trim()))
      : isSmoke
        ? [1, 10]
        : [1, 10, 50, 100];

  const skeletonsIdx = args.indexOf('--skeletons');
  const skeletons =
    skeletonsIdx !== -1 && args[skeletonsIdx + 1]
      ? args[skeletonsIdx + 1].split(',').map((s) => s.trim())
      : ['spineboy', 'raptor'];

  const measuredFrames = isSmoke ? 60 : 76;
  const warmupFrames = isSmoke ? 20 : 60;

  const report = await runBenchmarkSuite({
    poseSplit: args.includes('--pose-split'),
    compareControl: args.includes('--compare-control'),
    officialControl: args.includes('--official-control'),
    timingProtocol,
    sameFrame: args.includes('--same-frame'),
    compareBundle,
    skeletons,
    instanceCounts,
    runs,
    warmupFrames,
    measuredFrames,
    checkRepro,
  });

  if (args.includes('--pose-split')) {
    console.log(JSON.stringify(report, null, 2));
    return;
  }
  if (args.includes('--same-frame')) {
    const output = isJson ? JSON.stringify(report, null, 2) : formatSameFrameMarkdown(report);
    if (writeResultsPath) writeFileSync(writeResultsPath, formatSameFrameMarkdown(report));
    console.log(output);
    return;
  }
  let reproReport = null;
  if (checkRepro && report.secondFrameTable) {
    reproReport = evaluateReproducibility(report.frameTable, report.secondFrameTable);
    const pairedRepro = report.secondPairedFrameTable
      ? evaluatePairedReproducibility(report.pairedFrameTable, report.secondPairedFrameTable)
      : null;
    delete report.secondFrameTable;
    delete report.secondPairedFrameTable;
    if (!reproReport.pass) {
      throw new Error(
        `BENCH_REPRODUCIBILITY_FAILED: maxRelDelta=${reproReport.maxRelDelta} > 0.05:\n${JSON.stringify(reproReport, null, 2)}`,
      );
    }
    // Verify negative control mutant for Bar 2 reproducibility check
    const driftedRows = report.frameTable.map((r) => ({
      ...r,
      p50Ms: r.p50Ms * 1.25,
    }));
    const driftCheck = evaluateReproducibility(report.frameTable, driftedRows);
    if (driftCheck.pass) {
      throw new Error('BENCH_MUTANT_SURVIVED: +25% drifted p50 rows passed reproducibility check');
    }
    report.reproducibility = {
      ...reproReport,
      ...(pairedRepro ? { paired: pairedRepro } : {}),
      driftMutantCaught: !driftCheck.pass,
    };
  }

  if (writeResultsPath) {
    writeFileSync(writeResultsPath, formatResultsMarkdown(report, reproReport));
  }

  if (isJson) {
    console.log(JSON.stringify(report, null, 2));
  } else {
    console.log(formatResultsMarkdown(report, reproReport));
  }
}

if (import.meta.main) {
  main().catch((err) => {
    console.error(err instanceof Error ? err.message : String(err));
    process.exit(1);
  });
}
