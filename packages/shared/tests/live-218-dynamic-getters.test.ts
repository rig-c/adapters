import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { LiveAttachment, LiveFrame, PosedClip } from '@rig-c/play';
import { LiveDrawViews, NumberSpan, RetainedRuntimeFrame } from '../src/index.ts';
import { certifyAttachments } from '../src/live-validation.ts';

function makeGetterFrame(options: {
  getDark?: () => LiveAttachment['dark'];
  getClip?: () => LiveAttachment['clip'];
  plainDarkNull?: boolean;
  plainClipNull?: boolean;
} = {}): LiveFrame {
  const base: Record<string, unknown> = {
    slot: 'head',
    slotIndex: 0,
    attachment: 'head',
    skin: null,
    placeholder: null,
    kind: 'region',
    region: 'head',
    page: 'page',
    pma: false,
    blend: 'Normal',
    offset: 0,
    count: 8,
    uvs: Object.freeze([0, 0, 1, 0, 1, 1, 0, 1]),
    triangles: Object.freeze([]),
  };
  if (options.plainDarkNull ?? !options.getDark) {
    base.dark = null;
  } else {
    Object.defineProperty(base, 'dark', { get: options.getDark, enumerable: true, configurable: false });
  }
  if (options.plainClipNull ?? !options.getClip) {
    base.clip = null;
  } else {
    Object.defineProperty(base, 'clip', { get: options.getClip, enumerable: true, configurable: false });
  }
  const attachment = Object.freeze(base) as unknown as LiveAttachment;
  return {
    generation: 0,
    count: 1,
    drawOrder: new Int32Array([0]),
    vertices: new Float64Array([0, 0, 10, 0, 10, 10, 0, 10]),
    tint: new Float64Array([1, 1, 1, 1]),
    attachments: Object.freeze([attachment]),
  };
}

test('certifyAttachments splits plainNullDark, plainNullClip, and plainNullDarkClip accurately', () => {
  const clipGetterFrame = makeGetterFrame({ getClip: () => null });
  const table = certifyAttachments(clipGetterFrame.attachments);
  assert.ok(table && table[0]);
  assert.equal(table[0]!.plainNullDark, true);
  assert.equal(table[0]!.plainNullClip, false);
  assert.equal(table[0]!.plainNullDarkClip, false);

  const bothPlain = makeGetterFrame();
  const table2 = certifyAttachments(bothPlain.attachments);
  assert.ok(table2 && table2[0]);
  assert.equal(table2[0]!.plainNullDark, true);
  assert.equal(table2[0]!.plainNullClip, true);
  assert.equal(table2[0]!.plainNullDarkClip, true);

  const darkGetterFrame = makeGetterFrame({ getDark: () => null });
  const table3 = certifyAttachments(darkGetterFrame.attachments);
  assert.ok(table3 && table3[0]);
  assert.equal(table3[0]!.plainNullDark, false);
  assert.equal(table3[0]!.plainNullClip, true);
  assert.equal(table3[0]!.plainNullDarkClip, false);
});

test('LiveDrawViews.read reads a dynamic clip getter exactly once per draw (TOCTOU-safe)', () => {
  let clipReads = 0;
  const activeClip: PosedClip = { polygon: [0, 0, 5, 0, 0, 5], inverse: false, convex: true };
  const frame = makeGetterFrame({
    getClip: () => {
      clipReads++;
      return clipReads === 1 ? activeClip : null;
    },
  });
  const views = new LiveDrawViews('Host');
  const order1 = views.read(frame);
  assert.equal(clipReads, 1);
  assert.equal(order1[0].clip, activeClip);
  views.release();
  assert.equal(order1[0].clip, undefined);

  const order2 = views.read(frame);
  assert.equal(clipReads, 2);
  assert.equal(order2[0].clip, undefined);
  views.release();
});

test('LiveDrawViews.release clears borrowed references even when a clip getter throws', () => {
  let shouldThrow = false;
  const frame = makeGetterFrame({
    getClip: () => {
      if (shouldThrow) throw new Error('CLIP_GETTER_BOOM');
      return null;
    },
  });
  const views = new LiveDrawViews('Host');
  const order = views.read(frame);
  views.release();
  shouldThrow = true;
  assert.throws(() => views.read(frame), /CLIP_GETTER_BOOM/);
  views.release();
  const points = order[0].kind === 'region' ? order[0].corners : order[0].vertices;
  assert.equal((points as NumberSpan).source.length, 0);
  assert.equal((order[0].tint as NumberSpan).source.length, 0);
  assert.equal(order[0].uvs.length, 0);
});

test('LiveDrawViews.read detects lease invalidation caused by a clip getter', () => {
  let gen = 0;
  const frame: LiveFrame = {
    ...makeGetterFrame({
      getClip: () => {
        gen++;
        return null;
      },
    }),
    get generation() { return gen; },
  };
  const views = new LiveDrawViews('Host');
  assert.throws(() => views.read(frame), /LIVE_FRAME_STALE/);
  views.release();
});

test('LiveDrawViews.read and RetainedRuntimeFrame.capture refuse malformed dynamic dark/clip values', () => {
  const badClip = makeGetterFrame({
    getClip: () => ({ polygon: [0, 0, NaN, 0, 0, 5], inverse: false, convex: true }),
  });
  const saved = new RetainedRuntimeFrame('Host');
  assert.throws(() => saved.capture(badClip), /clip\.polygon\[2\]=NaN/);

  const sparseClip = makeGetterFrame({
    getClip: () => {
      const poly = [0, 0, 5, 0, 0, 5];
      delete (poly as unknown[])[0];
      return { polygon: poly, inverse: false, convex: true };
    },
  });
  assert.throws(() => new LiveDrawViews('Host').read(sparseClip), /clip\.polygon\[0\] missing/);

  const badDark = makeGetterFrame({
    getDark: () => [0, Infinity, 0] as unknown as [number, number, number],
  });
  assert.throws(() => new RetainedRuntimeFrame('Host').capture(badDark), /dark\[1\]=Infinity/);

  const undefinedClip = makeGetterFrame({
    getClip: () => undefined as unknown as null,
  });
  assert.throws(() => new LiveDrawViews('Host').read(undefinedClip), /clip\.polygon/);
});

test('RetainedRuntimeFrame fast-paths dynamic clip=null and immediately falls back when clip activates', () => {
  let clipReads = 0;
  let activeClip: PosedClip | null = null;
  const frame = makeGetterFrame({
    getClip: () => {
      clipReads++;
      return activeClip;
    },
  });
  const saved = new RetainedRuntimeFrame('Host');
  saved.liveFrameChecks = false;
  // Cold seed frame
  saved.capture(frame);
  clipReads = 0;
  // Steady frame with clip=null stays on fast loop (1 read)
  (frame.vertices as Float64Array)[0] = 2;
  saved.capture(frame);
  assert.equal(clipReads, 1);
  const snap1 = saved.snapshot();
  assert.equal(snap1.order[0].clip, undefined);
  assert.equal(snap1.order[0].kind === 'region' ? snap1.order[0].corners[0] : 0, 2);

  // Switch clip getter to active clip: must capture detached clip immediately
  activeClip = { polygon: [1, 2, 3, 4, 5, 6], inverse: true, convex: false };
  saved.capture(frame);
  const snap2 = saved.snapshot();
  assert.deepEqual(snap2.order[0].clip, activeClip);

  // Mutating original clip polygon must not affect retained snapshot
  activeClip.polygon[0] = 999;
  assert.equal(snap2.order[0].clip!.polygon[0], 1);

  // Switching back to null omits clip on the next snapshot
  activeClip = null;
  saved.capture(frame);
  assert.equal(saved.snapshot().order[0].clip, undefined);
});

test('RetainedRuntimeFrame with liveFrameChecks=true checks finite vertices/tint on dynamic clip=null fast path without double-reading clip', () => {
  let clipReads = 0;
  const frame = makeGetterFrame({
    getClip: () => {
      clipReads++;
      return null;
    },
  });
  const saved = new RetainedRuntimeFrame('Host');
  saved.liveFrameChecks = true;
  saved.capture(frame);
  clipReads = 0;
  saved.capture(frame);
  assert.equal(clipReads, 1);

  (frame.vertices as Float64Array)[3] = NaN;
  assert.throws(() => saved.capture(frame), /vertices\[3\]=NaN/);
  (frame.vertices as Float64Array)[3] = 0;
  (frame.tint as Float64Array)[2] = Infinity;
  assert.throws(() => saved.capture(frame), /tint\[2\]=Infinity/);
});
