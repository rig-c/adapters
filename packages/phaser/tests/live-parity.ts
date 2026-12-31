import Phaser from 'phaser';
import { type PosedFrame, type LiveFrame } from '@rig-c/play';
import { RetainedRuntimeFrame } from '@rig-c/adapters-shared';
import { PhaserRig, getPhaserLivePageTextureCount, getPhaserPageRefCount, getPhaserPageTexture } from '../src/index.ts';
import { assetsFor, gameFor, composite } from './host.ts';
import { slotViews } from './full-harness.ts';
import { same, native, bare, pixels } from './live-helpers.ts';

export async function retainedDarkOrder() {
  const player = bare(await assetsFor('duo'));
  const retained = new RetainedRuntimeFrame('PhaserRig');
  try {
    player.play('shift');
    return [0, 0.5].map(time => {
      player.seek(time);
      const expected = player.posedFrame();
      retained.capture(player.liveFrame());
      const actual = retained.snapshot();
      return {
        time,
        poser: player.poser,
        darkKinds: expected.order.filter(slot => slot.dark !== undefined).map(slot => slot.kind),
        actualKeys: actual.order.map(slot => Object.keys(slot)),
        expectedKeys: expected.order.map(slot => Object.keys(slot)),
        byteEqual: same(actual, expected),
      };
    });
  } finally { player.dispose(); }
}

export async function parity(rigName: string, animation: string, time: number, mutant = false) {
  const assets = await assetsFor(rigName), { scene } = await gameFor();
  const rig = new PhaserRig(scene, assets, { autoUpdate: false }), player = bare(assets);
  scene.add.existing(rig);
  const verifier = new RetainedRuntimeFrame('PhaserRig');
  let ingress: PosedFrame | null = null;
  const render = rig.renderer.render.bind(rig.renderer);
  rig.renderer.render = (frame) => {
    let submitted: PosedFrame | LiveFrame = frame;
    if (mutant) {
      if ('order' in frame) {
        submitted = { order: frame.order.slice(1) };
      } else {
        const count = Math.max(0, frame.count - 1);
        const drawOrder = new Int32Array(count);
        for (let i = 0; i < count; i++) drawOrder[i] = frame.drawOrder[i + 1];
        submitted = { ...frame, count, drawOrder };
      }
    }
    render(submitted);
    if ('order' in submitted) {
      ingress = submitted;
    } else {
      verifier.capture(submitted, () => ({ order: rig.player.posedFrame().order.slice(mutant ? 1 : 0) }));
      ingress = verifier.snapshot();
    }
  };
  try {
    const initial = same(rig.drawnFrame(), player.posedFrame());
    rig.play(animation); player.play(animation); rig.seek(time); player.seek(time);
    if (!mutant && same(ingress, rig.drawnFrame())) ingress = rig.drawnFrame();
    const seekEqual = same(ingress, player.posedFrame()) && ingress === rig.drawnFrame();
    rig.advance(1 / 60); player.advance(1 / 60);
    if (!mutant && same(ingress, rig.drawnFrame())) ingress = rig.drawnFrame();
    const advanceEqual = same(ingress, player.posedFrame()) && ingress === rig.drawnFrame();
    rig.setPosition(123, 456).setScale(0.75, 1.25);
    let boneNames: readonly string[] = [];
    player.adjust = (bones) => { boneNames = bones.names; };
    player.adjust = null;
    const allBones = boneNames.every((name) => same(rig.bone(name), player.bone(name)));
    return {
      initial,
      equal: seekEqual && advanceEqual,
      seekEqual,
      advanceEqual,
      exactObject: ingress === rig.drawnFrame(),
      bounds: same(rig.bounds(), player.bounds()),
      bone: same(rig.bone('root'), player.bone('root')),
      allBones,
      boneCount: boneNames.length,
      bytes: JSON.stringify(ingress).length,
    };
  } finally { rig.destroy(); player.dispose(); }
}

export type TickMutant = 'none' | 'drop-update' | 'double-scale' | 'ignore-zero' | 'always-upload';
export async function fixedUpdates(scale: number, mutant: TickMutant = 'none', manual = false) {
  const assets = await assetsFor('glow'), { game, scene } = await gameFor(), gl = native(game).gl;
  const baseline = scene.sys.events.listenerCount(Phaser.Scenes.Events.UPDATE);
  const rig = new PhaserRig(scene, assets, { timescale: scale, autoUpdate: !manual }), player = bare(assets);
  scene.add.existing(rig); rig.setPosition(300, 450); rig.play('burn'); player.play('burn'); player.timeScale = scale;
  rig.seek(0.5); player.seek(0.5); game.step(0, 0);
  const handles = new Set(slotViews(rig).flatMap((view) => [view.slotBuffers!.position.webGLBuffer, view.slotBuffers!.uv.webGLBuffer, view.slotBuffers!.index.webGLBuffer]));
  const data = gl.bufferData.bind(gl), sub = gl.bufferSubData.bind(gl), image = gl.texImage2D.bind(gl);
  let uploaded = 0, textureUploads = 0;
  const counts = (target: number, length: number) => { if (handles.has(gl.getParameter(target === gl.ARRAY_BUFFER ? gl.ARRAY_BUFFER_BINDING : gl.ELEMENT_ARRAY_BUFFER_BINDING))) uploaded += length; };
  gl.bufferData = ((target: number, source: number | BufferSource | null, usage: number) => { counts(target, typeof source === 'number' ? source : source?.byteLength ?? 0); data(target, source as BufferSource, usage); }) as typeof gl.bufferData;
  gl.bufferSubData = (target, offset, source) => { counts(target, source.byteLength); sub(target, offset, source); };
  gl.texImage2D = ((...args: Parameters<typeof gl.texImage2D>) => { textureUploads++; image(...args); }) as typeof gl.texImage2D;
  const calls: number[] = [], delivered: number[][] = [];
  const advance = rig.advance.bind(rig); rig.advance = (dt) => {
    calls.push(dt);
    if (mutant === 'drop-update' && calls.length === 1) return;
    if (mutant === 'double-scale') dt *= rig.timescale;
    if (mutant === 'ignore-zero' && scale === 0) rig.player.timeScale = 1;
    advance(dt);
  };
  rig.renderer.alwaysReuploadGeometry = mutant === 'always-upload';
  const observe = (time: number, delta: number) => delivered.push([time, delta]); scene.sys.events.on(Phaser.Scenes.Events.UPDATE, observe);
  const deltaMS = 1000 / 60, dt = deltaMS / 1000, N = 60;
  let equal = true, timeEqual = true;
  try {
    for (let i = 0; i < N; i++) {
      game.step(100 + i * deltaMS, deltaMS);
      if (!manual) player.advance(dt);
      equal &&= same(rig.drawnFrame(), player.posedFrame()); timeEqual &&= Object.is(rig.time, player.time);
    }
    const deliveredExact = delivered.every(([t, d], i) => Object.is(t, 100 + i * deltaMS) && Object.is(d, deltaMS));
    const heldManual = manual && rig.time === 0.5;
    if (manual) { rig.advance(dt); player.advance(dt); equal &&= same(rig.drawnFrame(), player.posedFrame()); timeEqual &&= Object.is(rig.time, player.time); }
    const rigTime = rig.time, bareTime = player.time;
    scene.sys.events.off(Phaser.Scenes.Events.UPDATE, observe);
    rig.destroy();
    return {
      scale, N, deltaMS, dt,
      firstDelivered: delivered[0], lastDelivered: delivered.at(-1), deliveredCount: delivered.length,
      deliveredExact, calls: calls.length,
      conversionExact: calls.every((value) => Object.is(value, dt)),
      equal, timeEqual, rigTime, bareTime,
      uploaded, textureUploads, heldManual,
      listenerDelta: scene.sys.events.listenerCount(Phaser.Scenes.Events.UPDATE) - baseline,
    };
  } finally { scene.sys.events.off(Phaser.Scenes.Events.UPDATE, observe); gl.bufferData = data; gl.bufferSubData = sub; gl.texImage2D = image; rig.destroy(); player.dispose(); }
}

export async function realTimeStep() {
  const assets = await assetsFor('glow'), { game, scene } = await gameFor(), rig = new PhaserRig(scene, assets), player = bare(assets);
  scene.add.existing(rig); rig.play('burn'); player.play('burn');
  const delivered: number[][] = []; let equal = true;
  try {
    await new Promise<void>((resolve) => {
      const observe = (time: number, delta: number) => {
        delivered.push([time, delta]); player.advance(delta / 1000);
        equal &&= same(rig.drawnFrame(), player.posedFrame()) && Object.is(rig.time, player.time);
        if (delivered.length === 6) { scene.sys.events.off(Phaser.Scenes.Events.UPDATE, observe); game.loop.sleep(); resolve(); }
      };
      scene.sys.events.on(Phaser.Scenes.Events.UPDATE, observe); game.loop.wake();
    });
    game.loop.sleep(); return { delivered, equal, rigTime: rig.time, bareTime: player.time };
  } finally { game.loop.sleep(); rig.destroy(); player.dispose(); }
}

export async function sharedPages(leak = false, rigName = 'glow', animation = 'burn') {
  const assets = await assetsFor(rigName), { game, scene } = await gameFor(), renderer = native(game), gl = renderer.gl;
  const baseline = scene.sys.events.listenerCount(Phaser.Scenes.Events.UPDATE), rigs = [0, 0.3, 0.6].map((time, i) => {
    const rig = new PhaserRig(scene, assets); scene.add.existing(rig); rig.setPosition(150 + i * 220, 450).setScale(0.6); rig.play(animation); rig.seek(time); return rig;
  });
  game.scale.resize(800, 600); game.step(0, 0);
  const images = [...new Set(rigs[0].drawnFrame().order.map((slot) => assets.pageImages.get(slot.page)!))];
  const textures = images.map((img) => getPhaserPageTexture(renderer, img)!);
  const handleList = textures.map((texture) => texture.source[0].glTexture!.webGLTexture);
  const handles = new Set(handleList);
  const deletes: Array<WebGLTexture | null> = [], del = gl.deleteTexture.bind(gl); gl.deleteTexture = (texture) => { if (handles.has(texture)) deletes.push(texture); del(texture); };
  const remove = scene.textures.remove.bind(scene.textures);
  if (leak) scene.textures.remove = (key) => { if (textures.some((texture) => key === texture || key === texture.key)) return scene.textures; return remove(key); };
  const owned = rigs.map((rig) => slotViews(rig).map((view) => view.slotBuffers!));
  const shared = images.every((img) => getPhaserPageRefCount(renderer, img) === 3) && rigs.every((rig) => slotViews(rig).every((view) => view.texture === getPhaserPageTexture(renderer, assets.pageImages.get(view.posedSlot.page)!)));
  const distinct = new Set(rigs.map((rig) => JSON.stringify(rig.drawnFrame()))).size === 3;
  const phases = [];
  try {
    for (const [i, rig] of rigs.entries()) {
      rig.destroy(); rig.destroy(); game.step(0, 0);
      phases.push({ remaining: images.map((img) => getPhaserPageRefCount(renderer, img)), deleted: deletes.length, freedBuffers: owned[i].every((b) => !renderer.glBufferWrappers.includes(b.position) && !renderer.glBufferWrappers.includes(b.uv) && !renderer.glBufferWrappers.includes(b.index) && !renderer.glVAOWrappers.includes(b.vao)), pixels: pixels(game) });
    }
    return { shared, distinct, pages: images.length, phases, exactlyOnce: handleList.every((expected) => deletes.filter((handle) => handle === expected).length === 1), deleted: deletes.length, live: getPhaserLivePageTextureCount(renderer), listenerDelta: scene.sys.events.listenerCount(Phaser.Scenes.Events.UPDATE) - baseline, png: composite(game.canvas) };
  } finally { scene.textures.remove = remove; for (const rig of rigs) rig.destroy(); for (const texture of textures) if (scene.textures.exists(texture.key)) remove(texture); gl.deleteTexture = del; }
}
