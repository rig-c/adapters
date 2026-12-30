import { Ticker } from 'pixi.js';
import { PixiRig } from '../../src/index.ts';
import { getAssets, defaultAnimationFor } from './context.ts';

export interface TickerProbeOptions {
  rigName: string;
  animation?: string;
  ticks?: number;
  dt?: number;
  mutant?: 'none' | 'drop-one-tick' | 'ignore-zero-timescale' | 'always-reupload';
}

export interface TickerProbeResult {
  rigName: string;
  animation: string;
  ticks: number;
  dt: number;
  allTicksMatchManualAdvance: boolean;
  finalRecordByteEqual: boolean;
  tickerTimeAfter300: number;
  manualTimeAfter300: number;
  binaryExactCumulativeMatchesAll300: boolean;
  naiveCumulativeMismatchesOutOf300: number;
  naiveCumulativeTimeDriftAt300: number;
  frameHeldWhenTimescaleZero: boolean;
  meshSlotCount: number;
  uploadsDuringTimescaleZero: {
    uvUploads: number;
    triangleUploads: number;
    geometryUploads: number;
    positionUploads: number;
    newMeshGeometries: number;
  };
}

export async function tickerProbe(options: TickerProbeOptions): Promise<TickerProbeResult> {
  const assets = await getAssets(options.rigName);
  const animName = options.animation ?? defaultAnimationFor(assets);
  const ticks = options.ticks ?? 300;
  const dt = options.dt ?? 1 / 60;
  const mutant = options.mutant ?? 'none';

  // 1. 300 ticks via PixiJS Ticker vs 300 manual advance(dt) calls.
  const ticker = new Ticker();
  ticker.autoStart = false;

  const tickerRig = new PixiRig(assets, { ticker, autoUpdate: true });
  const manualRig = new PixiRig(assets, { ticker: null, autoUpdate: false });

  tickerRig.play(animName);
  manualRig.play(animName);

  const tickerSteps = mutant === 'drop-one-tick' ? ticks - 1 : ticks;
  let allTicksMatchManualAdvance = true;
  const stepMs = dt * 1000;

  for (let i = 1; i <= ticks; i++) {
    if (i <= tickerSteps) {
      ticker.lastTime = 0;
      ticker.update(stepMs);
    }
    manualRig.advance(dt);
    if (
      tickerRig.time !== manualRig.time ||
      JSON.stringify(tickerRig.drawnFrame()) !== JSON.stringify(manualRig.drawnFrame())
    ) {
      allTicksMatchManualAdvance = false;
    }
  }

  const finalRecordByteEqual =
    JSON.stringify(tickerRig.drawnFrame()) === JSON.stringify(manualRig.drawnFrame());
  const tickerTimeAfter300 = tickerRig.time;
  const manualTimeAfter300 = manualRig.time;

  // Also measure binary-exact cumulative timestamps (dt = 1/50 = 20ms) vs naive cumulative (k * 1000/60)
  // to quantify PixiJS Ticker's `currentTime - lastTime` floating-point behavior.
  const exactTicker = new Ticker();
  exactTicker.autoStart = false;
  exactTicker.lastTime = 0;
  const exactTickerRig = new PixiRig(assets, { ticker: exactTicker, autoUpdate: true });
  const exactManualRig = new PixiRig(assets, { ticker: null, autoUpdate: false });
  exactTickerRig.play(animName);
  exactManualRig.play(animName);
  let binaryExactCumulativeMatchesAll300 = true;
  for (let k = 1; k <= ticks; k++) {
    exactTicker.update(k * 20);
    exactManualRig.advance(0.02);
    if (JSON.stringify(exactTickerRig.drawnFrame()) !== JSON.stringify(exactManualRig.drawnFrame())) {
      binaryExactCumulativeMatchesAll300 = false;
    }
  }
  exactTickerRig.destroy();
  exactManualRig.destroy();

  const naiveTicker = new Ticker();
  naiveTicker.autoStart = false;
  naiveTicker.lastTime = 0;
  const naiveTickerRig = new PixiRig(assets, { ticker: naiveTicker, autoUpdate: true });
  const naiveManualRig = new PixiRig(assets, { ticker: null, autoUpdate: false });
  naiveTickerRig.play(animName);
  naiveManualRig.play(animName);
  let naiveCumulativeMismatchesOutOf300 = 0;
  for (let k = 1; k <= ticks; k++) {
    naiveTicker.update(k * (1000 / 60));
    naiveManualRig.advance(1 / 60);
    if (JSON.stringify(naiveTickerRig.drawnFrame()) !== JSON.stringify(naiveManualRig.drawnFrame())) {
      naiveCumulativeMismatchesOutOf300++;
    }
  }
  const naiveCumulativeTimeDriftAt300 = Math.abs(naiveTickerRig.time - naiveManualRig.time);
  naiveTickerRig.destroy();
  naiveManualRig.destroy();

  // 2. `timescale = 0` holds the frame and reuses every geometry across 300 ticks (zero uploads).
  tickerRig.seek(0.5);
  const meshSlotCount = tickerRig.drawnFrame().order.filter((s) => s.kind === 'mesh').length;
  const heldBaselineJson = JSON.stringify(tickerRig.drawnFrame());

  tickerRig.timescale = mutant === 'ignore-zero-timescale' ? 1 : 0;
  if (mutant === 'always-reupload') {
    tickerRig.renderer.alwaysReuploadGeometry = true;
  }

  const baseUv = tickerRig.renderer.uvUploadCount;
  const baseTri = tickerRig.renderer.triangleUploadCount;
  const baseGeom = tickerRig.renderer.geometryUploadCount;
  const basePos = tickerRig.renderer.positionUploadCount;
  const baseMeshGeom = tickerRig.renderer.meshGeometryCount;

  let frameHeldWhenTimescaleZero = true;
  for (let i = 1; i <= ticks; i++) {
    ticker.lastTime = 0;
    ticker.update(stepMs);
    if (JSON.stringify(tickerRig.drawnFrame()) !== heldBaselineJson) {
      frameHeldWhenTimescaleZero = false;
    }
  }

  const uploadsDuringTimescaleZero = {
    uvUploads: tickerRig.renderer.uvUploadCount - baseUv,
    triangleUploads: tickerRig.renderer.triangleUploadCount - baseTri,
    geometryUploads: tickerRig.renderer.geometryUploadCount - baseGeom,
    positionUploads: tickerRig.renderer.positionUploadCount - basePos,
    newMeshGeometries: tickerRig.renderer.meshGeometryCount - baseMeshGeom,
  };

  tickerRig.destroy();
  manualRig.destroy();

  return {
    rigName: options.rigName,
    animation: animName,
    ticks,
    dt,
    allTicksMatchManualAdvance,
    finalRecordByteEqual,
    tickerTimeAfter300,
    manualTimeAfter300,
    binaryExactCumulativeMatchesAll300,
    naiveCumulativeMismatchesOutOf300,
    naiveCumulativeTimeDriftAt300,
    frameHeldWhenTimescaleZero,
    meshSlotCount,
    uploadsDuringTimescaleZero,
  };
}
