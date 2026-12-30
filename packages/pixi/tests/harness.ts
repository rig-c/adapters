import { BLEND_PIXI } from '../src/index.ts';
import { inspectRigSlots, geometryProbe } from './probes/geometry.ts';
import { pictureCaptureProbe } from './probes/picture.ts';
import { batchProbe, batchRefusalProbe } from './probes/batch.ts';
import { identityProbe } from './probes/identity.ts';
import { pmaProbe } from './probes/pma.ts';
import { refusalProbe, pixiRigRefusalAndFreezeProbe } from './probes/refusals.ts';
import { parityProbe } from './probes/parity.ts';
import { tickerProbe } from './probes/ticker.ts';
import { multiInstanceProbe } from './probes/multi-instance.ts';
import { boundsProbe } from './probes/bounds.ts';
import { oracleRetentionProbe, composedProbe, liveLeaseProbe, livePictureProbe } from './probes/live.ts';
import { tupleValidationProbe } from './probes/validation.ts';
import { liveMeshCopyProbe, slotCounterProbe, snapshotSeedProbe } from './probes/live-mesh.ts';

export type { SlotInventory, GeometryProbeOptions, GeometryProbeResult } from './probes/geometry.ts';
export type { PictureMutant } from './probes/frames.ts';
export type { PictureCaptureOptions, SlotVisualState, PictureCaptureResult } from './probes/picture.ts';
export type { IdentityProbeOptions, IdentityProbeResult } from './probes/identity.ts';
export type { PmaProbeOptions, PmaProbeResult } from './probes/pma.ts';
export type { RefusalCaseResult, PixiRigRefusalAndFreezeResult } from './probes/refusals.ts';
export type { ParityProbeOptions, ParityProbeResult } from './probes/parity.ts';
export type { TickerProbeOptions, TickerProbeResult } from './probes/ticker.ts';
export type { MultiInstanceAggregateCounts, MultiInstanceProbeOptions, MultiInstanceProbeResult } from './probes/multi-instance.ts';
export type { BoundsProbeOptions, BoundsCaseSummary, BoundsProbeResult } from './probes/bounds.ts';

const harness = {
  batchProbe,
  batchRefusalProbe,
  tupleValidationProbe,
  liveMeshCopyProbe,
  slotCounterProbe,
  snapshotSeedProbe,
  oracleRetentionProbe,
  composedProbe,
  liveLeaseProbe,
  livePictureProbe,
  BLEND_PIXI,
  inspectRigSlots,
  geometryProbe,
  pictureCaptureProbe,
  identityProbe,
  pmaProbe,
  refusalProbe,
  parityProbe,
  tickerProbe,
  multiInstanceProbe,
  boundsProbe,
  pixiRigRefusalAndFreezeProbe,
};

declare global {
  interface Window {
    rigAdaptersHarness: typeof harness;
  }
}

window.rigAdaptersHarness = harness;
