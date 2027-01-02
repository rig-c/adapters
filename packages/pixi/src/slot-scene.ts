import { Graphics, type Container } from 'pixi.js';
import type { DrawMesh, DrawRegion, NumberSpan } from './live.ts';
import { drawClipIntoGraphics, type ValidatedClip } from './validation.ts';
import {
  updateRegionReuse, updateRegionView, updateMeshView, type RegionSlotEntry, type MeshSlotEntry, type PreparedSlotItem,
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

// The reuse preflight established a native source and fixed topology. Keep
// the moving tail's indexed reads separate from array and proxy access.
function copyLivePositions(target: Float32Array, span: NumberSpan): boolean {
  const input = span.source as Float64Array;
  const offset = span.offset;
  const count = target.length;
  for (let i = 0; i < count; i++) {
    const previous = target[i];
    target[i] = input[offset + i];
    if (target[i] === previous) continue;
    for (let j = i + 1; j < count; j++) target[j] = input[offset + j];
    return true;
  }
  return false;
}

export function submitSlots(
  root: Container, state: Parameters<typeof updateMeshView>[1],
  prepared: PreparedSlotItem[], count: number,
  regions: Map<string, RegionSlotEntry>, meshes: Map<string, MeshSlotEntry>,
  live: boolean, held: boolean, rootClip: ValidatedClip | null, rootMask: Graphics | null, masks: Graphics[],
  reuse: boolean,
): Graphics | null {
  if (rootClip) {
    rootMask ??= new Graphics();
    applyMask(root, rootMask, rootClip);
  } else {
    clearMask(root);
  }

  let maskIndex = 0;
  const children = root.children;
  for (let i = 0; i < count; i++) {
    const item = prepared[i];
    let view: Container;
    if (item.kind === 'region') {
      view = reuse
        ? updateRegionReuse(item.regionEntry!, item.texture, (item.slot as DrawRegion).corners)
        : updateRegionView(regions, item, item.slot as DrawRegion);
    } else if (reuse) {
      const entry = item.meshEntry!;
      if (!held && copyLivePositions(entry.positions, (item.slot as DrawMesh).vertices as NumberSpan)) {
        entry.positionBuffer.update();
        state.positionUploadCount++;
      }
      view = entry.mesh;
    } else {
      view = updateMeshView(meshes, state, live, held, item, item.slot as DrawMesh);
    }
    if (!rootClip && item.clipPlan) {
      const mask = masks[maskIndex++] ??= new Graphics();
      applyMask(view, mask, item.clipPlan);
    } else {
      clearMask(view);
    }
    if (children[i] !== view) root.addChildAt(view, i);
  }
  // Visibility is membership in draw order. A kind or name replacement
  // can push an obsolete child past the end even at a constant slot count.
  while (root.children.length > count) root.removeChildAt(root.children.length - 1);
  return rootMask;
}
