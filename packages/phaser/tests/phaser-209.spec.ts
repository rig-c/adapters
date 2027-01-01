import { expect, test } from '@playwright/test';
import type { PosedFrame, PosedMesh, PosedSlot } from '@rig-c/play';

test.beforeEach(async ({ page }) => {
  await page.goto('/packages/phaser/tests/harness.html');
  await page.waitForFunction(() => Boolean(window.phaserBoundaries));
});

test('Phaser refuses inherited snapshot data and invalid pages before replacing native geometry', async ({ page }) => {
  const failures = await page.evaluate(async () => {
    const { PhaserRenderer, gameFor, regionFrame, views, tintToPhaser } = window.phaserBoundaries;
    const { assets, frame } = await regionFrame('walk', 0);
    const { scene } = await gameFor();
    const root = scene.add.container();
    const source = frame.order[0];
    if (source.kind !== 'region') throw new Error('Expected a region fixture');
    const image = assets.pageImages.get(source.page)!;
    const pages = new Map([['__proto__', image]]);
    const renderer = new PhaserRenderer(root, { ...assets, pageImages: pages });
    const slot: PosedMesh = {
      ...source, slot: 'constructor', page: '__proto__', kind: 'mesh', sequence: 0,
      vertices: source.corners, triangles: [0, 1, 2, 0, 2, 3],
    };
    const accepted = { order: [slot] };
    function inherited<T extends unknown[]>(values: T): T {
      const copy = values.slice();
      delete copy[0];
      return Object.setPrototypeOf(copy, Object.assign(Object.create(Array.prototype), { 0: values[0] }));
    }
    const failures: string[] = [];
    try {
      renderer.render(accepted);
      const mesh = views(root)[0], buffers = mesh.slotBuffers;
      function refuse(label: string, reason: RegExp, action: () => void) {
        let message = '';
        try { action(); } catch (error) { message = String(error); }
        if (!reason.test(message)) failures.push(label + ': ' + (message || 'accepted'));
        if (renderer.drawnFrame !== accepted || views(root)[0] !== mesh || mesh.slotBuffers !== buffers) failures.push(label + ': changed scene');
      }
      const draw = (entry: PosedSlot) => renderer.render({ order: [entry] });
      const orderError = /PhaserRenderer: .*frame\.order/;
      refuse('hole', orderError, () => renderer.render({ order: new Array<PosedSlot>(1) }));
      refuse('null', orderError, () => renderer.render({ order: [null] } as unknown as PosedFrame));
      refuse('inherited order', orderError, () => renderer.render(Object.create(accepted)));
      refuse('inherited entry', orderError, () => renderer.render({ order: inherited([slot]) }));
      const named = (field: string) => new RegExp('slot "constructor" on page "__proto__".*' + field);
      for (const field of ['slot', 'page', 'kind', 'pma', 'blend', 'tint', 'uvs', 'vertices', 'triangles'] as const) {
        const candidate = Object.assign(Object.create(slot), slot);
        delete candidate[field];
        refuse(field, named(field), () => draw(candidate));
      }
      refuse('coerced blend', named('blend'), () => draw({ ...slot, blend: ['Normal'] } as unknown as PosedMesh));
      const shadow = Object.create(null);
      for (const field of ['kind', 'blend', 'pma'] as const) {
        refuse(field, named(field), () => draw({ ...slot, [field]: shadow }));
      }
      for (const field of ['vertices', 'triangles', 'uvs', 'tint'] as const) {
        const values = slot[field].slice();
        values[0] = shadow;
        refuse(field, named(field === 'triangles' ? 'triangle' : field), () => draw({ ...slot, [field]: values }));
        refuse(field, named(field), () => draw({ ...slot, [field]: inherited(slot[field]) }));
      }
      refuse('dark', named('dark'), () => draw({ ...slot, dark: inherited<[number, number, number]>([0, 0, 0]) }));
      refuse('helper', /tintToPhaser.*tint\[0\]/, () => tintToPhaser(inherited(slot.tint)));
      const clip = { polygon: [0, 0, 1, 0, 0, 1], inverse: false, convex: false };
      refuse('clip polygon', named('clip'), () => draw({ ...slot, clip: { ...clip, polygon: inherited(clip.polygon) } }));
      refuse('clip fields', named('clip'), () => draw({ ...slot, clip: Object.create(clip) }));
      const optional = { ...slot };
      delete optional.clip;
      refuse('optional clip', named('clip'), () => draw(Object.setPrototypeOf(optional, { clip })));
      for (const [naturalWidth, naturalHeight] of [[Infinity, 1], [1, 0.5], ['2', 1], [1, shadow]]) {
        pages.set(slot.page, Object.defineProperties(new Image(), {
          naturalWidth: { value: naturalWidth }, naturalHeight: { value: naturalHeight },
        }));
        refuse('page dimensions', named('naturalWidth.*naturalHeight'), () => draw(slot));
      }
      pages.set(slot.page, image);
      draw(slot);
      if (views(root)[0] !== mesh || mesh.slotBuffers !== buffers) failures.push('failed recovery');
      return failures;
    } finally { renderer.dispose(); root.destroy(); }
  });
  expect(failures).toEqual([]);
});

test('Phaser accepts mirrored and collapsed scales, refusing non-finite world transforms atomically', async ({ page }) => {
  const messages = await page.evaluate(async () => {
    const { PhaserRenderer, gameFor, regionFrame, views } = window.phaserBoundaries;
    const { assets, frame } = await regionFrame('walk', 0);
    const { scene } = await gameFor();
    const parent = scene.add.container();
    const root = scene.add.container().setScale(0, -2);
    parent.add(root);
    const renderer = new PhaserRenderer(root, assets);
    try {
      renderer.render(frame);
      const mesh = views(root)[0];
      const messages: string[] = [];
      for (const [x, scale, ancestor] of [[NaN, 1, 1], [0, Infinity, 1], [1e50, 1, 1], [0, 1e24, 1e24]]) {
        root.setPosition(x, 0).setScale(scale);
        parent.setScale(ancestor);
        try { renderer.render({ order: [] }); messages.push('accepted'); }
        catch (error) { messages.push(String(error)); }
        if (renderer.drawnFrame !== frame || views(root)[0] !== mesh) throw new Error('Changed scene on invalid transform');
      }
      parent.setScale(1);
      root.setPosition(0, 0).setScale(-1, 1).setRotation(Math.PI / 4);
      renderer.render(frame);
      return messages;
    } finally { renderer.dispose(); parent.destroy(); }
  });
  expect(messages).toHaveLength(4);
  for (const message of messages) expect(message).toMatch(/PhaserRenderer: container transform.*expected finite/);
});

test('Phaser releases shared pages after container destruction and blocks disposal reentry', async ({ page }) => {
  const result = await page.evaluate(async () => {
    const { PhaserRenderer, gameFor, regionFrame, views, getPhaserPageRefCount, getPhaserLivePageTextureCount } = window.phaserBoundaries;
    const { assets, frame } = await regionFrame('walk', 0);
    const { game, scene } = await gameFor();
    const native = game.renderer as Phaser.Renderer.WebGL.WebGLRenderer;
    const root = scene.add.container(), sibling = scene.add.container();
    const first = new PhaserRenderer(root, assets), second = new PhaserRenderer(sibling, assets);
    const slot = frame.order[0], image = assets.pageImages.get(slot.page)!;
    const refs = () => getPhaserPageRefCount(native, image, slot.pma);
    const baseline = getPhaserLivePageTextureCount(native);
    const sample = { order: [slot] };
    try {
      first.render(sample);
      second.render(sample);
      const key = views(root)[0].texture.key;
      const counts = [refs()];
      root.destroy();
      let dead = '', nested = '';
      try { first.render({ order: [] }); } catch (error) { dead = String(error); }
      first.dispose();
      first.dispose();
      counts.push(refs());
      const shared = scene.textures.exists(key);
      views(sibling)[0].once('destroy', () => {
        try { second.render(sample); } catch (error) { nested = String(error); }
        second.dispose();
      });
      second.dispose();
      counts.push(refs());
      return {
        dead, nested, counts, shared, released: !scene.textures.exists(key) && getPhaserLivePageTextureCount(native) === baseline,
        cleared: !sibling.list.length && first.drawnFrame === null && second.drawnFrame === null,
      };
    } finally { first.dispose(); second.dispose(); sibling.destroy(); }
  });
  expect(result).toEqual({
    dead: expect.stringMatching(/PhaserRenderer: destroyed container/),
    nested: expect.stringMatching(/PhaserRenderer: render called after dispose/),
    counts: [2, 1, 0], shared: true, released: true, cleared: true,
  });
});

test('Phaser finishes slot removal safely when a destroy listener calls back into the renderer', async ({ page }) => {
  const results = await page.evaluate(async () => {
    const { PhaserRenderer, gameFor, regionFrame, views, getPhaserLivePageTextureCount } = window.phaserBoundaries;
    const { assets, frame } = await regionFrame('walk', 0);
    const { game, scene } = await gameFor();
    const native = game.renderer as Phaser.Renderer.WebGL.WebGLRenderer;
    const baseline = getPhaserLivePageTextureCount(native);
    return [[], [{ ...frame.order[0], slot: 'replacement' }]].map((order) => {
      const root = scene.add.container();
      const renderer = new PhaserRenderer(root, assets);
      try {
        renderer.render({ order: [{ ...frame.order[0], slot: 'original' }] });
        let nested = '';
        views(root)[0].once('destroy', () => {
          try { renderer.render(frame); } catch (error) { nested = String(error); }
          renderer.dispose();
        });
        renderer.render({ order });
        return { nested, empty: !root.list.length && renderer.drawnFrame === null, pages: getPhaserLivePageTextureCount(native) - baseline };
      } finally { renderer.dispose(); root.destroy(); }
    });
  });
  for (const result of results) {
    expect(result.nested).toMatch(/PhaserRenderer: render already in progress/);
    expect(result.empty).toBe(true);
    expect(result.pages).toBe(0);
  }
});
