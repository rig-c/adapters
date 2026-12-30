import { type PosedMesh, RigPlayer } from '@rig-c/play';
import { Container } from 'pixi.js';
import { PixiRenderer } from '../../src/index.ts';
import { getAssets } from './context.ts';

export interface IdentityProbeOptions {
  rigName: string;
  animation?: string;
  times: readonly number[];
  mutant?: 'none' | 'always-reupload' | 'clone-arrays';
}

export interface IdentityProbeResult {
  rigName: string;
  animation: string;
  meshSlotCount: number;
  uvsIdenticalAcrossFrames: boolean;
  trianglesIdenticalAcrossFrames: boolean;
  uploadsPerFrame: Array<{
    time: number;
    uvUploadCount: number;
    triangleUploadCount: number;
    geometryUploadCount: number;
    meshGeometryCount: number;
  }>;
}

export async function identityProbe(options: IdentityProbeOptions): Promise<IdentityProbeResult> {
  const assets = await getAssets(options.rigName);
  const dummy = document.createElement('div');
  const player = new RigPlayer(dummy, assets);
  const animation = options.animation ?? assets.animations[0].name;
  player.play(animation);

  const stage = new Container();
  const root = new Container();
  stage.addChild(root);

  const renderer = new PixiRenderer(root, assets);
  if (options.mutant === 'always-reupload') {
    renderer.alwaysReuploadGeometry = true;
  }

  let firstFrameMeshes: Map<
    string,
    { uvs: readonly number[]; triangles: readonly number[] }
  > | null = null;
  let uvsIdenticalAcrossFrames = true;
  let trianglesIdenticalAcrossFrames = true;
  let meshSlotCount = 0;

  const uploadsPerFrame: IdentityProbeResult['uploadsPerFrame'] = [];

  for (const time of options.times) {
    player.seek(time);
    let frame = player.posedFrame();
    const meshes = frame.order.filter((s): s is PosedMesh => s.kind === 'mesh');
    meshSlotCount = meshes.length;

    if (!firstFrameMeshes) {
      firstFrameMeshes = new Map(
        meshes.map((m) => [m.slot, { uvs: m.uvs, triangles: m.triangles }]),
      );
    } else {
      for (const m of meshes) {
        const ref = firstFrameMeshes.get(m.slot);
        if (ref) {
          if (m.uvs !== ref.uvs) uvsIdenticalAcrossFrames = false;
          if (m.triangles !== ref.triangles) trianglesIdenticalAcrossFrames = false;
        }
      }
    }

    if (options.mutant === 'clone-arrays') {
      frame = {
        order: frame.order.map((slot) =>
          slot.kind === 'mesh'
            ? { ...slot, uvs: [...slot.uvs], triangles: [...slot.triangles] }
            : slot,
        ),
      };
    }

    renderer.render(frame);
    uploadsPerFrame.push({
      time,
      uvUploadCount: renderer.uvUploadCount,
      triangleUploadCount: renderer.triangleUploadCount,
      geometryUploadCount: renderer.geometryUploadCount,
      meshGeometryCount: renderer.meshGeometryCount,
    });
  }

  player.dispose();
  renderer.dispose();
  stage.destroy({ children: true });

  return {
    rigName: options.rigName,
    animation,
    meshSlotCount,
    uvsIdenticalAcrossFrames,
    trianglesIdenticalAcrossFrames,
    uploadsPerFrame,
  };
}
