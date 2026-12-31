import { RigPlayer, loadModel, type PosedFrame, type PosedSlot, type LiveFrame, type LiveNumbers } from '@rig-c/play';
import { PhaserRenderer, PhaserRig } from '../src/index.ts';
import { assetsFor, gameFor } from './host.ts';
import { slotViews } from './full-harness.ts';

export async function oracleRetentionProbe(rigName: string) {
  const assets = await assetsFor(rigName), { scene } = await gameFor();
  const rig = new PhaserRig(scene, assets, { autoUpdate: false, poser: 'oracle', liveFrameChecks: true });
  try {
    rig.play(rigName === 'figure' ? 'mask' : assets.animations[0].name);
    rig.advance(0.125);
    const drawn = rig.drawnFrame(), saved = JSON.stringify(drawn);
    const equalCurrent = saved === JSON.stringify(rig.player.posedFrame());
    const live = rig.player.liveFrame(), vertices = live.vertices, before = [...rig.list];
    rig.player.seek(0.7);
    const retainedLastDraw = rig.drawnFrame() === drawn && JSON.stringify(rig.drawnFrame()) === saved;
    let staleRefused = false, nestedStale = false;
    try { rig.renderer.render(live); } catch (error) { staleRefused = String(error).includes('LIVE_FRAME_STALE'); }
    try { void vertices[0]; } catch (error) { nestedStale = String(error).includes('LIVE_FRAME_STALE'); }
    const unchangedScene = before.length === rig.list.length && before.every((view, i) => view === rig.list[i]);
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
  const { game, scene } = await gameFor();
  const rig = new PhaserRig(scene, assets, { autoUpdate: false, liveFrameChecks: options.checked });
  scene.add.existing(rig);
  try {
    rig.play('walk', { loop: true });
    const duration = assets.animations.find((a) => a.name === 'walk')!.duration;
    for (let i = 0; i <= Math.ceil(duration * 60); i++) rig.advance(1 / 60);
    game.step(0, 0);
    const poser = rig.player.poser;
    const views = slotViews(rig);
    const buffers = views.map((view) => [view.slotBuffers!.position, view.slotBuffers!.uv, view.slotBuffers!.index]);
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
      }
      if (options.mutant === 'buffers' && views[0]?.slotBuffers) {
        views[0].slotBuffers.position = { ...views[0].slotBuffers.position } as NonNullable<typeof views[0]['slotBuffers']>['position'];
      }
    } catch (error) { hotError = error instanceof Error ? error.message : String(error); }
    finally { rig.player.posedFrame = snapshot; }
    const stableBuffers = views.every((view, i) => buffers[i][0] === view.slotBuffers?.position && buffers[i][1] === view.slotBuffers?.uv && buffers[i][2] === view.slotBuffers?.index);
    if (options.mutant === 'buffers' && views[0]?.slotBuffers) views[0].slotBuffers.position = buffers[0][0];
    game.step(0, 0);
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
    rig.renderer.render(tracked); game.step(0, 0);
    const firstStaticIndexReads = staticIndexReads;
    staticIndexReads = 0;
    rig.renderer.alwaysReuploadGeometry = options.mutant === 'metadata-cache';
    rig.renderer.render(tracked); game.step(0, 0);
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
    const standaloneRoot = scene.add.container(0, 0);
    const standaloneRenderer = new PhaserRenderer(standaloneRoot, assets);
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
      standaloneRoot.destroy();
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
    const sceneState = (): string => JSON.stringify(slotViews(rig).map((view) => ({
      name: view.name, tint: view.tint, alpha: view.alpha, vertices: view.vertices,
    })));
    const before = sceneState();
    let staleRefused = false;
    try { rig.renderer.render(options.mutant === 'fresh-lease' ? rig.player.liveFrame() : lease); }
    catch (error) { staleRefused = String(error).includes('LIVE_FRAME_STALE'); }
    const sceneUnchanged = before === sceneState();
    const baseSnap = rig.player.posedFrame();
    const baseMesh = baseSnap.order.find((s): s is Extract<PosedSlot, { kind: 'mesh' }> => s.kind === 'mesh')!;
    const meshSlot = { ...baseMesh, uvs: [...baseMesh.uvs], triangles: [...baseMesh.triangles] };
    const validSnap: PosedFrame = { order: baseSnap.order.map((s) => (s === baseMesh ? meshSlot : s)) };
    rig.renderer.render(validSnap); game.step(0, 0);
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
    rig.renderer.render(validTriSnap); game.step(0, 0);
    const beforeTriMutate = sceneState();
    triSlot.triangles.length = 1;
    let inPlaceTriangleTruncateRefused = false;
    try { rig.renderer.render(validTriSnap); }
    catch (error) {
      const msg = String(error);
      inPlaceTriangleTruncateRefused = msg.includes(triSlot.slot) && msg.includes('triangles');
    }
    const inPlaceSceneUnchanged = inPlaceUvSceneUnchanged && beforeTriMutate === sceneState();
    rig.draw(); game.step(0, 0);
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
      poser, meshCount: views.length, snapshotCalls, hotError, stableBuffers, equalCurrent,
      rendererEqualCurrent, rendererSurvivesNextLease, standaloneEqualLast, standaloneSurvivesNextLease,
      inPlaceUvTruncateRefused, inPlaceTriangleTruncateRefused, inPlaceSceneUnchanged,
      firstStaticIndexReads, repeatedStaticIndexReads,
      lastDrawSurvivesDirectMutation, retainedSurvivesNextDraw, explicitSnapshotIdentity,
      readonlyRefused, staleRefused, sceneUnchanged, nestedStale, colorInvalidates,
    };
  } finally { rig.destroy(); assets.dispose(); }
}
