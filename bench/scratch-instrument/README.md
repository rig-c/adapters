# Paired benchmark controls

Run the driver with Bun from the adapters checkout. Supply the root, page route
and API key for the prepared paired benchmark. The API exposes `ready`,
`setup(rig, count, names)`, `run(names, frames, warmup, finish)`,
`fingerprint(name)` and `counters(name)`. It returns named per-frame elapsed
times in milliseconds. It must interleave the arms within each frame on one
WebGL renderer. The supplied root selects the Playwright installation as well
as the Vite server. Store output outside the checkout.

```sh
bun bench/scratch-instrument/paired.mjs repeat "$PAGE_ROUTE" "$OUTPUT" "$BENCH_ROOT" "$PAGE_API"
bun bench/scratch-instrument/summarize.mjs "$OUTPUT"
```

Use `legacy` to preserve the staged first section, the no-finish diagnostic
and the two-copy second setup. Use `gc` to collect after the second setup
and before its warm-up. `reverse-setup` reverses construction order and
`reverse-run` reverses the order supplied to the interleaving schedule.
`fresh` puts the second section on a new page. `repeat` uses two copies of
each arm, one setup per rig, two blocks of 240 measured frames with 90 warm-up
frames before each block, and reverses the arm order between blocks.
Use `rebuild` to repeat that procedure with a second setup on the same
page. Rebuilding replaces the arm objects and restarts their animation
clocks while preserving the set of arms in each block.

For the repeat procedure, take the median across paired frames of the
average of the two log ratios. Compare the two blocks in log space with the
largest absolute median log ratio of the same-type A/A copies from either
block. Report both block estimates and the A/A floor. Run six launches and
report the count within the floor for each rig. Report load and the raw
reference and fixed-workload probe times for each block. Retain all launches.
The probe measures a serial workload on the renderer thread. A correlated
change can support a shared speed effect but cannot identify a CPU core.
