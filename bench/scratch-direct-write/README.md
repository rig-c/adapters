# Direct-write Pixi experiment

This instrument measures a separate region/mesh view against the current adapter,
its plain-metadata control and the official Spine Pixi renderer. The official
runtime is the benchmark oracle installed by `scripts/prepare-oracle.mjs`, and
the direct view has no runtime dependency on it.

From a checkout of this experiment, run the frozen workspace install, run
`bun run fetch-assets`, and run `bun scripts/prepare-oracle.mjs`. Supply the
Playwright Chromium matching the workspace lock. Start the driver from the
checkout root so public assets and adapter sources resolve consistently.
For the published comparison, install Play 1.31.1 in an isolated copy of the
checkout. For the pinned comparison, point `PA_PLAY` at the ESM entry of the
workspace's Play 1.20.0 install. Supply separate output directories through
`PA_OUT`. Keep the package source, fixtures and browser version fixed across
launches for each pin.

```sh
PA_OUT="$OUT" bun bench/scratch-direct-write/driver.mjs pair
python3 bench/scratch-direct-write/summarize.py "$RESULT_JSON"
```

Use the `correctness` mode for an untimed drawing-only launch. Set
`PA_CONTROL=drop-view` to require a geometry refusal and
`PA_CONTROL=shift-views` to require both geometry and pixel refusals. The
driver writes a raw JSON record even when a refusal occurs.

The performance conclusion applies to the two `walk` fixtures at this load and
renderer configuration. Use the checked results and the matrix in the report
to evaluate a follow-on. See the protocol and shipping analysis for the
measurement boundary and the additional contracts a shipping path would need.
