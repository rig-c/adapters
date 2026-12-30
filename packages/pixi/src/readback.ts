import { type Container, Matrix, type Mesh, type MeshGeometry, type Sprite } from 'pixi.js';

/**
 * Reads back the four corners of a rendered `Sprite` in `[blX, blY, ulX, ulY, urX, urY, brX, brY]`
 * order after the stage's transform (`sprite.worldTransform`).
 */
export function readSpriteScreenCorners(
  sprite: Sprite,
): [number, number, number, number, number, number, number, number] {
  const w = sprite.texture.orig.width;
  const h = sprite.texture.orig.height;
  const wt = sprite.getGlobalTransform(new Matrix(), false);

  const bl = wt.apply({ x: 0, y: h });
  const ul = wt.apply({ x: 0, y: 0 });
  const ur = wt.apply({ x: w, y: 0 });
  const br = wt.apply({ x: w, y: h });

  return [bl.x, bl.y, ul.x, ul.y, ur.x, ur.y, br.x, br.y];
}

/**
 * Maps `PosedRegion.corners` (`[blX, blY, ulX, ulY, urX, urY, brX, brY]` in
 * world space, Y up) through the stage's world->screen transform (`root` plus
 * the Y-axis flip `(worldX, -worldY)`).
 */
export function worldToScreenCorners(
  corners: readonly number[],
  root: Container,
): [number, number, number, number, number, number, number, number] {
  const rt = root.getGlobalTransform(new Matrix(), false);
  const bl = rt.apply({ x: corners[0], y: -corners[1] });
  const ul = rt.apply({ x: corners[2], y: -corners[3] });
  const ur = rt.apply({ x: corners[4], y: -corners[5] });
  const br = rt.apply({ x: corners[6], y: -corners[7] });
  return [bl.x, bl.y, ul.x, ul.y, ur.x, ur.y, br.x, br.y];
}

/**
 * Reads back every vertex of a rendered `Mesh` (`mesh.geometry.positions`)
 * after the stage's transform (`mesh.worldTransform`).
 */
export function readMeshScreenVertices(mesh: Mesh<MeshGeometry>): number[] {
  const positions = mesh.geometry.positions;
  const wt = mesh.getGlobalTransform(new Matrix(), false);
  const out = new Array<number>(positions.length);
  for (let i = 0; i < positions.length; i += 2) {
    const pt = wt.apply({ x: positions[i], y: positions[i + 1] });
    out[i] = pt.x;
    out[i + 1] = pt.y;
  }
  return out;
}

/**
 * Maps `PosedMesh.vertices` (flat `x, y` pairs in world space, Y up) through
 * the stage's world->screen transform (`root` plus the Y-axis flip
 * `(worldX, -worldY)`). When `quantizeFloat32` is true, each local vertex is
 * rounded through `Math.fround` first to match `MeshGeometry`'s `Float32Array`
 * attribute buffer.
 */
export function worldToScreenVertices(
  vertices: readonly number[],
  root: Container,
  quantizeFloat32 = false,
): number[] {
  const rt = root.getGlobalTransform(new Matrix(), false);
  const out = new Array<number>(vertices.length);
  for (let i = 0; i < vertices.length; i += 2) {
    const lx = quantizeFloat32 ? Math.fround(vertices[i]) : vertices[i];
    const ly = quantizeFloat32 ? Math.fround(-vertices[i + 1]) : -vertices[i + 1];
    const pt = rt.apply({ x: lx, y: ly });
    out[i] = pt.x;
    out[i + 1] = pt.y;
  }
  return out;
}
