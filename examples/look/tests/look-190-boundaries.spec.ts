import { expect, test, type Page } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { checkDepthPayload, type DepthPayload } from '../../../scripts/check-look-payload.ts';
import { normalizedToDial, pointerToNormalized } from '../pointer-dials.ts';
declare global {
  interface Window {
    listenerCount(el: Element): number;
  }
}

const url = '/examples/look/index.html?manual=1';
const model = '/examples/look/rig/skeleton.model.json';
const keys = ['constructor', '__proto__', 'toString'];

async function openDemo(page: Page): Promise<void> {
  await page.goto(url);
  await page.waitForFunction(() => window.__lookDemo?.ready || window.__lookDemoError);
  expect(await page.evaluate(() => window.__lookDemoError)).toBeUndefined();
}

test('non-finite pointer and dial samples stay neutral, finite negatives clamp', () => {
  const rect = { left: 0, top: 0, width: 100, height: 100 };
  for (const value of [NaN, Infinity, -Infinity]) {
    expect(pointerToNormalized(value, value, rect)).toEqual({ fx: 0, fy: 0 });
    expect(normalizedToDial(value, [-3, 7])).toBe(0);
  }
  expect(normalizedToDial(-2, [-3, 7])).toBe(-3);
  for (const width of [-1, 0, NaN, Infinity]) {
    expect(pointerToNormalized(0, 50, { ...rect, width })).toEqual({ fx: 0, fy: 0 });
  }
});

test('shadow names and empty deform fields cannot substitute for required payload entries', () => {
  const payload = JSON.parse(readFileSync(`.${model}`, 'utf8')) as DepthPayload;
  const carrier = payload.bones.find(b => b.name === 'faceshift')!;
  for (const name of [...keys, '']) {
    carrier.name = name;
    expect(() => checkDepthPayload(payload)).toThrow(/LOOK_DEPTH_CARRIER.*faceshift/);
  }
  carrier.name = 'faceshift';
  const turn = payload.animations.find(a => a.name === 'turn')!;
  turn.attachments = [{ slots: [{ name: 'face', attachments: [{}] }] }];
  expect(() => checkDepthPayload(payload)).toThrow(/LOOK_DEPTH_DEFORM.*turn\/face/);
});

test('unknown host controls refuse prototype names before mounting', async ({ page }) => {
  for (const key of keys) {
    await page.goto(`${url}&host=${key}`);
    await expect.poll(() => page.evaluate(() => window.__lookDemoError)).toBe(`LookDemo: unknown host "${key}"`);
  }
});

test('absent rig bones and slots never resolve inherited properties', async ({ page }) => {
  await openDemo(page);
  expect(await page.evaluate(names => {
    const { bones, slotBounds } = window.__lookDemo!.inspectPose([...names, 'nose']);
    return [Object.hasOwn(bones, 'nose'), ...names.map(key => key in bones || key in slotBounds)];
  }, keys)).toEqual([true, false, false, false]);
});

test('shadow dial names do not satisfy the required yaw binding', async ({ page }) => {
  await openDemo(page);
  const text = readFileSync(`.${model}`, 'utf8');
  for (const key of keys) {
    const path = model.replace('skeleton', key);
    await page.route(`**${path}`, route => route.fulfill({ json: JSON.parse(text.replaceAll('"yaw_dial"', JSON.stringify(key))) }));
    expect(await page.evaluate(async path => (await window.__lookDemo!.loadRig(path)).missingAxis, path)).toBe('yaw');
  }
});

test('failed fetch names URL and status, keeps the active rig usable and allows retry', async ({ page }) => {
  await openDemo(page);
  await page.route('**/missing.model.json', route => route.fulfill({ status: 503 }));
  const result = await page.evaluate(async () => {
    const api = window.__lookDemo!;
    const failure = await api.loadRig('/missing.model.json').then(() => '', e => String(e));
    const ready = api.ready;
    const step = await Promise.resolve().then(() => api.step().fx).catch(String);
    await api.loadRig(api.modelUrl);
    return { failure, ready, step, recovered: api.ready };
  });
  expect(result).toEqual({ failure: 'Error: LookDemo: model fetch /missing.model.json failed (503)', ready: true, step: 0, recovered: true });
});

test('a delayed earlier load cannot replace the newest rig', async ({ page }) => {
  await openDemo(page);
  let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  await page.route('**/slow.model.json', async route => {
    await gate;
    await route.fulfill({ path: `.${model}`, contentType: 'application/json' });
  });
  const started = page.waitForRequest('**/slow.model.json');
  const first = page.evaluate(() => window.__lookDemo!.loadRig('/examples/look/rig/slow.model.json').then(() => '', e => String(e)));
  await started;
  try {
    await page.evaluate(async () => { await window.__lookDemo!.loadRig(window.__lookDemo!.modelUrl); });
  } finally {
    release();
  }
  const error = await first;
  expect(await page.evaluate(() => window.__lookDemo!.modelUrl)).toBe(model);
  expect(error).toMatch(/superseded.*slow\.model\.json/);
});

test('double disposal releases canvas listeners and refuses future loads before fetch', async ({ page }) => {
  await page.addInitScript(() => {
    const listeners = new Map<EventTarget, Set<EventListenerOrEventListenerObject>>();
    const { addEventListener: add, removeEventListener: remove } = EventTarget.prototype;
    EventTarget.prototype.addEventListener = function (type, listener, options) {
      if (listener && (type === 'pointermove' || type === 'pointerleave')) {
        if (!listeners.has(this)) listeners.set(this, new Set());
        listeners.get(this)!.add(listener);
      }
      add.call(this, type, listener, options);
    };
    EventTarget.prototype.removeEventListener = function (type, listener, options) {
      if (listener) listeners.get(this)?.delete(listener);
      remove.call(this, type, listener, options);
    };
    window.listenerCount = canvas => listeners.get(canvas)?.size ?? 0;
  });
  await openDemo(page);
  await page.route('**/disposed.model.json', route => route.fulfill({ status: 410 }));
  const report = await page.evaluate(async () => {
    const api = window.__lookDemo!;
    const canvas = document.querySelector('#look-stage canvas')!;
    const count = window.listenerCount;
    const before = count(canvas);
    api.dispose();
    api.dispose();
    const error = await api.loadRig('/disposed.model.json').then(() => '', e => String(e));
    return { before, after: count(canvas), connected: canvas.isConnected, ready: api.ready, error };
  });
  expect(report.before).toBeGreaterThanOrEqual(2);
  expect(report).toMatchObject({ after: 0, connected: false, ready: false, error: expect.stringContaining('LookDemo: disposed') });
});
