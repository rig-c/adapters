# Changelog

## [0.2.3](https://github.com/rig-c/adapters/compare/three-v0.2.2...three-v0.2.3) (2027-01-02)


### Performance Improvements

* **three:** port Wave 2 steady-state hot-loop optimizations ([#223](https://github.com/rig-c/adapters/pull/223)) ([c206bd7](https://github.com/rig-c/adapters/commit/c206bd747ac8005f52cd331f090dc912a0c4f7af)), closes [#222](https://github.com/rig-c/adapters/issues/222)
* **shared:** fast-path certified attachments with dynamic dark/clip getters ([#219](https://github.com/rig-c/adapters/pull/219)) ([b205c82](https://github.com/rig-c/adapters/commit/b205c824291cef56b5de5d5e7038668ae8906a41)), closes [#218](https://github.com/rig-c/adapters/issues/218)

## [0.2.2](https://github.com/rig-c/adapters/compare/three-v0.2.1...three-v0.2.2) (2027-01-02)


### Performance Improvements

* **three:** reuse slot buffers and skip unchanged draw writes ([#205](https://github.com/rig-c/adapters/pull/205)) ([15fae98](https://github.com/rig-c/adapters/commit/15fae9835fcf7170f502babd7d6634161a042fa9)), closes [#204](https://github.com/rig-c/adapters/issues/204)


### Bug Fixes

* **shared:** publish cold live seeds only after validation, release borrowed spans on throwing getters, freeze detached static copies, avoid copying unchanged buffers, and isolate smoke server ([#215](https://github.com/rig-c/adapters/pull/215), [#211](https://github.com/rig-c/adapters/pull/211)) ([090b301](https://github.com/rig-c/adapters/commit/090b301884bd01b77866731a2bf114bcb0fbf255), [aa70fc6](https://github.com/rig-c/adapters/commit/aa70fc63a85abda21c2517fe15daeab0cfe45a29))

## [0.2.1](https://github.com/rig-c/adapters/compare/three-v0.2.0...three-v0.2.1) (2027-01-01)


### Performance Improvements

* **shared, three:** use certified live-frame validation fast path ([#201](https://github.com/rig-c/adapters/pull/201)) ([b48dba4](https://github.com/rig-c/adapters/commit/b48dba41236a15be51d1365e3c6361bfc180710f)), closes [#200](https://github.com/rig-c/adapters/issues/200)


### Bug Fixes

* **shared:** validate retained live spans and refresh mutable geometry ([#197](https://github.com/rig-c/adapters/pull/197)) ([1f9fb10](https://github.com/rig-c/adapters/commit/1f9fb10fd05e430fb3c6a17fef61e1f36e931ddd))
* **adapters:** validate Phaser and Three boundaries and split Three rendering ([#188](https://github.com/rig-c/adapters/pull/188)) ([ac2391f](https://github.com/rig-c/adapters/commit/ac2391f6dac68df97f8bb44561a1bc701fcf3e14))
* **shared, three:** retained frames keep the snapshot's dark key order; ThreeRig reads back the renderer-accepted frame ([#140](https://github.com/rig-c/adapters/pull/140)) ([e69997a](https://github.com/rig-c/adapters/commit/e69997a300b03acb26862d7cee0f19b48e4709b8))

## [0.2.0](https://github.com/rig-c/adapters/compare/three-v0.1.4...three-v0.2.0) (2026-11-01)


### Features

* ship an agent skill in each host package ([#123](https://github.com/rig-c/adapters/issues/123)) ([17509a1](https://github.com/rig-c/adapters/commit/17509a12a738749d94ecf6d5979340411f2080b1)), closes [#121](https://github.com/rig-c/adapters/issues/121)

## [0.1.4](https://github.com/rig-c/adapters/compare/three-v0.1.3...three-v0.1.4) (2026-11-01)


### Bug Fixes

* **readme:** show the npm badges ([#117](https://github.com/rig-c/adapters/issues/117)) ([ff4505a](https://github.com/rig-c/adapters/commit/ff4505aa67510b60f39fb02a0c9700fe70f9a87d)), closes [#116](https://github.com/rig-c/adapters/issues/116)

## [0.1.3](https://github.com/rig-c/adapters/compare/three-v0.1.2...three-v0.1.3) (2026-11-01)


### Bug Fixes

* show the shared banner ([#112](https://github.com/rig-c/adapters/issues/112)) ([1bed128](https://github.com/rig-c/adapters/commit/1bed1281f3b760d1a803eb652eeb3069a687b84c)), closes [#111](https://github.com/rig-c/adapters/issues/111)

## [0.1.2](https://github.com/rig-c/adapters/compare/three-v0.1.1...three-v0.1.2) (2026-10-27)


### Performance Improvements

* **phaser, three:** consume the player's live-frame lease instead of posedFrame() snapshots ([#81](https://github.com/rig-c/adapters/issues/81)) ([b532d2f](https://github.com/rig-c/adapters/commit/b532d2f40943a711b1f3ffb250b1826c425648d5))

## [0.1.1](https://github.com/rig-c/adapters/compare/three-v0.1.0...three-v0.1.1) (2026-10-15)


### Bug Fixes

* add package metadata and install usage across pixi, phaser and three ([#27](https://github.com/rig-c/adapters/issues/27)) ([#28](https://github.com/rig-c/adapters/issues/28)) ([eee426c](https://github.com/rig-c/adapters/commit/eee426c1da7d9a5713813fb2e9a829e39be6064c))

## [0.1.0](https://github.com/rig-c/adapters/compare/three-v0.1.0...three-v0.1.0) (2026-10-15)


### Features

* **three:** add native renderer and live ThreeRig ([#25](https://github.com/rig-c/adapters/issues/25)) ([faa59b5](https://github.com/rig-c/adapters/commit/faa59b53ebaec911fa8998dc092e2090bd4fe8e3)), closes [#23](https://github.com/rig-c/adapters/issues/23)
