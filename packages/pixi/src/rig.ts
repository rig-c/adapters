import { RetainedRuntimeFrame } from './live.ts';
import { setDirectViewEnabled } from './direct-view.ts';
import {
  type BoneAdjust,
  type BoneWorld,
  type ModelAssets,
  type LiveFrame,
  type PlayOptions,
  type PoseBounds,
  type PosedFrame,
  type QueueOptions,
  type RigComplete,
  type RigEnvironment,
  type RigEvent,
  type RigPlayer,
  type SlotFilter,
  type TrackEntry,
} from '@rig-c/play';
import { Container, type DestroyOptions, Ticker } from 'pixi.js';
import { renderRigFrame, type PixiRigResourceCounts, PixiRenderer } from './renderer.ts';
import { createRigPlayer, type PixiRigOptions } from './rig-setup.ts';

export type { PixiRigOptions } from './rig-setup.ts';

/**
 * A PixiJS `Container` display object that owns a `@rig-c/play` `RigPlayer`,
 * advances it from a PixiJS `Ticker` (`play`, `advance(dt)`, `seek(t)`,
 * `timescale`), draws each posed frame through `PixiRenderer`, exposes
 * `bone(name)` and `bounds()` identically to `@rig-c/play`, and releases all
 * owned display objects, geometries, and reference-counted page `ImageSource`
 * textures on `destroy()`.
 *
 * Several `PixiRig` instances may share a single `ModelAssets` load: each
 * instance poses its own `RigPlayer` and owns its own `Sprite`s/`Mesh`es while
 * sharing the underlying page `ImageSource` GPU textures until the last
 * instance is destroyed.
 */
export class PixiRig extends Container {
  readonly assets: ModelAssets;
  readonly player: RigPlayer;
  readonly renderer: PixiRenderer;

  private ticker: Ticker | null = null;
  private lastDrawnFrame: PosedFrame | null = null;
  private retainedRuntimeFrame: RetainedRuntimeFrame | null = new RetainedRuntimeFrame();
  private readonly snapshotSeed = (): PosedFrame => this.player.posedFrame();
  private rigDestroyed = false;

  constructor(assets: ModelAssets, options: PixiRigOptions = {}) {
    super();

    this.player = createRigPlayer(assets, options);
    this.assets = assets;
    this.renderer = new PixiRenderer(this, assets);
    this.renderer.liveFrameChecks = options.liveFrameChecks ?? false;
    if (options.renderGroup === true) {
      this.renderer.useRenderGroup = true;
    }
    try {
      const initialFrame = this.player.posedFrame();
      this.renderer.render(initialFrame);
      this.lastDrawnFrame = initialFrame;

      if (options.autoUpdate ?? true) {
        // add() may link the listener before starting the ticker throws.
        this.ticker = options.ticker === undefined ? Ticker.shared : options.ticker;
        this.ticker?.add(this.onTick);
      }
    } catch (error) {
      const attaching = this.ticker !== null;
      this.releaseRig();
      if (attaching) {
        throw new Error(`PixiRig: ticker.add failed (expected a live Ticker): ${String(error)}`, { cause: error });
      }
      throw error;
    }
  }

  private readonly onTick = (ticker: Ticker): void => {
    if (this.rigDestroyed) return;
    if (this.renderer.isDisposed) {
      this.detachTicker();
      return;
    }
    this.advance(ticker.deltaMS / 1000);
  };

  private ensureActive(method: string): void {
    if (this.rigDestroyed) {
      throw new Error(`PixiRig: cannot call ${method}() on a destroyed PixiRig`);
    }
    if (this.renderer.isDisposed) {
      throw new Error(`PixiRig: cannot call ${method}() with a disposed PixiRenderer`);
    }
  }

  private detachTicker(): void {
    const ticker = this.ticker;
    this.ticker = null;
    // A host may destroy its ticker first. Pixi then reports zero listeners
    // but remove() would dereference the destroyed list head.
    if (ticker && ticker.count !== 0 && typeof ticker.remove === 'function') ticker.remove(this.onTick);
  }

  /**
   * Starts playing animation `name` (with optional `loop`, `track`, `mix`,
   * `alpha`, `additive`), draws the initial frame of the animation immediately,
   * and continues on the ticker configured at construction.
   */
  play(name: string, options: PlayOptions = {}): void {
    this.ensureActive('play');
    if (typeof name !== 'string' || name.length === 0) {
      throw new Error(
        `PixiRig: invalid animation name ${String(name)} in play(name) (expected non-empty string)`,
      );
    }
    this.player.play(name, options);
    this.drawCurrent();
  }

  /**
   * Advances the underlying `RigPlayer` by `dt` seconds (`dt * timescale`) and
   * draws the resulting `PosedFrame` through `this.renderer`.
   */
  advance(dt: number): void {
    this.ensureActive('advance');
    if (typeof dt !== 'number' || !Number.isFinite(dt) || dt < 0) {
      throw new Error(
        `PixiRig: invalid dt=${String(dt)} in advance(dt) (expected finite number >= 0)`,
      );
    }
    this.player.advance(dt);
    this.drawCurrent();
  }

  /**
   * Seeks the current animation to `time` seconds and draws the resulting
   * `PosedFrame` through `this.renderer`.
   */
  seek(time: number): void {
    this.ensureActive('seek');
    if (typeof time !== 'number' || !Number.isFinite(time)) {
      throw new Error(
        `PixiRig: invalid time=${String(time)} in seek(time) (expected finite number)`,
      );
    }
    this.player.seek(time);
    this.drawCurrent();
  }

  /**
   * Reads the current `PosedFrame` from `this.player.posedFrame()` and renders
   * it into `this` container via `this.renderer.render(frame)`.
   */
  draw(): PosedFrame {
    this.ensureActive('draw');
    const frame = this.player.posedFrame();
    renderRigFrame(this, frame);
    if (!this.rigDestroyed) this.lastDrawnFrame = frame;
    return frame;
  }

  /**
   * Submit a snapshot or a current lease from this.player synchronously.
   * This is the draw half for hosts that time advance/acquisition separately.
   */
  renderFrame(frame: PosedFrame | LiveFrame): void {
    this.ensureActive('renderFrame');
    if ('order' in frame) {
      renderRigFrame(this, frame);
      if (!this.rigDestroyed) this.lastDrawnFrame = frame;
      return;
    }
    if (frame.generation !== this.player.generation) {
      throw new Error(`PixiRig: live frame generation ${frame.generation} needs current player generation ${this.player.generation}`);
    }
    if (this.player.poser !== 'runtime') {
      // Live metadata omits sequence and full draw-order z. Keep the exact
      // oracle snapshot rather than fabricate either field for retained reads.
      this.renderFrame(this.player.posedFrame());
      return;
    }
    renderRigFrame(this, frame);
    // A native child event can destroy the rig inside renderRigFrame.
    if (!this.retainedRuntimeFrame || this.renderer.isDisposed) return;
    this.retainedRuntimeFrame.liveFrameChecks = this.renderer.liveFrameChecks;
    this.retainedRuntimeFrame.capture(frame, this.snapshotSeed);
    this.lastDrawnFrame = null;
  }

  private drawCurrent(): void {
    // An event or completion callback can tear down the rig during advance.
    if (this.rigDestroyed || this.renderer.isDisposed) return;
    this.renderFrame(this.player.poser === 'runtime' ? this.player.liveFrame() : this.player.posedFrame());
  }

  /**
   * Returns the detached most recently drawn record. A lease draw materializes
   * it on demand from saved Float64 values, even after direct player mutation.
   */
  drawnFrame(): PosedFrame {
    this.ensureActive('drawnFrame');
    return this.lastDrawnFrame ??= this.retainedRuntimeFrame!.snapshot();
  }

  /**
   * Delegates to `this.player.posedFrame(slots)` without modifying the pose.
   */
  posedFrame(slots?: SlotFilter | null): PosedFrame {
    this.ensureActive('posedFrame');
    if (slots === undefined) {
      return this.player.posedFrame();
    }
    return this.player.posedFrame(slots);
  }

  /**
   * Reads the world-space transform (`BoneWorld`) of bone `name`, throwing by
   * name if `name` does not exist on the rig.
   */
  bone(name: string): BoneWorld {
    this.ensureActive('bone');
    if (typeof name !== 'string' || name.length === 0) {
      throw new Error(
        `PixiRig: invalid bone name ${String(name)} in bone(name) (expected non-empty string)`,
      );
    }
    return this.player.bone(name);
  }

  /**
   * Computes the world-space axis-aligned bounding box (`PoseBounds | null`)
   * for the current frame and slot filter, identical to `RigPlayer.bounds()`.
   */
  bounds(): PoseBounds | null {
    this.ensureActive('bounds');
    return this.player.bounds();
  }

  /** Current playback time in seconds on track 0. */
  get time(): number {
    this.ensureActive('time');
    return this.player.time;
  }

  /** Currently playing animation name on track 0, or `null` if none. */
  get current(): string | null {
    this.ensureActive('current');
    return this.player.current;
  }

  /** Playback speed multiplier (`>= 0`). `0` holds the current frame. */
  get timescale(): number {
    this.ensureActive('timescale');
    return this.player.timeScale;
  }

  set timescale(value: number) {
    this.ensureActive('timescale');
    if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) {
      throw new Error(
        `PixiRig: invalid timescale=${String(value)} (expected finite number >= 0)`,
      );
    }
    this.player.timeScale = value;
  }

  /** Alias for `timescale` matching `RigPlayer.timeScale`. */
  get timeScale(): number {
    this.ensureActive('timeScale');
    return this.player.timeScale;
  }

  set timeScale(value: number) {
    this.timescale = value;
  }

  /** Active skin name, or `undefined` when no skin is set. Setting re-poses and re-draws immediately. */
  get skin(): string | undefined {
    this.ensureActive('skin');
    return this.player.skin;
  }

  set skin(name: string | undefined) {
    this.ensureActive('skin');
    this.player.skin = name;
    this.drawCurrent();
  }

  /** Active slot filter (`SlotFilter | null`). Setting re-draws immediately. */
  get slots(): SlotFilter | null {
    this.ensureActive('slots');
    return this.player.slots;
  }

  set slots(filter: SlotFilter | null) {
    this.ensureActive('slots');
    this.player.slots = filter;
    this.drawCurrent();
  }

  /** Whole-skeleton tint multiplier `[r, g, b, a]`. Setting re-draws immediately. */
  get color(): [number, number, number, number] {
    this.ensureActive('color');
    return this.player.color;
  }

  set color(rgba: [number, number, number, number]) {
    this.ensureActive('color');
    this.player.color = rgba;
    this.drawCurrent();
  }

  /** Per-pose bone adjustment callback (`BoneAdjust | null`). Setting re-poses and re-draws immediately. */
  get adjust(): BoneAdjust | null {
    this.ensureActive('adjust');
    return this.player.adjust;
  }

  set adjust(fn: BoneAdjust | null) {
    this.ensureActive('adjust');
    this.player.adjust = fn;
    this.drawCurrent();
  }

  /** Whether the underlying `RigPlayer` is on the composed multi-track mixer. */
  get composed(): boolean {
    this.ensureActive('composed');
    return this.player.composed;
  }

  /** Re-runs the pose pipeline at the current state and re-draws. */
  repose(): void {
    this.ensureActive('repose');
    this.player.repose();
    this.drawCurrent();
  }

  /** Pauses playback on the underlying `RigPlayer`. */
  pause(): void {
    this.ensureActive('pause');
    this.player.pause();
  }

  /** Resumes playback on the underlying `RigPlayer`. */
  resume(): void {
    this.ensureActive('resume');
    this.player.resume();
  }

  /** Queues an animation on a track. */
  queue(name: string, options?: QueueOptions): void {
    this.ensureActive('queue');
    this.player.queue(name, options);
  }

  /** Clears a track (or track 0 when `track` is omitted) and re-draws. */
  clear(track?: number, options?: { mix?: number }): void {
    this.ensureActive('clear');
    this.player.clear(track, options);
    this.drawCurrent();
  }

  /** Queues a track clear with optional `mix` and `delay`. */
  queueClear(track?: number, options?: { mix?: number; delay?: number }): void {
    this.ensureActive('queueClear');
    this.player.queueClear(track, options);
  }

  /** Sets the alpha blend weight on `track` and re-draws. */
  setAlpha(track: number, alpha: number): void {
    this.ensureActive('setAlpha');
    this.player.setAlpha(track, alpha);
    this.drawCurrent();
  }

  /** Inspects the current track entry on `track` (defaults to `0`). */
  entry(track?: number): TrackEntry | null {
    this.ensureActive('entry');
    return this.player.entry(track);
  }

  /** Sets or clears physics environment parameters (`wind`, `gravity`) and re-draws. */
  environment(patch?: Partial<RigEnvironment> | null): RigEnvironment {
    this.ensureActive('environment');
    const env = this.player.environment(patch);
    this.drawCurrent();
    return env;
  }

  /** Notifies the rig's physics of whole-rig world translation or rotation. */
  moved(motion: { x?: number; y?: number; rotation?: number }): void {
    this.ensureActive('moved');
    this.player.moved(motion);
  }

  /** Subscribes to `RigPlayer` `'event'` or `'complete'` callbacks; returns an unsubscribe function. */
  onRigEvent(type: 'event', listener: (payload: RigEvent) => void): () => void;
  onRigEvent(type: 'complete', listener: (payload: RigComplete) => void): () => void;
  onRigEvent(
    type: 'event' | 'complete',
    listener: ((payload: RigEvent) => void) | ((payload: RigComplete) => void),
  ): () => void {
    this.ensureActive('onRigEvent');
    if (type === 'event') {
      return this.player.on('event', listener as (payload: RigEvent) => void);
    }
    return this.player.on('complete', listener as (payload: RigComplete) => void);
  }

  /**
   * Returns a snapshot of the display objects, geometries, texture views, and
   * shared page textures currently owned or retained by this `PixiRig`.
   */
  resourceCounts(): PixiRigResourceCounts {
    return this.renderer.resourceCounts();
  }

  /**
   * Detaches from `Ticker`, disposes `this.renderer` and `this.player`
   * (releasing owned `Sprite`s, `Mesh`es, `MeshGeometry`s, `Graphics` masks,
   * `ColorMatrixFilter`s, `Texture` views, and decrementing shared page
   * `ImageSource` reference counts), and destroys this PixiJS `Container`.
   * Idempotent.
   */
  override destroy(options?: DestroyOptions): void {
    if (this.rigDestroyed) return;
    this.releaseRig(options);
  }

  private releaseRig(options?: DestroyOptions): void {
    this.rigDestroyed = true;
    setDirectViewEnabled(this, false);
    this.lastDrawnFrame = null;
    this.retainedRuntimeFrame = null;
    // Host ticker overrides and native destruction listeners may throw.
    // Keep unwinding ownership even when an earlier release fails.
    try {
      this.detachTicker();
    } finally {
      try {
        this.renderer.dispose();
      } finally {
        try { this.player.dispose(); }
        finally { super.destroy(options); }
      }
    }
  }
}
