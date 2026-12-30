import { RigPlayer, type ModelAssets, type SlotFilter } from '@rig-c/play';
import type { Ticker } from 'pixi.js';

/**
 * Options for constructing a `PixiRig` display object.
 */
export interface PixiRigOptions {
  /** Borrowed-frame diagnostics; omitted keeps play's development default. */
  liveFrameChecks?: boolean;
  /** Explicit reference poser, useful when validating unsupported runtime views. */
  poser?: 'auto' | 'oracle';
  /**
   * Stand the player on rig-c's live tracks from the first `play`, so the
   * first composing call — a mix, another track, a queue, a clear — never
   * replays. Without it a plain `play` runs on the single live track, and the
   * first composing call carries it over by replaying the time played, which
   * on a stage that idled a while is one long frame. Pick the single track for
   * a rig whose animations key what the tracks do not mix (constraints,
   * sequences, the draw order, a path's deform); pick the tracks for layering.
   */
  tracks?: boolean;
  /** Initial skin name (defaults to `'default'`). */
  skin?: string;
  /** Optional initial slot filter (`only` / `hide`). */
  slots?: SlotFilter;
  /** Initial playback speed multiplier (`>= 0`, defaults to `1`). */
  timeScale?: number;
  /** Alias for `timeScale` (`>= 0`, defaults to `1`). */
  timescale?: number;
  /**
   * PixiJS `Ticker` used to advance the player automatically when `autoUpdate`
   * is enabled. Defaults to `Ticker.shared`. Pass `null` or `autoUpdate: false`
   * to step exclusively via manual `advance(dt)` / `seek(t)`.
   */
  ticker?: Ticker | null;
  /**
   * Whether to attach to `ticker` automatically when `play()` is called.
   * Defaults to `true` when `ticker !== null`.
   */
  autoUpdate?: boolean;
  /**
   * Whether to promote this rig's container into its own PixiJS `RenderGroup`
   * unconditionally. Defaults to `false` so multiple `PixiRig` instances share
   * their parent's batch.
   */
  renderGroup?: boolean;
}

export function createRigPlayer(assets: ModelAssets, options: PixiRigOptions): RigPlayer {
  if (
    !assets ||
    typeof assets !== 'object' ||
    !assets.document ||
    typeof assets.document !== 'object' ||
    !(assets.pageImages instanceof Map)
  ) {
    throw new Error(
      'PixiRig: invalid assets argument (expected ModelAssets with document and pageImages Map)',
    );
  }

  const rawScale = options.timescale ?? options.timeScale;
  if (
    rawScale !== undefined &&
    (typeof rawScale !== 'number' || !Number.isFinite(rawScale) || rawScale < 0)
  ) {
    throw new Error(
      `PixiRig: invalid timescale=${String(rawScale)} (expected finite number >= 0)`,
    );
  }
  if (options.renderGroup !== undefined && typeof options.renderGroup !== 'boolean') {
    throw new Error(
      `PixiRig: invalid renderGroup=${String(options.renderGroup)} (expected boolean)`,
    );
  }

  const host = document.createElement('div');
  const mode = assets.regions === 'none' ? 'canvas' : 'dom';
  const player = new RigPlayer(host, assets, {
    mode,
    skin: options.skin,
    slots: options.slots,
    liveFrameChecks: options.liveFrameChecks,
    poser: options.poser,
    tracks: options.tracks,
  });
  if (rawScale !== undefined) {
    player.timeScale = rawScale;
  }

  return player;
}
