import Phaser from 'phaser';
import { loadModel, type ModelAssets, type SlotFilter, type PoseBounds } from '@rig-c/play';
import { PhaserRig, getPhaserLivePageTextureCount, getPhaserPageRefCount, getPhaserPageTexture } from '../src/index.ts';
import { assetsFor, gameFor } from './host.ts';
import { same, native, bare } from './live-helpers.ts';

export async function newGame(create: (scene: Phaser.Scene) => void): Promise<{ game: Phaser.Game; scene: Phaser.Scene }> {
  return new Promise((resolve) => {
    const game = new Phaser.Game({ type: Phaser.WEBGL, width: 400, height: 500, transparent: true, banner: false, audio: { noAudio: true }, render: { antialias: false, antialiasGL: false, preserveDrawingBuffer: true }, scene: { key: 'lifecycle', create(this: Phaser.Scene) { create(this); queueMicrotask(() => { game.loop.stop(); resolve({ game, scene: this }); }); } } });
  });
}

export async function lifecycle(wholeGame = false) {
  const assets = await assetsFor('glow'); let generation = 0; const rigs: PhaserRig[] = [], listenerDeltas: number[] = [];
  const { game, scene } = await newGame((scene) => { const baseline = scene.sys.events.listenerCount(Phaser.Scenes.Events.UPDATE); const rig = new PhaserRig(scene, assets); scene.add.existing(rig); rig.play('burn'); rigs.push(rig); generation++; listenerDeltas.push(scene.sys.events.listenerCount(Phaser.Scenes.Events.UPDATE) - baseline); });
  const renderer = native(game); const images = [...assets.pageImages.values()];
  const tags = new Set<WebGLTexture | null>(), deleted: Array<WebGLTexture | null> = [], gl = renderer.gl, del = gl.deleteTexture.bind(gl);
  const tag = () => { for (const img of images) { const texture = getPhaserPageTexture(renderer, img); if (texture) tags.add(texture.source[0].glTexture!.webGLTexture); } };
  gl.deleteTexture = (texture) => { if (tags.has(texture)) deleted.push(texture); del(texture); }; tag();
  try {
    if (!wholeGame) {
      scene.scene.restart(); game.step(1, 16); await Promise.resolve(); tag();
      scene.scene.stop(); game.step(2, 16); const stopped = getPhaserLivePageTextureCount(renderer) === 0;
      scene.scene.start('lifecycle'); game.step(3, 16); await Promise.resolve(); tag();
      game.scene.remove('lifecycle'); game.step(4, 16);
      return { generation, listenerDeltas, destroyed: rigs.every((rig) => rig.isDestroyed), live: getPhaserLivePageTextureCount(renderer), deleted: deleted.length, allocated: tags.size, stopped };
    }
    game.destroy(true, false); game.step(0, 0);
    return { generation, listenerDeltas, destroyed: rigs.every((rig) => rig.isDestroyed), live: getPhaserLivePageTextureCount(renderer), deleted: deleted.length, allocated: tags.size, stopped: true };
  } finally { if (!wholeGame) { game.destroy(true, false); game.step(0, 0); } }
}

export async function contextIsolation() {
  const assets = await loadModel({ modelUrl: '/rigs/glow/skeleton.model.json', regions: 'none' });
  const owned: PhaserRig[] = [];
  const a = await newGame((scene) => { const rig = new PhaserRig(scene, assets); scene.add.existing(rig); rig.play('burn'); owned.push(rig); });
  const b = await newGame((scene) => { const rig = new PhaserRig(scene, assets); scene.add.existing(rig); rig.play('burn'); owned.push(rig); });
  try { const img = assets.pageImages.values().next().value!; return { separate: getPhaserPageTexture(native(a.game), img) !== getPhaserPageTexture(native(b.game), img), refs: [getPhaserPageRefCount(native(a.game), img), getPhaserPageRefCount(native(b.game), img)] }; }
  finally { for (const rig of owned) rig.destroy(); for (const { game } of [a,b]) { game.destroy(true,false); game.step(0,0); } assets.dispose(); }
}

export async function boundsProbe(rigName: string, mutant: 'none' | 'ignore-filter' | 'inflate' = 'none') {
  const assets = await assetsFor(rigName), { scene } = await gameFor();
  const animation = assets.animations[0].name;
  const rig = new PhaserRig(scene, assets, { autoUpdate: false }), player = bare(assets);
  scene.add.existing(rig);
  rig.setPosition(180, 420).setScale(0.75, 1.25).setRotation(0.2);
  try {
    rig.play(animation); player.play(animation);
    rig.seek(0); player.seek(0);
    const slotNames = Array.from(new Set(player.posedFrame().order.map((s) => s.slot)));
    const firstSlot = slotNames[0] ?? '';
    const lastSlot = slotNames[slotNames.length - 1] ?? '';
    const filters: Array<{ label: string; filter: SlotFilter | null }> = [
      { label: 'all', filter: null },
      { label: `only:[${firstSlot},${lastSlot}]`, filter: [firstSlot, lastSlot] },
      { label: `hide:[${firstSlot}]`, filter: (slot: string) => slot !== firstSlot },
      { label: 'only:[]', filter: [] },
    ];
    const times = [0, 0.35, 0.7, 1.1];
    const cases: Array<{ time: number; label: string; equal: boolean; rigBounds: PoseBounds | null; bareBounds: PoseBounds | null }> = [];
    for (const time of times) {
      for (const { label, filter } of filters) {
        rig.slots = mutant === 'ignore-filter' ? null : filter;
        player.slots = filter;
        rig.seek(time); player.seek(time);
        let rb = rig.bounds();
        if (mutant === 'inflate' && rb) rb = { ...rb, width: rb.width + 5 };
        const bb = player.bounds();
        cases.push({ time, label, equal: same(rb, bb), rigBounds: rb, bareBounds: bb });
      }
    }
    return { rigName, animation, totalCases: cases.length, allEqual: cases.every((c) => c.equal), cases };
  } finally { rig.destroy(); player.dispose(); }
}

export async function refusalAndFreezeProbe() {
  const assets = await assetsFor('walk'), { game, scene } = await gameFor(), renderer = native(game);
  const baselineListeners = scene.sys.events.listenerCount(Phaser.Scenes.Events.UPDATE);
  const baselinePages = getPhaserLivePageTextureCount(renderer);
  const checkThrow = (name: string, fn: () => unknown) => {
    let threw = false, message = '';
    try { fn(); } catch (error) { threw = true; message = String(error); }
    return { name, threw, message };
  };
  const live = new PhaserRig(scene, assets, { autoUpdate: false });
  live.play('walk');
  const refusals = [
    checkThrow('invalid-scene', () => new PhaserRig(null as unknown as Phaser.Scene, assets)),
    checkThrow('invalid-assets', () => new PhaserRig(scene, {} as unknown as ModelAssets)),
    checkThrow('invalid-initial-timescale', () => new PhaserRig(scene, assets, { timescale: -1 })),
    checkThrow('nan-initial-timescale', () => new PhaserRig(scene, assets, { timescale: Number.NaN })),
    checkThrow('empty-animation-name', () => live.play('')),
    checkThrow('unknown-animation', () => live.play('nonexistent_animation_xyz')),
    checkThrow('empty-bone-name', () => live.bone('')),
    checkThrow('unknown-bone', () => live.bone('nonexistent_bone_xyz')),
    checkThrow('negative-dt', () => live.advance(-0.016)),
    checkThrow('nan-dt', () => live.advance(Number.NaN)),
    checkThrow('negative-seek', () => live.seek(-1)),
    checkThrow('nan-seek', () => live.seek(Number.NaN)),
    checkThrow('negative-timescale-setter', () => { live.timescale = -0.5; }),
  ];
  live.destroy();
  for (const [name, fn] of [
    ['play-after-destroy', () => live.play('walk')],
    ['advance-after-destroy', () => live.advance(0.016)],
    ['seek-after-destroy', () => live.seek(0.2)],
    ['draw-after-destroy', () => live.draw()],
    ['drawnFrame-after-destroy', () => live.drawnFrame()],
    ['posedFrame-after-destroy', () => live.posedFrame()],
    ['bone-after-destroy', () => live.bone('root')],
    ['bounds-after-destroy', () => live.bounds()],
    ['timescale-after-destroy', () => { live.timescale = 1; }],
  ] as const) {
    refusals.push(checkThrow(name, fn));
  }
  const listenerLeak = scene.sys.events.listenerCount(Phaser.Scenes.Events.UPDATE) - baselineListeners;
  const pageLeak = getPhaserLivePageTextureCount(renderer) - baselinePages;
  const frozenAssets = Object.freeze({ ...assets, document: Object.freeze({ ...assets.document }) });
  const frozenRig = new PhaserRig(scene, frozenAssets, { autoUpdate: false });
  frozenRig.play('walk'); frozenRig.seek(0.25);
  const frozenOk = frozenRig.drawnFrame().order.length > 0 && frozenRig.bounds() !== null;
  frozenRig.destroy();
  return { refusals, listenerLeak, pageLeak, frozenOk };
}
