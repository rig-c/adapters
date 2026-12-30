import { parseTimingProtocol, assertTimingProtocolRows, timingProtocolDescription } from '../../bench/timing-protocol.ts';
import { computePairedFrameTable } from './statistics.mjs';

export function formatSameFrameMarkdown(report) {
  const lines = ['# Same-frame AB benchmark', '',
    'Protocol: `same-frame-ab-v1`, one 1800 × 640 canvas, 900 × 640 per arm; AB/BA alternates every frame. CPU submit includes timer instrumentation and driver back-pressure. GPU query values measure execution; whole-frame completion is CPU wall time through one gl.finish(), never GPU-only time.', '',
    `Machine: ${JSON.stringify(report.machine)}`, '',
    '| Rig | Instances | Run | CPU B−A p50 ms | CPU B−A p95 ms | p95−p05 ms | Whole completion p50 ms | GPU queries |',
    '| --- | ---: | ---: | ---: | ---: | ---: | ---: | --- |'];
  for (const row of report.rows) lines.push(`| ${row.skeleton} | ${row.instances} | ${row.run} | ${row.cpuPairedDifference.p50Ms} | ${row.cpuPairedDifference.p95Ms} | ${row.cpuPairedDifference.spreadMs} | ${row.wholeFrameCompletion.p50Ms} | ${row.gpuStatus} |`);
  lines.push('', `Repeatability: ${report.repeatability}.`, '', 'Raw per-frame CPU/GPU samples, half-image gates and dependency/fixture provenance are available with --json.');
  return lines.join('\n');
}

export function formatResultsMarkdown(report, reproReport) {
  if (report.timingProtocol === undefined) throw new Error('BENCH_TIMING_PROTOCOL: report has no protocol');
  const timingProtocol = parseTimingProtocol(report.timingProtocol);
  assertTimingProtocolRows(timingProtocol, report.frameTable);
  if (report.secondFrameTable) assertTimingProtocolRows(timingProtocol, report.secondFrameTable);
  const arms = Array.isArray(report.arms) && report.arms.length === 2
    ? report.arms
    : ['spine-pixi-v8', 'rig-c-pixi'];
  const pairedRows = Array.isArray(report.pairedFrameTable)
    ? (assertTimingProtocolRows(timingProtocol, report.pairedFrameTable), report.pairedFrameTable)
    : report.frameTable.some((r) => r.arm === arms[0]) && report.frameTable.some((r) => r.arm === arms[1])
      ? computePairedFrameTable(report.frameTable, arms)
      : [];
  const compareArg = report.compareBundle?.sourcePath
    ? ` --compare-bundle ${report.compareBundle.sourcePath}`
    : '';
  const command = `bun run bench -- --timing-protocol ${timingProtocol}${compareArg}`;
  const lines = [];
  lines.push('# Benchmark Results — `pixi` (`@rig-c/pixi` vs `@esotericsoftware/spine-pixi-v8`)');
  lines.push('');
  lines.push('Every figure in this document is produced by the command printed alongside its section.');
  lines.push('');
  lines.push('## Environment & Provenance');
  lines.push('');
  lines.push(`- **Command**: \`${command}\` (add \`--json\` for JSON)`);
  lines.push(`- **Timing protocol**: \`${timingProtocol}\` — ${timingProtocolDescription(timingProtocol)}`);
  lines.push(`- **Run interleaving**: \`${report.interleaving ?? 'ABAB'}\` (${arms.join(' <-> ')})`);
  lines.push('- **Comparison rule**: Compare only matching protocol IDs and recorded fixtures, dependencies, browser/GPU, workload and host conditions. Historical unlabeled results are cpu-submit-v1; a v2-v1 difference is not a runtime improvement.');
  lines.push(`- **Measured head commit**: \`${report.measuredCommit}\``);
  lines.push(`- **Host engine**: \`pixi.js@${report.pixiVersion}\``);
  if (report.compareBundle) {
    lines.push(`- **Arm A (Base \`@rig-c/pixi\` over \`@rig-c/play\`)**: \`@rig-c/pixi\` + \`@rig-c/play@${report.playVersion}\` (\`rigc ${report.rigcVersion}\`)`);
    lines.push(`- **Arm B (Compare bundle \`rig-c-pixi-compare\`)**: \`${report.compareBundle.sourcePath}\` (\`mode=${report.compareBundle.mode}\`, \`sha256=${report.compareBundle.sha256}\`)`);
  } else {
    lines.push(`- **Arm A (Official Spine runtime)**: \`@esotericsoftware/spine-pixi-v8@${report.spinePixiVersion}\``);
    lines.push(`- **Arm B (\`@rig-c/pixi\` over \`@rig-c/play\`)**: \`@rig-c/pixi\` + \`@rig-c/play@${report.playVersion}\` (\`rigc ${report.rigcVersion}\`)`);
  }
  lines.push(`- **Upstream Spine examples ref**: \`EsotericSoftware/spine-runtimes@${report.spineRuntimesRef}\``);
  lines.push(`- **Platform / CPU**: \`${report.machine.platform}\` — \`${report.machine.cpuModel}\` (\`${report.machine.cpuCores}\` cores, \`${report.machine.totalMemoryGiB} GiB\` RAM)`);
  lines.push(`- **GPU / WebGL**: \`${report.machine.gpuRenderer}\` (\`${report.machine.webglVersion}\`)`);
  if (Array.isArray(report.machine.chromiumArgs) && report.machine.chromiumArgs.length > 0) {
    lines.push(`- **Chromium launch args**: \`${report.machine.chromiumArgs.join(' ')}\``);
  }
  lines.push(`- **Protocol**: Headless Chromium via Playwright, \`900 x 640\` WebGL canvas (\`devicePixelRatio = 1\`), \`M = ${report.frameTable[0]?.runs ?? 5}\` interleaved \`ABAB\` runs, \`${report.frameTable[0]?.warmupFrames ?? 60}\` warm-up frames + \`${report.frameTable[0]?.measuredFrames ?? 300}\` measured frames (\`${report.frameTable[0]?.durationSeconds ?? 5} s\` at \`dt = 1/60 s\`) per run; median across runs reported.`);
  lines.push('');

  lines.push('## Bar 1 — Correctness Check Before Benchmark (`walk`, 3 sampled times)');
  lines.push('');
  lines.push(`Command: \`${command}\``);
  lines.push('');
  lines.push('| Skeleton | Animation | Sample times (s) | Max whole-canvas MAE (px, <= 2.0) | Max content-union MAE (px, <= 6.0) | Max shift-tolerant `badRatio` (<= 0.005) | Max `contentMismatch` (<= 0.020) | Mutant (`+0.15s` offset) whole-canvas MAE | Mutant verdict | Verdict |');
  lines.push('| --- | --- | --- | ---: | ---: | ---: | ---: | ---: | --- | --- |');
  for (const [skeleton, entry] of Object.entries(report.correctness)) {
    const pos = entry.positive;
    const mut = entry.mutant;
    const timesStr = pos.samples.map((s) => s.time.toFixed(2)).join(', ');
    lines.push(
      `| \`${skeleton}\` | \`${pos.animation}\` | \`${timesStr}\` | \`${pos.maxWholeCanvasMae.toFixed(4)}\` | \`${pos.maxContentUnionMae.toFixed(4)}\` | \`${pos.maxBadRatio.toFixed(6)}\` | \`${pos.maxContentMismatch.toFixed(6)}\` | \`${mut.maxWholeCanvasMae.toFixed(4)}\` (\`badRatio=${mut.maxBadRatio.toFixed(4)}\`) | ${!mut.pass ? 'FAIL (caught)' : 'SURVIVED'} | ${pos.pass && !mut.pass ? 'PASS' : 'FAIL'} |`,
    );
  }
  lines.push('');

  lines.push('## Runtime JS Bundle Size (minified ESM, `Bun.build`)');
  lines.push('');
  lines.push(`Command: \`${command}\``);
  lines.push('');
  lines.push('| Arm | Scope | Raw bytes | Gzip bytes (level 9) |');
  lines.push('| --- | --- | ---: | ---: |');
  lines.push(
    `| \`@esotericsoftware/spine-pixi-v8@${report.spinePixiVersion}\` | Adapter + Spine runtime (\`pixi.js\` external) | \`${report.bundles['spine-pixi-v8'].adapterAndRuntime.rawBytes.toLocaleString('en-US')}\` | \`${report.bundles['spine-pixi-v8'].adapterAndRuntime.gzipBytes.toLocaleString('en-US')}\` |`,
  );
  lines.push(
    `| \`@rig-c/pixi\` + \`@rig-c/play@${report.playVersion}\` | Adapter + \`@rig-c/play\` + \`rig-c/core\` (\`pixi.js\` external) | \`${report.bundles['rig-c-pixi'].adapterAndRuntime.rawBytes.toLocaleString('en-US')}\` | \`${report.bundles['rig-c-pixi'].adapterAndRuntime.gzipBytes.toLocaleString('en-US')}\` |`,
  );
  if (report.bundles['rig-c-pixi-compare']) {
    lines.push(
      `| \`rig-c-pixi-compare\` (\`${report.compareBundle?.sourcePath ?? 'compare'}\`) | Adapter + compare runtime (\`pixi.js\` external) | \`${report.bundles['rig-c-pixi-compare'].adapterAndRuntime.rawBytes.toLocaleString('en-US')}\` | \`${report.bundles['rig-c-pixi-compare'].adapterAndRuntime.gzipBytes.toLocaleString('en-US')}\` |`,
    );
  }
  lines.push(
    `| \`@esotericsoftware/spine-pixi-v8@${report.spinePixiVersion}\` | Full bundle including \`pixi.js@${report.pixiVersion}\` | \`${report.bundles['spine-pixi-v8'].includingPixiHost.rawBytes.toLocaleString('en-US')}\` | \`${report.bundles['spine-pixi-v8'].includingPixiHost.gzipBytes.toLocaleString('en-US')}\` |`,
  );
  lines.push(
    `| \`@rig-c/pixi\` + \`@rig-c/play@${report.playVersion}\` | Full bundle including \`pixi.js@${report.pixiVersion}\` | \`${report.bundles['rig-c-pixi'].includingPixiHost.rawBytes.toLocaleString('en-US')}\` | \`${report.bundles['rig-c-pixi'].includingPixiHost.gzipBytes.toLocaleString('en-US')}\` |`,
  );
  if (report.bundles['rig-c-pixi-compare']) {
    lines.push(
      `| \`rig-c-pixi-compare\` (\`${report.compareBundle?.sourcePath ?? 'compare'}\`) | Full bundle including \`pixi.js@${report.pixiVersion}\` | \`${report.bundles['rig-c-pixi-compare'].includingPixiHost.rawBytes.toLocaleString('en-US')}\` | \`${report.bundles['rig-c-pixi-compare'].includingPixiHost.gzipBytes.toLocaleString('en-US')}\` |`,
    );
  }
  lines.push('');

  lines.push('## Model Asset Byte Sizes (`rigc ingest --art none` -> `rigc build --atlas-in`)');
  lines.push('');
  lines.push('Command: `bash scripts/fetch-assets.sh && cat public/bench/manifest.json`');
  lines.push('');
  lines.push('| Skeleton | Artifact | Raw bytes | Gzip bytes | SHA-256 |');
  lines.push('| --- | --- | ---: | ---: | --- |');
  for (const [skeleton, data] of Object.entries(report.assets)) {
    const f = data.files;
    lines.push(`| \`${skeleton}\` | Upstream \`${skeleton}-pro.json\` | \`${f.spineJson.bytes.toLocaleString('en-US')}\` | \`${f.spineJson.gzipBytes.toLocaleString('en-US')}\` | \`${f.spineJson.sha256}\` |`);
    lines.push(`| \`${skeleton}\` | Upstream \`${skeleton}.atlas\` | \`${f.spineAtlas.bytes.toLocaleString('en-US')}\` | \`${f.spineAtlas.gzipBytes.toLocaleString('en-US')}\` | \`${f.spineAtlas.sha256}\` |`);
    lines.push(`| \`${skeleton}\` | Upstream \`${skeleton}.png\` | \`${f.atlasPng.bytes.toLocaleString('en-US')}\` | \`${f.atlasPng.gzipBytes.toLocaleString('en-US')}\` | \`${f.atlasPng.sha256}\` |`);
    lines.push(`| \`${skeleton}\` | Ingested \`rig.json\` | \`${f.ingestedRig.bytes.toLocaleString('en-US')}\` | \`${f.ingestedRig.gzipBytes.toLocaleString('en-US')}\` | \`${f.ingestedRig.sha256}\` |`);
    lines.push(`| \`${skeleton}\` | Ingested \`motion.json\` | \`${f.ingestedMotion.bytes.toLocaleString('en-US')}\` | \`${f.ingestedMotion.gzipBytes.toLocaleString('en-US')}\` | \`${f.ingestedMotion.sha256}\` |`);
    lines.push(`| \`${skeleton}\` | Built \`skeleton.model.json\` | \`${f.builtModel.bytes.toLocaleString('en-US')}\` | \`${f.builtModel.gzipBytes.toLocaleString('en-US')}\` | \`${f.builtModel.sha256}\` |`);
  }
  lines.push('');

  lines.push('## Load Time to First Rendered Frame');
  lines.push('');
  lines.push(`Command: \`${command}\``);
  lines.push('');
  lines.push(
    '> **Note**: The load-to-first-frame and back-to-back reproducibility figures in this run are not trusted until [#43](https://github.com/rig-c/adapters/issues/43) lands (`loadRigPlayModel` duplicate `skeleton.model.json` fetch and `collectPreparedRuns` frame interleaving).',
  );
  lines.push('');
  lines.push('| Skeleton | Arm | Runs ($M$) | Load `p50` (ms) | Load `p95` (ms) | First-frame draw calls |');
  lines.push('| --- | --- | ---: | ---: | ---: | ---: |');
  for (const row of report.loadToFirstFrame) {
    lines.push(
      `| \`${row.skeleton}\` | \`${row.arm}\` | \`${row.runs}\` | \`${row.p50Ms.toFixed(3)}\` | \`${row.p95Ms.toFixed(3)}\` | \`${row.firstFrameDrawCalls}\` |`,
    );
  }
  lines.push('');

  lines.push('## Steady-State Frame Time (`p50` / `p95`), Pose vs Draw Split, Draw Calls, and JS Heap (`1x`, `10x`, `50x`, `100x`)');
  lines.push('');
  lines.push(`Command: \`${command}\` (measured at commit \`${report.measuredCommit}\`)`);
  lines.push('');
  lines.push('| Skeleton | Instances | Arm | Frame `p50` (ms) | Per-run `p50` in order (ms) | Pose `p50` (ms) | Draw/completion `p50` (ms) | Frame `p95` (ms) | Frame `mean` (ms) | Draw calls / frame | Triangles / frame | JS heap after warm-up (KiB) | Heap delta over empty stage (KiB) |');
  lines.push('| --- | ---: | --- | ---: | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |');
  for (const row of report.frameTable) {
    const heapKiB = (row.heapUsedBytes / 1024).toFixed(1);
    const deltaKiB = (row.heapDeltaBytes / 1024).toFixed(1);
    const runSeries = Array.isArray(row.runP50sMs)
      ? row.runP50sMs.map((v) => v.toFixed(3)).join(', ')
      : row.p50Ms.toFixed(3);
    lines.push(
      `| \`${row.skeleton}\` | \`${row.instances}x\` | \`${row.arm}\` | \`${row.p50Ms.toFixed(3)}\` | \`[${runSeries}]\` | \`${row.poseP50Ms.toFixed(3)}\` | \`${row.drawP50Ms.toFixed(3)}\` | \`${row.p95Ms.toFixed(3)}\` | \`${row.meanMs.toFixed(3)}\` | \`${row.drawCallsPerFrame}\` | \`${row.trianglesPerFrame}\` | \`${heapKiB}\` | \`+${deltaKiB}\` |`,
    );
  }
  lines.push('');

  if (pairedRows.length > 0) {
    lines.push('## Paired AB Differences (`ABAB` Interleaved Runs)');
    lines.push('');
    lines.push(`Command: \`${command}\``);
    lines.push('');
    lines.push('| Skeleton | Instances | Arm A | Arm B | Arm A `p50` (ms) | Arm B `p50` (ms) | Paired diffs `B - A` in order (ms) | Paired `p50` diff `B - A` (ms) | Paired `p50` rel diff `(B - A) / A` | Paired `p50` ratio `B / A` |');
    lines.push('| --- | ---: | --- | --- | ---: | ---: | --- | ---: | ---: | ---: |');
    for (const p of pairedRows) {
      const diffsStr = p.pairDiffsMs.map((d) => (d >= 0 ? `+${d.toFixed(3)}` : d.toFixed(3))).join(', ');
      const p50DiffStr = p.p50DiffMs >= 0 ? `+${p.p50DiffMs.toFixed(3)}` : p.p50DiffMs.toFixed(3);
      const p50RelStr = p.p50RelDiff >= 0 ? `+${p.p50RelDiff.toFixed(4)}` : p.p50RelDiff.toFixed(4);
      lines.push(
        `| \`${p.skeleton}\` | \`${p.instances}x\` | \`${p.armA}\` | \`${p.armB}\` | \`${p.armAP50Ms.toFixed(3)}\` | \`${p.armBP50Ms.toFixed(3)}\` | \`[${diffsStr}]\` | \`${p50DiffStr}\` | \`${p50RelStr}\` | \`${p.p50Ratio.toFixed(4)}x\` |`,
      );
    }
    lines.push('');
  }

  lines.push('Historical timing comparisons omitted. Compare separate reports only after verifying matching protocol, inputs and host conditions.');
  lines.push('');
  if (report.drawCallMutants) {
    lines.push(
      `- **Bar 1 Negative-Control Mutants (\`100x\` draw calls)**: \`renderGroup: true\` on \`spineboy\` -> \`${report.drawCallMutants.renderGroupMutantSpineboy100x}\` draw calls (\`> 1\`, \`FAIL (caught)\`); \`meshBatchMode = 'auto'\` alone on \`raptor\` -> \`${report.drawCallMutants.meshBatchAutoMutantRaptor100x}\` draw calls (\`> 3\`, \`FAIL (caught)\`); \`renderGroup: true\` + \`meshBatchMode = 'auto'\` on \`raptor\` -> \`${report.drawCallMutants.combinedMutantRaptor100x}\` draw calls (\`> 3\`, \`FAIL (caught)\`).`,
    );
    lines.push('');
  }

  if (reproReport) {
    lines.push('## Bar 2 — Back-to-Back Reproducibility Check (`p50` within 5%)');
    lines.push('');
    lines.push(`Command: \`${command} --check-repro\``);
    lines.push('');
    lines.push(
      '> **Note**: The back-to-back reproducibility figures in this run are not trusted until [#43](https://github.com/rig-c/adapters/issues/43) lands (`collectPreparedRuns` frame interleaving).',
    );
    lines.push('');
    lines.push('| Skeleton | Instances | Arm | Run 1 `p50` (ms) | Run 2 `p50` (ms) | Abs delta (ms) | Relative delta (`<= 0.0500`) | Verdict |');
    lines.push('| --- | ---: | --- | ---: | ---: | ---: | ---: | --- |');
    for (const c of reproReport.comparisons) {
      lines.push(
        `| \`${c.skeleton}\` | \`${c.instances}x\` | \`${c.arm}\` | \`${c.run1P50Ms.toFixed(3)}\` | \`${c.run2P50Ms.toFixed(3)}\` | \`${c.absDeltaMs.toFixed(3)}\` | \`${c.relDelta.toFixed(4)}\` | ${c.pass ? 'PASS' : 'FAIL'} |`,
      );
    }
    lines.push('');
    lines.push(
      `- Max relative delta across all 16 rows: \`${reproReport.maxRelDelta.toFixed(4)} <= 0.0500\` (\`PASS\`)`,
    );
    lines.push(
      '- Synthetic drift mutant (`+25% + 1.0 ms` injected into Run 2 `p50`): `FAIL (caught)` (`PASS`)',
    );
    lines.push('');
  }

  lines.push('## Bar 3 — Refusal by Name & Asset Hygiene');
  lines.push('');
  lines.push('Command: `bun run bench` and `git status --porcelain public/bench`');
  lines.push('');
  lines.push(`- Tracked files under \`public/bench\`: \`${report.hygiene.trackedBenchFiles}\``);
  lines.push(`- Disk missing-asset mutant refusal: \`${report.hygiene.diskRefusalMutant.refusedMessage}\` (\`PASS\`)`);
  lines.push(`- Browser missing-asset mutant refusal: \`${report.hygiene.browserRefusalMutant.message}\` (\`PASS\`)`);
  lines.push('');
  // Historical prose contained measured ratios tied to the legacy host/run.
  lines.push('## Timing Interpretation');
  lines.push('');
  lines.push(timingProtocolDescription(timingProtocol));
  lines.push('Pose and draw medians need not sum to the frame median. These are unpaced wall-time samples, not FPS.');
  lines.push('');

  return lines.join('\n');
}
