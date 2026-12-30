import { expect, test } from '@playwright/test';
import type { PosedSlot } from '@rig-c/play';

test('phaser validates before mutation and releases shadow-named resources', async ({ page }) => {
  await page.goto('/packages/phaser/tests/harness.html');
  const failures = await page.evaluate(async () => {
    const { PhaserRenderer, gameFor, regionFrame, views, tintToPhaser, getPhaserLivePageTextureCount, getPhaserPageRefCount } = window.phaserBoundaries;
    const { assets, frame } = await regionFrame('walk', 0);
    const { game, scene } = await gameFor();
    const native = game.renderer as Phaser.Renderer.WebGL.WebGLRenderer;
    const root = scene.add.container();
    const mount = () => new PhaserRenderer(root, assets);
    const count = () => getPhaserLivePageTextureCount(native);
    const source = frame.order[0], image = assets.pageImages.get(source.page)!;
    const baseline = count();
    const refs = () => getPhaserPageRefCount(native, image, source.pma);
    const failures: string[] = [];
    function check(label: string, action: () => void, reason: RegExp) {
      try { action(); failures.push(label + ' accepted'); }
      catch (error) { if (!reason.test(String(error))) failures.push(label + ' ' + String(error)); }
    }
    for (const key of ['constructor', '__proto__', 'toString']) {
      const renderer = mount();
      const clip = { polygon: [0, 0, 4, 0, 0, 4], inverse: false, convex: false };
      const slot = { ...source, slot: key, page: key, clip };
      const draw = (value: PosedSlot) => renderer.render({ order: [value] });
      const named = (field: string) => new RegExp('slot "' + key + '".*page "' + key + '".*' + field);
      check('missing ' + key, () => draw(slot), named('absent|missing'));
      assets.pageImages.set(key, image);
      draw(slot);
      const mesh = views(root)[0];
      draw(slot);
      if (mesh.name !== key || views(root)[0] !== mesh || refs() !== 1 || count() !== baseline + 1) failures.push(key);
      const accepted = renderer.drawnFrame;
      check('blend', () => draw({ ...slot, blend: key } as PosedSlot), named('blend'));
      check('tint', () => draw({ ...slot, tint: [NaN, 1, 1, 1] }), named('tint'));
      check('alpha', () => draw({ ...slot, tint: [1, 1, 1, Infinity] }), named('tint'));
      check('dark', () => draw({ ...slot, dark: [1, -Infinity, 1] }), named('dark'));
      for (const polygon of [[0, 0, 1, 1, 2, 2], [0, 0, 4, 4, 0, 4, 3, 0], [0, 0, 4, 0, 4, 4, 2, 0, 0, 4]]) {
        check('clip ' + polygon.join(), () => draw({ ...slot, clip: { ...clip, polygon } }), named('clip'));
      }
      assets.pageImages.delete(key);
      check('cached miss', () => draw(slot), named('absent|missing'));
      assets.pageImages.set(key, new Image());
      check('undecoded', () => draw(slot), named('decoded|naturalWidth'));
      assets.pageImages.set(key, image);
      if (renderer.drawnFrame !== accepted || views(root)[0] !== mesh) failures.push('mutated after refusal');
      check('helper RGB', () => tintToPhaser([NaN, 1, 1, 1]), /tint.*0/);
      check('helper alpha', () => tintToPhaser([1, 1, 1, Infinity]), /tint.*3/);
      const textureKey = mesh.texture.key;
      if (!scene.textures.exists(textureKey)) failures.push('missing native texture');
      renderer.dispose();
      renderer.dispose();
      if (scene.textures.exists(textureKey) || root.list.length) failures.push('native disposal');
      if (count() !== baseline || refs() !== 0) failures.push('retained ' + key);
      check('disposed', () => draw(slot), /after dispose/);
      assets.pageImages.delete(key);
    }
    return failures;
  });
  expect(failures).toEqual([]);
});
