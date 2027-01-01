import { Container } from 'pixi.js';
import { loadModel } from '@rig-c/play';
import { PixiRig, PixiRenderer } from 'pixi-206-adapter';
import { LiveDrawViews, RetainedRuntimeFrame } from '@rig-c/adapters-shared';
import { installComponents } from '../scripts/submit-components-browser.mjs';
import { getGpuInfo, getRenderer } from './gl.ts';
import { computePlacementGrid } from './placement.ts';

async function pixels(gl) {
  const rgba = new Uint8Array(gl.drawingBufferWidth * gl.drawingBufferHeight * 4);
  gl.readPixels(0, 0, gl.drawingBufferWidth, gl.drawingBufferHeight, gl.RGBA, gl.UNSIGNED_BYTE, rgba);
  if (gl.isContextLost() || gl.getError() !== gl.NO_ERROR || !rgba.some((v, i) => i % 4 === 3 && v)) {
    throw Error('PIXELS_EMPTY_OR_INVALID: needed a populated framebuffer');
  }
  const hash = new Uint8Array(await crypto.subtle.digest('SHA-256', rgba));
  return { hash: Array.from(hash, byte => byte.toString(16).padStart(2, '0')).join(''), rgba };
}

// Negative control: advance every player but deliberately omit the new submission.
// The held picture must stay old, then change on submitting the current leases.
async function staleGenerationControl(renderer, stage, rigs) {
  const before = await pixels(renderer.gl);
  for (const { player } of rigs) {
    const previous = player.generation;
    player.advance(0.125);
    if (player.generation === previous) throw Error('GENERATION_HELD: expected a new pose');
  }
  renderer.render({ container: stage });
  const stale = await pixels(renderer.gl);
  for (const rig of rigs) rig.renderFrame(rig.player.liveFrame());
  renderer.render({ container: stage });
  const current = await pixels(renderer.gl);
  let changedPixels = 0;
  const a = new Uint32Array(stale.rgba.buffer), b = new Uint32Array(current.rgba.buffer);
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) changedPixels++;
  const result = { before: before.hash, stale: stale.hash, current: current.hash, changedPixels };
  if (before.hash !== stale.hash || !changedPixels) throw Error('STALE_GENERATION: ' + JSON.stringify(result));
  return result;
}

export async function measure({ name, instances, warmup, frames, animation, dt }) {
  if (!crossOriginIsolated) throw Error('CLOCK: isolated context required for per-call timing');
  const { renderer } = await getRenderer();
  const gpu = await getGpuInfo();
  const stage = new Container();
  try {
    const assets = await loadModel({ modelUrl: '/' + name + '/skeleton.model.json', regions: 'none', setsUrl: null });
    const rigs = computePlacementGrid(name, instances).map(({ x, y, scale, phase }) => {
      const rig = new PixiRig(assets, { ticker: null, autoUpdate: false, liveFrameChecks: false });
      stage.addChild(rig);
      rig.position.set(x, y);
      rig.scale.set(scale);
      rig.play(animation, { loop: true });
      if (phase) rig.advance(phase);
      if (rig.player.poser !== 'runtime') throw Error('POSER: ' + rig.player.poser + ', needed runtime');
      return rig;
    });
    installComponents({ PixiRenderer, LiveDrawViews, RetainedRuntimeFrame });
    const probe = window.__submitComponents;
    const leases = new Array(instances);
    for (let f = -warmup; f < frames; f++) {
      for (let i = 0; i < instances; i++) {
        rigs[i].player.advance(dt);
        leases[i] = rigs[i].player.liveFrame();
      }
      probe.begin(f, 'rig-c-pixi');
      for (let i = 0; i < instances; i++) rigs[i].renderFrame(leases[i]);
      probe.batchEnd();
      const start = performance.now();
      renderer.render({ container: stage });
      probe.hostEnd(start);
      probe.end();
      renderer.gl.finish();
    }
    return { gpu, rows: probe.rows, staleGenerationControl: await staleGenerationControl(renderer, stage, rigs) };
  } finally {
    stage.destroy({ children: true });
    renderer.destroy();
  }
}
