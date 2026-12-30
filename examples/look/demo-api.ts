import type { LookHostName } from './hosts.ts';
import type { LookDials, LookStepSnapshot } from './look.ts';

export interface FrameTimingReport {
  readonly samplesMs: number[];
  readonly p50Ms: number;
  readonly p95Ms: number;
  readonly meanMs: number;
}

export interface PoseInspection {
  readonly bones: Record<string, { x: number; y: number; rotationX: number }>;
  readonly slotBounds: Record<string, { minX: number; minY: number; maxX: number; maxY: number }>;
}

export interface ThreeAdapterVerificationReport {
  readonly cornersChecked: number;
  readonly maxBoneDiff: number;
  readonly pixiOrderCount: number;
  readonly phaserOrderCount: number;
  readonly threeOrderCount: number;
  readonly cameraFixed: boolean;
}

export interface LookDemoApi {
  readonly ready: boolean;
  readonly host: LookHostName;
  dispose(): void;
  readonly modelUrl: string;
  readonly canvasWidth: number;
  readonly canvasHeight: number;
  readonly isStaticFallback: boolean;
  readonly missingAxis: string | null;
  readonly dials: LookDials | null;
  readonly snapshot: LookStepSnapshot;
  setPointerNormalized(fx: number, fy: number): void;
  setPointerClient(clientX: number, clientY: number): void;
  clearPointer(): void;
  step(dt?: number): LookStepSnapshot;
  stepFrames(count: number, dt?: number): LookStepSnapshot;
  measureFrameTimesMs(frames?: number): Promise<FrameTimingReport>;
  loadRig(modelUrl: string): Promise<{
    isStaticFallback: boolean;
    missingAxis: string | null;
    dials: LookDials | null;
  }>;
  countNonEmptyPixels(): number;
  inspectPose(boneNames?: readonly string[]): PoseInspection;
  verifyThreeAdapters(): Promise<ThreeAdapterVerificationReport>;
}

declare global {
  interface Window {
    __lookDemo?: LookDemoApi;
    __lookDemoError?: string;
  }
}
