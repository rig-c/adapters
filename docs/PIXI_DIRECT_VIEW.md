# Pixi direct view

The direct view is an internal, off-by-default way for `PixiRig` to submit
regions and meshes. A single `ViewContainer` with render pipe ID `rigDirect`
feeds draw-order elements to Pixi's stock batch pipe. The rig constructor
draws the setup pose through the per-slot renderer. Both package entry points
expose the same API, which omits the switch. See `DirectViewClass` and
`DirectPipe.addRenderable` in [direct-view.ts](../packages/pixi/src/direct-view.ts),
`PixiRig` in [pixi.ts](../packages/pixi/src/pixi.ts), and the
[entry point](../packages/pixi/src/index.ts) and
[package exports](../packages/pixi/package.json).

## Enable it in a test

Import `setDirectViewEnabled` from the source module and call
`setDirectViewEnabled(rig, true, renderer)` with the initialized Pixi WebGL
renderer that will submit the rig. The switch records the renderer through
a weak reference. A container cannot resolve its renderer before submission.
The next rig draw applies the setting. To turn it off, call
`setDirectViewEnabled(rig, false)` and draw again. See `setDirectViewEnabled`
in [direct-view.ts](../packages/pixi/src/direct-view.ts) and `sample` and
`reconfigure` in [direct-view-harness.ts](../packages/pixi/tests/direct-view-harness.ts).

## Frame routing

All of these conditions must hold for a direct draw:

- The switch has a live weak reference to a Pixi renderer. At opt-in,
  `setDirectViewEnabled` requires renderer type `WEBGL`, PixiJS **8.22.0**,
  and a matching optional `hostVersion` (defaults to the imported Pixi
  version). With a missing or incompatible renderer the switch records
  an opt-in with no usable renderer. At draw time the renderer must still
  have a `gl` context, and `gl.isContextLost()` must be false.
- `rig.player.poser` must be `'runtime'`.
- For a snapshot, `frame.order` must be an array and every slot must have
  nullish `clip` and `dark` fields. For a live frame, `count` must be an
  integer from zero through `drawOrder.length`, inclusive. Among the first
  `count` entries in `drawOrder`, no referenced attachment can have a
  non-null `clip` or `dark`. Either effect routes the whole frame to the
  per-slot renderer.

See `setDirectViewEnabled` and `canDrawDirect` in
[direct-view.ts](../packages/pixi/src/direct-view.ts) and `renderRigFrame`
in [pixi.ts](../packages/pixi/src/pixi.ts).

An ineligible frame goes through the per-slot renderer and undergoes its
normal validation. A successful per-slot draw destroys any previous direct
view. After a context restores, the original opt-in can qualify again.
`PixiRig.draw()` always takes a snapshot and can submit it directly.
`advance()` and `seek()` use `drawCurrent()`, which takes a live frame for
the runtime poser and a snapshot otherwise. When given a live frame,
`renderFrame()` first rejects a stale player generation and uses the
player's snapshot if the poser has switched away from runtime. If an
eligible direct fill throws, the error propagates to the caller.
See `renderRigFrame` and `PixiRig.draw`, `renderFrame` and `drawCurrent`
in [pixi.ts](../packages/pixi/src/pixi.ts).

## Version and backend refusals

An unsupported version or backend supplied to the switch makes the rig
ineligible and selects the per-slot path. The direct implementation also
checks the renderer that actually submits the view. `assertDirectRenderer`
throws `PIXI_DIRECT_VERSION` with the found and expected versions, or
`PIXI_DIRECT_BACKEND` with the found renderer type and expected `WEBGL`.
The assertion runs when resolving the direct pipe and when validating,
adding or updating its renderable. `createDirectView` also throws
`PIXI_DIRECT_VERSION` if the imported Pixi version prevented the view
class from being defined. See `setDirectViewEnabled`, `DirectViewClass`,
`createDirectView`, `assertDirectRenderer`, `directPipeFor` and `DirectPipe`
in [direct-view.ts](../packages/pixi/src/direct-view.ts) and the `fallback`
and `refusal` probes in
[direct-view-harness.ts](../packages/pixi/tests/direct-view-harness.ts).

## Display tree and readback

Entering the direct path clears the rig's children and destroys its pooled
per-slot sprites, meshes and geometries, masks, dark filters and region
texture views. It then attaches the direct view. The slot-level readback
functions `readSpriteScreenCorners` and `readMeshScreenVertices` require
individual `Sprite` or `Mesh` objects, so they cannot inspect a direct
frame's slots. See `renderRigFrame`, the `enter` callback in the
`PixiRenderer` constructor, and `destroySlotViews` in
[pixi.ts](../packages/pixi/src/pixi.ts).

`resourceCounts()` reads the per-slot pools and the renderer's texture and
page counts. The direct view's private page texture views are outside
`textureViews`; retained shared page sources can still appear in
`retainedPages` and `livePageTextures`. The tests track direct views and
pipes separately with `directViewCounts()`. The pipe is created on first
submission to that renderer and lives until the renderer is destroyed.
See `DirectPageTextures`, `textureViewCount` and `resourceCounts` in
[pixi.ts](../packages/pixi/src/pixi.ts), and `directViewCounts`, `directPipeFor`
and `DirectPipe.destroy` in [direct-view.ts](../packages/pixi/src/direct-view.ts).

For an isolated WebGL render, the test-only `readBatch` helper reads
packed indexed draws, tracks the active stencil polygon while excluding
stencil writes from the colour stream, and records colour-matrix composites
with their input draws. `mapBatchSlots` maps the resulting index stream
back to slots using the record's index counts in draw order. Both helpers
live in [batch-readback.ts](../packages/pixi/tests/batch-readback.ts), outside
the [package entry point](../packages/pixi/src/index.ts).

## Browser gates

The [Playwright configuration](../playwright.config.ts) discovers these
specs in both the Chromium and WebKit projects. The harnesses use Pixi WebGL
for batch readback.

- [direct-view.spec.ts](../packages/pixi/tests/direct-view.spec.ts) compares
  indexed submissions with the frame record and the per-slot renderer,
  compares pictures with CanvasRenderer and per-slot Pixi, and checks
  switch changes, named refusals, fallback, resource lifetime and context
  restoration. Ineligible optional samples are skipped. Context tests
  skip when `WEBGL_lose_context` is unavailable.
- [routing.spec.ts](../packages/pixi/tests/routing.spec.ts) checks clip, dark,
  skin and poser changes against a switch-off rig using children, batch
  readback and pictures. Its lifetime test checks repeated route flips and
  shared-page cleanup.
- [batch-readback.spec.ts](../packages/pixi/tests/batch-readback.spec.ts)
  checks the probe against per-slot child readback with planted defects and
  named refusals for unsupported Pixi internals.
- [direct-view-counters.spec.ts](../packages/pixi/tests/direct-view-counters.spec.ts)
  checks scene nodes, renderables, WebGL draw calls and buffer uploads.

Work on enabling the direct view by default is paused. Start with the
[status and follow-up list in #150](https://github.com/rig-c/adapters/issues/150#issuecomment-7472077147)
if a consumer reports a frame-budget problem.
