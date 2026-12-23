<p align="center">
  <img src="https://raw.githubusercontent.com/rig-c/adapters/main/packages/pixi/assets/banner.svg" alt="@rig-c/pixi — PixiJS 8 adapter for rig-c model documents, posed through @rig-c/play" width="100%" />
</p>

<p align="center">
  <a href="https://www.npmjs.com/package/@rig-c/pixi"><img src="https://img.shields.io/npm/v/@rig-c/pixi.svg?style=flat-square&color=FF6B4A" alt="npm version" /></a>
  <a href="https://www.npmjs.com/package/@rig-c/pixi"><img src="https://img.shields.io/npm/dm/@rig-c/pixi.svg?style=flat-square&color=EC4899" alt="npm downloads" /></a>
  <a href="https://github.com/rig-c/adapters/blob/main/LICENSE"><img src="https://img.shields.io/badge/license-MIT-38BDF8.svg?style=flat-square" alt="license" /></a>
</p>

# @rig-c/pixi

PixiJS 8 adapter for rig-c model documents, posed through @rig-c/play. MIT.
No Spine runtime. The 0.x API may change before 1.0.
Requires `@rig-c/play >=1.20.0 <2` for its public live-frame contract.

## Install

```sh
npm install @rig-c/pixi pixi.js @rig-c/play
```

## Minimal usage

```ts
import { loadModel } from '@rig-c/play';
import { Application } from 'pixi.js';
import { PixiRig } from '@rig-c/pixi';

const app = new Application();
await app.init({ width: 800, height: 600 });
document.body.appendChild(app.canvas);
const assets = await loadModel({ modelUrl: '/rigs/walk/skeleton.model.json' });
const rig = new PixiRig(assets, { ticker: app.ticker });
rig.play('walk');
app.stage.addChild(rig);
// On removal: app.stage.removeChild(rig); rig.destroy(); assets.dispose();
```

Use the animation name present in your model document. `PixiRig` is a Pixi
`Container`; it exposes the player's play/queue/seek/skin, events, bone and bounds
API and owns the renderer's resources. `PixiRenderer` draws a supplied `PosedFrame`
or `LiveFrame`
when you need to own the player separately. Both `@rig-c/pixi` and
`@rig-c/pixi/pixi` export the same implementation, with TypeScript declarations.

`advance()` and ticker updates consume the player's lease synchronously and
update existing Pixi geometry buffers by index. `liveFrameChecks` forwards to
play; leave it omitted for the development diagnostic default, or explicitly
set `false` when measuring production. `poser: 'oracle'` selects the reference
poser. Clipping, dark tint, blend, page alpha mode and draw order are preserved.

`draw()` still returns a detached `PosedFrame`; `drawnFrame()` returns the last
draw, including after direct mutations of `rig.player`. Runtime updates retain
the last drawn numbers in reusable Float64 buffers and materialize the record
only when requested. The first occurrence of a runtime attachment obtains a
real snapshot for metadata the adapter does not read from the lease (`z` and
mesh `sequence`).
Steady updates of known attachments do not request snapshots. The oracle path
keeps its snapshot fallback; no allocation-free claim covers that path.

For separately timed pose and draw stages, advance `rig.player`, acquire its
current `liveFrame()`, then call `rig.renderFrame(frame)` before any further
player mutation. This includes the cost of preserving the last-drawn values.

## Several tracks

A second track needs no switch: play the layer on it.

```ts
const rig = new PixiRig(assets, { ticker: app.ticker, tracks: true });
rig.play('idle');
rig.clear(1);                               // an empty entry for the layer to fade in from
rig.play('smile', { track: 1, mix: 0.2 });
rig.setAlpha(1, 0.6);                       // the weight of track 1's current entry, 0 to 1
rig.entry(1);                               // what track 1 plays, or null
rig.clear(1, { mix: 0.2 });                 // fade the layer out
```

`mix` fades from the entry being replaced. On a track that never held an entry
there is none, so the layer appears at full weight. To fade it in, `clear` the
track right before the `play`, with no `advance` or tick between them.

`rig.composed` is a state, not a capability: it is `false` until the first
composing call (a mix, another track, a queue, a clear, a weight), or until the
first `play` under `tracks: true`.

Without `tracks: true`, that first composing call replays the time track 0 has
already played, which is one long frame on a rig that idled a while. With it,
nothing is replayed. The cost is that the rig leaves the single-track path from
its first `play` and is posed by the reference poser rather than the runtime
one, so set it only on rigs that will layer.

`rig.adjust` is called once per pose, after the animation's timelines and before
the world transforms, constraints and physics. The bone locals it reads are
what the tracks posed, so add to or multiply them to combine your own value with
the animated one; assigning replaces it. A write lasts one pose.

Keep `skeleton.model.json` and the image pages emitted by `rigc build` together.
See [`packages/pixi` in the repository](https://github.com/rig-c/adapters/tree/main/packages/pixi) for the demo, parity tests
and adding another host.
The router skill for an agent is [`skills/rig-pixi/SKILL.md`](skills/rig-pixi/SKILL.md).
