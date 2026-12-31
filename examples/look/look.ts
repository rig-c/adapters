import type { CompiledDocument } from 'rig-c/core';
import type { ModelAssets, RigPlayer } from '@rig-c/play';
import { PointerDials } from './pointer-dials.ts';
import { readLookDials, type LookDialReadResult, type LookDials } from './dial-reader.ts';

export { LOOK_DIAL_BONES, LOOK_BODY_LIMIT_DEG, readLookDials, type LookBandMap, type LookDials, type LookDialReadResult } from './dial-reader.ts';
export { pointerToNormalized, stepCriticallyDampedSpring2D, HEAD_SPRING_OMEGA0 } from './pointer-dials.ts';

export interface LookRig {
  readonly player: RigPlayer;
  play: RigPlayer['play'];
  advance(dt: number): void;
  draw(): unknown;
  bone: RigPlayer['bone'];
  bounds: RigPlayer['bounds'];
  posedFrame: RigPlayer['posedFrame'];
  drawnFrame: RigPlayer['posedFrame'];
  timescale: number;
  destroy(): void;
}

/** Interim calibrated whole-rig input; replace with head-local physics input when supported. */
export const INTERIM_GLOBAL_PHYSICS_GAIN = 0.25;

export interface LookStepSnapshot {
  readonly fx: number;
  readonly fy: number;
  readonly pointerPresent: boolean;
  readonly hx: number;
  readonly hy: number;
  readonly headYaw: number;
  readonly headPitch: number;
  readonly headRoll: number;
  /** Normalized roll sign factor `fx * fy = -headRoll / R` (matches `sign(fx * fy)`). */
  readonly rollFactor: number;
  readonly bodyYaw: number;
  readonly eyeX: number;
  readonly eyeY: number;
  readonly headAngularVelocityDegPerSec: number;
  readonly physicsRotationInputDeg: number;
  readonly maxHairBoneDeltaDeg: number;
  readonly hairBoneDeltasDeg: Readonly<Record<string, number>>;
}

function shortestAngleDeltaDeg(fromDeg: number, toDeg: number): number {
  let diff = ((toDeg - fromDeg + 180) % 360 + 360) % 360 - 180;
  if (Math.abs(diff) < 1e-12) diff = 0;
  return diff;
}

export class LookController {
  readonly rig: LookRig;
  readonly assets: ModelAssets;
  readonly dialResult: LookDialReadResult;

  private pointerFx = 0;
  private pointerFy = 0;
  private pointerPresent = false;
  private readonly pointerDials: PointerDials | null;

  private currentHeadYaw = 0;
  private currentHeadPitch = 0;
  private currentHeadRoll = 0;
  private currentBodyYaw = 0;
  private currentEyeX = 0;
  private currentEyeY = 0;

  private lastSnapshot: LookStepSnapshot;
  private previousHairRotations = new Map<string, number>();

  constructor(rig: LookRig, assets: ModelAssets, doc: CompiledDocument) {
    this.rig = rig;
    this.assets = assets;
    this.dialResult = readLookDials(doc);
    this.pointerDials = this.dialResult.ok ? new PointerDials(this.dialResult.dials.bindings, { yaw: this.dialResult.dials.yawSign, pitch: this.dialResult.dials.pitchSign }) : null;

    this.lastSnapshot = {
      fx: 0,
      fy: 0,
      pointerPresent: false,
      hx: 0,
      hy: 0,
      headYaw: 0,
      headPitch: 0,
      headRoll: 0,
      rollFactor: 0,
      bodyYaw: 0,
      eyeX: 0,
      eyeY: 0,
      headAngularVelocityDegPerSec: 0,
      physicsRotationInputDeg: 0,
      maxHairBoneDeltaDeg: 0,
      hairBoneDeltasDeg: {},
    };

    if (!this.dialResult.ok) {
      // Bar 2: render static without throwing when a required dial is missing.
      if (assets.animations.length > 0) {
        this.rig.play(assets.animations[0].name, { loop: false });
      }
      this.rig.timescale = 0;
      this.rig.draw();
      return;
    }

    const { dials } = this.dialResult;
    this.rig.player.adjust = this.pointerDials!.adjust;

    const idleAnim = assets.animations.find((a) => a.name === 'idle')?.name;
    if (idleAnim) {
      this.rig.play(idleAnim, { loop: true });
    } else if (assets.animations.length > 0) {
      this.rig.play(assets.animations[0].name, { loop: true });
    }
    this.rig.player.environment({ wind: [0, 0], gravity: [0, 0] });
    this.captureHairRotations(dials.hairPhysicsBones);
  }

  get isStaticFallback(): boolean {
    return !this.dialResult.ok;
  }

  get dials(): LookDials | null {
    return this.dialResult.ok ? this.dialResult.dials : null;
  }

  get snapshot(): LookStepSnapshot {
    return this.lastSnapshot;
  }

  /** Sets normalized pointer coordinates `(fx, fy)` in `[-1, 1]`. */
  setPointer(fx: number, fy: number): void {
    this.pointerDials?.setPointer(fx, fy);
    this.pointerPresent = true;
  }

  /** Clears pointer when leaving the canvas; absent pointer -> `(0, 0)`. */
  clearPointer(): void {
    this.pointerDials?.clearPointer();
    this.pointerFx = 0;
    this.pointerFy = 0;
    this.pointerPresent = false;
    this.currentEyeX = 0;
    this.currentEyeY = 0;
  }

  /** Advances the controller and underlying host rig by `dt` seconds. */
  step(dt: number): LookStepSnapshot {
    if (!this.dialResult.ok) {
      this.rig.draw();
      return this.lastSnapshot;
    }

    const { dials } = this.dialResult;
    const prevYaw = this.currentHeadYaw;
    const prevPitch = this.currentHeadPitch;
    const prevRoll = this.currentHeadRoll;

    const follow = this.pointerDials!.step(dt);
    const { hx, hy, values } = follow;
    this.pointerFx = follow.fx;
    this.pointerFy = follow.fy;
    this.currentHeadYaw = values.yaw! * dials.yawSign;
    this.currentHeadPitch = values.pitch! * dials.pitchSign;
    this.currentHeadRoll = values.roll!;
    this.currentBodyYaw = values.body!;
    this.currentEyeX = values.gazeX!;
    this.currentEyeY = values.gazeY!;
    const rollFactor = hx * hy;

    // 3. Retain the separately calibrated global impulse; head-local physics is a separate change.
    // Keep this explicitly global until play or the producer supplies head-local motion.
    const dYaw = this.currentHeadYaw - prevYaw;
    const dPitch = this.currentHeadPitch - prevPitch;
    const dRoll = this.currentHeadRoll - prevRoll;
    const angularDeltaDeg = Math.hypot(dYaw, dPitch, dRoll);
    const headAngularVelocityDegPerSec = dt > 0 ? angularDeltaDeg / dt : 0;
    const physicsRotationInputDeg =
      angularDeltaDeg > 1e-9
        ? INTERIM_GLOBAL_PHYSICS_GAIN * (-dYaw * 0.55 + dRoll - dPitch * 0.25)
        : 0;

    if (physicsRotationInputDeg !== 0) {
      this.rig.player.moved({ rotation: physicsRotationInputDeg });
    }

    this.rig.advance(dt);

    // 4. Measure hair physics bone deltas across this step.
    const hairBoneDeltasDeg: Record<string, number> = {};
    let maxHairBoneDeltaDeg = 0;
    for (const boneName of dials.hairPhysicsBones) {
      const currentRot = this.rig.bone(boneName).rotationX;
      const prevRot = this.previousHairRotations.get(boneName) ?? currentRot;
      const delta = Math.abs(shortestAngleDeltaDeg(prevRot, currentRot));
      hairBoneDeltasDeg[boneName] = delta;
      if (delta > maxHairBoneDeltaDeg) {
        maxHairBoneDeltaDeg = delta;
      }
      this.previousHairRotations.set(boneName, currentRot);
    }

    this.lastSnapshot = {
      fx: this.pointerFx,
      fy: this.pointerFy,
      pointerPresent: this.pointerPresent,
      hx,
      hy,
      headYaw: this.currentHeadYaw,
      headPitch: this.currentHeadPitch,
      headRoll: this.currentHeadRoll,
      rollFactor: rollFactor === 0 ? 0 : rollFactor,
      bodyYaw: this.currentBodyYaw,
      eyeX: this.currentEyeX,
      eyeY: this.currentEyeY,
      headAngularVelocityDegPerSec,
      physicsRotationInputDeg,
      maxHairBoneDeltaDeg,
      hairBoneDeltasDeg,
    };

    return this.lastSnapshot;
  }

  private captureHairRotations(hairBones: readonly string[]): void {
    this.previousHairRotations.clear();
    for (const boneName of hairBones) {
      this.previousHairRotations.set(boneName, this.rig.bone(boneName).rotationX);
    }
  }

}
