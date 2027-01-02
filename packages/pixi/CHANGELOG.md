# Changelog

## [0.3.2](https://github.com/rig-c/adapters/compare/pixi-v0.3.1...pixi-v0.3.2) (2027-01-02)


### Performance Improvements

* **pixi:** trim per-slot region reuse, ObservablePoint writes, and submitSlots hot loops ([#225](https://github.com/rig-c/adapters/pull/225)) ([28a6df9](https://github.com/rig-c/adapters/commit/28a6df92f569b69dac221ce694566442f9a707c3)), closes [#224](https://github.com/rig-c/adapters/issues/224)
* **pixi:** trim direct-view fillOrder, updateRenderable, canDrawDirect, and pageImageFor hot loops ([#221](https://github.com/rig-c/adapters/pull/221)) ([c451cf9](https://github.com/rig-c/adapters/commit/c451cf924403faf2a8a7435c6d8c805919eda25a)), closes [#220](https://github.com/rig-c/adapters/issues/220)
* **shared:** fast-path certified attachments with dynamic dark/clip getters ([#219](https://github.com/rig-c/adapters/pull/219)) ([b205c82](https://github.com/rig-c/adapters/commit/b205c824291cef56b5de5d5e7038668ae8906a41)), closes [#218](https://github.com/rig-c/adapters/issues/218)

## [0.3.1](https://github.com/rig-c/adapters/compare/pixi-v0.3.0...pixi-v0.3.1) (2027-01-02)


### Performance Improvements

* **pixi:** decompose renderer and skip unchanged slot submissions ([#207](https://github.com/rig-c/adapters/pull/207)) ([4c28c8a](https://github.com/rig-c/adapters/commit/4c28c8ab907e88c890d3f648230200315b41b161)), closes [#206](https://github.com/rig-c/adapters/issues/206)


### Bug Fixes

* **pixi, shared:** harden backing/decoded-dimension checks, shared source replacement for destroyed textures, duplicate-slot and prototype guards, sprite swap repair, direct view ownership/teardown, and live span validation ([#215](https://github.com/rig-c/adapters/pull/215)) ([090b301](https://github.com/rig-c/adapters/commit/090b301884bd01b77866731a2bf114bcb0fbf255)), closes [#214](https://github.com/rig-c/adapters/issues/214)
* **pixi:** harden validation and direct view dirty ticks ([#212](https://github.com/rig-c/adapters/pull/212)) ([3afa70d](https://github.com/rig-c/adapters/commit/3afa70d15e616d13009dc654086365359aeacb46)), closes [#209](https://github.com/rig-c/adapters/issues/209)
* **shared:** harden live validation and isolate smoke server ([#211](https://github.com/rig-c/adapters/pull/211)) ([aa70fc6](https://github.com/rig-c/adapters/commit/aa70fc63a85abda21c2517fe15daeab0cfe45a29)), closes [#208](https://github.com/rig-c/adapters/issues/208)

## [0.3.0](https://github.com/rig-c/adapters/compare/pixi-v0.2.0...pixi-v0.3.0) (2027-01-01)


### Features

* **pixi:** pass the tracks option to the player and document several tracks ([#167](https://github.com/rig-c/adapters/pull/167)) ([427b954](https://github.com/rig-c/adapters/commit/427b95440a02e89a108271d38d79accb04b5b712))
* **pixi:** route ineligible direct-view frames to per-slot rendering ([#153](https://github.com/rig-c/adapters/pull/153)) ([51f1389](https://github.com/rig-c/adapters/commit/51f138934e0f9e73cb01276e5274e8b1289dfa2a))
* **pixi:** direct view and render pipe in PixiRig behind an internal switch ([#149](https://github.com/rig-c/adapters/pull/149)) ([69eadc8](https://github.com/rig-c/adapters/commit/69eadc88fffa1c0f087e09abdb76b59aa768427c))


### Performance Improvements

* **shared, pixi:** cut certified live-frame and Pixi submission hot-path overhead ([#201](https://github.com/rig-c/adapters/pull/201)) ([b48dba4](https://github.com/rig-c/adapters/commit/b48dba41236a15be51d1365e3c6361bfc180710f)), closes [#200](https://github.com/rig-c/adapters/issues/200)


### Bug Fixes

* **shared:** validate retained live spans and refresh mutable geometry ([#197](https://github.com/rig-c/adapters/pull/197)) ([1f9fb10](https://github.com/rig-c/adapters/commit/1f9fb10fd05e430fb3c6a17fef61e1f36e931ddd))
* **pixi:** reject direct buffer overflow and separate view routing and batching ([#195](https://github.com/rig-c/adapters/pull/195)) ([d6bdf89](https://github.com/rig-c/adapters/commit/d6bdf891ad6f6d223c937d683b0cd53c13c75d3b))
* **pixi:** reject inherited blend modes and split renderer and rig responsibilities ([#189](https://github.com/rig-c/adapters/pull/189)) ([5154d0a](https://github.com/rig-c/adapters/commit/5154d0aa4ae91cc015683e620948f96bcda784f5))
* **shared, three:** retained frames keep the snapshot's dark key order ([#140](https://github.com/rig-c/adapters/pull/140)) ([e69997a](https://github.com/rig-c/adapters/commit/e69997a300b03acb26862d7cee0f19b48e4709b8))

## [0.2.0](https://github.com/rig-c/adapters/compare/pixi-v0.1.8...pixi-v0.2.0) (2026-11-01)


### Features

* ship an agent skill in each host package ([#123](https://github.com/rig-c/adapters/issues/123)) ([17509a1](https://github.com/rig-c/adapters/commit/17509a12a738749d94ecf6d5979340411f2080b1)), closes [#121](https://github.com/rig-c/adapters/issues/121)

## [0.1.8](https://github.com/rig-c/adapters/compare/pixi-v0.1.7...pixi-v0.1.8) (2026-11-01)


### Bug Fixes

* **readme:** show the npm badges ([#117](https://github.com/rig-c/adapters/issues/117)) ([ff4505a](https://github.com/rig-c/adapters/commit/ff4505aa67510b60f39fb02a0c9700fe70f9a87d)), closes [#116](https://github.com/rig-c/adapters/issues/116)

## [0.1.7](https://github.com/rig-c/adapters/compare/pixi-v0.1.6...pixi-v0.1.7) (2026-11-01)


### Bug Fixes

* show the shared banner ([#112](https://github.com/rig-c/adapters/issues/112)) ([1bed128](https://github.com/rig-c/adapters/commit/1bed1281f3b760d1a803eb652eeb3069a687b84c)), closes [#111](https://github.com/rig-c/adapters/issues/111)

## [0.1.6](https://github.com/rig-c/adapters/compare/pixi-v0.1.5...pixi-v0.1.6) (2026-10-28)


### Performance Improvements

* **shared:** skip re-translating a frozen attachment's draw-view metadata when its identity is unchanged ([#97](https://github.com/rig-c/adapters/issues/97)) ([9ca5d38](https://github.com/rig-c/adapters/commit/9ca5d3820140ce2b36ac4304f968212f122695af)), closes [#96](https://github.com/rig-c/adapters/issues/96)

## [0.1.5](https://github.com/rig-c/adapters/compare/pixi-v0.1.4...pixi-v0.1.5) (2026-10-27)


### Performance Improvements

* **phaser, three:** consume the player's live-frame lease instead of posedFrame() snapshots ([#81](https://github.com/rig-c/adapters/issues/81)) ([b532d2f](https://github.com/rig-c/adapters/commit/b532d2f40943a711b1f3ffb250b1826c425648d5))
* **pixi:** copy mesh positions natively and keep per-tuple validation in checked mode ([#80](https://github.com/rig-c/adapters/issues/80)) ([b5e072f](https://github.com/rig-c/adapters/commit/b5e072f959d40e9b7bf9d91c27b68d6e660f9087))
* **pixi:** stop the live loop allocating a draw-order Map and a typed-array view per mesh every frame ([#89](https://github.com/rig-c/adapters/issues/89)) ([d859c20](https://github.com/rig-c/adapters/commit/d859c2052e30fe93a7b740afb0544c8d62d8051d))
* **shared:** reuse the retained capture's dark and clip buffers instead of copying them per capture ([#87](https://github.com/rig-c/adapters/issues/87)) ([a06c80f](https://github.com/rig-c/adapters/commit/a06c80f047e39d44174ffb1a2dcef96e744423b6))

## [0.1.4](https://github.com/rig-c/adapters/compare/pixi-v0.1.3...pixi-v0.1.4) (2026-10-27)


### Performance Improvements

* **pixi:** cut the submit residual of the live-frame lease — frozen-field validation cache and whole-buffer copies ([#74](https://github.com/rig-c/adapters/issues/74)) ([0bc82ba](https://github.com/rig-c/adapters/commit/0bc82ba22010eff4a6f3fd9bd1f5736a81dfa5fa))

## [0.1.3](https://github.com/rig-c/adapters/compare/pixi-v0.1.2...pixi-v0.1.3) (2026-10-27)


### Performance Improvements

* **pixi:** consume the player's live-frame lease instead of posedFrame() snapshots ([#69](https://github.com/rig-c/adapters/issues/69)) ([6e700a2](https://github.com/rig-c/adapters/commit/6e700a2e37f812eafd9aaf4efe3d1c4ef9e23fd3))

## [0.1.2](https://github.com/rig-c/adapters/compare/pixi-v0.1.1...pixi-v0.1.2) (2026-10-26)


### Performance Improvements

* **pixi:** batch multi-instance rigs and large meshes ([#41](https://github.com/rig-c/adapters/issues/41)) ([#42](https://github.com/rig-c/adapters/issues/42)) ([ff1f283](https://github.com/rig-c/adapters/commit/ff1f28370528c89ad03ec724c4679ee1b8b2cd28))

## [0.1.1](https://github.com/rig-c/adapters/compare/pixi-v0.1.0...pixi-v0.1.1) (2026-10-15)


### Bug Fixes

* add package metadata and install usage across pixi, phaser and three ([#27](https://github.com/rig-c/adapters/issues/27)) ([#28](https://github.com/rig-c/adapters/issues/28)) ([eee426c](https://github.com/rig-c/adapters/commit/eee426c1da7d9a5713813fb2e9a829e39be6064c))
