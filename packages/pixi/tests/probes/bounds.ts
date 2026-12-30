import { type PoseBounds, RigPlayer, type SlotFilter } from '@rig-c/play';
import { PixiRig } from '../../src/index.ts';
import { getAssets, defaultAnimationFor } from './context.ts';

export interface BoundsProbeOptions {
  rigName: string;
  animation?: string;
  times: readonly number[];
  mutant?: 'none' | 'ignore-filter' | 'inflate-width';
}

export interface BoundsCaseSummary {
  time: number;
  filterLabel: string;
  rigBounds: PoseBounds | null;
  bareBounds: PoseBounds | null;
  matches: boolean;
}

export interface BoundsProbeResult {
  rigName: string;
  animation: string;
  totalCases: number;
  allMatch: boolean;
  cases: BoundsCaseSummary[];
}

export async function boundsProbe(options: BoundsProbeOptions): Promise<BoundsProbeResult> {
  const assets = await getAssets(options.rigName);
  const animName = options.animation ?? defaultAnimationFor(assets);
  const mutant = options.mutant ?? 'none';

  const rig = new PixiRig(assets, { ticker: null, autoUpdate: false });
  const bare = new RigPlayer(document.createElement('div'), assets, {
    mode: assets.regions === 'none' ? 'canvas' : 'dom',
  });

  rig.play(animName);
  bare.play(animName);

  const slotNames = Array.from(new Set(rig.drawnFrame().order.map((s) => s.slot)));
  const firstSlot = slotNames[0] ?? '';
  const lastSlot = slotNames[slotNames.length - 1] ?? '';

  const filters: Array<{ label: string; filter: SlotFilter | null }> = [
    { label: 'all', filter: null },
    { label: `only:[${firstSlot},${lastSlot}]`, filter: [firstSlot, lastSlot] },
    { label: `hide:[${firstSlot}]`, filter: (slot: string) => slot !== firstSlot },
    { label: 'only:[]', filter: [] },
  ];

  const cases: BoundsCaseSummary[] = [];
  let allMatch = true;

  for (const t of options.times) {
    rig.seek(t);
    bare.seek(t);

    for (const { label, filter } of filters) {
      rig.slots = mutant === 'ignore-filter' ? null : filter;
      bare.slots = filter;

      let rb = rig.bounds();
      if (mutant === 'inflate-width' && rb !== null) {
        rb = { ...rb, width: rb.width + 5 };
      }
      const bb = bare.bounds();
      const matches = JSON.stringify(rb) === JSON.stringify(bb);
      if (!matches) {
        allMatch = false;
      }
      cases.push({
        time: t,
        filterLabel: label,
        rigBounds: rb,
        bareBounds: bb,
        matches,
      });
    }
  }

  rig.destroy();
  bare.dispose();

  return {
    rigName: options.rigName,
    animation: animName,
    totalCases: cases.length,
    allMatch,
    cases,
  };
}
