import {
  clamp01,
  type DrawNumbers,
  type DrawSlot,
  numberCount,
  numberOffset,
  numberSource,
} from '@rig-c/adapters-shared';
import type { BlendMode, LiveNumbers, PosedSlot } from '@rig-c/play';

/**
 * PosedFrame's premultiplied-output factors: srcRGB, dstRGB, srcAlpha, dstAlpha.
 * GL constants: ONE=1, ONE_MINUS_SRC_ALPHA=771, DST_COLOR=774,
 * ONE_MINUS_SRC_COLOR=769. Phaser's ADD preset uses DST_ALPHA for destination
 * instead of ONE; MULTIPLY uses DST_COLOR for source alpha instead of ONE.
 * Reuse a native preset only when its four factors match this contract.
 */
export const BLEND_PHASER: Readonly<Record<BlendMode, readonly [number, number, number, number]>> = {
  Normal: [1, 771, 1, 771],
  Additive: [1, 1, 1, 1],
  Multiply: [774, 771, 1, 771],
  Screen: [1, 769, 1, 769],
};

export function rgb(r: number, g: number, b: number): number {
  return (Math.round(clamp01(r) * 255) << 16) | (Math.round(clamp01(g) * 255) << 8) | Math.round(clamp01(b) * 255);
}

/** Phaser's native tint is RGB8; opacity remains the object's scalar alpha. */
export function tintToPhaser(tint: readonly [number, number, number, number]): { color: number; alpha: number } {
  assertFiniteValues(tint, 4, 'tint', 'tintToPhaser', false);
  return { color: rgb(tint[0], tint[1], tint[2]), alpha: clamp01(tint[3]) };
}

// A malformed field may have no prototype or shadow its conversion methods.
export function describe(value: unknown): string {
  if (value !== null && typeof value === 'object') return 'object';
  return typeof value === 'function' ? 'function' : String(value);
}

export function requireIndex(values: object, index: number, field: string, detail: string): void {
  if (!Object.hasOwn(values, index)) throw new Error(`${detail} is missing ${field}[${index}] (expected an own array entry)`);
}

// Live views have their own span contract. Detached records must supply the
// fields consumed by the renderer, even when their prototype has defaults.
const commonFields = ['slot', 'page', 'kind', 'blend', 'pma', 'tint', 'uvs'];
const meshFields = [...commonFields, 'vertices', 'triangles'];
const regionFields = [...commonFields, 'corners'];
export function checkSlotFields(slot: PosedSlot | DrawSlot, detail: string): void {
  for (const field of slot.kind === 'mesh' ? meshFields : regionFields) {
    if (!Object.hasOwn(slot, field)) throw new Error(`${detail} is missing its own ${field} (expected a posed slot field)`);
  }
  if ('dark' in slot && !Object.hasOwn(slot, 'dark')) throw new Error(`${detail} has inherited dark (expected own dark field)`);
  if ('clip' in slot && !Object.hasOwn(slot, 'clip')) throw new Error(`${detail} has inherited clip (expected own clip field)`);
  if (typeof slot.slot !== 'string' || typeof slot.page !== 'string') {
    throw new Error(`${detail} has invalid keys (expected string slot and page names)`);
  }
}

export function assertFiniteRange(
  values: DrawNumbers,
  source: LiveNumbers,
  offset: number,
  count: number,
  expectedLength: number,
  field: string,
  detail: string,
  indexed: boolean,
): void {
  if ((!indexed && !Array.isArray(values)) || count !== expectedLength) {
    const actualLength = Array.isArray(values) || indexed ? count : undefined;
    throw new Error(`${detail} has invalid ${field} length ${actualLength} (expected ${expectedLength})`);
  }
  for (let i = 0; i < count; i++) {
    if (!indexed) requireIndex(source, i, field, detail);
    const value = source[offset + i];
    if (!Number.isFinite(value)) throw new Error(`${detail} has non-finite ${field}[${i}]=${describe(value)} (expected finite number)`);
  }
}

export function assertFiniteValues(values: DrawNumbers, expectedLength: number, field: string, detail: string, indexed: boolean): void {
  assertFiniteRange(values, numberSource(values), numberOffset(values), numberCount(values), expectedLength, field, detail, indexed);
}

export function isValidBlend(blend: unknown): blend is BlendMode {
  switch (blend) {
    case 'Normal':
    case 'Additive':
    case 'Multiply':
    case 'Screen':
      return true;
    default:
      return false;
  }
}
