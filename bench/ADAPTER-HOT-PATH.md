# Phaser and Three renderer microbenchmark

## Stage the baseline

Run from the repository root on a checkout that has the baseline commit.
Transfer the extracted directory as a unit to the measurement machine when
using a source snapshot. The measurement command reads the staged source and
revision marker directly.

```sh
BASELINE_COMMIT=6488a489864bfe2412975dba0c6aeda0838e3e66
BASELINE_DIR="$(mktemp -d)"
git archive --format=tar --output="$BASELINE_DIR/source.tar" "$BASELINE_COMMIT" \
  packages/phaser/src packages/three/src packages/shared/src &&
  git get-tar-commit-id < "$BASELINE_DIR/source.tar" > "$BASELINE_DIR/REVISION" &&
  test "$(cat "$BASELINE_DIR/REVISION")" = "$BASELINE_COMMIT" &&
  tar -xf "$BASELINE_DIR/source.tar" -C "$BASELINE_DIR" &&
  printf '%s\n' "$BASELINE_DIR"
```

The command reports SHA-256 for the baseline and candidate source files and
the candidate lockfile. It checks the sorted source manifest against the
pinned revision. Both Phaser arms import the same byte-identical page registry
to avoid registering duplicate texture keys in one host. Keep the staged archive or the staging receipt with
the result. The `REVISION` marker records what the staging step extracted.
Each arm uses the candidate checkout's installed Phaser, Three and
`@rig-c/play`. The staged adapters resolve their own staged shared renderer
code. A source or lockfile change during the run invalidates the timing receipt.

## Capture

Use the repository's locked dependencies and installed Playwright Chromium.
Prepare the public raptor, figure, duo and glow fixtures with the standard
fixture command if the snapshot does not already contain them.

```sh
bash scripts/fetch-assets.sh
bun bench/adapter-hot-path.mjs --baseline "$BASELINE_DIR" > adapter-hot-path.json
```

Use `--host phaser` or `--host three` for a single engine. Use
`--gpu swiftshader` to select the software backend explicitly. Keep the
reported Chromium version, renderer string and launch arguments with the
result.

Each host uses one WebGL context per workload and separate renderer state for
A1, A2 and B. A1 and A2 draw with the staged adapter. B draws with the current
adapter. All three replay the same pose values, viewport and camera. The
moving raptor case replays an unchecked runtime frame with native typed arrays.
The replay reuses the frame object and backing arrays as the generation
advances. The held case repeats the first pose and generation. Figure
`mask`, duo `shift`, and glow `burn` exercise clipped, dark-tinted,
and additive snapshot draws respectively. Public fixture loading, pose capture
and replay buffer updates occur outside the timing intervals.

All six arm permutations run once per workload. Each arm replays 24 warmup
frames and 48 timed frames per permutation. Before timing, the command checks
nonempty A1 pixels and exact A1/A2/B RGBA equality at selected frame indices.
The receipt records those indices and the exercised fixture fields. Its timing
columns are adapter `render(frame)`, the host submission call, and the full
draw through `gl.finish()`. Phaser's host call includes the scene step.

For each column the command reports the median of each arm's block medians.
It pairs B with the mean of A1 and A2 within each permutation and reports the
median paired gain, where positive means faster. The noise threshold is the
larger of the greatest paired A1/A2 absolute spread and a fixed 0.01 ms timer
floor. A gain or loss strictly outside that threshold gets its own verdict.
Every other result is `within-noise`. This is a noise comparison for this
capture. Apply the issue's acceptance bars to the resulting measurements.

The browser run covers a single rig per arm, warmed renderer calls and a
synchronous native draw. Pose cost, frame pacing, end-to-end game performance,
cold startup, allocation counts, and statistical confidence are outside this
measurement. Pixel checks establish sampled same-engine equality with the
baseline. Use native state probes for changes hidden by occlusion or rounding.

## Controls and acceptance coverage

The normal command also submits the first moving pose in place of the last
one for B. It requires a pixel difference and records `staleGenerationControl`
for each host. To see this defect fail the parity gate directly, run either
command below. Expect a nonzero exit with `ADAPTER_204_PARITY` identifying
a moving checkpoint after frame zero and arm B.

```sh
bun bench/adapter-hot-path.mjs --baseline "$BASELINE_DIR" --host phaser --control stale-generation
bun bench/adapter-hot-path.mjs --baseline "$BASELINE_DIR" --host three --control stale-generation
```

Use `bun run test packages/phaser/tests packages/three/tests packages/shared/tests`
for the independent CanvasRenderer comparisons and the native state probes.

| Guard | Negative control |
| --- | --- |
| Same-array geometry | Drop the mutable UV or index dirty flag in Phaser, or reuse a Three attribute solely by array identity. The dirty and reuse specs read the edited native buffers. The index widening case also samples the resulting triangle. |
| Stable scene order | Restore unconditional Phaser placement or Three detach/add. The held probes count calls or removal events. |
| Held buffer uploads | Both specs run the forced upload switch and require a detectable increase. |
| Shared draw state | Ignore the inverse clip flag or leave the previous slot's dark tint on a shared shader. The Phaser pixel probes and Three per-draw uniform readback exercise these transitions. |

Both adapters consume region corners directly. There is no region angle or
scale decomposition to optimize. A frame-identity shortcut for positions
would also miss in-place live edits and Phaser parent-transform changes.
