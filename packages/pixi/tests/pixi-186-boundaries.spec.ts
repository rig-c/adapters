import { resolve } from 'node:path';
import { expect, test } from '@playwright/test';
import { build } from 'vite';

// Bundle the real public entry for page.evaluate without adding test hooks to the demo.
declare const adapter: typeof import('../src/index.ts') & Pick<typeof import('pixi.js'), 'Container' | 'Sprite'>;
let script: string;
test.beforeAll(async () => {
  const entry = resolve('boundary-entry.js');
  const output = await build({
    configFile: false, logLevel: 'error',
    plugins: [{
      name: 'boundary-entry',
      resolveId: id => id === entry ? entry : null,
      load: id => id === entry
        ? "export * from './packages/pixi/src/index.ts'; export { Container, Sprite } from 'pixi.js';"
        : null,
    }],
    build: { write: false, lib: { entry, formats: ['iife'], name: 'adapter' } },
  });
  const result = Array.isArray(output) ? output[0] : output;
  if (!('output' in result)) throw new Error('Expected an in-memory boundary bundle');
  script = result.output[0].code;
});

for (const key of ['constructor', '__proto__', 'toString']) {
  test(`own slot, page, clip and texture cache entries for ${key}`, async ({ page }) => {
    await page.addScriptTag({ content: script });
    const result = await page.evaluate(async name => {
      const image = new Image();
      image.src = document.createElement('canvas').toDataURL();
      await image.decode();
      const pageImages = new Map<string, HTMLImageElement>();
      const assets = { pageImages } as import('@rig-c/play').ModelAssets;
      const root = new adapter.Container();
      const clip = { polygon: [0, 0, 10, 0, 0, 10], convex: true, inverse: false };
      const slot = {
        slot: name, page: name, kind: 'region', blend: 'Normal', pma: false,
        tint: [1, 1, 1, 0.5], corners: [0, 0, 0, 10, 10, 10, 10, 0],
        uvs: [0, 1, 0, 0, 1, 0, 1, 1], clip,
      };
      const rounds = [];
      for (const dpr of [NaN, Infinity, 0]) {
        Object.defineProperty(window, 'devicePixelRatio', { configurable: true, value: dpr });
        const renderer = new adapter.PixiRenderer(root, assets);
        function draw(patch = {}) {
          renderer.render({ order: [{ ...slot, ...patch }] } as unknown as import('@rig-c/play').PosedFrame);
        }
        function refusal(patch = {}) {
          try { draw(patch); } catch (error) { return String(error); }
          return '';
        }
        pageImages.clear();
        const missing = refusal();
        const miss = renderer.getPageSource(name) === undefined && renderer.textureViewCount === 0;
        pageImages.set(name, image);
        draw();
        const sprite = root.children[0] as InstanceType<typeof adapter.Sprite>;
        const texture = sprite.texture;
        const mask = root.mask;
        draw();
        const hit = sprite instanceof adapter.Sprite && root.children[0] === sprite &&
          sprite.texture === texture && renderer.getPageSource(name) === texture.source &&
          !!mask && root.mask === mask && renderer.maskCount === 1 && sprite.alpha === 0.5;
        const counts = () => [adapter.getLivePageTextureCount(), adapter.getPageRefCount(image)];
        const mounted = counts();
        renderer.dispose();
        renderer.dispose();
        rounds.push({ miss, missing, hit, mounted, released: counts(), children: root.children.length,
          destroyed: texture.destroyed, disposed: refusal() });
      }
      root.destroy();
      return rounds;
    }, key);
    for (const round of result) {
      expect(round).toEqual({
        miss: true, missing: expect.stringContaining(`slot "${key}" references page "${key}", which is missing`),
        hit: true, mounted: [1, 1], released: [0, 0], children: 0, destroyed: true,
        disposed: expect.stringContaining('disposed PixiRenderer'),
      });
    }
  });
}

test('reject inherited blend modes and invalid numeric inputs by name', async ({ page }) => {
  await page.addScriptTag({ content: script });
  const messages = await page.evaluate(async () => {
    const image = new Image();
    image.src = document.createElement('canvas').toDataURL();
    await image.decode();
    const cases = [
      ...['constructor', '__proto__', 'toString'].map(blend => ({ blend })),
      { tint: [NaN, 1, 1, 1] }, { tint: [1, 1, 1, Infinity] }, { dark: [0, -Infinity, 0] },
      { clip: { polygon: [0, 0, 1, 1, 2, 2], convex: true, inverse: false } },
      { width: 0 }, { width: Infinity },
    ];
    return cases.map(patch => {
      const root = new adapter.Container();
      const resource = 'width' in patch ? { width: patch.width, height: 1 } : image;
      const pageImages = new Map([['atlas', resource]]);
      const renderer = new adapter.PixiRenderer(root, { pageImages } as import('@rig-c/play').ModelAssets);
      try {
        const slot = {
          kind: 'region', slot: 'face', page: 'atlas', blend: 'Normal', pma: false,
          tint: [1, 1, 1, 1], corners: [0, 0, 0, 10, 10, 10, 10, 0],
          uvs: [0, 1, 0, 0, 1, 0, 1, 1], ...patch,
        };
        renderer.render({ order: [slot] } as unknown as import('@rig-c/play').PosedFrame);
        return 'accepted';
      } catch (error) {
        return String(error);
      } finally {
        renderer.dispose();
        root.destroy();
      }
    });
  });
  const reasons = [
    ...['constructor', '__proto__', 'toString'].map(key => `unsupported blend mode "${key}"`),
    'non-finite tint[0]=NaN', 'non-finite tint[3]=Infinity', 'non-finite dark[1]=-Infinity',
    'zero-area clip polygon', 'invalid image dimensions 0x1', 'invalid image dimensions Infinityx1',
  ];
  expect(messages).toHaveLength(reasons.length);
  for (const [i, reason] of reasons.entries()) {
    expect.soft(messages[i], reason).toMatch(/PixiRenderer: slot "face".*page "atlas"/);
    expect.soft(messages[i]).toContain(reason);
  }
});
