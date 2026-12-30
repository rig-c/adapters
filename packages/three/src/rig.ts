import { RigPlayer, type LiveFrame, type ModelAssets, type PosedFrame, type PlayOptions, type SlotFilter, type PoseBounds, type BoneWorld } from '@rig-c/play';
import { Group, type WebGLRenderer } from 'three';
import { ThreeRenderer, isWebGLHost, type ThreeRigResourceCounts } from './renderer.ts';

export interface ThreeRigOptions {
  renderer: WebGLRenderer;
  skin?: string;
  slots?: SlotFilter;
  timescale?: number;
  timeScale?: number;
  liveFrameChecks?: boolean;
  poser?: 'auto' | 'oracle';
}
/** A flat native Group. Advance from the app's loop using seconds, without an internal clock. */
export class ThreeRig extends Group {
  readonly player: RigPlayer;
  readonly renderer: ThreeRenderer;
  private lastFrame: PosedFrame | null = null;
  private destroyed = false;
  constructor(readonly assets: ModelAssets, options: ThreeRigOptions) {
    super();
    if (!assets?.document || !(assets.pageImages instanceof Map) || !isWebGLHost(options?.renderer)) throw new Error('ThreeRig: expected ModelAssets and options.renderer WebGLRenderer');
    const scale = options.timescale ?? options.timeScale ?? 1;
    if (!Number.isFinite(scale) || scale < 0) throw new Error(`ThreeRig: timescale=${scale} (expected finite number >=0)`);
    this.player = new RigPlayer(document.createElement('div'), assets, {
      mode: assets.regions === 'none' ? 'canvas' : 'dom',
      skin: options.skin,
      slots: options.slots,
      liveFrameChecks: options.liveFrameChecks,
      poser: options.poser,
    });
    this.renderer = new ThreeRenderer(this, assets, options.renderer);
    this.timescale = scale;
    try { this.lastFrame = this.draw(); } catch (error) { this.renderer.dispose(); this.player.dispose(); throw error; }
  }
  private active(): void { if (this.destroyed) throw new Error('ThreeRig: called after destroy (expected active rig)'); }
  play(name: string, options: PlayOptions = {}): void { this.active(); this.player.play(name, options); this.drawCurrent(); }
  seek(time: number): void { this.active(); if (!Number.isFinite(time)) throw new Error(`ThreeRig: time=${time} (expected finite seconds)`); this.player.seek(time); this.drawCurrent(); }
  advance(dt: number): void {
    this.active();
    if (!Number.isFinite(dt) || dt < 0) throw new Error(`ThreeRig: dt=${dt} (expected finite seconds >=0)`);
    if (this.timescale === 0) return;
    this.player.advance(dt); this.drawCurrent();
  }
  update(dt: number): void { this.advance(dt); }
  draw(): PosedFrame { this.active(); const frame = this.player.posedFrame(); this.renderer.render(frame); this.lastFrame = frame; return frame; }
  renderFrame(frame: PosedFrame | LiveFrame): void {
    this.active();
    if ('order' in frame) {
      this.renderer.render(frame);
      this.lastFrame = null;
      return;
    }
    if (frame.generation !== this.player.generation) {
      throw new Error(`ThreeRig: live frame generation ${frame.generation} needs current player generation ${this.player.generation}`);
    }
    if (this.player.poser !== 'runtime') {
      this.renderFrame(this.player.posedFrame());
      return;
    }
    this.renderer.render(frame);
    this.lastFrame = null;
  }
  private drawCurrent(): void {
    this.renderFrame(this.player.poser === 'runtime' ? this.player.liveFrame() : this.player.posedFrame());
  }
  drawnFrame(): PosedFrame { this.active(); return this.lastFrame ??= this.renderer.drawnFrame!; }
  posedFrame(slots?: SlotFilter | null): PosedFrame { this.active(); return this.player.posedFrame(slots); }
  bone(name: string): BoneWorld { this.active(); return this.player.bone(name); }
  bounds(): PoseBounds | null { this.active(); return this.player.bounds(); }
  get time(): number { return this.player.time; }
  get current(): string | null { return this.player.current; }
  get timescale(): number { return this.player.timeScale; }
  set timescale(value: number) { this.active(); if (!Number.isFinite(value) || value < 0) throw new Error(`ThreeRig: timescale=${value} (expected finite number >=0)`); this.player.timeScale = value; }
  get timeScale(): number { return this.timescale; }
  set timeScale(value: number) { this.timescale = value; }
  resourceCounts(): ThreeRigResourceCounts { return this.renderer.resourceCounts(); }
  destroy(): void { if (this.destroyed) return; this.destroyed = true; this.renderer.dispose(); this.player.dispose(); this.removeFromParent(); }
}
