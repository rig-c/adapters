import { expect, test } from '@playwright/test';
import type { PosedSlot } from '@rig-c/play';

test('three validates before mutation and releases shadow-named resources', async ({ page }) => {
  await page.goto('/packages/three/tests/harness.html');
  const failures = await page.evaluate(async () => {
    const { ThreeRenderer, Group, host, posed, views, getLivePageTextureCount, getPageRefCount, readMeshScreenVertices, OrthographicCamera } = window.threeBoundaries;
    const { assets, frame } = await posed('walk', undefined, 0);
    const root = new Group(), native = host(64, 64);
    const mount = () => new ThreeRenderer(root, assets, native);
    const count = getLivePageTextureCount;
    const source = frame.order[0], image = assets.pageImages.get(source.page)!;
    const baseline = count();
    const refs = () => getPageRefCount(image);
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
      for (const [width, height] of [[NaN, 1], [1, Infinity], [0, 1], [1, -2]]) {
        check('dimensions', () => readMeshScreenVertices(mesh, new OrthographicCamera(), width, height), /width|height/);
      }
      const released: string[] = [];
      mesh.geometry.addEventListener('dispose', () => released.push('geometry'));
      mesh.material.addEventListener('dispose', () => released.push('material'));
      renderer.getPageTexture(key)!.addEventListener('dispose', () => released.push('texture'));
      renderer.dispose();
      renderer.dispose();
      if (released.sort().join() !== 'geometry,material,texture' || root.children.length) failures.push('native disposal');
      if (count() !== baseline || refs() !== 0) failures.push('retained ' + key);
      check('disposed', () => draw(slot), /after dispose/);
      assets.pageImages.delete(key);
    }
    return failures;
  });
  expect(failures).toEqual([]);
});
