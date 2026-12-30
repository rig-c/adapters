import { parseTimingProtocol, assertTimingProtocolRows } from '../../bench/timing-protocol.ts';

export function median(values, decimals = 3) {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 0
    ? Number(((sorted[mid - 1] + sorted[mid]) / 2).toFixed(decimals))
    : Number(sorted[mid].toFixed(decimals));
}

export function quantile(values, q, decimals = 3) {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const pos = (sorted.length - 1) * q;
  const base = Math.floor(pos);
  const rest = pos - base;
  const val = base + 1 < sorted.length
    ? sorted[base] + rest * (sorted[base + 1] - sorted[base])
    : sorted[base];
  return Number(val.toFixed(decimals));
}

export function evaluateBar1DrawCalls(frameRows, skeletons = ['spineboy', 'raptor']) {
  const maxBySkeleton = { spineboy: 1, raptor: 3 };
  const violations = [];
  for (const skeleton of skeletons) {
    const limit = maxBySkeleton[skeleton];
    if (limit === undefined) continue;
    const rows = frameRows.filter(
      (r) => r.skeleton === skeleton && (r.arm === 'rig-c-pixi' || r.arm === 'rig-c-pixi-compare'),
    );
    if (rows.length === 0) {
      violations.push(`${skeleton} missing rig-c-pixi rows`);
      continue;
    }
    for (const row of rows) {
      if (row.drawCallsPerFrame > limit) {
        violations.push(
          `${row.skeleton} ${row.instances}x ${row.arm} drawCallsPerFrame=${row.drawCallsPerFrame} (expected <= ${limit})`,
        );
      }
    }
  }
  return {
    pass: violations.length === 0,
    violations,
  };
}

export function computePairedFrameTable(frameRows, arms = ['spine-pixi-v8', 'rig-c-pixi']) {
  if (!Array.isArray(arms) || arms.length !== 2) {
    throw new Error(`BENCH_PAIRED_MISMATCH: expected 2 arms for ABAB pairing, got ${JSON.stringify(arms)}`);
  }
  const [armA, armB] = arms;
  const protocol = frameRows[0]?.timingProtocol;
  if (protocol === undefined) {
    throw new Error('BENCH_TIMING_PROTOCOL: paired frame rows have no protocol');
  }
  const expectedProtocol = parseTimingProtocol(protocol);
  assertTimingProtocolRows(expectedProtocol, frameRows);

  const rowsA = frameRows.filter((r) => r.arm === armA);
  if (rowsA.length === 0) {
    throw new Error(`BENCH_PAIRED_MISMATCH: no rows found for armA "${armA}"`);
  }
  const paired = [];
  for (const rowA of rowsA) {
    const rowB = frameRows.find(
      (r) => r.skeleton === rowA.skeleton && r.instances === rowA.instances && r.arm === armB,
    );
    if (!rowB) {
      throw new Error(
        `BENCH_PAIRED_MISMATCH: missing armB "${armB}" row for ${rowA.skeleton} ${rowA.instances}x`,
      );
    }
    const runAP50s = Array.isArray(rowA.runP50sMs) ? rowA.runP50sMs : [rowA.p50Ms];
    const runBP50s = Array.isArray(rowB.runP50sMs) ? rowB.runP50sMs : [rowB.p50Ms];
    if (runAP50s.length === 0 || runAP50s.length !== runBP50s.length) {
      throw new Error(
        `BENCH_PAIRED_MISMATCH: ${rowA.skeleton} ${rowA.instances}x run count mismatch (${armA}=${runAP50s.length}, ${armB}=${runBP50s.length})`,
      );
    }
    const pairDiffsMs = [];
    const pairRelDiffs = [];
    const pairRatios = [];
    for (let r = 0; r < runAP50s.length; r++) {
      const a = runAP50s[r];
      const b = runBP50s[r];
      if (!(a > 0) || !(b > 0)) {
        throw new Error(
          `BENCH_PAIRED_MISMATCH: ${rowA.skeleton} ${rowA.instances}x pair ${r} has non-positive p50 (${armA}=${a}, ${armB}=${b})`,
        );
      }
      pairDiffsMs.push(Number((b - a).toFixed(3)));
      pairRelDiffs.push(Number(((b - a) / a).toFixed(4)));
      pairRatios.push(Number((b / a).toFixed(4)));
    }
    paired.push({
      timingProtocol: expectedProtocol,
      interleaving: 'ABAB',
      skeleton: rowA.skeleton,
      instances: rowA.instances,
      runs: runAP50s.length,
      armA,
      armB,
      armAP50Ms: rowA.p50Ms,
      armBP50Ms: rowB.p50Ms,
      armARunP50sMs: [...runAP50s],
      armBRunP50sMs: [...runBP50s],
      pairDiffsMs,
      pairRelDiffs,
      pairRatios,
      p50DiffMs: median(pairDiffsMs, 3),
      p95DiffMs: quantile(pairDiffsMs, 0.95, 3),
      p50RelDiff: median(pairRelDiffs, 4),
      p50Ratio: median(pairRatios, 4),
    });
  }
  return paired;
}

export function evaluatePairedReproducibility(pairedRows1, pairedRows2, maxSpread = 0.05) {
  const protocol = pairedRows1[0]?.timingProtocol;
  if (protocol === undefined) {
    throw new Error('BENCH_TIMING_PROTOCOL: paired reproducibility rows have no protocol');
  }
  const expectedProtocol = parseTimingProtocol(protocol);
  assertTimingProtocolRows(expectedProtocol, pairedRows1);
  assertTimingProtocolRows(expectedProtocol, pairedRows2);

  const comparisons = [];
  for (const p1 of pairedRows1) {
    const p2 = pairedRows2.find(
      (item) =>
        item.skeleton === p1.skeleton &&
        item.instances === p1.instances &&
        item.armA === p1.armA &&
        item.armB === p1.armB,
    );
    if (!p2) {
      throw new Error(
        `BENCH_REPRO_MISSING_ROW: paired row ${p1.skeleton} ${p1.instances}x (${p1.armA} vs ${p1.armB}) missing in second run`,
      );
    }
    const absDiffSpreadMs = Number(Math.abs(p2.p50DiffMs - p1.p50DiffMs).toFixed(3));
    const relDiffSpread = Number(
      (absDiffSpreadMs / Math.max(Math.abs(p1.p50DiffMs), 1e-6)).toFixed(4),
    );
    const absRelDiffSpread = Number(Math.abs(p2.p50RelDiff - p1.p50RelDiff).toFixed(4));
    const ratioRelSpread = Number(
      (Math.abs(p2.p50Ratio - p1.p50Ratio) / Math.max(p1.p50Ratio, 1e-6)).toFixed(4),
    );
    const pass = relDiffSpread <= maxSpread;
    const ratioPass = ratioRelSpread <= maxSpread;
    comparisons.push({
      skeleton: p1.skeleton,
      instances: p1.instances,
      armA: p1.armA,
      armB: p1.armB,
      run1P50DiffMs: p1.p50DiffMs,
      run2P50DiffMs: p2.p50DiffMs,
      absDiffSpreadMs,
      relDiffSpread,
      run1P50RelDiff: p1.p50RelDiff,
      run2P50RelDiff: p2.p50RelDiff,
      absRelDiffSpread,
      run1P50Ratio: p1.p50Ratio,
      run2P50Ratio: p2.p50Ratio,
      ratioRelSpread,
      pass,
      ratioPass,
    });
  }
  return {
    maxRelDiffSpread: Math.max(...comparisons.map((c) => c.relDiffSpread)),
    maxAbsRelDiffSpread: Math.max(...comparisons.map((c) => c.absRelDiffSpread)),
    maxRatioRelSpread: Math.max(...comparisons.map((c) => c.ratioRelSpread)),
    pass: comparisons.every((c) => c.pass),
    ratioPass: comparisons.every((c) => c.ratioPass),
    comparisons,
  };
}

// No floor: near-zero signed differences can be intrinsically unstable. Exact
// zero against zero is zero spread; zero against nonzero cannot pass.
export function compareSameFrameReports(first, second, limit = 0.05) {
  if (first.mode !== 'same-frame-ab-v1' || second.mode !== first.mode) throw new Error('BENCH_SAME_FRAME: report mode mismatch');
  for (const field of ['arms', 'assets', 'machine', 'rigcVersion', 'spineRuntimesRef', 'pixiVersion', 'playVersion', 'compareBundle']) {
    if (first[field] === undefined || second[field] === undefined || JSON.stringify(first[field]) !== JSON.stringify(second[field])) {
      throw new Error(`BENCH_SAME_FRAME: missing or mismatched provenance ${field}`);
    }
  }
  const group = report => {
    const groups = new Map();
    for (const row of report.rows) {
      if (!row.frames?.length || row.frames.some(f => f.arms?.length !== 2 || f.arms.some(a => !Number.isFinite(a.cpuMs) || a.cpuMs < 0))) throw new Error('BENCH_SAME_FRAME: invalid CPU samples');
      const key = JSON.stringify([row.skeleton, row.instances, row.arms, row.warmupFrames, row.measuredFrames]);
      const list = groups.get(key) ?? [];
      list.push(...row.frames.map(f => f.arms[1].cpuMs - f.arms[0].cpuMs));
      groups.set(key, list);
    }
    if (!groups.size) throw new Error('BENCH_SAME_FRAME: empty report rows');
    return groups;
  };
  const a = group(first), b = group(second);
  if (a.size !== b.size || [...a.keys()].some(k => !b.has(k))) throw new Error('BENCH_SAME_FRAME: workload mismatch');
  return [...a].map(([key, values]) => {
    const rawMedian = samples => {
      const sorted = [...samples].sort((a, b) => a - b);
      const mid = Math.floor(sorted.length / 2);
      return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
    };
    if (values.length !== b.get(key).length) throw new Error('BENCH_SAME_FRAME: sample count mismatch');
    const x = rawMedian(values), y = rawMedian(b.get(key));
    const spread = x === 0 && y === 0 ? 0 : x === 0 ? null : Math.abs(y - x) / Math.abs(x);
    return { key, firstP50Ms: x, secondP50Ms: y, relativeSpread: spread, pass: spread !== null && spread <= limit };
  });
}
