import { numberSource, numberOffset, numberCount, type DrawNumbers, type DrawClip } from './live.ts';
import { clamp01 } from '@rig-c/adapters-shared';
import { type BlendMode, type LiveNumbers } from '@rig-c/play';
import { type BLEND_MODES, type Graphics } from 'pixi.js';

/**
 * Table mapping every `PosedSlot.blend` mode to its PixiJS v8 `blendMode`.
 */
export const BLEND_PIXI: Readonly<Record<BlendMode, BLEND_MODES>> = {
  Normal: 'normal',
  Additive: 'add',
  Multiply: 'multiply',
  Screen: 'screen',
};

/**
 * 20-element 4x5 row-major colour matrix consumed by PixiJS `ColorMatrixFilter`.
 */
export type PixiColorMatrix = [
  number, number, number, number, number,
  number, number, number, number, number,
  number, number, number, number, number,
  number, number, number, number, number,
];


/**
 * Maps a `PosedSlot.tint` tuple (`[r, g, b, a]` in `0..1`) to PixiJS
 * 24-bit RGB `tint` (`0xRRGGBB`) and `alpha` (`0..1`).
 */
export function tintToPixi(tint: LiveNumbers): {
  color: number;
  alpha: number;
} {
  const r = Math.round(clamp01(tint[0]) * 255);
  const g = Math.round(clamp01(tint[1]) * 255);
  const b = Math.round(clamp01(tint[2]) * 255);
  const alpha = clamp01(tint[3]);
  return {
    color: (r << 16) | (g << 8) | b,
    alpha,
  };
}

/**
 * Builds the 4x5 colour matrix for a two-colour (`dark`) tint on a slot:
 * maps straight texel colour `c` to `c * light + (1 - c) * dark = (light - dark) * c + dark`,
 * and texel alpha `t.a` to `t.a * a` (`ColorMatrixFilter` un-premultiplies
 * before applying the matrix and re-premultiplies by `result.a` afterwards).
 */
export function darkTintColorMatrix(
  tint: LiveNumbers,
  dark: LiveNumbers,
): PixiColorMatrix {
  return darkMatrixAt(tint, 0, dark);
}

export function darkMatrixAt(tint: LiveNumbers, offset: number, dark: LiveNumbers): PixiColorMatrix {
  const r = clamp01(tint[offset]);
  const g = clamp01(tint[offset + 1]);
  const b = clamp01(tint[offset + 2]);
  const a = clamp01(tint[offset + 3]);
  const dr = clamp01(dark[0]);
  const dg = clamp01(dark[1]);
  const db = clamp01(dark[2]);
  return [
    r - dr, 0, 0, 0, dr,
    0, g - dg, 0, 0, dg,
    0, 0, b - db, 0, db,
    0, 0, 0, a, 0,
  ];
}

function polygonSignedArea2(polygon: LiveNumbers): number {
  let area2 = 0;
  const n = polygon.length / 2;
  for (let i = 0; i < n; i++) {
    const j = (i + 1) % n;
    area2 += polygon[2 * i] * polygon[2 * j + 1] - polygon[2 * j] * polygon[2 * i + 1];
  }
  return area2;
}

function cross2d(
  ax: number,
  ay: number,
  bx: number,
  by: number,
  cx: number,
  cy: number,
): number {
  return (bx - ax) * (cy - ay) - (by - ay) * (cx - ax);
}

function onSegment(
  ax: number,
  ay: number,
  bx: number,
  by: number,
  px: number,
  py: number,
): boolean {
  return (
    px >= Math.min(ax, bx) - 1e-9 &&
    px <= Math.max(ax, bx) + 1e-9 &&
    py >= Math.min(ay, by) - 1e-9 &&
    py <= Math.max(ay, by) + 1e-9
  );
}

function segmentsIntersect(
  ax: number,
  ay: number,
  bx: number,
  by: number,
  cx: number,
  cy: number,
  dx: number,
  dy: number,
): boolean {
  const d1 = cross2d(cx, cy, dx, dy, ax, ay);
  const d2 = cross2d(cx, cy, dx, dy, bx, by);
  const d3 = cross2d(ax, ay, bx, by, cx, cy);
  const d4 = cross2d(ax, ay, bx, by, dx, dy);

  if (((d1 > 1e-9 && d2 < -1e-9) || (d1 < -1e-9 && d2 > 1e-9)) &&
      ((d3 > 1e-9 && d4 < -1e-9) || (d3 < -1e-9 && d4 > 1e-9))) {
    return true;
  }
  if (Math.abs(d1) <= 1e-9 && onSegment(cx, cy, dx, dy, ax, ay)) return true;
  if (Math.abs(d2) <= 1e-9 && onSegment(cx, cy, dx, dy, bx, by)) return true;
  if (Math.abs(d3) <= 1e-9 && onSegment(ax, ay, bx, by, cx, cy)) return true;
  if (Math.abs(d4) <= 1e-9 && onSegment(ax, ay, bx, by, dx, dy)) return true;
  return false;
}

export function assertFiniteTuple(
  values: DrawNumbers,
  expectedLength: number,
  field: string,
  slot: string,
  page: string,
  indexed = false,
): void {
  const count = indexed || Array.isArray(values) ? numberCount(values) : -1;
  if (count !== expectedLength) {
    throw new Error(
      `PixiRenderer: slot "${slot}" on page "${page}" has invalid ${field} length ${count < 0 ? 'non-array' : count} (expected ${expectedLength})`,
    );
  }
  const source = numberSource(values);
  const offset = numberOffset(values);
  for (let i = 0; i < count; i++) {
    if (!Number.isFinite(source[offset + i])) {
      throw new Error(
        `PixiRenderer: slot "${slot}" on page "${page}" has non-finite ${field}[${i}]=${String(source[offset + i])} (expected finite number)`,
      );
    }
  }
}

export function assertFiniteEvenArray(
  values: DrawNumbers,
  minLength: number,
  field: string,
  slot: string,
  page: string,
  indexed = false,
): void {
  const count = indexed || Array.isArray(values) ? numberCount(values) : -1;
  if (count < minLength || count % 2 !== 0) {
    throw new Error(
      `PixiRenderer: slot "${slot}" on page "${page}" has invalid ${field} length ${count < 0 ? 'non-array' : count} (expected even length >= ${minLength})`,
    );
  }
  const source = numberSource(values);
  const offset = numberOffset(values);
  for (let i = 0; i < count; i++) {
    if (!Number.isFinite(source[offset + i])) {
      throw new Error(
        `PixiRenderer: slot "${slot}" on page "${page}" has non-finite ${field}[${i}]=${String(source[offset + i])} (expected finite number)`,
      );
    }
  }
}

export interface ValidatedClip {
  screenPolygon: number[];
  inverse: boolean;
}

export function validateClip(clip: DrawClip, slot: string, page: string, indexed = false): ValidatedClip {
  if (!clip || typeof clip !== 'object') {
    throw new Error(
      `PixiRenderer: slot "${slot}" on page "${page}" has invalid clip value (expected PosedClip object)`,
    );
  }
  if (typeof clip.inverse !== 'boolean' || typeof clip.convex !== 'boolean') {
    throw new Error(
      `PixiRenderer: slot "${slot}" on page "${page}" has invalid clip flags inverse=${String(clip.inverse)}, convex=${String(clip.convex)} (expected booleans)`,
    );
  }
  if ((!indexed && !Array.isArray(clip.polygon)) || clip.polygon.length < 6 || clip.polygon.length % 2 !== 0) {
    throw new Error(
      `PixiRenderer: slot "${slot}" on page "${page}" carries an unbuildable clip polygon with fewer than 3 vertices: length=${Array.isArray(clip.polygon) ? clip.polygon.length : 'non-array'} (expected even length >= 6)`,
    );
  }
  const poly = clip.polygon;
  for (let i = 0; i < poly.length; i++) {
    if (!Number.isFinite(poly[i])) {
      throw new Error(
        `PixiRenderer: slot "${slot}" on page "${page}" has non-finite clip.polygon[${i}]=${String(poly[i])} (expected finite number)`,
      );
    }
  }

  const n = poly.length / 2;
  for (let i = 0; i < n; i++) {
    const xi = poly[2 * i];
    const yi = poly[2 * i + 1];
    for (let j = i + 1; j < n; j++) {
      if (Math.abs(xi - poly[2 * j]) <= 1e-9 && Math.abs(yi - poly[2 * j + 1]) <= 1e-9) {
        throw new Error(
          `PixiRenderer: slot "${slot}" on page "${page}" carries an unbuildable clip polygon with repeated vertex at indices ${i} and ${j} (expected distinct polygon vertices)`,
        );
      }
    }
  }

  for (let i = 0; i < n; i++) {
    const iNext = (i + 1) % n;
    const ax = poly[2 * i];
    const ay = poly[2 * i + 1];
    const bx = poly[2 * iNext];
    const by = poly[2 * iNext + 1];

    for (let j = i + 2; j < n; j++) {
      if (i === 0 && j === n - 1) continue;
      const jNext = (j + 1) % n;
      const cx = poly[2 * j];
      const cy = poly[2 * j + 1];
      const dx = poly[2 * jNext];
      const dy = poly[2 * jNext + 1];
      if (segmentsIntersect(ax, ay, bx, by, cx, cy, dx, dy)) {
        throw new Error(
          `PixiRenderer: slot "${slot}" on page "${page}" carries an unbuildable self-crossing clip polygon between edges ${i} and ${j} (expected simple non-crossing polygon)`,
        );
      }
    }
  }

  const area2 = polygonSignedArea2(poly);
  if (Math.abs(area2) <= 1e-9) {
    throw new Error(
      `PixiRenderer: slot "${slot}" on page "${page}" carries an unbuildable collinear / zero-area clip polygon (expected non-degenerate polygon with area > 0)`,
    );
  }

  if (clip.convex) {
    const sign = area2 > 0 ? 1 : -1;
    for (let i = 0; i < n; i++) {
      const j = (i + 1) % n;
      const k = (i + 2) % n;
      const turn = cross2d(
        poly[2 * i],
        poly[2 * i + 1],
        poly[2 * j],
        poly[2 * j + 1],
        poly[2 * k],
        poly[2 * k + 1],
      );
      if (turn * sign < -1e-9) {
        throw new Error(
          `PixiRenderer: slot "${slot}" on page "${page}" carries an unbuildable non-convex clip polygon marked convex=true at vertex ${j} (expected convex polygon)`,
        );
      }
    }
  }

  const screenPolygon = new Array<number>(poly.length);
  for (let i = 0; i < poly.length; i += 2) {
    screenPolygon[i] = poly[i];
    screenPolygon[i + 1] = -poly[i + 1];
  }
  return {
    screenPolygon,
    inverse: clip.inverse,
  };
}

export function drawClipIntoGraphics(graphics: Graphics, clip: ValidatedClip): void {
  graphics.clear();
  graphics.poly(clip.screenPolygon).fill(0xffffff);
}
