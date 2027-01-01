import type { LiveAttachment, LiveFrame, PosedClip, PosedFrame, PosedMesh, PosedRegion } from '@rig-c/play';
import { BufferAttribute, DataTexture, Group, OrthographicCamera, Scene, type Texture } from 'three';
import { ThreeRenderer, getLivePageTextureCount, getPageRefCount, type ThreeSlotMesh } from '../src/index.ts';
import { assetsFor, host, views } from './host.ts';

async function setup() {
  const assets = await assetsFor('walk');
  const primary = assets.pageImages.values().next().value;
  if (!primary) throw new Error('Three reuse fixture needs a decoded walk page');
  const alternate = new Image();
  alternate.src = primary.src;
  await alternate.decode();
  const pageImages = new Map([['primary', primary], ['alternate', alternate]]);
  const native = host(64, 64), scene = new Scene(), root = new Group();
  const camera = new OrthographicCamera(0, 64, 64, 0, 0.1, 100);
  camera.position.z = 10;
  scene.add(root);
  const mount = () => new ThreeRenderer(root, { ...assets, pageImages }, native);
  return { native, scene, root, camera, mount, pageImages, primary, alternate };
}

function meshSlot(slot: string, x = 4): PosedMesh {
  return {
    kind: 'mesh', slot, page: 'primary', pma: false, z: 0, blend: 'Normal', sequence: 0,
    vertices: [x, 4, x, 24, x + 20, 24, x + 20, 4], uvs: [0, 1, 0, 0, 1, 0, 1, 1],
    triangles: [0, 1, 2, 2, 3, 0], tint: [1, 0.5, 0.25, 0.75], dark: [0.25, 0.125, 0.5],
  };
}

function clip(): PosedClip {
  return { polygon: [4, 4, 24, 4, 24, 24, 12, 12, 4, 24], convex: false, inverse: false };
}

function readMesh(mesh: ThreeSlotMesh) {
  const { geometry, material } = mesh;
  const { page, polygon, points, inverse, light, dark } = material.uniforms;
  const activePoints = points.value as number;
  const texture = polygon.value as Texture;
  const clipCoordinates: number[] = [];
  if (activePoints > 0 && texture instanceof DataTexture) {
    const data = texture.image.data;
    if (data) for (let i = 0; i < activePoints; i++) clipCoordinates.push(data[4 * i], data[4 * i + 1]);
  }
  const pageTexture = page.value as Texture;
  return {
    name: mesh.name, order: mesh.renderOrder,
    positions: Array.from(geometry.getAttribute('position').array),
    uvs: Array.from(geometry.getAttribute('uv').array), indices: Array.from(geometry.getIndex()!.array),
    light: Array.from(light.value as number[]), dark: Array.from(dark.value as number[]),
    clip: clipCoordinates, points: activePoints, inverse: inverse.value as boolean,
    clipUsesPage: texture === pageTexture, texture: pageTexture.id, premultiplyAlpha: pageTexture.premultiplyAlpha,
    blend: [material.blendEquation, material.blendEquationAlpha, material.blendSrc, material.blendDst,
      material.blendSrcAlpha, material.blendDstAlpha],
  };
}

/** Read per-mesh state after the actual WebGL submission, including state on shared materials. */
function renderNative(fixture: Awaited<ReturnType<typeof setup>>, observe?: (mesh: ThreeSlotMesh) => void) {
  const { native, scene, root, camera } = fixture;
  const meshes = views(root);
  const drawn: ReturnType<typeof readMesh>[] = [];
  const restore = meshes.map((mesh) => {
    const original = mesh.onAfterRender;
    mesh.onAfterRender = (...args) => {
      original.apply(mesh, args);
      drawn.push(readMesh(mesh));
      observe?.(mesh);
    };
    return () => { mesh.onAfterRender = original; };
  });
  try { native.render(scene, camera); }
  finally { for (const reset of restore) reset(); }
  return drawn;
}

function buffers(mesh: ThreeSlotMesh) {
  return [mesh.geometry.getAttribute('position') as BufferAttribute, mesh.geometry.getAttribute('uv') as BufferAttribute,
    mesh.geometry.getIndex()!];
}

export async function mutableReuse(ingress: 'posed' | 'live') {
  const fixture = await setup(), { root, pageImages, alternate } = fixture;
  const draw = fixture.mount(), slot = meshSlot('mutable'), shape = clip();
  slot.clip = shape;
  const attachment = {
    slot: slot.slot, slotIndex: 1, attachment: 'mutable', skin: null, placeholder: null,
    kind: 'mesh', region: null, page: slot.page, pma: slot.pma, blend: slot.blend,
    offset: 2, count: slot.vertices.length, uvs: slot.uvs, triangles: slot.triangles,
    dark: slot.dark as LiveAttachment['dark'], clip: shape as LiveAttachment['clip'],
  } satisfies LiveAttachment;
  // Nonzero offsets exercise the reused LiveDrawViews row as well as mutable arrays.
  const live = {
    generation: 1, count: 1, drawOrder: [0], vertices: new Float64Array([0, 0, ...slot.vertices]),
    tint: new Float64Array([0, 0, 0, 0, ...slot.tint]), attachments: [attachment],
  } satisfies LiveFrame;
  const posed: PosedFrame = { order: [slot] };
  const frame = ingress === 'live' ? live : posed;
  const render = () => { draw.render(frame); return renderNative(fixture)[0]; };
  try {
    const first = render(), nativeMesh = views(root)[0];
    const original = buffers(nativeMesh), versions = original.map((buffer) => buffer.version);

    slot.vertices[0] = live.vertices[2] = 6.125;
    slot.uvs[0] = 0.25;
    slot.triangles.splice(0, 6, 0, 1, 3, 1, 2, 3);
    slot.tint[1] = live.tint[5] = 0.875;
    slot.tint[3] = live.tint[7] = 0.375;
    slot.dark![2] = 0.75;
    shape.polygon[2] = 20;
    slot.blend = attachment.blend = 'Multiply';
    const edited = render();
    const current = buffers(views(root)[0]);
    const sameBuffers = current.every((buffer, i) => buffer === original[i]);
    const uploaded = current.map((buffer, i) => buffer.version > versions[i]);

    slot.uvs[1] = Infinity;
    slot.vertices[0] = live.vertices[2] = 9;
    const invalid = refusal(() => draw.render(frame));
    const afterInvalid = renderNative(fixture)[0];
    slot.uvs[1] = 1;
    slot.vertices[0] = live.vertices[2] = 6.125;

    // A cache keyed by page name must resolve a replaced image on the next draw.
    pageImages.set('primary', alternate);
    slot.pma = attachment.pma = true;
    slot.blend = attachment.blend = 'Screen';
    shape.convex = true;
    const convex = render();
    const correctPage = nativeMesh.material.uniforms.page.value === draw.getPageTexture('primary') &&
      draw.getPageTexture('primary')?.image === alternate;
    shape.inverse = true;
    const inverse = render();

    slot.clip = undefined;
    slot.dark = undefined;
    attachment.clip = null;
    attachment.dark = null;
    slot.blend = attachment.blend = 'Additive';
    const cleared = render();
    slot.uvs[0] = 0.75;
    slot.triangles.splice(0, 6, 0, 1, 2, 2, 3, 0);
    Object.freeze(slot.uvs);
    Object.freeze(slot.triangles);
    const frozen = render();
    return { first, edited, sameBuffers, uploaded, invalid, afterInvalid, convex, inverse, cleared, frozen, correctPage,
      sameMesh: views(root)[0] === nativeMesh, glError: fixture.native.getContext().getError() };
  } finally { draw.dispose(); }
}

function refusal(action: () => void): string {
  try { action(); return ''; }
  catch (error) { return String(error); }
}

export async function reuseRefusals() {
  const fixture = await setup(), { root, pageImages, primary, alternate } = fixture;
  const draw = fixture.mount(), early = meshSlot('early'), late = meshSlot('late');
  const lateClip = clip();
  const earlyClip = clip();
  early.clip = earlyClip;
  late.clip = lateClip;
  const order = [early, late], accepted = { order }, attempt = { order };
  const cases = [
    { field: 'uvs[0]=NaN', break: () => { late.uvs[0] = NaN; }, reset: () => { late.uvs[0] = 0; } },
    { field: 'triangles[2]=4', break: () => { late.triangles[2] = 4; }, reset: () => { late.triangles[2] = 2; } },
    { field: 'tint[3]=Infinity', break: () => { late.tint[3] = Infinity; }, reset: () => { late.tint[3] = 0.75; } },
    { field: 'dark[1]=Infinity', break: () => { late.dark![1] = Infinity; }, reset: () => { late.dark![1] = 0.125; } },
    { field: 'invalid clip: vertex 0 contains Infinity,4', break: () => { lateClip.polygon[0] = Infinity; },
      reset: () => { lateClip.polygon[0] = 4; } },
    { field: 'page image absent or not decoded', break: () => { pageImages.delete('primary'); },
      reset: () => { pageImages.set('primary', primary); } },
    { field: 'page image absent or not decoded', break: () => { pageImages.set('primary', new Image()); },
      reset: () => { pageImages.set('primary', primary); } },
    { field: 'pma=true conflicts with retained pma=false', break: () => { late.pma = true; },
      reset: () => { late.pma = false; } },
  ];
  pageImages.set('alias', alternate);
  const state = () => JSON.stringify([renderNative(fixture), draw.resourceCounts(), draw.geometryUploadCount]);
  try {
    // Warm the very frame and nested objects later passed to the failing draw.
    draw.render(attempt);
    const check = (page: string, { field, break: invalidate, reset }: (typeof cases)[number]) => {
      draw.render(accepted);
      const before = state(), children = [...root.children];
      early.vertices[0] += 1;
      early.tint[3] -= 0.0625;
      early.dark![1] += 0.0625;
      earlyClip.polygon[2] -= 0.25;
      early.page = 'alternate'; // A valid earlier row with both a geometry edit and a previously unretained page.
      invalidate();
      const message = refusal(() => draw.render(attempt));
      const after = state();
      const atomic = before === after && draw.drawnFrame === accepted && getPageRefCount(alternate) === 0 &&
        root.children.length === children.length && root.children.every((child, i) => child === children[i]);
      reset();
      early.page = 'primary';
      draw.render(attempt);
      return { page, field, message, atomic, recovered: draw.drawnFrame === attempt &&
        views(root)[0].geometry.getAttribute('position').getX(0) === early.vertices[0] };
    };
    return [...cases.map((entry) => check('primary', entry)), check('alias', {
      field: 'pma=true conflicts with retained pma=false',
      break: () => { late.page = 'alias'; late.pma = true; }, // Same new image as early, under a different name.
      reset: () => { late.page = 'primary'; late.pma = false; },
    })];
  } finally { draw.dispose(); }
}

export async function reuseLifecycle(forceUpload = false) {
  const fixture = await setup(), { root, primary } = fixture;
  const nativeSibling = new Group();
  root.add(nativeSibling);
  let siblingRemovals = 0;
  nativeSibling.addEventListener('removed', () => siblingRemovals++);
  const first = meshSlot('duplicate'), second = meshSlot('duplicate', 8), third = meshSlot('other', 12);
  second.tint = [0.125, 1, 0.5, 0.25];
  first.clip = second.clip = clip();
  third.triangles = [0, 1, 3, 1, 2, 3];
  for (const slot of [first, second, third]) { Object.freeze(slot.uvs); Object.freeze(slot.triangles); }
  const frame: PosedFrame = { order: [first, second, third] };
  const draw = fixture.mount();
  let fresh: ThreeRenderer | undefined;
  const pageBaseline = getLivePageTextureCount();
  const render = () => {
    draw.render(frame);
    return { children: views(root).map((mesh) => [mesh.name, mesh.geometry.getAttribute('position').getX(0)]),
      drawn: renderNative(fixture).map(({ name, positions, order, light, points }) => [name, positions[0], order, light[3], points]) };
  };
  try {
    const initial = render(), initialMeshes = views(root);
    const original = buffers(initialMeshes[0]), versions = original.map((buffer) => buffer.version);
    const counter = draw.geometryUploadCount;
    let placements = 0;
    const moved = () => { placements++; };
    initialMeshes[0].addEventListener('removed', moved);
    draw.alwaysReuploadGeometry = forceUpload;
    render();
    draw.alwaysReuploadGeometry = false;
    initialMeshes[0].removeEventListener('removed', moved);
    const steady = { placements, uploads: draw.geometryUploadCount - counter,
      buffers: buffers(views(root)[0]).every((buffer, i) => buffer === original[i] && buffer.version === versions[i]) };

    initialMeshes[1].visible = false;
    const hidden = render().drawn;
    initialMeshes[1].visible = true;
    frame.order.splice(0, 3, third, second, first);
    const reordered = render();
    frame.order.length = 1;
    const shrunk = render();
    frame.order.length = 0;
    const empty = render();
    const region: PosedRegion = { ...third, kind: 'region', region: 'returning', corners: [28, 4, 28, 24, 48, 24, 48, 4] };
    frame.order.push(region, first);
    const regrown = render();
    const identities = views(root)[0] === initialMeshes[2] && views(root)[1] === initialMeshes[0];
    const regionIndices = Array.from(views(root)[0].geometry.getIndex()!.array);

    // Dispose with one duplicate inactive, including its clip and geometry.
    const released: string[] = [];
    initialMeshes.forEach((mesh, i) => mesh.geometry.addEventListener('dispose', () => released.push(`geometry ${i}`)));
    const material = initialMeshes[0].material;
    material.addEventListener('dispose', () => released.push('material'));
    const page = draw.getPageTexture('primary')!;
    page.addEventListener('dispose', () => released.push('page'));
    frame.order.push(second);
    draw.render(frame);
    renderNative(fixture, (mesh) => {
      const polygon = mesh.material.uniforms.polygon.value as Texture;
      const i = initialMeshes.indexOf(mesh);
      if (polygon instanceof DataTexture) polygon.addEventListener('dispose', () => released.push(`clip ${i}`));
    });
    frame.order.pop();
    draw.render(frame);
    draw.dispose();
    draw.dispose();
    const disposed = { isDisposed: draw.isDisposed, siblingRemovals,
      siblings: root.children.length === 1 && root.children[0] === nativeSibling,
      resources: draw.resourceCounts(), pageBaseline, refs: getPageRefCount(primary), released: released.sort(),
      message: refusal(() => draw.render(frame)) };

    fresh = fixture.mount();
    fresh.render(frame);
    const freshDraw = renderNative(fixture).map(({ name, positions, order, light, points }) => [name, positions[0], order, light[3], points]);
    const freshResources = !initialMeshes.includes(views(root)[0]) && views(root)[0].material !== material &&
      fresh.getPageTexture('primary') !== page && getPageRefCount(primary) === 1;
    return { initial, steady, hidden, reordered, shrunk, empty, regrown, identities, regionIndices, disposed, freshDraw, freshResources,
      glError: fixture.native.getContext().getError() };
  } finally { fresh?.dispose(); draw.dispose(); }
}
