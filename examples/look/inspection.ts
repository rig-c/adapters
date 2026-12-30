import type { ModelAssets } from '@rig-c/play';
import type { CompiledDocument } from 'rig-c/core';
import { createLookHost, type LookHost, type LookHostName } from './hosts.ts';
import { LookController, type LookRig } from './look.ts';
import type { PoseInspection, ThreeAdapterVerificationReport } from './demo-api.ts';

export function inspectPose(
  currentRig: LookRig | null,
  boneNames: readonly string[] = [
    'head',
    'head_ctl',
    'neck',
    'chest_ctl',
    'eye_r',
    'eye_l',
    'iris_r',
    'iris_l',
    'brow_r',
    'brow_l',
    'nose',
    'mouth',
    'ear_r',
    'ear_l',
  ],
): PoseInspection {
  if (!currentRig) {
    return { bones: Object.create(null), slotBounds: Object.create(null) };
  }
  const bones: PoseInspection['bones'] = Object.create(null);
  for (const name of boneNames) {
    try {
      const b = currentRig.bone(name);
      bones[name] = { x: b.x, y: b.y, rotationX: b.rotationX };
    } catch {
      // Ignore bones absent on alternate rigs.
    }
  }
  const slotBounds: PoseInspection['slotBounds'] = Object.create(null);
  const frame = currentRig.posedFrame();
  for (const slot of frame.order) {
    const pts = slot.kind === 'region' ? slot.corners : slot.vertices;
    let minX = Infinity;
    let minY = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;
    for (let i = 0; i < pts.length; i += 2) {
      const px = pts[i]!;
      const py = pts[i + 1]!;
      if (px < minX) minX = px;
      if (px > maxX) maxX = px;
      if (py < minY) minY = py;
      if (py > maxY) maxY = py;
    }
    if (Number.isFinite(minX)) {
      slotBounds[slot.slot] = { minX, minY, maxX, maxY };
    }
  }
  return { bones, slotBounds };
}

export async function verifyThreeAdapters(
  host: LookHost,
  currentAssets: ModelAssets,
  currentDocument: CompiledDocument,
): Promise<ThreeAdapterVerificationReport> {
  const initialPlacement = host.placement();
  const probeParent = document.createElement('div');
  probeParent.style.cssText = 'position:fixed;left:-9999px;top:-9999px;';
  document.body.appendChild(probeParent);
  const probes: Array<{ host: LookHost; rig: LookRig; controller: LookController }> = [];
  const corners: Array<readonly [number, number]> = [[-1, -1], [1, -1], [1, 1], [-1, 1]];
  let maxBoneDiff = 0;
  const counts: Record<LookHostName, number> = { pixi: 0, phaser: 0, three: 0 };
  try {
    for (const name of ['pixi', 'phaser', 'three'] as const) {
      const probeHost = await createLookHost(name, probeParent, 256, 256);
      const rig = probeHost.mount(currentAssets);
      probes.push({ host: probeHost, rig, controller: new LookController(rig, currentAssets, currentDocument) });
    }
    for (const [fx, fy] of corners) {
      for (const probe of probes) {
        probe.controller.setPointer(fx, fy);
        for (let i = 0; i < 18; i++) probe.controller.step(1 / 60);
        probe.host.render();
        counts[probe.host.name] = probe.rig.drawnFrame().order.length;
      }
      for (const name of ['head', 'nose', 'eye_r', 'eye_l', 'iris_r', 'iris_l', 'mouth']) {
        const reference = probes[0].rig.bone(name);
        for (const probe of probes.slice(1)) {
          const bone = probe.rig.bone(name);
          maxBoneDiff = Math.max(maxBoneDiff, Math.abs(reference.x - bone.x), Math.abs(reference.y - bone.y));
        }
      }
    }
  } finally {
    for (const probe of probes) { probe.host.unmount(probe.rig); probe.host.destroy(); }
    probeParent.remove();
  }
  return {
    cornersChecked: corners.length, maxBoneDiff,
    pixiOrderCount: counts.pixi, phaserOrderCount: counts.phaser, threeOrderCount: counts.three,
    cameraFixed: JSON.stringify(initialPlacement) === JSON.stringify(host.placement()),
  };
}
