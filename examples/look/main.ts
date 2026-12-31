import { createLookHost } from './hosts.ts';
import { pointerToNormalized, type LookController, type LookDials, type LookStepSnapshot } from './look.ts';
import type { FrameTimingReport, LookDemoApi, PoseInspection, ThreeAdapterVerificationReport } from './demo-api.ts';
import { inspectPose, verifyThreeAdapters } from './inspection.ts';
import { RigSession } from './rig-session.ts';

export type { FrameTimingReport, LookDemoApi, PoseInspection, ThreeAdapterVerificationReport } from './demo-api.ts';

const STAGE_WIDTH = 1920;
const STAGE_HEIGHT = 1080;
const DEFAULT_MODEL_URL = '/examples/look/rig/skeleton.model.json';

function updateHud(
  hud: HTMLElement,
  controller: LookController,
  lastFrameMs: number,
): void {
  if (!controller.dialResult.ok) {
    hud.textContent =
      `examples/look — static fallback (missing axis "${controller.dialResult.missingAxis}")\n` +
      `${controller.dialResult.message}`;
    return;
  }
  const { dials } = controller.dialResult;
  const s = controller.snapshot;
  hud.textContent =
    `examples/look  pointer=(${s.fx.toFixed(2)}, ${s.fy.toFixed(2)})  spring=(${s.hx.toFixed(2)}, ${s.hy.toFixed(2)})  frame=${lastFrameMs.toFixed(2)}ms\n` +
    `dials [Y=${dials.Y} P=${dials.P} R=${dials.R} B=${dials.B}]  ` +
    `yaw=${s.headYaw.toFixed(1)}°  pitch=${s.headPitch.toFixed(1)}°  roll=${s.headRoll.toFixed(1)}°  ` +
    `eyes=(${s.eyeX.toFixed(2)}, ${s.eyeY.toFixed(2)})  body=${s.bodyYaw.toFixed(1)}°  hairΔ=${s.maxHairBoneDeltaDeg.toFixed(3)}°`;
}

async function bootLookDemo(): Promise<void> {
  const params = new URLSearchParams(window.location.search);
  const initialModelUrl = params.get('rig') ?? DEFAULT_MODEL_URL;
  const manualMode = params.get('manual') === '1';

  const stageHost = document.getElementById('look-stage') as HTMLDivElement;
  const hud = document.getElementById('hud') as HTMLDivElement;

  const hostName = params.get('host') ?? 'pixi';
  if (hostName !== 'pixi' && hostName !== 'phaser' && hostName !== 'three') throw new Error(`LookDemo: unknown host "${hostName}"`);
  stageHost.innerHTML = '';
  const host = await createLookHost(hostName, stageHost, STAGE_WIDTH, STAGE_HEIGHT);
  const session = new RigSession(host);
  let currentModelUrl = initialModelUrl;
  const mountRig = async (modelUrl: string): Promise<LookController> => {
    document.body.dataset.lookReady = 'false';
    try {
      const controller = await session.load(modelUrl);
      if (session.current?.controller !== controller) throw new Error(`LookDemo: superseded load of ${modelUrl}`);
      currentModelUrl = modelUrl;
      updateHud(hud, controller, 0);
      return controller;
    } finally {
      document.body.dataset.lookReady = String(session.ready);
    }
  };

  try {
    await mountRig(initialModelUrl);
  } catch (error) {
    session.dispose();
    host.destroy();
    host.canvas.remove();
    throw error;
  }

  const stepOnce = (dt = 1 / 60): LookStepSnapshot => {
    const controller = session.current?.controller;
    if (!controller) {
      throw new Error('LookDemo: controller not initialized');
    }
    const t0 = performance.now();
    const snap = controller.step(dt);
    host.render();
    const lastFrameMs = performance.now() - t0;
    updateHud(hud, controller, lastFrameMs);
    return snap;
  };

  const onPointerMove = (ev: PointerEvent): void => {
    const controller = session.current?.controller;
    if (!controller) return;
    const rect = host.canvas.getBoundingClientRect();
    const { fx, fy } = pointerToNormalized(ev.clientX, ev.clientY, rect);
    controller.setPointer(fx, fy);
  };
  const onPointerLeave = (): void => session.current?.controller.clearPointer();
  host.canvas.addEventListener('pointermove', onPointerMove);
  host.canvas.addEventListener('pointerleave', onPointerLeave);

  let rafId = 0;
  let lastRafTime = performance.now();
  const onFrame = (now: number): void => {
    const rawDt = (now - lastRafTime) / 1000;
    lastRafTime = now;
    const dt = rawDt > 0 && rawDt < 0.1 ? rawDt : 1 / 60;
    stepOnce(dt);
    rafId = requestAnimationFrame(onFrame);
  };
  if (!manualMode) {
    rafId = requestAnimationFrame(onFrame);
  }

  let disposed = false;
  const dispose = (): void => {
    if (disposed) return;
    disposed = true;
    window.removeEventListener('pagehide', onPageHide);
    cancelAnimationFrame(rafId);
    rafId = 0;
    host.canvas.removeEventListener('pointermove', onPointerMove);
    host.canvas.removeEventListener('pointerleave', onPointerLeave);
    session.dispose();
    host.destroy();
    host.canvas.remove();
    document.body.dataset.lookReady = 'false';
  };
  const onPageHide = (event: PageTransitionEvent): void => {
    if (!event.persisted) dispose();
  };
  window.addEventListener('pagehide', onPageHide);
  const api: LookDemoApi = {
    host: hostName,
    dispose,
    get ready(): boolean {
      return document.body.dataset.lookReady === 'true';
    },
    get modelUrl(): string {
      return currentModelUrl;
    },
    get canvasWidth(): number {
      return host.canvas.width;
    },
    get canvasHeight(): number {
      return host.canvas.height;
    },
    get isStaticFallback(): boolean {
      return session.current?.controller.isStaticFallback ?? false;
    },
    get missingAxis(): string | null {
      const controller = session.current?.controller;
      if (!controller || controller.dialResult.ok) return null;
      return controller.dialResult.missingAxis;
    },
    get dials(): LookDials | null {
      return session.current?.controller.dials ?? null;
    },
    get snapshot(): LookStepSnapshot {
      return session.current!.controller.snapshot;
    },
    setPointerNormalized(fx: number, fy: number): void {
      session.current?.controller.setPointer(fx, fy);
    },
    setPointerClient(clientX: number, clientY: number): void {
      const controller = session.current?.controller;
      if (!controller) return;
      const rect = host.canvas.getBoundingClientRect();
      const { fx, fy } = pointerToNormalized(clientX, clientY, rect);
      controller.setPointer(fx, fy);
    },
    clearPointer(): void {
      session.current?.controller.clearPointer();
    },
    step(dt = 1 / 60): LookStepSnapshot {
      return stepOnce(dt);
    },
    stepFrames(count: number, dt = 1 / 60): LookStepSnapshot {
      const controller = session.current?.controller;
      if (!controller) {
        throw new Error('LookDemo: controller not initialized');
      }
      if (count <= 0) {
        return controller.snapshot;
      }
      for (let i = 0; i < count - 1; i++) {
        controller.step(dt);
      }
      return stepOnce(dt);
    },
    async measureFrameTimesMs(frames = 120): Promise<FrameTimingReport> {
      const wasRunningRaf = rafId !== 0;
      if (wasRunningRaf) {
        cancelAnimationFrame(rafId);
        rafId = 0;
      }
      const samplesMs: number[] = [];
      for (let i = 0; i < frames; i++) {
        const angle = (i / frames) * Math.PI * 2;
        session.current?.controller.setPointer(Math.cos(angle) * 0.85, Math.sin(angle) * 0.85);
        const t0 = performance.now();
        session.current?.controller.step(1 / 60);
        host.render();
        const elapsed = performance.now() - t0;
        samplesMs.push(elapsed);
      }
      const sorted = [...samplesMs].sort((a, b) => a - b);
      const p50Ms = sorted[Math.floor(sorted.length * 0.5)] ?? 0;
      const p95Ms = sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * 0.95))] ?? 0;
      const meanMs = samplesMs.reduce((acc, v) => acc + v, 0) / Math.max(1, samplesMs.length);
      if (wasRunningRaf && !manualMode) {
        lastRafTime = performance.now();
        rafId = requestAnimationFrame(onFrame);
      }
      return { samplesMs, p50Ms, p95Ms, meanMs };
    },
    async loadRig(modelUrl: string) {
      const ctrl = await mountRig(modelUrl);
      return {
        isStaticFallback: ctrl.isStaticFallback,
        missingAxis: ctrl.dialResult.ok ? null : ctrl.dialResult.missingAxis,
        dials: ctrl.dials,
      };
    },
    countNonEmptyPixels(): number {
      return host.countNonEmptyPixels();
    },
    inspectPose(boneNames): PoseInspection {
      return inspectPose(session.current?.rig ?? null, boneNames);
    },
    async verifyThreeAdapters(): Promise<ThreeAdapterVerificationReport> {
      const current = session.current;
      if (!current?.controller.dialResult.ok) {
        throw new Error('LookDemo: rig not ready for adapter verification');
      }
      return verifyThreeAdapters(host, current.assets, current.doc);
    },
  };

  window.__lookDemo = api;
}

bootLookDemo().catch((err: unknown) => {
  window.__lookDemoError = err instanceof Error ? err.message : String(err);
  document.body.dataset.lookReady = 'error';
});
