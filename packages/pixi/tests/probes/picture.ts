import { CanvasRenderer } from '@rig-c/play';
import { Container, Mesh, type MeshGeometry, Sprite } from 'pixi.js';
import { PixiRenderer, tintToPixi } from '../../src/index.ts';
import { PAD, getAssets, getPixiGl, poseAt } from './context.ts';
import { computeFrameBounds, compositeOnBackdrop, mutateFrame, type PictureMutant } from './frames.ts';

export interface PictureCaptureOptions {
  rigName: string;
  animation?: string;
  time: number;
  sampleTimes?: readonly number[];
  pad?: number;
  mutant?: PictureMutant;
}

export interface SlotVisualState {
  slot: string;
  kind: 'region' | 'mesh';
  blend: string;
  pixiBlendMode: string;
  tint: [number, number, number, number];
  dark?: [number, number, number];
  hasDarkFilter: boolean;
  pixiTintHex: number;
  pixiAlpha: number;
  expectedTintHex: number;
  expectedAlpha: number;
}

export interface PictureCaptureResult {
  rigName: string;
  animation: string;
  time: number;
  width: number;
  height: number;
  canvasBackendActive: string;
  canvasPngBase64: string;
  pixiPngBase64: string;
  slotStates: SlotVisualState[];
}

export async function pictureCaptureProbe(options: PictureCaptureOptions): Promise<PictureCaptureResult> {
  const assets = await getAssets(options.rigName);
  const sampleTimes = options.sampleTimes ?? [0, 0.5, 1.2];
  const samples = sampleTimes.map((t) => poseAt(assets, t, options.animation));
  const bounds = computeFrameBounds(
    samples.map((s) => s.frame),
    options.pad ?? PAD,
  );
  const { animation, frame } = poseAt(assets, options.time, options.animation);

  // 1. Reference picture from @rig-c/play's CanvasRenderer (WebGL).
  const refRoot = document.createElement('div');
  const canvasRenderer = new CanvasRenderer(refRoot, assets.pageImages);
  canvasRenderer.pixelRatio = 1;
  canvasRenderer.backend = 'webgl';
  canvasRenderer.viewport = {
    x: bounds.left,
    y: bounds.bottomWorld,
    width: bounds.width,
    height: bounds.height,
  };
  canvasRenderer.render(frame);
  const canvasBackendActive = canvasRenderer.backendActive;
  const canvasPngBase64 = compositeOnBackdrop(canvasRenderer.canvas, bounds.width, bounds.height);
  canvasRenderer.dispose();

  // 2. PixiRenderer picture on the same pose (or mutated pose for mutant controls).
  const pixiFrame = mutateFrame(frame, options.mutant ?? 'none');

  const gl = await getPixiGl(bounds.width, bounds.height);
  const stage = new Container();
  const pixiRoot = new Container();
  pixiRoot.position.set(-bounds.left, bounds.topWorld);
  stage.addChild(pixiRoot);

  const pixiRenderer = new PixiRenderer(pixiRoot, assets);
  pixiRenderer.render(pixiFrame);
  gl.render({ container: stage });

  const slotStates: SlotVisualState[] = pixiFrame.order.map((slot, i) => {
    const view = pixiRoot.children[i] as Sprite | Mesh<MeshGeometry>;
    const expected = tintToPixi(slot.tint);
    const hasDarkFilter = Boolean(view.filters && view.filters.length > 0);
    const effectiveBlend = hasDarkFilter ? view.filters![0].blendMode : view.blendMode;
    return {
      slot: slot.slot,
      kind: slot.kind,
      blend: slot.blend,
      pixiBlendMode: effectiveBlend,
      tint: [...slot.tint] as [number, number, number, number],
      ...(slot.dark ? { dark: [...slot.dark] as [number, number, number] } : {}),
      hasDarkFilter,
      pixiTintHex: view.tint,
      pixiAlpha: view.alpha,
      expectedTintHex: hasDarkFilter ? 0xffffff : expected.color,
      expectedAlpha: hasDarkFilter ? 1 : expected.alpha,
    };
  });

  const pixiPngBase64 = compositeOnBackdrop(
    gl.canvas as HTMLCanvasElement,
    bounds.width,
    bounds.height,
  );

  pixiRenderer.dispose();
  stage.destroy({ children: true });

  return {
    rigName: options.rigName,
    animation,
    time: options.time,
    width: bounds.width,
    height: bounds.height,
    canvasBackendActive,
    canvasPngBase64,
    pixiPngBase64,
    slotStates,
  };
}
