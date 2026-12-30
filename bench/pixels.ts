import type { CorrectnessSampleResult } from './bench-types.ts';

const CHANNEL_TOLERANCE = 24;
export const WHOLE_CANVAS_MAE_LIMIT = 2.0;
export const CONTENT_UNION_MAE_LIMIT = 6.0;
export const BAD_RATIO_LIMIT = 0.005;
export const CONTENT_MISMATCH_LIMIT = 0.02;

export function readPixelsTopDown(
  gl: WebGLRenderingContext | WebGL2RenderingContext,
  width: number,
  height: number,
): Uint8Array {
  const raw = new Uint8Array(width * height * 4);
  gl.readPixels(0, 0, width, height, gl.RGBA, gl.UNSIGNED_BYTE, raw);
  const flipped = new Uint8Array(width * height * 4);
  const rowBytes = width * 4;
  for (let y = 0; y < height; y++) {
    const srcOffset = (height - 1 - y) * rowBytes;
    const dstOffset = y * rowBytes;
    flipped.set(raw.subarray(srcOffset, srcOffset + rowBytes), dstOffset);
  }
  return flipped;
}

export function comparePixelBuffers(
  pa: Uint8Array,
  pb: Uint8Array,
  w: number,
  h: number,
  tolerance = CHANNEL_TOLERANCE,
): Omit<CorrectnessSampleResult, 'time' | 'pass'> {
  const matchesNear = (from: Uint8Array, i: number, into: Uint8Array): boolean => {
    const px = (i / 4) % w;
    const py = (i / 4 - px) / w;
    for (let dy = -1; dy <= 1; dy++) {
      const y = py + dy;
      if (y < 0 || y >= h) continue;
      for (let dx = -1; dx <= 1; dx++) {
        const x = px + dx;
        if (x < 0 || x >= w) continue;
        const j = (y * w + x) * 4;
        if (
          Math.abs(from[i] - into[j]) <= tolerance &&
          Math.abs(from[i + 1] - into[j + 1]) <= tolerance &&
          Math.abs(from[i + 2] - into[j + 2]) <= tolerance &&
          Math.abs(from[i + 3] - into[j + 3]) <= tolerance
        ) {
          return true;
        }
      }
    }
    return false;
  };

  let totalChannelAbsDiff = 0;
  let contentUnionChannelAbsDiff = 0;
  let rawBad = 0;
  let badAB = 0;
  let badBA = 0;
  let maxDelta = 0;
  let contentA = 0;
  let contentB = 0;
  let contentUnion = 0;

  for (let i = 0; i < pa.length; i += 4) {
    const dr = Math.abs(pa[i] - pb[i]);
    const dg = Math.abs(pa[i + 1] - pb[i + 1]);
    const db = Math.abs(pa[i + 2] - pb[i + 2]);
    const da = Math.abs(pa[i + 3] - pb[i + 3]);
    const pixelSum = dr + dg + db + da;
    totalChannelAbsDiff += pixelSum;

    const delta = Math.max(dr, dg, db);
    if (delta > maxDelta) maxDelta = delta;

    const ca = pa[i + 3] > 16 || pa[i] > 8 || pa[i + 1] > 8 || pa[i + 2] > 8;
    const cb = pb[i + 3] > 16 || pb[i] > 8 || pb[i + 1] > 8 || pb[i + 2] > 8;
    if (ca) contentA++;
    if (cb) contentB++;
    if (ca || cb) {
      contentUnion++;
      contentUnionChannelAbsDiff += pixelSum;
    }

    if (delta > tolerance) {
      rawBad++;
      if (!matchesNear(pa, i, pb)) badAB++;
      if (!matchesNear(pb, i, pa)) badBA++;
    }
  }

  const bad = Math.max(badAB, badBA);
  const wholeCanvasMae = Number((totalChannelAbsDiff / pa.length).toFixed(4));
  const contentUnionMae = Number(
    (contentUnion > 0 ? contentUnionChannelAbsDiff / (contentUnion * 4) : 0).toFixed(4),
  );
  const badRatio = Number((bad / Math.max(1, contentUnion)).toFixed(6));
  const contentMismatch = Number(
    (Math.abs(contentA - contentB) / Math.max(1, contentA, contentB)).toFixed(6),
  );

  return {
    wholeCanvasMae,
    contentUnionMae,
    maxDelta,
    bad,
    rawBad,
    contentA,
    contentB,
    contentUnion,
    badRatio,
    contentMismatch,
  };
}
