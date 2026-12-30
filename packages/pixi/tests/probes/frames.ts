import { type PosedFrame } from '@rig-c/play';
import { STAGE_BG, PAD } from './context.ts';

export type PictureMutant =
  | 'none'
  | 'drop-slot'
  | 'swap-order'
  | 'additive-as-normal'
  | 'drop-tint'
  | 'reverse-triangles'
  | 'ignore-clip'
  | 'drop-dark';

export function computeFrameBounds(
  frames: PosedFrame[],
  pad = PAD,
): {
  left: number;
  bottomWorld: number;
  width: number;
  height: number;
  topWorld: number;
} {
  let minX = Infinity;
  let maxX = -Infinity;
  let minY = Infinity;
  let maxY = -Infinity;

  for (const frame of frames) {
    for (const slot of frame.order) {
      const coords = slot.kind === 'region' ? slot.corners : slot.vertices;
      for (let k = 0; k < coords.length; k += 2) {
        const wx = coords[k];
        const wy = coords[k + 1];
        if (wx < minX) minX = wx;
        if (wx > maxX) maxX = wx;
        if (wy < minY) minY = wy;
        if (wy > maxY) maxY = wy;
      }
    }
  }

  const left = Math.floor(minX) - pad;
  const right = Math.ceil(maxX) + pad;
  const bottomWorld = Math.floor(minY) - pad;
  const topWorld = Math.ceil(maxY) + pad;
  return {
    left,
    bottomWorld,
    width: Math.max(1, right - left),
    height: Math.max(1, topWorld - bottomWorld),
    topWorld,
  };
}

export function compositeOnBackdrop(sourceCanvas: HTMLCanvasElement, width: number, height: number): string {
  const out = document.createElement('canvas');
  out.width = width;
  out.height = height;
  const ctx = out.getContext('2d');
  if (!ctx) throw new Error('2d context unavailable');
  ctx.fillStyle = STAGE_BG;
  ctx.fillRect(0, 0, width, height);
  ctx.drawImage(sourceCanvas, 0, 0);
  return out.toDataURL('image/png').replace(/^data:image\/png;base64,/, '');
}

export function mutateFrame(frame: PosedFrame, mutant: PictureMutant): PosedFrame {
  if (mutant === 'none') return frame;
  if (mutant === 'drop-slot') {
    const dropIdx = frame.order.length > 1 ? Math.floor(frame.order.length / 2) : 0;
    return {
      order: frame.order.filter((_, i) => i !== dropIdx),
    };
  }
  if (mutant === 'swap-order') {
    const copy = [...frame.order];
    if (copy.length >= 3) {
      const a = 1;
      const b = copy.length - 1;
      const tmp = copy[a];
      copy[a] = copy[b];
      copy[b] = tmp;
    } else if (copy.length === 2) {
      const tmp = copy[0];
      copy[0] = copy[1];
      copy[1] = tmp;
    }
    return { order: copy };
  }
  if (mutant === 'additive-as-normal') {
    return {
      order: frame.order.map((slot) =>
        slot.blend === 'Additive' ? { ...slot, blend: 'Normal' } : slot,
      ),
    };
  }
  if (mutant === 'drop-tint') {
    return {
      order: frame.order.map((slot) => ({
        ...slot,
        tint: [1, 1, 1, 1] as [number, number, number, number],
      })),
    };
  }
  if (mutant === 'reverse-triangles') {
    return {
      order: frame.order.map((slot) => {
        if (slot.kind !== 'mesh') return slot;
        const vCount = slot.vertices.length / 2;
        return {
          ...slot,
          triangles: slot.triangles.map((idx) => vCount - 1 - idx),
        };
      }),
    };
  }
  if (mutant === 'ignore-clip') {
    return {
      order: frame.order.map((slot) => {
        if (slot.clip === undefined) return slot;
        const copy = { ...slot };
        delete copy.clip;
        return copy;
      }),
    };
  }
  if (mutant === 'drop-dark') {
    return {
      order: frame.order.map((slot) => {
        if (slot.dark === undefined) return slot;
        const copy = { ...slot };
        delete copy.dark;
        return copy;
      }),
    };
  }
  return frame;
}
