import type { TimingProtocol } from './timing-protocol.ts';

export type BenchSkeleton = 'spineboy' | 'raptor';
export type BenchArm = 'spine-pixi-v8' | 'rig-c-pixi' | 'rig-c-pixi-compare';

export interface CorrectnessSampleResult {
  time: number;
  wholeCanvasMae: number;
  contentUnionMae: number;
  maxDelta: number;
  bad: number;
  rawBad: number;
  contentA: number;
  contentB: number;
  contentUnion: number;
  badRatio: number;
  contentMismatch: number;
  pass: boolean;
}

export interface CorrectnessResult {
  skeleton: BenchSkeleton;
  animation: string;
  canvasWidth: number;
  canvasHeight: number;
  mutant: 'none' | 'time-offset';
  samples: CorrectnessSampleResult[];
  maxWholeCanvasMae: number;
  maxContentUnionMae: number;
  maxBadRatio: number;
  maxContentMismatch: number;
  pass: boolean;
}

export interface FrameBatchResult {
  timingProtocol: TimingProtocol;
  skeleton: BenchSkeleton;
  arm: BenchArm;
  instances: number;
  warmupFrames: number;
  measuredFrames: number;
  dtSeconds: number;
  p50Ms: number;
  p95Ms: number;
  meanMs: number;
  minMs: number;
  maxMs: number;
  poseP50Ms: number;
  drawP50Ms: number;
  drawCallsPerFrame: number;
  trianglesPerFrame: number;
}

export interface DrawCallMutantResult {
  renderGroupMutantSpineboy100x: number;
  meshBatchAutoMutantRaptor100x: number;
  combinedMutantRaptor100x: number;
  pass: boolean;
}

export interface GpuInfo {
  vendor: string;
  renderer: string;
  webglVersion: string;
  userAgent: string;
}
