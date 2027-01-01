import { Graphics, type Container } from 'pixi.js';
import type { DrawMesh, DrawRegion } from './live.ts';
import { drawClipIntoGraphics, type ValidatedClip } from './validation.ts';
import {
  updateRegionView, updateMeshView, type RegionSlotEntry, type MeshSlotEntry, type PreparedSlotItem,
} from './slot-views.ts';

// A stencil mask needs the root's coordinate space. Otherwise leave instances
// in their parent group for batching and respect externally enabled groups.
export function updateRenderGroup(root: Container, needed: boolean, promoted: boolean): boolean {
  if (needed && !root.isRenderGroup) {
    root.enableRenderGroup();
    return true;
  }
  if (!needed && promoted) {
    if (root.isRenderGroup) root.disableRenderGroup();
    return false;
  }
  return promoted;
}

// Validation produced a detached screen polygon. A borrowed clip can change
// in place and a pooled Graphics can move to another view on the next draw.
const drawn = new WeakMap<Graphics, number[]>();
const inverted = new WeakMap<Container, boolean>();

function applyMask(view: Container, graphics: Graphics, plan: ValidatedClip): void {
  const polygon = plan.screenPolygon;
  const previous = drawn.get(graphics);
  if (!previous || previous.length !== polygon.length || previous.some((v, i) => v !== polygon[i])) {
    drawClipIntoGraphics(graphics, plan);
    drawn.set(graphics, polygon);
  }
  if (view.mask !== graphics || inverted.get(view) !== plan.inverse) {
    view.setMask({ mask: graphics, inverse: plan.inverse });
    inverted.set(view, plan.inverse);
  }
}

function clearMask(view: Container): void {
  if (!view.mask) return;
  view.setMask({ inverse: false });
  view.mask = null;
  inverted.delete(view);
}

export function submitSlots(
  root: Container, state: Parameters<typeof updateMeshView>[1],
  prepared: PreparedSlotItem[], count: number,
  regions: Map<string, RegionSlotEntry>, meshes: Map<string, MeshSlotEntry>,
  live: boolean, held: boolean, rootClip: ValidatedClip | null, rootMask: Graphics | null, masks: Graphics[],
): Graphics | null {
  if (rootClip) {
    rootMask ??= new Graphics();
    applyMask(root, rootMask, rootClip);
  } else {
    clearMask(root);
  }

  let maskIndex = 0;
  for (let i = 0; i < count; i++) {
    const item = prepared[i];
    const view = item.kind === 'region'
      ? updateRegionView(regions, item, item.slot as DrawRegion)
      : updateMeshView(meshes, state, live, held, item, item.slot as DrawMesh);
    if (!rootClip && item.clipPlan) {
      const mask = masks[maskIndex++] ??= new Graphics();
      applyMask(view, mask, item.clipPlan);
    } else {
      clearMask(view);
    }
    if (root.children[i] !== view) root.addChildAt(view, i);
  }
  // Visibility is membership in draw order. A kind or name replacement
  // can push an obsolete child past the end even at a constant slot count.
  while (root.children.length > count) root.removeChildAt(root.children.length - 1);
  return rootMask;
}
