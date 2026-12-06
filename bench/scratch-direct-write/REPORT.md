STOP

# Direct-write Pixi measurement

Stop the direct-write proposal at the prototype. Spineboy exceeded 3.0× in all three published Play launches. Raptor on the pinned Play version crossed its 1.25× limit once. The scratch arm remains available to reproduce the result.

The prototype uses one view per rig. The current and plain-metadata arms retain their drawn-frame state. The prototype omits that work. Its deltas include the retention savings. A shipping measurement would need to restore the retained-frame contract.

Chromium builds all arms in the same page and uses one WebGL 2 renderer. Each launch rotates and reverses arm order. The gate measures median paired ratios using the staged official Pixi host time after explicit attachment vertex generation. GPU completion is included separately in completed-frame wall time. See [Protocol](PROTOCOL.md).

| Launch | Play | 1 min load before → after | spineboy ≤3.0× | raptor ≤1.25× |
| --- | --- | ---: | ---: | ---: |
| a1-published | 1.31.1 | 65.71 → 35.17 | 4.196 (over) | 0.961 (pass) |
| b1-pinned | 1.20.0 | 31.04 → 41.45 | 2.133 (pass) | 1.344 (over) |
| a2-published | 1.31.1 | 28.60 → 27.12 | 4.418 (over) | 1.121 (pass) |
| b2-pinned | 1.20.0 | 35.53 → 20.96 | 2.105 (pass) | 0.886 (pass) |
| a3-published | 1.31.1 | 13.16 → 23.00 | 4.318 (over) | 0.817 (pass) |
| b3-pinned | 1.20.0 | 17.70 → 21.12 | 2.067 (pass) | 0.916 (pass) |

## What the measurement changes

The issue's stage-subtraction hypothesis predicted completed-frame ratios near 1.4× for spineboy and 1.3× for raptor. The paired prototype produced the following ranges.

| Play | Rig | Direct / full official frame ratio, launch range | Direct / current, median of launch p50s | Direct / plain metadata, median of launch p50s |
| --- | --- | ---: | ---: | ---: |
| 1.31.1 | spineboy | 1.722–1.809× | 0.497× | 0.702× |
| 1.31.1 | raptor | 0.991–1.073× | 0.488× | 0.500× |
| 1.20.0 | spineboy | 1.430–1.433× | 0.601× | 0.586× |
| 1.20.0 | raptor | 1.045–1.181× | 0.552× | 0.548× |

The measured published spineboy fill stage took 1.580–2.495 ms across launches. The corresponding staged official Pixi render took 0.515–0.815 ms. On pinned Play, the spineboy fill took 0.503–0.588 ms. These observations locate the published spineboy cost in the adapter stage. Attribution inside that stage would require separate profiling.

Each arm submitted one draw per sampled frame. The WebGL counters showed 662,400 uploaded buffer bytes per frame for spineboy and 1,600,800 for raptor in every launch. The direct view matched the official scene-node count of 101 including the root. Current scene-node counts were 1,901 for spineboy and 3,701 for raptor.

The A/A readings and load accompany each launch below. These results apply to the two walk fixtures, Apple M4 WebGL, and the observed machine load. The pixel comparison uses one rendered frame per rig per launch. Position comparison reads the indexed position stream from the live WebGL draw buffers in a replay of all measured frame steps. Exact Float32 checksums are recorded separately from the component tolerance. The region sprite transform and the direct Float32 path can differ in their last bits.

## Drawing evidence across admitted launches

| Rig | Worst component error (px) | Worst shift-tolerant bad ratio | Worst content mismatch |
| --- | ---: | ---: | ---: |
| spineboy | 0.000061035 | 0.00002157 | 0.00001079 |
| raptor | 0.000061035 | 0.00000330 | 0.00000330 |

The position bar was 0.001 px. The repository pixel bar used a channel tolerance of 24, a bad ratio of 0.005 and a content mismatch of 0.015. The counter sample takes four frames after three untimed preparation frames, separately for each arm.

### Reproduce a launch

```sh
PA_OUT="$OUT" PA_N=100 PA_FRAMES=240 bun bench/scratch-direct-write/driver.mjs pair
python3 bench/scratch-direct-write/summarize.py "$RESULT_JSON"
```

Use Play 1.31.1 for the published launch and set `PA_PLAY` to the entry of Play 1.20.0 for the pinned launch. The raw JSON ties each launch to the Play entry SHA-256, GPU identity, full paired rows, draw buffer comparison, pixels and counter samples. Launch records are listed by SHA-256 below.

## a1-published

Raw SHA-256 `f40b11709a572926d61133ec32094b15fad4d3897302ad99f8fa987d237abbf4`

```text
play=1.31.1 n=100 frames=240 load=[65.71142578125, 52.45947265625, 35.919921875] -> [33.60546875, 42.2666015625, 34.7978515625] gpu={"isolated": true, "pixi": "8.22.0", "renderer": "ANGLE (Apple, ANGLE Metal Renderer: Apple M4, Unspecified Version)", "ua": "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) HeadlessChrome/151.0.7922.34 Safari/537.36", "vendor": "Google Inc. (Apple)", "webgl": "WebGL 2.0 (OpenGL ES 3.0 Chromium)"}
spineboy
off frame=3.985 adapter=0.000 host=1.860 afterPose=1.860 | update=1.837 pixi.render=1.860 gl.finish=0.015
off-staged frame=4.465 adapter=0.000 host=0.628 afterPose=0.628 | anim=1.105 world+constraints=0.918 glue=0.010 vertices=1.312 pixi.render=0.628 gl.finish=0.015
ours frame=15.067 adapter=8.462 host=1.545 afterPose=10.427 | advance=4.343 liveFrame=0.278 adapter.render=5.720 adapter.retain=2.003 pixi.render=1.545 gl.finish=0.020
ours-plain frame=10.790 adapter=3.997 host=1.540 afterPose=5.800 | advance=4.578 liveFrame=0.335 adapter.render=2.893 adapter.retain=0.518 pixi.render=1.540 gl.finish=0.020
direct frame=7.043 adapter=2.068 host=0.510 afterPose=2.640 | advance=4.065 liveFrame=0.265 adapter.fill=1.780 pixi.render=0.510 gl.finish=0.020
ours host-ratio=14.771 frame-ratio=3.598
ours-plain host-ratio=8.486 frame-ratio=2.573
direct host-ratio=4.196 STOP limit=3 frame-ratio=1.759
A/A ours host=16.05% frame=9.23%
A/A off host=2.27% frame=7.24%
A/A off-staged host=2.57% frame=3.27%
off nodes=101 renderables=100 GL=9 draws=1 uploadBytes=662400 triangles=34300 pipes={"batch.execute": 1, "batch.upload": 1, "spine.updateRenderable": 100, "spine.validateRenderable": 100}
off-staged nodes=101 renderables=100 GL=9 draws=1 uploadBytes=662400 triangles=34300 pipes={"batch.execute": 1, "batch.upload": 1, "spine.updateRenderable": 100, "spine.validateRenderable": 100}
ours nodes=1901 renderables=1800 GL=9 draws=1 uploadBytes=662400 triangles=34300 pipes={"batch.execute": 1, "batch.upload": 1, "mesh.updateRenderable": 800, "mesh.validateRenderable": 800, "sprite.updateRenderable": 1000}
ours-plain nodes=1901 renderables=1800 GL=9 draws=1 uploadBytes=662400 triangles=34300 pipes={"batch.execute": 1, "batch.upload": 1, "mesh.updateRenderable": 800, "mesh.validateRenderable": 800, "sprite.updateRenderable": 1000}
direct nodes=101 renderables=100 GL=9 draws=1 uploadBytes=662400 triangles=34300 pipes={"batch.execute": 1, "batch.upload": 1, "rigDirect.updateRenderable": 100, "rigDirect.validateRenderable": 100}
parity={"geometryPass": true, "pass": true, "pixelPass": true}
positions frames=240 floats=13248000 maxAbsPx=0.000061035 sample0Checksums={"current": 365744750, "direct": 614421036}
pixels bad=4 union=185418 badRatio=0.00002157 contentMismatch=0.00001079
raptor
off frame=8.930 adapter=0.000 host=5.458 afterPose=5.458 | update=3.322 pixi.render=5.458 gl.finish=0.020
off-staged frame=9.695 adapter=0.000 host=2.603 afterPose=2.603 | anim=2.220 world+constraints=1.350 glue=0.010 vertices=2.968 pixi.render=2.603 gl.finish=0.020
ours frame=19.625 adapter=7.315 host=4.430 afterPose=11.842 | advance=7.395 liveFrame=0.460 adapter.render=5.890 adapter.retain=0.742 pixi.render=4.430 gl.finish=0.025
ours-plain frame=19.767 adapter=7.707 host=4.027 afterPose=12.090 | advance=7.657 liveFrame=0.515 adapter.render=6.200 adapter.retain=0.767 pixi.render=4.027 gl.finish=0.020
direct frame=9.315 adapter=1.238 host=1.110 afterPose=2.447 | advance=6.575 liveFrame=0.447 adapter.fill=0.755 pixi.render=1.110 gl.finish=0.020
ours host-ratio=4.390 frame-ratio=2.157
ours-plain host-ratio=4.582 frame-ratio=2.199
direct host-ratio=0.961 PASS limit=1.25 frame-ratio=1.001
A/A ours host=7.24% frame=9.31%
A/A off host=0.32% frame=0.66%
A/A off-staged host=0.74% frame=4.48%
off nodes=101 renderables=100 GL=9 draws=1 uploadBytes=1600800 triangles=77600 pipes={"batch.execute": 1, "batch.upload": 1, "spine.updateRenderable": 100, "spine.validateRenderable": 100}
off-staged nodes=101 renderables=100 GL=9 draws=1 uploadBytes=1600800 triangles=77600 pipes={"batch.execute": 1, "batch.upload": 1, "spine.updateRenderable": 100, "spine.validateRenderable": 100}
ours nodes=3701 renderables=3600 GL=9 draws=1 uploadBytes=1600800 triangles=77600 pipes={"batch.execute": 1, "batch.upload": 1, "mesh.updateRenderable": 1500, "mesh.validateRenderable": 1500, "sprite.updateRenderable": 2100}
ours-plain nodes=3701 renderables=3600 GL=9 draws=1 uploadBytes=1600800 triangles=77600 pipes={"batch.execute": 1, "batch.upload": 1, "mesh.updateRenderable": 1500, "mesh.validateRenderable": 1500, "sprite.updateRenderable": 2100}
direct nodes=101 renderables=100 GL=9 draws=1 uploadBytes=1600800 triangles=77600 pipes={"batch.execute": 1, "batch.upload": 1, "rigDirect.updateRenderable": 100, "rigDirect.validateRenderable": 100}
parity={"geometryPass": true, "pass": true, "pixelPass": true}
positions frames=240 floats=32016000 maxAbsPx=0.000061035 sample0Checksums={"current": 3722725801, "direct": 278031789}
pixels bad=1 union=303021 badRatio=0.00000330 contentMismatch=0.00000330
```

## b1-pinned

Raw SHA-256 `9e03eee262b719494305ce7db1f62c91e614c6c95319a44d26d3277eb0786141`

```text
play=1.20.0 n=100 frames=240 load=[31.04150390625, 39.875, 34.404296875] -> [28.59716796875, 37.74609375, 34.896484375] gpu={"isolated": true, "pixi": "8.22.0", "renderer": "ANGLE (Apple, ANGLE Metal Renderer: Apple M4, Unspecified Version)", "ua": "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) HeadlessChrome/151.0.7922.34 Safari/537.36", "vendor": "Google Inc. (Apple)", "webgl": "WebGL 2.0 (OpenGL ES 3.0 Chromium)"}
spineboy
off frame=4.162 adapter=0.000 host=1.932 afterPose=1.932 | update=1.930 pixi.render=1.932 gl.finish=0.015
off-staged frame=4.742 adapter=0.000 host=0.670 afterPose=0.670 | anim=1.108 world+constraints=0.960 glue=0.015 vertices=1.312 pixi.render=0.670 gl.finish=0.020
ours frame=10.353 adapter=3.825 host=1.745 afterPose=5.927 | advance=4.400 liveFrame=0.290 adapter.render=2.827 adapter.retain=0.520 pixi.render=1.745 gl.finish=0.025
ours-plain frame=10.528 adapter=3.760 host=1.612 afterPose=5.700 | advance=4.397 liveFrame=0.297 adapter.render=2.750 adapter.retain=0.555 pixi.render=1.612 gl.finish=0.025
direct frame=6.165 adapter=0.900 host=0.490 afterPose=1.427 | advance=4.385 liveFrame=0.292 adapter.fill=0.588 pixi.render=0.490 gl.finish=0.020
ours host-ratio=7.829 frame-ratio=2.459
ours-plain host-ratio=7.537 frame-ratio=2.445
direct host-ratio=2.133 PASS limit=3 frame-ratio=1.431
A/A ours host=17.90% frame=15.74%
A/A off host=4.24% frame=4.15%
A/A off-staged host=2.68% frame=0.47%
off nodes=101 renderables=100 GL=9 draws=1 uploadBytes=662400 triangles=34300 pipes={"batch.execute": 1, "batch.upload": 1, "spine.updateRenderable": 100, "spine.validateRenderable": 100}
off-staged nodes=101 renderables=100 GL=9 draws=1 uploadBytes=662400 triangles=34300 pipes={"batch.execute": 1, "batch.upload": 1, "spine.updateRenderable": 100, "spine.validateRenderable": 100}
ours nodes=1901 renderables=1800 GL=9 draws=1 uploadBytes=662400 triangles=34300 pipes={"batch.execute": 1, "batch.upload": 1, "mesh.updateRenderable": 800, "mesh.validateRenderable": 800, "sprite.updateRenderable": 1000}
ours-plain nodes=1901 renderables=1800 GL=9 draws=1 uploadBytes=662400 triangles=34300 pipes={"batch.execute": 1, "batch.upload": 1, "mesh.updateRenderable": 800, "mesh.validateRenderable": 800, "sprite.updateRenderable": 1000}
direct nodes=101 renderables=100 GL=9 draws=1 uploadBytes=662400 triangles=34300 pipes={"batch.execute": 1, "batch.upload": 1, "rigDirect.updateRenderable": 100, "rigDirect.validateRenderable": 100}
parity={"geometryPass": true, "pass": true, "pixelPass": true}
positions frames=240 floats=13248000 maxAbsPx=0.000061035 sample0Checksums={"current": 365744750, "direct": 614421036}
pixels bad=4 union=185418 badRatio=0.00002157 contentMismatch=0.00001079
raptor
off frame=10.923 adapter=0.000 host=6.847 afterPose=6.847 | update=4.145 pixi.render=6.847 gl.finish=0.030
off-staged frame=10.970 adapter=0.000 host=3.298 afterPose=3.298 | anim=2.420 world+constraints=1.805 glue=0.020 vertices=3.845 pixi.render=3.298 gl.finish=0.030
ours frame=23.060 adapter=9.077 host=5.638 afterPose=14.548 | advance=8.820 liveFrame=0.843 adapter.render=7.175 adapter.retain=1.155 pixi.render=5.638 gl.finish=0.030
ours-plain frame=23.250 adapter=9.003 host=5.990 afterPose=14.628 | advance=8.923 liveFrame=0.960 adapter.render=7.317 adapter.retain=0.967 pixi.render=5.990 gl.finish=0.030
direct frame=12.735 adapter=2.595 host=1.895 afterPose=4.383 | advance=8.645 liveFrame=0.890 adapter.fill=1.727 pixi.render=1.895 gl.finish=0.030
ours host-ratio=4.675 frame-ratio=2.148
ours-plain host-ratio=4.670 frame-ratio=2.146
direct host-ratio=1.344 STOP limit=1.25 frame-ratio=1.181
A/A ours host=14.06% frame=13.29%
A/A off host=0.33% frame=0.01%
A/A off-staged host=0.34% frame=0.34%
off nodes=101 renderables=100 GL=9 draws=1 uploadBytes=1600800 triangles=77600 pipes={"batch.execute": 1, "batch.upload": 1, "spine.updateRenderable": 100, "spine.validateRenderable": 100}
off-staged nodes=101 renderables=100 GL=9 draws=1 uploadBytes=1600800 triangles=77600 pipes={"batch.execute": 1, "batch.upload": 1, "spine.updateRenderable": 100, "spine.validateRenderable": 100}
ours nodes=3701 renderables=3600 GL=9 draws=1 uploadBytes=1600800 triangles=77600 pipes={"batch.execute": 1, "batch.upload": 1, "mesh.updateRenderable": 1500, "mesh.validateRenderable": 1500, "sprite.updateRenderable": 2100}
ours-plain nodes=3701 renderables=3600 GL=9 draws=1 uploadBytes=1600800 triangles=77600 pipes={"batch.execute": 1, "batch.upload": 1, "mesh.updateRenderable": 1500, "mesh.validateRenderable": 1500, "sprite.updateRenderable": 2100}
direct nodes=101 renderables=100 GL=9 draws=1 uploadBytes=1600800 triangles=77600 pipes={"batch.execute": 1, "batch.upload": 1, "rigDirect.updateRenderable": 100, "rigDirect.validateRenderable": 100}
parity={"geometryPass": true, "pass": true, "pixelPass": true}
positions frames=240 floats=32016000 maxAbsPx=0.000061035 sample0Checksums={"current": 3722725801, "direct": 278031789}
pixels bad=1 union=303021 badRatio=0.00000330 contentMismatch=0.00000330
```

## a2-published

Raw SHA-256 `66728068fd1f3a2d5b2d8cd549848c0bdf3be999bb204cebf79468b06230db7a`

```text
play=1.31.1 n=100 frames=240 load=[28.59716796875, 37.74609375, 34.896484375] -> [38.10205078125, 37.14404296875, 35.03173828125] gpu={"isolated": true, "pixi": "8.22.0", "renderer": "ANGLE (Apple, ANGLE Metal Renderer: Apple M4, Unspecified Version)", "ua": "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) HeadlessChrome/151.0.7922.34 Safari/537.36", "vendor": "Google Inc. (Apple)", "webgl": "WebGL 2.0 (OpenGL ES 3.0 Chromium)"}
spineboy
off frame=5.013 adapter=0.000 host=2.672 afterPose=2.672 | update=2.295 pixi.render=2.672 gl.finish=0.020
off-staged frame=5.225 adapter=0.000 host=0.815 afterPose=0.815 | anim=1.455 world+constraints=1.137 glue=0.015 vertices=1.620 pixi.render=0.815 gl.finish=0.020
ours frame=17.090 adapter=9.820 host=2.045 afterPose=11.702 | advance=5.057 liveFrame=0.457 adapter.render=6.863 adapter.retain=2.470 pixi.render=2.045 gl.finish=0.025
ours-plain frame=12.165 adapter=4.617 host=2.170 afterPose=6.940 | advance=5.223 liveFrame=0.455 adapter.render=3.372 adapter.retain=0.658 pixi.render=2.170 gl.finish=0.025
direct frame=8.858 adapter=3.060 host=0.800 afterPose=3.913 | advance=4.923 liveFrame=0.555 adapter.fill=2.495 pixi.render=0.800 gl.finish=0.023
ours host-ratio=14.548 frame-ratio=3.439
ours-plain host-ratio=8.420 frame-ratio=2.495
direct host-ratio=4.418 STOP limit=3 frame-ratio=1.722
A/A ours host=13.97% frame=11.26%
A/A off host=1.53% frame=2.71%
A/A off-staged host=2.81% frame=0.22%
off nodes=101 renderables=100 GL=9 draws=1 uploadBytes=662400 triangles=34300 pipes={"batch.execute": 1, "batch.upload": 1, "spine.updateRenderable": 100, "spine.validateRenderable": 100}
off-staged nodes=101 renderables=100 GL=9 draws=1 uploadBytes=662400 triangles=34300 pipes={"batch.execute": 1, "batch.upload": 1, "spine.updateRenderable": 100, "spine.validateRenderable": 100}
ours nodes=1901 renderables=1800 GL=9 draws=1 uploadBytes=662400 triangles=34300 pipes={"batch.execute": 1, "batch.upload": 1, "mesh.updateRenderable": 800, "mesh.validateRenderable": 800, "sprite.updateRenderable": 1000}
ours-plain nodes=1901 renderables=1800 GL=9 draws=1 uploadBytes=662400 triangles=34300 pipes={"batch.execute": 1, "batch.upload": 1, "mesh.updateRenderable": 800, "mesh.validateRenderable": 800, "sprite.updateRenderable": 1000}
direct nodes=101 renderables=100 GL=9 draws=1 uploadBytes=662400 triangles=34300 pipes={"batch.execute": 1, "batch.upload": 1, "rigDirect.updateRenderable": 100, "rigDirect.validateRenderable": 100}
parity={"geometryPass": true, "pass": true, "pixelPass": true}
positions frames=240 floats=13248000 maxAbsPx=0.000061035 sample0Checksums={"current": 365744750, "direct": 614421036}
pixels bad=4 union=185418 badRatio=0.00002157 contentMismatch=0.00001079
raptor
off frame=10.957 adapter=0.000 host=6.913 afterPose=6.913 | update=4.105 pixi.render=6.913 gl.finish=0.025
off-staged frame=11.145 adapter=0.000 host=3.218 afterPose=3.218 | anim=2.508 world+constraints=1.550 glue=0.015 vertices=3.832 pixi.render=3.218 gl.finish=0.025
ours frame=23.548 adapter=9.317 host=5.763 afterPose=14.847 | advance=8.723 liveFrame=0.912 adapter.render=7.445 adapter.retain=1.040 pixi.render=5.763 gl.finish=0.025
ours-plain frame=22.798 adapter=9.197 host=5.338 afterPose=14.190 | advance=8.505 liveFrame=0.870 adapter.render=7.182 adapter.retain=1.005 pixi.render=5.338 gl.finish=0.025
direct frame=11.758 adapter=1.910 host=1.550 afterPose=3.510 | advance=8.138 liveFrame=0.855 adapter.fill=1.108 pixi.render=1.550 gl.finish=0.025
ours host-ratio=4.378 frame-ratio=2.159
ours-plain host-ratio=4.373 frame-ratio=2.044
direct host-ratio=1.121 PASS limit=1.25 frame-ratio=1.073
A/A ours host=3.15% frame=5.03%
A/A off host=5.00% frame=4.07%
A/A off-staged host=2.45% frame=3.06%
off nodes=101 renderables=100 GL=9 draws=1 uploadBytes=1600800 triangles=77600 pipes={"batch.execute": 1, "batch.upload": 1, "spine.updateRenderable": 100, "spine.validateRenderable": 100}
off-staged nodes=101 renderables=100 GL=9 draws=1 uploadBytes=1600800 triangles=77600 pipes={"batch.execute": 1, "batch.upload": 1, "spine.updateRenderable": 100, "spine.validateRenderable": 100}
ours nodes=3701 renderables=3600 GL=9 draws=1 uploadBytes=1600800 triangles=77600 pipes={"batch.execute": 1, "batch.upload": 1, "mesh.updateRenderable": 1500, "mesh.validateRenderable": 1500, "sprite.updateRenderable": 2100}
ours-plain nodes=3701 renderables=3600 GL=9 draws=1 uploadBytes=1600800 triangles=77600 pipes={"batch.execute": 1, "batch.upload": 1, "mesh.updateRenderable": 1500, "mesh.validateRenderable": 1500, "sprite.updateRenderable": 2100}
direct nodes=101 renderables=100 GL=9 draws=1 uploadBytes=1600800 triangles=77600 pipes={"batch.execute": 1, "batch.upload": 1, "rigDirect.updateRenderable": 100, "rigDirect.validateRenderable": 100}
parity={"geometryPass": true, "pass": true, "pixelPass": true}
positions frames=240 floats=32016000 maxAbsPx=0.000061035 sample0Checksums={"current": 3722725801, "direct": 278031789}
pixels bad=1 union=303021 badRatio=0.00000330 contentMismatch=0.00000330
```

## b2-pinned

Raw SHA-256 `b18d87554830b22a528cdaa5e04ea16adec68c5317d1569b4df80f092a0e1776`

```text
play=1.20.0 n=100 frames=240 load=[35.53125, 36.626953125, 34.861328125] -> [13.78271484375, 27.4296875, 31.421875] gpu={"isolated": true, "pixi": "8.22.0", "renderer": "ANGLE (Apple, ANGLE Metal Renderer: Apple M4, Unspecified Version)", "ua": "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) HeadlessChrome/151.0.7922.34 Safari/537.36", "vendor": "Google Inc. (Apple)", "webgl": "WebGL 2.0 (OpenGL ES 3.0 Chromium)"}
spineboy
off frame=3.338 adapter=0.000 host=1.658 afterPose=1.658 | update=1.635 pixi.render=1.658 gl.finish=0.010
off-staged frame=3.677 adapter=0.000 host=0.540 afterPose=0.540 | anim=1.007 world+constraints=0.850 glue=0.010 vertices=1.140 pixi.render=0.540 gl.finish=0.010
ours frame=8.247 adapter=2.960 host=1.325 afterPose=4.378 | advance=3.628 liveFrame=0.195 adapter.render=2.317 adapter.retain=0.410 pixi.render=1.325 gl.finish=0.020
ours-plain frame=8.335 adapter=2.935 host=1.360 afterPose=4.340 | advance=3.767 liveFrame=0.205 adapter.render=2.235 adapter.retain=0.415 pixi.render=1.360 gl.finish=0.020
direct frame=4.865 adapter=0.720 host=0.412 afterPose=1.155 | advance=3.655 liveFrame=0.205 adapter.fill=0.503 pixi.render=0.412 gl.finish=0.015
ours host-ratio=8.000 frame-ratio=2.392
ours-plain host-ratio=7.914 frame-ratio=2.440
direct host-ratio=2.105 PASS limit=3 frame-ratio=1.430
A/A ours host=13.47% frame=7.10%
A/A off host=1.42% frame=5.32%
A/A off-staged host=3.09% frame=3.79%
off nodes=101 renderables=100 GL=9 draws=1 uploadBytes=662400 triangles=34300 pipes={"batch.execute": 1, "batch.upload": 1, "spine.updateRenderable": 100, "spine.validateRenderable": 100}
off-staged nodes=101 renderables=100 GL=9 draws=1 uploadBytes=662400 triangles=34300 pipes={"batch.execute": 1, "batch.upload": 1, "spine.updateRenderable": 100, "spine.validateRenderable": 100}
ours nodes=1901 renderables=1800 GL=9 draws=1 uploadBytes=662400 triangles=34300 pipes={"batch.execute": 1, "batch.upload": 1, "mesh.updateRenderable": 800, "mesh.validateRenderable": 800, "sprite.updateRenderable": 1000}
ours-plain nodes=1901 renderables=1800 GL=9 draws=1 uploadBytes=662400 triangles=34300 pipes={"batch.execute": 1, "batch.upload": 1, "mesh.updateRenderable": 800, "mesh.validateRenderable": 800, "sprite.updateRenderable": 1000}
direct nodes=101 renderables=100 GL=9 draws=1 uploadBytes=662400 triangles=34300 pipes={"batch.execute": 1, "batch.upload": 1, "rigDirect.updateRenderable": 100, "rigDirect.validateRenderable": 100}
parity={"geometryPass": true, "pass": true, "pixelPass": true}
positions frames=240 floats=13248000 maxAbsPx=0.000061035 sample0Checksums={"current": 365744750, "direct": 614421036}
pixels bad=4 union=185418 badRatio=0.00002157 contentMismatch=0.00001079
raptor
off frame=7.298 adapter=0.000 host=4.762 afterPose=4.762 | update=2.547 pixi.render=4.762 gl.finish=0.015
off-staged frame=7.280 adapter=0.000 host=2.403 afterPose=2.403 | anim=1.585 world+constraints=1.012 glue=0.010 vertices=2.290 pixi.render=2.403 gl.finish=0.015
ours frame=12.707 adapter=4.398 host=2.820 afterPose=7.255 | advance=5.340 liveFrame=0.260 adapter.render=3.660 adapter.retain=0.450 pixi.render=2.820 gl.finish=0.020
ours-plain frame=14.025 adapter=5.007 host=3.155 afterPose=8.212 | advance=5.750 liveFrame=0.315 adapter.render=4.130 adapter.retain=0.535 pixi.render=3.155 gl.finish=0.020
direct frame=7.590 adapter=1.130 host=0.950 afterPose=2.100 | advance=5.452 liveFrame=0.285 adapter.fill=0.832 pixi.render=0.950 gl.finish=0.015
ours host-ratio=3.088 frame-ratio=1.754
ours-plain host-ratio=3.462 frame-ratio=1.929
direct host-ratio=0.886 PASS limit=1.25 frame-ratio=1.045
A/A ours host=12.91% frame=9.39%
A/A off host=0.46% frame=0.84%
A/A off-staged host=0.44% frame=1.21%
off nodes=101 renderables=100 GL=9 draws=1 uploadBytes=1600800 triangles=77600 pipes={"batch.execute": 1, "batch.upload": 1, "spine.updateRenderable": 100, "spine.validateRenderable": 100}
off-staged nodes=101 renderables=100 GL=9 draws=1 uploadBytes=1600800 triangles=77600 pipes={"batch.execute": 1, "batch.upload": 1, "spine.updateRenderable": 100, "spine.validateRenderable": 100}
ours nodes=3701 renderables=3600 GL=9 draws=1 uploadBytes=1600800 triangles=77600 pipes={"batch.execute": 1, "batch.upload": 1, "mesh.updateRenderable": 1500, "mesh.validateRenderable": 1500, "sprite.updateRenderable": 2100}
ours-plain nodes=3701 renderables=3600 GL=9 draws=1 uploadBytes=1600800 triangles=77600 pipes={"batch.execute": 1, "batch.upload": 1, "mesh.updateRenderable": 1500, "mesh.validateRenderable": 1500, "sprite.updateRenderable": 2100}
direct nodes=101 renderables=100 GL=9 draws=1 uploadBytes=1600800 triangles=77600 pipes={"batch.execute": 1, "batch.upload": 1, "rigDirect.updateRenderable": 100, "rigDirect.validateRenderable": 100}
parity={"geometryPass": true, "pass": true, "pixelPass": true}
positions frames=240 floats=32016000 maxAbsPx=0.000061035 sample0Checksums={"current": 3722725801, "direct": 278031789}
pixels bad=1 union=303021 badRatio=0.00000330 contentMismatch=0.00000330
```

## a3-published

Raw SHA-256 `6edb3fbba4ffb94d72ecc1201508f18c0d0775d762dc2772f45caa39727de06c`

```text
play=1.31.1 n=100 frames=240 load=[13.1591796875, 27.07373046875, 31.2724609375] -> [17.69970703125, 23.66357421875, 29.04931640625] gpu={"isolated": true, "pixi": "8.22.0", "renderer": "ANGLE (Apple, ANGLE Metal Renderer: Apple M4, Unspecified Version)", "ua": "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) HeadlessChrome/151.0.7922.34 Safari/537.36", "vendor": "Google Inc. (Apple)", "webgl": "WebGL 2.0 (OpenGL ES 3.0 Chromium)"}
spineboy
off frame=3.207 adapter=0.000 host=1.602 afterPose=1.602 | update=1.575 pixi.render=1.602 gl.finish=0.010
off-staged frame=3.517 adapter=0.000 host=0.515 afterPose=0.515 | anim=0.980 world+constraints=0.810 glue=0.010 vertices=1.115 pixi.render=0.515 gl.finish=0.010
ours frame=11.997 adapter=6.828 host=1.340 afterPose=8.213 | advance=3.640 liveFrame=0.235 adapter.render=4.970 adapter.retain=1.562 pixi.render=1.340 gl.finish=0.020
ours-plain frame=8.450 adapter=3.180 host=1.285 afterPose=4.503 | advance=3.778 liveFrame=0.245 adapter.render=2.448 adapter.retain=0.450 pixi.render=1.285 gl.finish=0.015
direct frame=5.880 adapter=1.802 host=0.445 afterPose=2.280 | advance=3.587 liveFrame=0.220 adapter.fill=1.580 pixi.render=0.445 gl.finish=0.015
ours host-ratio=15.726 frame-ratio=3.703
ours-plain host-ratio=8.529 frame-ratio=2.597
direct host-ratio=4.318 STOP limit=3 frame-ratio=1.809
A/A ours host=15.95% frame=6.05%
A/A off host=1.14% frame=0.60%
A/A off-staged host=2.25% frame=5.77%
off nodes=101 renderables=100 GL=9 draws=1 uploadBytes=662400 triangles=34300 pipes={"batch.execute": 1, "batch.upload": 1, "spine.updateRenderable": 100, "spine.validateRenderable": 100}
off-staged nodes=101 renderables=100 GL=9 draws=1 uploadBytes=662400 triangles=34300 pipes={"batch.execute": 1, "batch.upload": 1, "spine.updateRenderable": 100, "spine.validateRenderable": 100}
ours nodes=1901 renderables=1800 GL=9 draws=1 uploadBytes=662400 triangles=34300 pipes={"batch.execute": 1, "batch.upload": 1, "mesh.updateRenderable": 800, "mesh.validateRenderable": 800, "sprite.updateRenderable": 1000}
ours-plain nodes=1901 renderables=1800 GL=9 draws=1 uploadBytes=662400 triangles=34300 pipes={"batch.execute": 1, "batch.upload": 1, "mesh.updateRenderable": 800, "mesh.validateRenderable": 800, "sprite.updateRenderable": 1000}
direct nodes=101 renderables=100 GL=9 draws=1 uploadBytes=662400 triangles=34300 pipes={"batch.execute": 1, "batch.upload": 1, "rigDirect.updateRenderable": 100, "rigDirect.validateRenderable": 100}
parity={"geometryPass": true, "pass": true, "pixelPass": true}
positions frames=240 floats=13248000 maxAbsPx=0.000061035 sample0Checksums={"current": 365744750, "direct": 614421036}
pixels bad=4 union=185418 badRatio=0.00002157 contentMismatch=0.00001079
raptor
off frame=7.855 adapter=0.000 host=4.887 afterPose=4.887 | update=2.863 pixi.render=4.887 gl.finish=0.017
off-staged frame=8.027 adapter=0.000 host=2.507 afterPose=2.507 | anim=1.825 world+constraints=1.108 glue=0.010 vertices=2.380 pixi.render=2.507 gl.finish=0.020
ours frame=16.035 adapter=5.922 host=3.440 afterPose=9.715 | advance=6.210 liveFrame=0.400 adapter.render=4.822 adapter.retain=0.645 pixi.render=3.440 gl.finish=0.020
ours-plain frame=15.725 adapter=5.825 host=3.395 afterPose=9.437 | advance=6.020 liveFrame=0.420 adapter.render=4.717 adapter.retain=0.657 pixi.render=3.395 gl.finish=0.020
direct frame=7.648 adapter=1.030 host=0.945 afterPose=1.990 | advance=5.610 liveFrame=0.365 adapter.fill=0.667 pixi.render=0.945 gl.finish=0.020
ours host-ratio=3.858 frame-ratio=2.028
ours-plain host-ratio=3.775 frame-ratio=2.020
direct host-ratio=0.817 PASS limit=1.25 frame-ratio=0.991
A/A ours host=2.00% frame=4.00%
A/A off host=2.26% frame=1.31%
A/A off-staged host=1.94% frame=0.20%
off nodes=101 renderables=100 GL=9 draws=1 uploadBytes=1600800 triangles=77600 pipes={"batch.execute": 1, "batch.upload": 1, "spine.updateRenderable": 100, "spine.validateRenderable": 100}
off-staged nodes=101 renderables=100 GL=9 draws=1 uploadBytes=1600800 triangles=77600 pipes={"batch.execute": 1, "batch.upload": 1, "spine.updateRenderable": 100, "spine.validateRenderable": 100}
ours nodes=3701 renderables=3600 GL=9 draws=1 uploadBytes=1600800 triangles=77600 pipes={"batch.execute": 1, "batch.upload": 1, "mesh.updateRenderable": 1500, "mesh.validateRenderable": 1500, "sprite.updateRenderable": 2100}
ours-plain nodes=3701 renderables=3600 GL=9 draws=1 uploadBytes=1600800 triangles=77600 pipes={"batch.execute": 1, "batch.upload": 1, "mesh.updateRenderable": 1500, "mesh.validateRenderable": 1500, "sprite.updateRenderable": 2100}
direct nodes=101 renderables=100 GL=9 draws=1 uploadBytes=1600800 triangles=77600 pipes={"batch.execute": 1, "batch.upload": 1, "rigDirect.updateRenderable": 100, "rigDirect.validateRenderable": 100}
parity={"geometryPass": true, "pass": true, "pixelPass": true}
positions frames=240 floats=32016000 maxAbsPx=0.000061035 sample0Checksums={"current": 3722725801, "direct": 278031789}
pixels bad=1 union=303021 badRatio=0.00000330 contentMismatch=0.00000330
```

## b3-pinned

Raw SHA-256 `bd92c84f4e6baad881d9b68a447e6069681fae56c29aaf6dc775c7e2220eeefb`

```text
play=1.20.0 n=100 frames=240 load=[17.69970703125, 23.66357421875, 29.04931640625] -> [22.57568359375, 22.6259765625, 27.6162109375] gpu={"isolated": true, "pixi": "8.22.0", "renderer": "ANGLE (Apple, ANGLE Metal Renderer: Apple M4, Unspecified Version)", "ua": "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) HeadlessChrome/151.0.7922.34 Safari/537.36", "vendor": "Google Inc. (Apple)", "webgl": "WebGL 2.0 (OpenGL ES 3.0 Chromium)"}
spineboy
off frame=4.260 adapter=0.000 host=2.020 afterPose=2.020 | update=1.910 pixi.render=2.020 gl.finish=0.015
off-staged frame=4.670 adapter=0.000 host=0.645 afterPose=0.645 | anim=1.202 world+constraints=0.993 glue=0.010 vertices=1.325 pixi.render=0.645 gl.finish=0.015
ours frame=10.005 adapter=3.617 host=1.575 afterPose=5.465 | advance=4.450 liveFrame=0.290 adapter.render=2.693 adapter.retain=0.480 pixi.render=1.575 gl.finish=0.020
ours-plain frame=10.665 adapter=3.930 host=1.940 afterPose=5.965 | advance=4.675 liveFrame=0.308 adapter.render=2.955 adapter.retain=0.517 pixi.render=1.940 gl.finish=0.020
direct frame=6.095 adapter=0.860 host=0.495 afterPose=1.400 | advance=4.435 liveFrame=0.282 adapter.fill=0.545 pixi.render=0.495 gl.finish=0.020
ours host-ratio=7.486 frame-ratio=2.442
ours-plain host-ratio=8.098 frame-ratio=2.468
direct host-ratio=2.067 PASS limit=3 frame-ratio=1.433
A/A ours host=20.56% frame=13.37%
A/A off host=3.88% frame=4.78%
A/A off-staged host=0.00% frame=1.53%
off nodes=101 renderables=100 GL=9 draws=1 uploadBytes=662400 triangles=34300 pipes={"batch.execute": 1, "batch.upload": 1, "spine.updateRenderable": 100, "spine.validateRenderable": 100}
off-staged nodes=101 renderables=100 GL=9 draws=1 uploadBytes=662400 triangles=34300 pipes={"batch.execute": 1, "batch.upload": 1, "spine.updateRenderable": 100, "spine.validateRenderable": 100}
ours nodes=1901 renderables=1800 GL=9 draws=1 uploadBytes=662400 triangles=34300 pipes={"batch.execute": 1, "batch.upload": 1, "mesh.updateRenderable": 800, "mesh.validateRenderable": 800, "sprite.updateRenderable": 1000}
ours-plain nodes=1901 renderables=1800 GL=9 draws=1 uploadBytes=662400 triangles=34300 pipes={"batch.execute": 1, "batch.upload": 1, "mesh.updateRenderable": 800, "mesh.validateRenderable": 800, "sprite.updateRenderable": 1000}
direct nodes=101 renderables=100 GL=9 draws=1 uploadBytes=662400 triangles=34300 pipes={"batch.execute": 1, "batch.upload": 1, "rigDirect.updateRenderable": 100, "rigDirect.validateRenderable": 100}
parity={"geometryPass": true, "pass": true, "pixelPass": true}
positions frames=240 floats=13248000 maxAbsPx=0.000061035 sample0Checksums={"current": 365744750, "direct": 614421036}
pixels bad=4 union=185418 badRatio=0.00002157 contentMismatch=0.00001079
raptor
off frame=8.865 adapter=0.000 host=5.290 afterPose=5.290 | update=3.332 pixi.render=5.290 gl.finish=0.020
off-staged frame=8.628 adapter=0.000 host=2.560 afterPose=2.560 | anim=2.152 world+constraints=1.175 glue=0.010 vertices=2.550 pixi.render=2.560 gl.finish=0.020
ours frame=16.983 adapter=5.955 host=3.975 afterPose=9.880 | advance=6.985 liveFrame=0.380 adapter.render=4.845 adapter.retain=0.590 pixi.render=3.975 gl.finish=0.020
ours-plain frame=15.793 adapter=5.463 host=3.650 afterPose=9.285 | advance=6.213 liveFrame=0.365 adapter.render=4.450 adapter.retain=0.575 pixi.render=3.650 gl.finish=0.020
direct frame=9.368 adapter=1.210 host=1.070 afterPose=2.320 | advance=6.787 liveFrame=0.385 adapter.fill=0.805 pixi.render=1.070 gl.finish=0.020
ours host-ratio=3.832 frame-ratio=1.954
ours-plain host-ratio=3.564 frame-ratio=1.829
direct host-ratio=0.916 PASS limit=1.25 frame-ratio=1.073
A/A ours host=12.97% frame=14.53%
A/A off host=0.32% frame=0.22%
A/A off-staged host=3.07% frame=0.37%
off nodes=101 renderables=100 GL=9 draws=1 uploadBytes=1600800 triangles=77600 pipes={"batch.execute": 1, "batch.upload": 1, "spine.updateRenderable": 100, "spine.validateRenderable": 100}
off-staged nodes=101 renderables=100 GL=9 draws=1 uploadBytes=1600800 triangles=77600 pipes={"batch.execute": 1, "batch.upload": 1, "spine.updateRenderable": 100, "spine.validateRenderable": 100}
ours nodes=3701 renderables=3600 GL=9 draws=1 uploadBytes=1600800 triangles=77600 pipes={"batch.execute": 1, "batch.upload": 1, "mesh.updateRenderable": 1500, "mesh.validateRenderable": 1500, "sprite.updateRenderable": 2100}
ours-plain nodes=3701 renderables=3600 GL=9 draws=1 uploadBytes=1600800 triangles=77600 pipes={"batch.execute": 1, "batch.upload": 1, "mesh.updateRenderable": 1500, "mesh.validateRenderable": 1500, "sprite.updateRenderable": 2100}
direct nodes=101 renderables=100 GL=9 draws=1 uploadBytes=1600800 triangles=77600 pipes={"batch.execute": 1, "batch.upload": 1, "rigDirect.updateRenderable": 100, "rigDirect.validateRenderable": 100}
parity={"geometryPass": true, "pass": true, "pixelPass": true}
positions frames=240 floats=32016000 maxAbsPx=0.000061035 sample0Checksums={"current": 3722725801, "direct": 278031789}
pixels bad=1 union=303021 badRatio=0.00000330 contentMismatch=0.00000330
```

## Negative controls

Command for each row uses `PA_OUT="$OUT" PA_N=4 PA_FRAMES=5 PA_CONTROL="$CONTROL" bun bench/scratch-direct-write/driver.mjs correctness` with Play 1.31.1.

| Control | Exit | Geometry on both rigs | Pixel bad ratio for spineboy / raptor |
| --- | ---: | --- | ---: |
| `drop-view` | 1 | Refused with `PA_READBACK_INDEX_COUNT` | 0.28399 / 0.30325 |
| `shift-views` | 1 | Refused an 8 px submitted position shift | 0.45483 / 0.42217 |

The initial scratch launcher scanned unrelated entry points and hit unresolved dependency errors. It timed out before drawing. Restricting dependency discovery to the scratch entry and resolving physical package paths fixed the launcher. All admitted timings and both controls used the repaired instrument.

## Follow-up with the Play #325 candidate

The published STOP above stands. The follow-up uses the same instrument at `690a11604b4490dce8055b069f15fdf819b545dc`, the same fixture manifest, Pixi 8.22.0, Spine Pixi 4.3.13, and Chromium 151.0.7922.34 on Apple M4 WebGL. The candidate is the read-only Play 1.31.1 build from `5e1e277f36d1c9687fa339273d90cbc91fa58c2b`. Its executable `_play-runtime.js` SHA-256 is `43c8bd3b25128745a894e7df84fa2aa1848ea01d052214a3815a00b77bf6ce0d`. The ESM entry wrapper has the same hash as the published build. The executable runtime hash identifies the changed payload.

The checkout advanced to `ea9582689ff4831433974a095ce34165e54354ba` after the first candidate launch. The first attempt at the second candidate launch stopped before Chromium because the checkout HEAD had advanced. The ESM wrapper and executable runtime at the supplied path matched their first-launch SHA-256 digests. The two later launches verified those same bytes before and after execution. The candidate was served without a rebuild.

Run `PA_OUT="$OUT" PA_N=100 PA_FRAMES=240 PA_PLAY="$PLAY_ENTRY" bun bench/scratch-direct-write/driver.mjs pair` with the candidate entry for the three candidate launches and the Play 1.20.0 entry for the pinned repeat. The pinned repeat targeted raptor. The unchanged driver also emits the paired spineboy measurement. Frame ratios use paired completed-frame wall times. The kill ratio uses the existing staged official host denominator.

Each follow-up launch started below 10 on the one-minute load average. Load could rise during a launch. The readings below show the changes during timing.

| Launch | Rig | Launch load before → after timing | Rig load before → after timing | Kill ratio | Direct / full official frame | Direct / current frame | Direct / plain frame | Direct fill p50 (ms) | Staged official host p50 (ms) | Current retain p50 (ms) |
| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| c1-candidate | spineboy | 4.54 → 37.65 | 4.54 → 4.18 | 2.599× (pass) | 1.598× | 0.591× | 0.594× | 0.370 | 0.238 | 0.265 |
| c1-candidate | raptor | 4.54 → 37.65 | 4.18 → 37.65 | 0.992× (pass) | 1.106× | 0.526× | 0.548× | 0.675 | 1.560 | 0.490 |
| b4-pinned | spineboy | 7.23 → 6.25 | 7.23 → 6.84 | 1.979× (pass) | 1.378× | 0.609× | 0.592× | 0.430 | 0.472 | 0.342 |
| b4-pinned | raptor | 7.23 → 6.25 | 6.84 → 6.25 | 0.835× (pass) | 1.042× | 0.578× | 0.537× | 0.740 | 2.218 | 0.465 |
| c2-candidate | spineboy | 4.23 → 3.80 | 4.23 → 3.88 | 2.350× (pass) | 1.498× | 0.588× | 0.595× | 0.435 | 0.382 | 0.315 |
| c2-candidate | raptor | 4.23 → 3.80 | 3.88 → 3.80 | 0.777× (pass) | 1.107× | 0.544× | 0.541× | 0.443 | 1.525 | 0.305 |
| c3-candidate | spineboy | 3.24 → 4.10 | 3.24 → 3.23 | 2.308× (pass) | 1.487× | 0.594× | 0.600× | 0.440 | 0.390 | 0.330 |
| c3-candidate | raptor | 3.24 → 4.10 | 3.23 → 4.10 | 0.830× (pass) | 0.910× | 0.549× | 0.545× | 0.540 | 1.670 | 0.400 |

| Launch | Rig | A/A host floor (current / full official / staged official) | Position max error (px) | Pixel bad ratio | Pixel content mismatch |
| --- | --- | ---: | ---: | ---: | ---: |
| c1-candidate | spineboy | 7.36%/2.68%/4.50% | 0.000061035 | 0.00002157 | 0.00001079 |
| c1-candidate | raptor | 8.73%/0.92%/3.15% | 0.000061035 | 0.00000330 | 0.00000330 |
| b4-pinned | spineboy | 17.21%/2.96%/3.24% | 0.000061035 | 0.00002157 | 0.00001079 |
| b4-pinned | raptor | 9.22%/0.36%/2.25% | 0.000061035 | 0.00000330 | 0.00000330 |
| c2-candidate | spineboy | 3.25%/5.81%/2.27% | 0.000061035 | 0.00002157 | 0.00001079 |
| c2-candidate | raptor | 11.73%/1.19%/6.02% | 0.000061035 | 0.00000330 | 0.00000330 |
| c3-candidate | spineboy | 1.01%/1.29%/1.83% | 0.000061035 | 0.00002157 | 0.00001079 |
| c3-candidate | raptor | 4.28%/0.64%/0.00% | 0.000061035 | 0.00000330 | 0.00000330 |

| Play input | Rig | Kill ratio range | Verdict by the original limit |
| --- | --- | ---: | --- |
| Published 1.31.1 | spineboy | 4.196–4.418× | 0/3 met the limit |
| Published 1.31.1 | raptor | 0.817–1.121× | 3/3 met the limit |
| Pinned 1.20.0 | spineboy | 1.979–2.133× | 4/4 met the limit |
| Pinned 1.20.0 | raptor | 0.835–1.344× | 3/4 met the limit |
| #325 candidate | spineboy | 2.308–2.599× | 3/3 met the limit |
| #325 candidate | raptor | 0.777–0.992× | 3/3 met the limit |

The pinned recheck provides another observation under the recorded load. The load varied between launches, so these data alone do not isolate load as the cause of the first pinned raptor miss.

| Launch | Raw JSON SHA-256 | Active launch time (s) |
| --- | --- | ---: |
| c1-candidate | `2c0f9d70bea89b67c3934c2d5b48fb3596bcab4059349de497b77b51a944efa8` | 123 |
| b4-pinned | `d735580063bd57a49a6de04f0c74925e4abf745b931619195eb54cbea8814c36` | 124 |
| c2-candidate | `a80665e53756de16fea8c49d4062635c641ea52997bb9d07b1e6fa4a71fb05be` | 91 |
| c3-candidate | `904181d16a164a116f26269366dde507e13688c9049942fd9fd585e140a81f8a` | 103 |
