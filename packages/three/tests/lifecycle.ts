import { CanvasRenderer, RigPlayer, loadModel, type PosedFrame, type PosedMesh, type PosedSlot } from '@rig-c/play';
import { RetainedRuntimeFrame } from '@rig-c/adapters-shared';
import { fixtureModelUrl } from '@rig-c/adapters-shared/fixtures';
import { Group, Mesh, MeshBasicMaterial, OrthographicCamera, PlaneGeometry, Scene, WebGLRenderer } from 'three';
import { ThreeRenderer, ThreeRig, getLivePageTextureCount, getPageRefCount } from '../src/index.ts';
import { assetsFor, posed, host, bounds, cameraFor, composite, views } from './host.ts';

/** Instrument the actual host context, after the other player's oracle has posed. */
function observe(renderer: WebGLRenderer) {
  const gl = renderer.getContext(), data = gl.bufferData.bind(gl), sub = gl.bufferSubData.bind(gl), create = gl.createBuffer.bind(gl), remove = gl.deleteBuffer.bind(gl);
  const owned = new Set<WebGLBuffer>(), textures = new Set<WebGLTexture>(); let bytes = 0, calls = 0, deleted = 0, textureUploads = 0, deletedTextures = 0;
  const createTexture = gl.createTexture.bind(gl), deleteTexture = gl.deleteTexture.bind(gl), texImage = gl.texImage2D.bind(gl), texSubImage = gl.texSubImage2D.bind(gl);
  gl.createTexture = () => { const t = createTexture(); if (t) textures.add(t); return t; };
  gl.deleteTexture = (t) => { if (t && textures.has(t)) deletedTextures++; deleteTexture(t); };
  gl.texImage2D = ((...args: Parameters<typeof gl.texImage2D>) => { if (textures.has(gl.getParameter(gl.TEXTURE_BINDING_2D))) textureUploads++; Reflect.apply(texImage, gl, args); }) as typeof gl.texImage2D;
  gl.texSubImage2D = ((...args: Parameters<typeof gl.texSubImage2D>) => { if (textures.has(gl.getParameter(gl.TEXTURE_BINDING_2D))) textureUploads++; Reflect.apply(texSubImage, gl, args); }) as typeof gl.texSubImage2D;
  gl.createBuffer = () => { const b = create(); if (b) owned.add(b); return b; };
  gl.deleteBuffer = (b) => { if (b && owned.has(b)) deleted++; remove(b); };
  gl.bufferData = ((target: number, source: number | BufferSource | null, usage: number) => { const b = gl.getParameter(target === gl.ARRAY_BUFFER ? gl.ARRAY_BUFFER_BINDING : gl.ELEMENT_ARRAY_BUFFER_BINDING); if (owned.has(b)) { calls++; bytes += typeof source === 'number' ? source : source?.byteLength ?? 0; } data(target, source as BufferSource, usage); }) as typeof gl.bufferData;
  gl.bufferSubData = ((target: number, offset: number, source: BufferSource) => { const b = gl.getParameter(target === gl.ARRAY_BUFFER ? gl.ARRAY_BUFFER_BINDING : gl.ELEMENT_ARRAY_BUFFER_BINDING); if (owned.has(b)) { calls++; bytes += source.byteLength; } sub(target, offset, source); }) as typeof gl.bufferSubData;
  return { read: () => ({ bytes, calls, textureUploads, textures: textures.size, deletedTextures, liveTextures: [...textures].filter((t) => gl.isTexture(t)).length, buffers: owned.size, deleted, liveBuffers: [...owned].filter((b) => gl.isBuffer(b)).length }), reset: () => { bytes = calls = textureUploads = 0; }, restore: () => { gl.bufferData = data; gl.bufferSubData = sub; gl.createBuffer = create; gl.deleteBuffer = remove; gl.createTexture = createTexture; gl.deleteTexture = deleteTexture; gl.texImage2D = texImage; gl.texSubImage2D = texSubImage; } };
}
export async function lifecycle(leak = false, dropIngress = false) {
  const assets = await assetsFor('figure'), renderer = host(900, 640), scene = new Scene(), camera = new OrthographicCamera(-450, 450, 320, -320, 0.1, 2000); camera.position.z = 1000;
  const observed = observe(renderer), rigs: ThreeRig[] = [];
  let bare: RigPlayer | undefined; let restoreIngress = () => {};
  try {
    for (let i = 0; i < 10; i++) { const rig = new ThreeRig(assets, { renderer }); rig.renderOrder = i; rig.play('mask'); rig.seek(i * 0.037); rig.position.x = i * 50; scene.add(rig); rigs.push(rig); }
    renderer.render(scene, camera);
    const initial = rigs.map((r) => r.resourceCounts()), distinct = new Set(rigs.map((r) => JSON.stringify(r.drawnFrame()))).size;
    const first = rigs[0]; bare = new RigPlayer(document.createElement('div'), assets); bare.play('mask');
    const verifier = new RetainedRuntimeFrame('ThreeRig');
    const captured: string[] = [], nativeRender = ThreeRenderer.prototype.render;
    ThreeRenderer.prototype.render = function(frame) {
      if (this === first.renderer) {
        if ('order' in frame) {
          captured.push(JSON.stringify(frame));
        } else {
          verifier.capture(frame, () => ({ order: first.player.posedFrame().order.slice(dropIngress ? 1 : 0) }));
          captured.push(JSON.stringify(verifier.snapshot()));
        }
      }
      return nativeRender.call(this, frame);
    };
    restoreIngress = () => { ThreeRenderer.prototype.render = nativeRender; };
    if (dropIngress) {
      first.renderer.render = (frame) => {
        if ('order' in frame) return ThreeRenderer.prototype.render.call(first.renderer, { order: frame.order.slice(1) });
        const count = Math.max(0, frame.count - 1);
        const drawOrder = new Int32Array(count);
        for (let i = 0; i < count; i++) drawOrder[i] = frame.drawOrder[i + 1];
        return ThreeRenderer.prototype.render.call(first.renderer, { ...frame, count, drawOrder });
      };
    }
    const readback = (expected: PosedFrame) => {
      const drawn = first.drawnFrame(), posed = first.player.posedFrame();
      return {
        drawnCount: drawn.order.length,
        posedCount: posed.order.length,
        drawnMatchesIngress: JSON.stringify(drawn) === captured.at(-1),
        poseMatchesBare: JSON.stringify(posed) === JSON.stringify(expected),
      };
    };
    first.seek(0); const getterIngress = JSON.stringify(first.drawnFrame()) === JSON.stringify(bare.posedFrame());
    const seekReadback = dropIngress ? readback(bare.posedFrame()) : undefined;
    const ingress = captured.at(-1) === JSON.stringify(bare.posedFrame());
    const hidden = first.drawnFrame().order[0].slot; const filter = (slot: string) => slot !== hidden;
    const boundsEqual = JSON.stringify(first.bounds()) === JSON.stringify(bare.bounds());
    const filterEqual = JSON.stringify(first.posedFrame(filter)) === JSON.stringify(bare.posedFrame(filter));
    first.timescale = 0.75; bare.timeScale = 0.75;
    let ingressUpdates = true;
    for (let i = 0; i < 300; i++) { first.update(1 / 60); bare.advance(1 / 60); ingressUpdates &&= captured.at(-1) === JSON.stringify(bare.posedFrame()); }
    const updates = JSON.stringify(first.drawnFrame()) === JSON.stringify(bare.posedFrame()), time = first.time, bareTime = bare.time;
    const updateReadback = dropIngress ? readback(bare.posedFrame()) : undefined;
    renderer.render(scene, camera); observed.reset(); const counter = first.renderer.geometryUploadCount;
    first.timescale = 0; const heldFrame = JSON.stringify(first.drawnFrame());
    for (let i = 0; i < 20; i++) { first.update(1 / 60); renderer.render(scene, camera); }
    const held = observed.read(), heldCounters = first.renderer.geometryUploadCount - counter, heldEqual = heldFrame === JSON.stringify(first.drawnFrame());
    const images = [...assets.pageImages.values()], refsBefore = images.map(getPageRefCount), textureHandles = images.map((image) => {
      const name = [...assets.pageImages].find(([, value]) => value === image)![0];
      const texture = first.renderer.getPageTexture(name);
      return texture ? (renderer.properties.get(texture) as { __webglTexture?: WebGLTexture }).__webglTexture : undefined;
    });
    const survivorFrames = rigs.slice(1).map((r) => JSON.stringify(r.drawnFrame()));
    first.destroy();
    const survivingTexturesLiveBeforeDraw = textureHandles.filter(Boolean).every((t) => renderer.getContext().isTexture(t!));
    renderer.render(scene, camera);
    const survivorPixels = new Uint8Array(900 * 640 * 4); renderer.getContext().readPixels(0, 0, 900, 640, renderer.getContext().RGBA, renderer.getContext().UNSIGNED_BYTE, survivorPixels);
    const survivorDrawn = survivorPixels.filter((value, i) => i % 4 === 3 && value > 0).length;
    const survivorsUnchanged = rigs.slice(1).every((r, i) => JSON.stringify(r.drawnFrame()) === survivorFrames[i]);
    const survivingTexturesLive = textureHandles.filter(Boolean).every((t) => renderer.getContext().isTexture(t!));
    const afterOne = observed.read(), refsOne = images.map(getPageRefCount);
    for (const rig of rigs.slice(1)) rig.destroy();
    const final = observed.read();
    // A fresh load gives the planted leak a separate image identity, then destroys the host to clean GPU state.
    let leakDetected = false;
    if (leak) {
      const fresh = await loadModel({ modelUrl: fixtureModelUrl('walk') }); const bad = new ThreeRig(fresh, { renderer }); scene.add(bad); bad.play('walk'); renderer.render(scene, camera);
      const handles = [...fresh.pageImages.keys()].map((name) => bad.renderer.getPageTexture(name)).filter((texture) => texture !== undefined).map((texture) => (renderer.properties.get(texture) as { __webglTexture?: WebGLTexture }).__webglTexture).filter((handle): handle is WebGLTexture => handle !== undefined);
      const beforeLeak = getLivePageTextureCount(); bad.renderer.releasePageTexturesOnDispose = false; bad.destroy(); leakDetected = getLivePageTextureCount() === beforeLeak && beforeLeak > 0 && handles.length > 0 && handles.every((handle) => renderer.getContext().isTexture(handle));
    }
    return { ingress, getterIngress, ingressUpdates, seekReadback, updateReadback, capturedFrames: captured.length, survivorsUnchanged, survivorDrawn, survivingTexturesLive, survivingTexturesLiveBeforeDraw, boundsEqual, filterEqual, updates, time, bareTime, dt: 1 / 60, n: 300, timescale: 0.75, distinct, initial, held, heldCounters, heldEqual, refsBefore, refsOne, refsFinal: images.map(getPageRefCount), afterOne, final, allDestroyed: rigs.every((r) => r.resourceCounts().meshes === 0), texturesDeleted: textureHandles.filter(Boolean).every((t) => !renderer.getContext().isTexture(t!)), textureHandles: textureHandles.filter(Boolean).length, survivors: survivorFrames.length, livePages: getLivePageTextureCount(), leakDetected };
  } finally { for (const rig of rigs) rig.destroy(); bare?.dispose(); restoreIngress(); observed.restore(); }
}

/** Consecutive same-page slots alternate clip, light, dark and blend, then a native sentinel draws. */
export async function stateProbe() {
  const { assets, frame } = await posed('duo', undefined, 0.5), original = frame.order[0], page = original.page;
  const corners = [-60, -60, -60, 60, 60, 60, 60, -60], uvs = [0, 1, 0, 0, 1, 0, 1, 1];
  const base = { ...original, kind: 'region' as const, page, region: 'probe', corners, uvs, pma: original.pma };
  const order: PosedSlot[] = [
    { ...base, slot: 'clipped-red-dark', z: 0, tint: [0.8, 0.5, 0.3, 0.7], dark: [0.2, 0.1, 0.4], blend: 'Multiply', clip: { polygon: [-60, -60, -60, 60, 0, 60, 0, -60], inverse: false, convex: true } },
    { ...base, slot: 'unclipped-blue', z: 1, corners: corners.map((v, i) => i % 2 === 0 ? v + 100 : v), tint: [0.3, 0.5, 0.8, 0.8], dark: undefined, blend: 'Normal', clip: undefined },
    { ...base, slot: 'screen-green', z: 2, corners: corners.map((v, i) => i % 2 === 0 ? v + 200 : v), tint: [0.3, 0.8, 0.2, 0.6], dark: [0.1, 0.4, 0.1], blend: 'Screen', clip: { polygon: [140, -60, 140, 60, 200, 60, 200, -60], inverse: true, convex: true } },
    { ...base, slot: 'additive', z: 3, corners: corners.map((v, i) => i % 2 === 0 ? v + 300 : v), tint: [0.9, 0.6, 0.2, 0.4], dark: undefined, blend: 'Additive', clip: undefined },
  ];
  const box = bounds({ order }), renderer = host(box.width, box.height), camera = cameraFor(box), scene = new Scene();
  const a = new Group(), b = new Group(); scene.add(a, b); a.renderOrder = 0; b.renderOrder = 1;
  const settings = { sort: renderer.sortObjects, output: renderer.outputColorSpace, tone: renderer.toneMapping };
  const first = new ThreeRenderer(a, assets, renderer), second = new ThreeRenderer(b, assets, renderer);
  const translated: PosedFrame = { order: order.map((slot): PosedSlot => slot.kind === 'region' ? { ...slot, slot: slot.slot + '-second', tint: [slot.tint[0] / 2, slot.tint[1], slot.tint[2] / 2, slot.tint[3] / 2] } : slot) };
  const reference = new CanvasRenderer(document.createElement('div'), assets.pageImages); reference.pixelRatio = 1; reference.backend = 'webgl'; reference.viewport = { x: box.left, y: box.bottom, width: box.width, height: box.height };
  try {
    first.render({ order }); second.render(translated); reference.render({ order: [...order, ...translated.order] });
    const referencePng = composite(reference.canvas); renderer.render(scene, camera);
    const threePng = composite(renderer.domElement);
    const shared = new Set(views(a).map((m) => m.material)).size === 1;
    // Preserve renderer settings, and demonstrate its following ordinary mesh uses native material state.
    const marker = new Mesh(new PlaneGeometry(30, 30), new MeshBasicMaterial({ color: 0x41cc63, toneMapped: false })); marker.position.set(box.left + 15, box.top - 15, 10); marker.renderOrder = 999; scene.add(marker);
    renderer.render(scene, camera); const sentinel = new Uint8Array(4); renderer.getContext().readPixels(15, box.height - 15, 1, 1, renderer.getContext().RGBA, renderer.getContext().UNSIGNED_BYTE, sentinel);
    marker.geometry.dispose(); marker.material.dispose();
    return { referencePng, threePng, shared, pageCount: new Set(order.map((s) => s.page)).size, perInstanceMaterials: views(a)[0].material !== views(b)[0].material, sentinel: [...sentinel], settingsUnchanged: settings.sort === renderer.sortObjects && settings.output === renderer.outputColorSpace && settings.tone === renderer.toneMapping, glError: renderer.getContext().getError() };
  } finally { first.dispose(); second.dispose(); reference.dispose(); }
}
export async function refusals() {
  const { assets, frame } = await posed('figure', 'mask', 0.5), renderer = host(900, 640), root = new Group(), draw = new ThreeRenderer(root, assets, renderer);
  draw.render(frame); const previous = [...root.children], counts = JSON.stringify(draw.resourceCounts()), source = frame.order[0];
  const cases: Array<[string, PosedSlot]> = [
    ['page', { ...source, page: 'missing-page' }], ['blend', { ...source, blend: 'unknown' as PosedSlot['blend'] }],
    ['nonfinite', { ...source, tint: [NaN, 1, 1, 1] }], ['pma', { ...source, pma: undefined as unknown as boolean }], ['null-clip', { ...source, clip: null as unknown as NonNullable<PosedSlot['clip']> }],
    ['self-crossing', { ...source, clip: { polygon: [0, 0, 10, 10, 0, 10, 10, 0], convex: false, inverse: false } }],
    ['capacity', { ...source, clip: { polygon: new Array((renderer.capabilities.maxTextureSize + 1) * 2).fill(0), convex: false, inverse: false } }],
    ['index', { ...source, kind: 'mesh', vertices: [0, 0, 0, 1, 1, 0], uvs: [0, 0, 0, 1, 1, 0], triangles: [0, 1, 3], sequence: 0 }],
  ];
  try {
    const messages = cases.map(([name, bad]) => { let message = ''; try { draw.render({ order: [...frame.order, bad] }); } catch (error) { message = String(error); } return { name, message, atomic: root.children.every((c, i) => c === previous[i]) && root.children.length === previous.length && counts === JSON.stringify(draw.resourceCounts()) }; });
    draw.dispose(); let after = ''; try { draw.render(frame); } catch (e) { after = String(e); }
    return { messages, after, capacity: renderer.capabilities.maxTextureSize };
  } finally { draw.dispose(); }
}

/** Same-count index transition and changing vertex capacities must not retain old native buffers. */
export async function bufferBoundary(mutateIndices = false) {
  const { assets, frame } = await posed('glow', undefined, 0), original = frame.order[0];
  const canvas = document.createElement('canvas'); canvas.width = canvas.height = 8; const ctx = canvas.getContext('2d')!; ctx.fillStyle = 'white'; ctx.fillRect(0, 0, 8, 8);
  const image = new Image(); image.src = canvas.toDataURL(); await image.decode();
  const renderer = host(120, 120), root = new Group(), scene = new Scene(); scene.add(root); const camera = new OrthographicCamera(0, 120, 120, 0, 0.1, 2000); camera.position.z = 1000;
  const draw = new ThreeRenderer(root, { ...assets, pageImages: new Map([['boundary', image]]) }, renderer), observed = observe(renderer);
  const mesh = (count: number, index: number): PosedMesh => {
    const vertices = new Array<number>(count * 2).fill(0), uvs = new Array<number>(count * 2).fill(0.5);
    vertices[0] = vertices[1] = 20; vertices[2] = 100; vertices[3] = 20; vertices[index * 2] = 20; vertices[index * 2 + 1] = 100;
    return { ...original, kind: 'mesh', slot: 'boundary', page: 'boundary', vertices, uvs, triangles: [0, 1, index], sequence: 0, pma: false, blend: 'Normal', tint: [1, 1, 1, 1], dark: undefined, clip: undefined };
  };
  const pixels = () => { const out = new Uint8Array(4); renderer.getContext().readPixels(30, 30, 1, 1, renderer.getContext().RGBA, renderer.getContext().UNSIGNED_BYTE, out); return [...out]; };
  try {
    // Keep vertex count and index count fixed: only the final index crosses Three's restart boundary.
    const low = mesh(65536, 2); draw.render({ order: [low] }); renderer.render(scene, camera); const initialType = views(root)[0].geometry.getIndex()!.array.constructor.name;
    const high = mutateIndices ? low : mesh(65536, 65535);
    if (mutateIndices) {
      // Make the old triangle degenerate so a stale index also fails the pixel sample.
      low.vertices[4] = low.vertices[0];
      low.vertices[5] = low.vertices[1];
      low.vertices[65535 * 2] = 20;
      low.vertices[65535 * 2 + 1] = 100;
      low.triangles[2] = 65535;
    }
    draw.render({ order: [high] }); renderer.render(scene, camera);
    const index = views(root)[0].geometry.getIndex()!, transition = { initialType, finalType: index.array.constructor.name, lastIndex: index.getX(2), pixel: pixels() };
    for (const count of [3, 19, 4, 37, 3, 65536, 4]) { draw.render({ order: [mesh(count, count - 1)] }); renderer.render(scene, camera); }
    const active = observed.read(); draw.dispose(); const destroyed = observed.read();
    return { transition, active, destroyed, glError: renderer.getContext().getError() };
  } finally { draw.dispose(); observed.restore(); }
}
