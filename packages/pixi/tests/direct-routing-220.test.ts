import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { LiveAttachment, LiveFrame, PosedClip } from '@rig-c/play';
import { Container, RendererType, VERSION, type WebGLRenderer } from 'pixi.js';
import { canDrawDirect, setDirectViewEnabled } from '../src/direct-routing.ts';

function mockHost(): WebGLRenderer {
  return {
    type: RendererType.WEBGL,
    gl: { isContextLost: () => false },
  } as unknown as WebGLRenderer;
}

function makeRig(): Container {
  const rig = new Container();
  setDirectViewEnabled(rig, true, mockHost(), VERSION);
  return rig;
}

function makeAttachment(overrides: {
  plainNullDark?: boolean;
  plainNullClip?: boolean;
  getDark?: () => LiveAttachment['dark'];
  getClip?: () => LiveAttachment['clip'];
  freeze?: boolean;
} = {}): LiveAttachment {
  const base: Record<string, unknown> = {
    slot: 'body',
    slotIndex: 0,
    attachment: 'body',
    skin: null,
    placeholder: null,
    kind: 'region',
    region: 'body',
    page: 'page',
    pma: false,
    blend: 'Normal',
    offset: 0,
    count: 8,
    uvs: Object.freeze([0, 0, 1, 0, 1, 1, 0, 1]),
    triangles: Object.freeze([]),
  };
  if (overrides.getDark) {
    Object.defineProperty(base, 'dark', { get: overrides.getDark, enumerable: true, configurable: false });
  } else if (overrides.plainNullDark ?? true) {
    base.dark = null;
  }
  if (overrides.getClip) {
    Object.defineProperty(base, 'clip', { get: overrides.getClip, enumerable: true, configurable: false });
  } else if (overrides.plainNullClip ?? true) {
    base.clip = null;
  }
  return (overrides.freeze === false ? base : Object.freeze(base)) as unknown as LiveAttachment;
}

function makeFrame(attachment: LiveAttachment, drawOrder: LiveFrame['drawOrder'] = new Int32Array([0])): LiveFrame {
  return {
    generation: 0,
    count: 1,
    drawOrder,
    vertices: new Float64Array([0, 0, 1, 0, 1, 1, 0, 1]),
    tint: new Float64Array([1, 1, 1, 1]),
    attachments: Object.freeze([attachment]),
  };
}

test('canDrawDirect fast-paths plainNullDarkClip and respects dynamic clip/dark getters', () => {
  const rig = makeRig();
  const plain = makeFrame(makeAttachment());
  assert.equal(canDrawDirect(rig, plain), true);

  let clipReads = 0;
  let activeClip: PosedClip | null = null;
  const withClipGetter = makeFrame(makeAttachment({
    getClip: () => {
      clipReads++;
      return activeClip;
    },
  }));
  assert.equal(canDrawDirect(rig, withClipGetter), true);
  assert.equal(clipReads, 1);

  activeClip = { polygon: [0, 0, 1, 0, 0, 1], inverse: false, convex: true };
  assert.equal(canDrawDirect(rig, withClipGetter), false);
  assert.equal(clipReads, 2);

  let activeDark: [number, number, number] | null = null;
  const withDarkGetter = makeFrame(makeAttachment({ getDark: () => activeDark }));
  assert.equal(canDrawDirect(rig, withDarkGetter), true);
  activeDark = [0.2, 0.3, 0.4];
  assert.equal(canDrawDirect(rig, withDarkGetter), false);
});

test('canDrawDirect handles fractional typed draw indices and unfrozen attachments safely', () => {
  const rig = makeRig();
  const fractional = makeFrame(makeAttachment(), new Float64Array([0.5]));
  assert.equal(canDrawDirect(rig, fractional), true);

  const unfrozenClip = makeAttachment({ freeze: false });
  (unfrozenClip as unknown as { clip: PosedClip }).clip = { polygon: [0, 0, 1, 0, 0, 1], inverse: false, convex: true };
  const frame: LiveFrame = {
    generation: 0,
    count: 1,
    drawOrder: new Int32Array([0]),
    vertices: new Float64Array([0, 0, 1, 0, 1, 1, 0, 1]),
    tint: new Float64Array([1, 1, 1, 1]),
    attachments: [unfrozenClip],
  };
  assert.equal(canDrawDirect(rig, frame), false);
});
