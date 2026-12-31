import { loadModel, type LiveFrame, type PosedFrame } from '@rig-c/play';
import { OrthographicCamera, Scene } from 'three';
import { ThreeRig } from '../src/index.ts';
import { host } from './host.ts';

function median(values: number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  const pos = (sorted.length - 1) * 0.5;
  const base = Math.floor(pos);
  const rest = pos - base;
  const next = sorted[base + 1];
  return Number((next !== undefined ? sorted[base] + rest * (next - sorted[base]) : sorted[base]).toFixed(3));
}

export async function poseColumnProbe(options: { rigName: 'spineboy' | 'raptor'; instances?: number; warmupFrames?: number; measuredFrames?: number }) {
  const instances = options.instances ?? 100, warmupFrames = options.warmupFrames ?? 30, measuredFrames = options.measuredFrames ?? 120;
  const assets = await loadModel({ modelUrl: `/bench/${options.rigName}/skeleton.model.json`, regions: 'none', setsUrl: null });
  const renderer = host(900, 640), scene = new Scene(), camera = new OrthographicCamera(-450, 450, 320, -320, 0.1, 2000); camera.position.z = 1000;
  const gl = renderer.getContext();
  const duration = assets.animations.find((a) => a.name === 'walk')!.duration;
  const rigs: ThreeRig[] = [];
  const posedFrames = new Array<PosedFrame>(instances);
  const liveFrames = new Array<LiveFrame>(instances);
  for (let i = 0; i < instances; i++) {
    const rig = new ThreeRig(assets, { renderer, liveFrameChecks: false });
    scene.add(rig);
    rigs.push(rig);
  }
  const resetPhase = () => {
    for (let i = 0; i < instances; i++) {
      rigs[i].player.play('walk', { loop: true });
      const phase = ((i % instances) / instances) * duration;
      if (phase > 0) rigs[i].player.advance(phase);
    }
  };
  const runArm = (mode: 'snapshot' | 'live') => {
    resetPhase();
    const dt = 1 / 60;
    const poseStep = () => {
      for (let i = 0; i < instances; i++) {
        rigs[i].player.advance(dt);
        if (mode === 'snapshot') posedFrames[i] = rigs[i].player.posedFrame();
        else liveFrames[i] = rigs[i].player.liveFrame();
      }
    };
    const drawStep = () => {
      for (let i = 0; i < instances; i++) {
        if (mode === 'snapshot') rigs[i].renderer.render(posedFrames[i]);
        else rigs[i].renderFrame(liveFrames[i]);
      }
      renderer.render(scene, camera);
    };
    for (let f = 0; f < warmupFrames; f++) { poseStep(); drawStep(); }
    gl.finish();
    const poseTimes = new Array<number>(measuredFrames), drawTimes = new Array<number>(measuredFrames), frameTimes = new Array<number>(measuredFrames);
    for (let f = 0; f < measuredFrames; f++) {
      const t0 = performance.now();
      poseStep();
      const t1 = performance.now();
      drawStep(); gl.finish();
      const t2 = performance.now();
      poseTimes[f] = t1 - t0; drawTimes[f] = t2 - t1; frameTimes[f] = t2 - t0;
    }
    return { poseP50Ms: median(poseTimes), drawP50Ms: median(drawTimes), p50Ms: median(frameTimes) };
  };
  try {
    const before = runArm('snapshot');
    const after = runArm('live');
    return { rigName: options.rigName, instances, warmupFrames, measuredFrames, before, after };
  } finally {
    for (const rig of rigs) rig.destroy();
    assets.dispose();
  }
}
