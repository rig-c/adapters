import type { BenchSkeleton } from './bench-types.ts';

export const CANVAS_WIDTH = 900;
export const CANVAS_HEIGHT = 640;

export const SKELETON_PLACEMENT: Record<BenchSkeleton, { x: number; y: number; scale: number; animation: string }> = {
  spineboy: { x: 450, y: 560, scale: 0.65, animation: 'walk' },
  raptor: { x: 480, y: 560, scale: 0.42, animation: 'walk' },
};

export function computePlacementGrid(
  skeleton: BenchSkeleton,
  count: number,
): Array<{ x: number; y: number; scale: number; phase: number }> {
  const base = SKELETON_PLACEMENT[skeleton];
  if (count === 1) {
    return [{ x: base.x, y: base.y, scale: base.scale, phase: 0 }];
  }
  const cols = Math.ceil(Math.sqrt(count * (CANVAS_WIDTH / CANVAS_HEIGHT)));
  const rows = Math.ceil(count / cols);
  const cellW = (CANVAS_WIDTH - 120) / Math.max(1, cols);
  const cellH = (CANVAS_HEIGHT - 100) / Math.max(1, rows);
  const scaleFactor = Math.min(1, Math.max(0.22, 1.8 / Math.sqrt(count)));
  const scale = base.scale * scaleFactor;
  const items: Array<{ x: number; y: number; scale: number; phase: number }> = [];
  for (let i = 0; i < count; i++) {
    const col = i % cols;
    const row = Math.floor(i / cols);
    const x = 60 + (col + 0.5) * cellW;
    const y = 80 + (row + 0.85) * cellH;
    const phase = Number(((i * 0.07) % 1.0).toFixed(4));
    items.push({ x, y, scale, phase });
  }
  return items;
}
