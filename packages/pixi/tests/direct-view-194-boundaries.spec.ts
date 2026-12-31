import { resolve } from 'node:path';
import { expect, test } from '@playwright/test';
import { build } from 'vite';

// Bundle the real public entry for page.evaluate without adding test hooks to the demo.
declare const adapter: typeof import('../src/direct-view.ts') & typeof import('../src/renderer.ts') & typeof import('../src/index.ts') & Pick<typeof import('pixi.js'), 'Container' | 'WebGLRenderer'>;
let script: string;
test.beforeAll(async () => {
  const entry = resolve('boundary-entry.js');
  const output = await build({
    configFile: false, logLevel: 'error',
    plugins: [{
      name: 'boundary-entry',
      resolveId: id => id === entry ? entry : null,
      load: id => id === entry
        ? "export * from './packages/pixi/src/index.ts'; export * from './packages/pixi/src/direct-view.ts'; export * from './packages/pixi/src/renderer.ts'; export { Container, WebGLRenderer } from 'pixi.js';"
        : null,
    }],
    build: { write: false, lib: { entry, formats: ['iife'], name: 'adapter' } },
  });
  const result = Array.isArray(output) ? output[0] : output;
  if (!('output' in result)) throw new Error('Expected an in-memory boundary bundle');
  script = result.output[0].code;
});

for (const key of ['constructor', '__proto__', 'toString']) {
  test(`direct mesh and fallback boundaries for ${key}`, async ({ page }) => {
    await page.addScriptTag({ content: script });
    const result = await page.evaluate(async name => {
      const host = new adapter.WebGLRenderer();
      await host.init({ width: 16, height: 16 });
      const image = new Image();
      image.src = document.createElement('canvas').toDataURL();
      await image.decode();
      const pageImages = new Map([[name, image]]);
      const assets = { pageImages } as import('@rig-c/play').ModelAssets;
      const root = new adapter.Container();
      const rig = Object.assign(root, {
        renderer: new adapter.PixiRenderer(root, assets),
        player: { poser: 'runtime' } as import('@rig-c/play').RigPlayer,
      });
      adapter.setDirectViewEnabled(rig, true, host);
      const mesh = {
        kind: 'mesh', page: name, slot: name, attachment: name, sequence: 0,
        blend: 'Normal', pma: false, tint: [1, 1, 1, 1],
        vertices: [-1, 0, 10, 0, 0, 10], uvs: [0, 0, 1, 0, 0, 1], triangles: [0, 1, 2],
      };
      function draw(patch = {}) {
        adapter.renderRigFrame(rig, { order: [{ ...mesh, ...patch }] } as unknown as import('@rig-c/play').PosedFrame);
      }
      function refusal(patch = {}) {
        try { draw(patch); } catch (error) { return String(error); }
        return '';
      }
      const views = () => adapter.directViewCounts().views;
      draw();
      host.render(rig);
      const first = root.children[0];
      const direct = views();
      const clip = (polygon: number[]) => ({ clip: { polygon, inverse: false, convex: true } });
      const errors = [
        refusal({ blend: name }), refusal({ vertices: [] }),
        refusal({ vertices: [NaN, 0, 1, 0, 0, 1] }),
        refusal({ uvs: [0, Infinity, 1, 0, 0, 1] }),
        refusal({ tint: [NaN, 1, 1, 1] }), refusal({ tint: [1, 1, 1, -Infinity] }),
        refusal({ dark: [0, NaN, 0] }), refusal(clip([])),
        refusal(clip([0, 0, 1, 1, 2, 2])), refusal(clip([0, 0, 1, 1, Infinity, 2])),
        refusal({ triangles: [-1, 1, 2] }),
      ];
      const dimensions = [NaN, Infinity, -1, 0].map(width => {
        pageImages.set(name, { naturalWidth: width, naturalHeight: 1 } as HTMLImageElement);
        return refusal();
      });
      pageImages.delete(name);
      const revoked = refusal();
      pageImages.set(name, image);
      const overflow = [
        refusal({ vertices: [Number.MAX_VALUE, 0, 1, 0, 0, 1] }),
        refusal({ uvs: [0, Number.MAX_VALUE, 1, 0, 0, 1] }),
      ];
      const retained = first === root.children[0] && !first.destroyed;
      draw(clip([0, 0, 10, 0, 0, 10]));
      const fallback = [views(), first.destroyed, rig.renderer.maskCount];
      draw();
      const resumed = views();
      rig.renderer.dispose();
      rig.renderer.dispose();
      const disposed = refusal();
      const released = [views(), root.children.length, adapter.getPageRefCount(image)];
      rig.renderer = new adapter.PixiRenderer(root, assets);
      draw();
      host.render(rig);
      const remounted = views();
      rig.renderer.dispose();
      root.destroy();
      host.destroy();
      return { direct, errors, dimensions, revoked, overflow, retained, fallback, resumed,
        disposed, released, remounted, final: adapter.directViewCounts() };
    }, key);
    expect(result.direct).toBe(1);
    const fields = ['PIXI_DIRECT_BLEND', 'PIXI_DIRECT_GEOMETRY', 'vertices[0]', 'uvs[1]',
      'tint[0]', 'tint[3]', 'dark[1]', 'clip polygon', 'zero-area', 'clip.polygon[4]', 'triangles[0]'];
    for (const [i, field] of fields.entries()) {
      expect(result.errors[i]).toContain(`slot "${key}"`);
      expect(result.errors[i]).toContain(field);
    }
    for (const message of [...result.dimensions, result.revoked]) {
      expect(message).toContain(`PIXI_DIRECT_PAGE: drawOrder[0] slot "${key}" page "${key}"`);
    }
    expect(result.retained).toBe(true);
    expect(result.fallback).toEqual([0, true, 1]);
    expect(result.resumed).toBe(1);
    expect(result.disposed).toContain('PIXI_DIRECT_FRAME');
    expect(result.released).toEqual([0, 0, 0]);
    expect(result.remounted).toBe(1);
    expect(result.final).toEqual({ views: 0, pipes: 0 });
    expect(result.overflow).toEqual([
      expect.stringContaining('vertices[0]'), expect.stringContaining('uvs[1]'),
    ]);
  });
}
