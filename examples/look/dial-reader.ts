import { poseRawAnimation, type CompiledDocument } from 'rig-c/core';
import { PointerDialRefusal, readPointerDialBindings, type DialBoneNames, type PointerDialBindings } from './pointer-dials.ts';

/** Bone names belong to this public example rig, never to the reusable helper. */
export const LOOK_DIAL_BONES = { yaw: 'yaw_dial', pitch: 'pitch_dial', roll: 'roll_dial', body: 'body_dial', gazeX: 'gaze_x_dial', gazeY: 'gaze_y_dial' } as const satisfies DialBoneNames;

/** The page keeps its original body excursion inside the producer's wider dial. */
export const LOOK_BODY_LIMIT_DEG = 6;

export interface LookBandMap {
  readonly yaw: readonly [number, number];
  readonly pitch: readonly [number, number];
  readonly roll: readonly [number, number];
  readonly body: readonly [number, number];
  readonly gazeX: readonly [number, number];
  readonly gazeY: readonly [number, number];
}

export interface LookDials {
  /** Declared head yaw amplitude in degrees (`head yaw = fx * Y`). */
  readonly Y: number;
  /** Declared head pitch amplitude in degrees (`head pitch = fy * P`). */
  readonly P: number;
  /** Declared head roll amplitude in degrees (`head roll = fx * fy * (-R)`). */
  readonly R: number;
  /** Page body yaw amplitude in degrees (`body yaw = fx * B`). */
  readonly B: number;
  /** Declared eye horizontal dial amplitude. */
  readonly eyeXRange: number;
  /** Declared eye vertical dial amplitude. */
  readonly eyeYRange: number;
  /** Sign aligning positive `headYaw` (`+fx`) with viewer-right (`+x`). */
  readonly yawSign: 1 | -1;
  /** Sign aligning positive `headPitch` (`+fy`) with viewer-up (`+y`). */
  readonly pitchSign: 1 | -1;
  readonly yawBone: string;
  readonly yawProperty: string;
  readonly pitchBone: string | null;
  readonly pitchProperty: string;
  readonly rollBone: string | null;
  readonly rollProperty: string;
  readonly bodyBone: string | null;
  readonly bodyProperty: string;
  readonly eyeXBone: string | null;
  readonly eyeXProperty: string;
  readonly eyeYBone: string | null;
  readonly eyeYProperty: string;
  readonly bindings: PointerDialBindings;
  readonly hairPhysicsBones: readonly string[];
  /** Finite bands derived from the compiled slider constraints. */
  readonly modelThresholds: LookBandMap;
  /** Clamp bands enforced by the page before sending dial values to the rig. */
  readonly pageClamp: LookBandMap;
}

export type LookDialReadResult =
  | { readonly ok: true; readonly dials: LookDials }
  | { readonly ok: false; readonly missingAxis: string; readonly message: string };

function detectSliderDirectionSign(
  doc: CompiledDocument,
  animationName: string | undefined,
  channel: 'translatex' | 'translatey',
): 1 | -1 {
  if (!animationName) return 1;
  const anim = doc.animations.find((a) => a.name === animationName);
  if (!anim) return 1;
  const probeName = doc.bones.some(b => b.name === 'nose') ? 'nose' :
    doc.bones.some(b => b.name === 'eye_r') ? 'eye_r' : doc.bones[0]?.name;
  if (!probeName) return 1;
  // A depth unit may have a stationary local track while faceshift moves it.
  // Pose both endpoints through the public core so parent frames count too.
  const poses = poseRawAnimation(doc, anim.name, [anim.timelines.duration]);
  const first = poses[0]?.bones.find(b => b.name === probeName);
  const last = poses[poses.length - 1]?.bones.find(b => b.name === probeName);
  if (!first || !last) return 1;
  const delta = channel === 'translatex' ? last.worldX - first.worldX : last.worldY - first.worldY;
  return delta < 0 ? -1 : 1;
}

function findHeadDescendantPhysicsBones(doc: CompiledDocument): string[] {
  const parentByBone = new Map<string, string | null>();
  for (const b of doc.bones) {
    parentByBone.set(b.name, b.parent ?? null);
  }
  const isUnderHead = (boneName: string): boolean => {
    let cur: string | null | undefined = boneName;
    const visited = new Set<string>();
    while (cur && !visited.has(cur)) {
      if (cur === 'head' || cur === 'head_ctl' || cur === 'neck') return true;
      visited.add(cur);
      cur = parentByBone.get(cur) ?? null;
    }
    return /^(bang|hair|bun|lock|ponytail|braid|ahoge)/i.test(boneName);
  };

  const result: string[] = [];
  for (const c of doc.constraints) {
    if (c.record?.kind !== 'physics') continue;
    const boneName = c.record.bone;
    if (typeof boneName === 'string' && isUnderHead(boneName) && !result.includes(boneName)) {
      result.push(boneName);
    }
  }
  return result;
}

/** All requested axes require real slider constraints; there are no guessed bands. */
export function readLookDials(doc: CompiledDocument, names: Required<DialBoneNames> = LOOK_DIAL_BONES): LookDialReadResult {
  let bindings: PointerDialBindings;
  try {
    bindings = readPointerDialBindings(doc, names);
  } catch (error) {
    if (!(error instanceof PointerDialRefusal)) throw error;
    const message = `[examples/look] Rig is missing required dial axis "${error.axis}" or its usable range: ${error.message}; rendering static pose.`;
    console.warn(message);
    return { ok: false, missingAxis: error.axis, message };
  }
  const band = (axis: keyof PointerDialBindings): readonly [number, number] => bindings[axis]!.range;
  const amplitude = (axis: keyof PointerDialBindings): number => Math.max(...band(axis).map(Math.abs));
  const animation = (axis: keyof PointerDialBindings): string | undefined => doc.constraints.find(c => c.name === bindings[axis]!.slider)?.animation;
  const modelThresholds: LookBandMap = {
    yaw: band('yaw'), pitch: band('pitch'), roll: band('roll'), body: band('body'), gazeX: band('gazeX'), gazeY: band('gazeY'),
  };
  const bodyBand: readonly [number, number] = [Math.max(modelThresholds.body[0], -LOOK_BODY_LIMIT_DEG), Math.min(modelThresholds.body[1], LOOK_BODY_LIMIT_DEG)];
  if (bodyBand[0] > bodyBand[1]) {
    const message = `[examples/look] Body dial bone "${bindings.body!.bone}" has range ${JSON.stringify(modelThresholds.body)}, expected overlap with [-${LOOK_BODY_LIMIT_DEG}, ${LOOK_BODY_LIMIT_DEG}]; rendering static pose.`;
    console.warn(message);
    return { ok: false, missingAxis: 'body', message };
  }
  const pageClamp: LookBandMap = { ...modelThresholds, body: bodyBand };
  const pageBindings: PointerDialBindings = { ...bindings, body: { ...bindings.body!, range: bodyBand } };
  const property = (axis: keyof PointerDialBindings): string => bindings[axis]!.channel === 'rotation' ? 'rotate' : bindings[axis]!.channel;
  return { ok: true, dials: {
    Y: amplitude('yaw'), P: amplitude('pitch'), R: amplitude('roll'), B: Math.max(...bodyBand.map(Math.abs)),
    eyeXRange: amplitude('gazeX'), eyeYRange: amplitude('gazeY'),
    yawSign: detectSliderDirectionSign(doc, animation('yaw'), 'translatex'),
    pitchSign: detectSliderDirectionSign(doc, animation('pitch'), 'translatey'),
    yawBone: bindings.yaw!.bone, yawProperty: property('yaw'),
    pitchBone: bindings.pitch!.bone, pitchProperty: property('pitch'),
    rollBone: bindings.roll!.bone, rollProperty: property('roll'),
    bodyBone: bindings.body!.bone, bodyProperty: property('body'),
    eyeXBone: bindings.gazeX!.bone, eyeXProperty: property('gazeX'),
    eyeYBone: bindings.gazeY!.bone, eyeYProperty: property('gazeY'),
    bindings: pageBindings, hairPhysicsBones: findHeadDescendantPhysicsBones(doc), modelThresholds, pageClamp,
  } };
}
