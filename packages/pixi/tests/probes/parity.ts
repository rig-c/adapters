import { type PosedSlot, RigPlayer } from '@rig-c/play';
import { PixiRig } from '../../src/index.ts';
import { getAssets, defaultAnimationFor, readBoneNames } from './context.ts';

export interface ParityProbeOptions {
  rigName: string;
  animation?: string;
  times: readonly number[];
  mutantPerturbPose?: boolean;
}

export interface ParityProbeResult {
  rigName: string;
  animation: string;
  checkedTimes: number;
  allSeekFramesByteEqual: boolean;
  allAdvanceFramesByteEqual: boolean;
  allBonesByteEqual: boolean;
  checkedBones: number;
  firstMismatchDetail: string | null;
}

export async function parityProbe(options: ParityProbeOptions): Promise<ParityProbeResult> {
  const assets = await getAssets(options.rigName);
  const animName = options.animation ?? defaultAnimationFor(assets);

  const rig = new PixiRig(assets, { ticker: null, autoUpdate: false });
  const bareHost = document.createElement('div');
  const bareMode = assets.regions === 'none' ? 'canvas' : 'dom';
  const bare = new RigPlayer(bareHost, assets, { mode: bareMode });

  rig.play(animName);
  bare.play(animName);

  const boneNames = readBoneNames(rig);
  let allSeekFramesByteEqual = true;
  let allBonesByteEqual = true;
  let firstMismatchDetail: string | null = null;

  for (const t of options.times) {
    rig.seek(t);
    bare.seek(t);

    let drawn = rig.drawnFrame();
    if (options.mutantPerturbPose && drawn.order.length > 0) {
      const first = drawn.order[0];
      const mutatedFirst: PosedSlot =
        first.kind === 'region'
          ? {
              ...first,
              corners: [
                first.corners[0] + 1e-3,
                first.corners[1],
                first.corners[2],
                first.corners[3],
                first.corners[4],
                first.corners[5],
                first.corners[6],
                first.corners[7],
              ],
            }
          : {
              ...first,
              vertices: first.vertices.map((v, idx) => (idx === 0 ? v + 1e-3 : v)),
            };
      drawn = {
        order: [mutatedFirst, ...drawn.order.slice(1)],
      };
    }

    const rigJson = JSON.stringify(drawn);
    const bareJson = JSON.stringify(bare.posedFrame());
    if (rigJson !== bareJson) {
      allSeekFramesByteEqual = false;
      if (!firstMismatchDetail) {
        firstMismatchDetail = `seek(${t}): JSON length rig=${rigJson.length} vs bare=${bareJson.length}`;
      }
    }

    for (const bName of boneNames) {
      const rb = JSON.stringify(rig.bone(bName));
      const bb = JSON.stringify(bare.bone(bName));
      if (rb !== bb) {
        allBonesByteEqual = false;
        if (!firstMismatchDetail) {
          firstMismatchDetail = `bone("${bName}")@${t}: rig=${rb} vs bare=${bb}`;
        }
      }
    }
  }

  // Also verify step-by-step advance(dt) parity across 10 steps of dt = 1/60.
  rig.play(animName);
  bare.play(animName);
  let allAdvanceFramesByteEqual = true;
  const dt = 1 / 60;
  for (let step = 1; step <= 10; step++) {
    rig.advance(dt);
    bare.advance(dt);
    if (JSON.stringify(rig.drawnFrame()) !== JSON.stringify(bare.posedFrame())) {
      allAdvanceFramesByteEqual = false;
      if (!firstMismatchDetail) {
        firstMismatchDetail = `advance step ${step} mismatch`;
      }
    }
  }

  rig.destroy();
  bare.dispose();

  return {
    rigName: options.rigName,
    animation: animName,
    checkedTimes: options.times.length,
    allSeekFramesByteEqual,
    allAdvanceFramesByteEqual,
    allBonesByteEqual,
    checkedBones: boneNames.length,
    firstMismatchDetail,
  };
}
