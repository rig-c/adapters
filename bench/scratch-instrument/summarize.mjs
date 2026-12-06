import { readFileSync } from 'node:fs';
import { basename } from 'node:path';

function median(values) {
  if (!values.length || values.some(value => !Number.isFinite(value))) {
    throw new Error('Expected finite nonempty frame timings');
  }
  const sorted = [...values].sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2;
}

function section(run) {
  const arms = Object.fromEntries(run.names.map((name, i) => [name, run.per[i].total]));
  function contrast(a, b) {
    if (arms[a].length !== arms[b].length) throw new Error('Unpaired frame counts');
    return median(arms[a].map((time, i) => Math.log(time / arms[b][i])));
  }
  const copies = 'ours#1' in arms;
  const ours = copies ? 'ours#1' : 'ours';
  const off = copies ? 'off#1' : 'off';
  const estimate = copies ? median(arms[ours].map((time, i) => {
    return (Math.log(time / arms[off][i]) + Math.log(arms['ours#2'][i] / arms['off#2'][i])) / 2;
  })) : contrast(ours, off);
  const signed = copies ? [contrast('ours#1', 'ours#2'), contrast('off#1', 'off#2')] : [];
  return {
    estimate,
    first: contrast(ours, off),
    signed,
    armMs: Object.values(arms).map(median),
    order: run.names,
    load: run.loadBefore?.[0] ?? null,
    probe: run.before ? [median(run.before.samples), median(run.after.samples)] : null,
    quarters: run.names.map(name => Array.from({ length: 4 }, (_, i) =>
      median(arms[name].slice(i * arms[name].length / 4, (i + 1) * arms[name].length / 4)))),
  };
}

const pct = log => 100 * Math.expm1(log);
const rounded = x => typeof x === 'number' ? Number(x.toFixed(3)) : x;
function report(s) {
  return {
    ratio: Math.exp(s.estimate), firstRatio: Math.exp(s.first), aaSignedPct: s.signed.map(pct),
    order: s.order, armMs: s.armMs, load: s.load, probeMs: s.probe,
    quartersMs: process.env.QUARTERS === '1' ? s.quarters : undefined,
  };
}

for (const file of process.argv.slice(2)) {
  const raw = JSON.parse(readFileSync(file, 'utf8'));
  for (const [rig, r] of Object.entries(raw.skeletons)) {
    const first = section(r.pair);
    const second = section(r.aa);
    const floor = Math.max(...[...first.signed, ...second.signed].map(Math.abs));
    const gap = Math.abs(second.estimate - first.estimate);
    const result = {
      file: basename(file), mode: raw.mode ?? null, rig, loadLaunch: raw.loadBefore[0],
      renderer: (raw.machine ?? raw.gpu)?.renderer,
      first: report(first), noFinish: r.pairNoFinish ? report(section(r.pairNoFinish)) : null,
      second: report(second), gapPct: pct(gap), floorPct: pct(floor), within: gap <= floor,
      gcHeap: r.gcBefore ? [r.gcBefore.heap, r.gcAfter.heap] : undefined,
    };
    console.log(JSON.stringify(result, (_, value) => rounded(value)));
  }
}
