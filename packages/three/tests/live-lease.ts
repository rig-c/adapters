import { RigPlayer, loadModel, type LiveFrame, type LiveNumbers, type PosedFrame, type PosedSlot } from '@rig-c/play';
import { BufferAttribute, Group, OrthographicCamera, Scene } from 'three';
import { ThreeRenderer, ThreeRig } from '../src/index.ts';
import { assetsFor, host, views } from './host.ts';

export async function oracleRetentionProbe(rigName: string) {
  const assets = await assetsFor(rigName), renderer = host(900, 640);
  const rig = new ThreeRig(assets, { renderer, poser: 'oracle', liveFrameChecks: true });
  try {
    rig.play(rigName === 'figure' ? 'mask' : assets.animations[0].name);
    rig.advance(0.125);
    const drawn = rig.drawnFrame(), saved = JSON.stringify(drawn);
    const equalCurrent = saved === JSON.stringify(rig.player.posedFrame());
    const live = rig.player.liveFrame(), vertices = live.vertices, before = [...rig.children];
    rig.player.seek(0.7);
    const retainedLastDraw = rig.drawnFrame() === drawn && JSON.stringify(rig.drawnFrame()) === saved;
    let staleRefused = false, nestedStale = false;
    try { rig.renderer.render(live); } catch (error) { staleRefused = String(error).includes('LIVE_FRAME_STALE'); }
    try { void vertices[0]; } catch (error) { nestedStale = String(error).includes('LIVE_FRAME_STALE'); }
    const unchangedScene = before.length === rig.children.length && before.every((view, i) => view === rig.children[i]);
    rig.advance(1 / 60);
    return {
      poser: rig.player.poser, equalCurrent, retainedLastDraw, staleRefused, nestedStale, unchangedScene,
      retainedAfterNextDraw: JSON.stringify(drawn) === saved,
      nextEqualCurrent: JSON.stringify(rig.drawnFrame()) === JSON.stringify(rig.player.posedFrame()),
    };
  } finally { rig.destroy(); }
}

export async function liveLeaseProbe(options: { rigName: string; checked: boolean; mutant?: 'snapshot' | 'buffers' | 'last-drawn' | 'fresh-lease' | 'metadata-cache' }) {
  const assets = await loadModel({ modelUrl: `/bench/${options.rigName}/skeleton.model.json`, regions: 'none', setsUrl: null });
  const renderer = host(900, 640), scene = new Scene(), camera = new OrthographicCamera(-450, 450, 320, -320, 0.1, 2000); camera.position.z = 1000;
  const rig = new ThreeRig(assets, { renderer, liveFrameChecks: options.checked });
  scene.add(rig);
  try {
    rig.play('walk', { loop: true });
    const duration = assets.animations.find((a) => a.name === 'walk')!.duration;
    for (let i = 0; i <= Math.ceil(duration * 60); i++) rig.advance(1 / 60);
    renderer.render(scene, camera);
    const poser = rig.player.poser;
    const meshes = views(rig);
    const buffers = meshes.map((mesh) => [
      mesh.geometry.getAttribute('position'),
      mesh.geometry.getAttribute('uv'),
      mesh.geometry.getIndex(),
    ]);
    const snapshot = rig.player.posedFrame.bind(rig.player);
    let snapshotCalls = 0;
    rig.player.posedFrame = () => { snapshotCalls++; throw new Error('HOT_LOOP_SNAPSHOT'); };
    let hotError: string | null = null;
    try {
      rig.play('walk', { loop: true });
      for (let i = 0; i < 20; i++) {
        rig.advance(1 / 60);
        rig.seek((i + 1) / 60);
        if (options.mutant === 'snapshot') rig.player.posedFrame();
        if (options.mutant === 'buffers' && meshes[0]) meshes[0].geometry.setAttribute('position', new BufferAttribute(new Float32Array(meshes[0].geometry.getAttribute('position').array.length), 3));
      }
    } catch (error) { hotError = error instanceof Error ? error.message : String(error); }
    finally { rig.player.posedFrame = snapshot; }
    renderer.render(scene, camera);
    const stableBuffers = meshes.every((mesh, i) => buffers[i][0] === mesh.geometry.getAttribute('position') && buffers[i][1] === mesh.geometry.getAttribute('uv') && buffers[i][2] === mesh.geometry.getIndex());
    let staticIndexReads = 0;
    const watched = (source: LiveNumbers): LiveNumbers => new Proxy(source, {
      get(target, property) {
        if (typeof property === 'string' && /^\d+$/.test(property)) staticIndexReads++;
        return Reflect.get(target, property, target);
      },
    });
    const raw = rig.player.liveFrame();
    const tracked: LiveFrame = {
      generation: raw.generation, count: raw.count, drawOrder: raw.drawOrder, vertices: raw.vertices, tint: raw.tint,
      attachments: raw.attachments.map((a) => ({ ...a, uvs: watched(a.uvs), triangles: watched(a.triangles) })),
    };
    rig.renderer.render(tracked);
    const firstStaticIndexReads = staticIndexReads;
    staticIndexReads = 0;
    rig.renderer.alwaysReuploadGeometry = options.mutant === 'metadata-cache';
    rig.renderer.render(tracked);
    rig.renderer.alwaysReuploadGeometry = false;
    const repeatedStaticIndexReads = staticIndexReads;
    const current = snapshot(), drawn = rig.drawnFrame(), rendererDrawn = rig.renderer.drawnFrame;
    const equalCurrent = JSON.stringify(drawn) === JSON.stringify(current);
    const rendererEqualCurrent = JSON.stringify(rendererDrawn) === JSON.stringify(current);
    const saved = JSON.stringify(drawn);
    if (options.mutant === 'last-drawn') rig.drawnFrame = () => rig.player.posedFrame();
    rig.player.advance(0.137);
    rig.player.liveFrame();
    const lastDrawSurvivesDirectMutation = JSON.stringify(rig.drawnFrame()) === saved;
    const rendererSurvivesNextLease = JSON.stringify(rig.renderer.drawnFrame) === saved && JSON.stringify(rendererDrawn) === saved;
    rig.advance(1 / 60);
    const retainedSurvivesNextDraw = JSON.stringify(drawn) === saved;
    const explicit = rig.draw();
    const explicitSnapshotIdentity = rig.drawnFrame() === explicit && rig.renderer.drawnFrame === explicit;
    const standaloneRoot = new Group();
    const standaloneRenderer = new ThreeRenderer(standaloneRoot, assets, renderer);
    const standalonePlayer = new RigPlayer(document.createElement('div'), assets, { mode: 'canvas', liveFrameChecks: options.checked });
    let standaloneEqualLast = false, standaloneSurvivesNextLease = false;
    try {
      standalonePlayer.play('walk', { loop: true });
      for (let i = 0; i < 5; i++) {
        standalonePlayer.advance(1 / 60);
        standaloneRenderer.render(standalonePlayer.liveFrame());
      }
      const expectedStandalone = JSON.stringify(standalonePlayer.posedFrame());
      const standaloneFirstRead = standaloneRenderer.drawnFrame;
      standaloneEqualLast = JSON.stringify(standaloneFirstRead) === expectedStandalone;
      standalonePlayer.advance(1 / 60);
      standalonePlayer.liveFrame();
      standaloneSurvivesNextLease =
        JSON.stringify(standaloneRenderer.drawnFrame) === expectedStandalone &&
        JSON.stringify(standaloneFirstRead) === expectedStandalone;
    } finally {
      standaloneRenderer.dispose();
      standalonePlayer.dispose();
    }
    const lease = rig.player.liveFrame();
    const vertices = lease.vertices, tint = lease.tint, metadata = lease.attachments[lease.drawOrder[0]], uvs = metadata.uvs;
    let readonlyRefused = false;
    if (options.checked) {
      try { void (vertices as unknown as { buffer: unknown }).buffer; }
      catch (error) { readonlyRefused = String(error).includes('LIVE_FRAME_READONLY'); }
    }
    rig.player.advance(1 / 60);
    const sceneState = (): string => JSON.stringify({
      resources: rig.resourceCounts(),
      uploads: [rig.renderer.positionUploadCount, rig.renderer.geometryUploadCount],
      views: views(rig).map((mesh) => ({
        name: mesh.name, renderOrder: mesh.renderOrder,
        positions: Array.from(mesh.geometry.getAttribute('position').array),
      })),
    });
    const before = sceneState();
    let staleRefused = false;
    try { rig.renderer.render(options.mutant === 'fresh-lease' ? rig.player.liveFrame() : lease); }
    catch (error) { staleRefused = String(error).includes('LIVE_FRAME_STALE'); }
    const sceneUnchanged = before === sceneState();
    const baseSnap = rig.player.posedFrame();
    const baseMesh = baseSnap.order.find((s): s is Extract<PosedSlot, { kind: 'mesh' }> => s.kind === 'mesh')!;
    const meshSlot = { ...baseMesh, uvs: [...baseMesh.uvs], triangles: [...baseMesh.triangles] };
    const validSnap: PosedFrame = { order: baseSnap.order.map((s) => (s === baseMesh ? meshSlot : s)) };
    rig.renderer.render(validSnap);
    const beforeMutate = sceneState();
    meshSlot.uvs.length = 2;
    let inPlaceUvTruncateRefused = false;
    try { rig.renderer.render(validSnap); }
    catch (error) {
      const msg = String(error);
      inPlaceUvTruncateRefused = msg.includes(meshSlot.slot) && msg.includes('uvs') && msg.includes('length');
    }
    const inPlaceUvSceneUnchanged = beforeMutate === sceneState();
    const triSlot = { ...baseMesh, uvs: [...baseMesh.uvs], triangles: [...baseMesh.triangles] };
    const validTriSnap: PosedFrame = { order: baseSnap.order.map((s) => (s === baseMesh ? triSlot : s)) };
    rig.renderer.render(validTriSnap);
    const beforeTriMutate = sceneState();
    triSlot.triangles.length = 1;
    let inPlaceTriangleTruncateRefused = false;
    try { rig.renderer.render(validTriSnap); }
    catch (error) {
      const msg = String(error);
      inPlaceTriangleTruncateRefused = msg.includes(triSlot.slot) && msg.includes('triangles');
    }
    const inPlaceSceneUnchanged = inPlaceUvSceneUnchanged && beforeTriMutate === sceneState();
    rig.draw();
    const stale = (read: () => unknown): boolean => {
      try { read(); return false; } catch (error) { return String(error).includes('LIVE_FRAME_STALE'); }
    };
    const nestedStale = options.checked ? [() => vertices[0], () => tint[0], () => uvs[0], () => metadata.page].every(stale) : null;
    let colorInvalidates = false;
    if (options.checked) {
      const colorLease = rig.player.liveFrame();
      rig.player.color[0] *= 0.5;
      rig.player.liveFrame();
      colorInvalidates = stale(() => colorLease.tint[0]);
    }
    return {
      poser, meshCount: meshes.length, snapshotCalls, hotError, stableBuffers, equalCurrent,
      rendererEqualCurrent, rendererSurvivesNextLease, standaloneEqualLast, standaloneSurvivesNextLease,
      inPlaceUvTruncateRefused, inPlaceTriangleTruncateRefused, inPlaceSceneUnchanged,
      firstStaticIndexReads, repeatedStaticIndexReads,
      lastDrawSurvivesDirectMutation, retainedSurvivesNextDraw, explicitSnapshotIdentity,
      readonlyRefused, staleRefused, sceneUnchanged, nestedStale, colorInvalidates,
    };
  } finally { rig.destroy(); assets.dispose(); }
}
