// The trace collects one batch per pass. Warm-up draws are outside its samples.
export function assertBoundary(events, frames, complete, framesPerPass = frames) {
  const clocks = events.flatMap((event, index) => event === 'now' ? [index] : []);
  if (clocks.length !== frames * 3) {
    throw new Error(`BENCH_TIMING_BOUNDARY: expected ${frames * 3} timestamps, found ${clocks.length}: ${events}`);
  }
  for (let frame = 0; frame < frames; frame++) {
    const [start, split, end] = clocks.slice(frame * 3, frame * 3 + 3);
    const gap = events.slice(frame === 0 ? 0 : clocks[frame * 3 - 1] + 1, start);
    if (frame % framesPerPass === 0) {
      // Both the collector and the frame runner may drain the same warm-up.
      if (complete && gap.at(-1) !== 'finish') {
        throw new Error(`BENCH_TIMING_BOUNDARY: frame ${frame} expected warm-up drain before sampling, found ${gap}`);
      }
      if (!complete && gap.includes('finish')) {
        throw new Error(`BENCH_TIMING_BOUNDARY: frame ${frame} unexpected finish before CPU batch`);
      }
    } else if (gap.length) {
      throw new Error(`BENCH_TIMING_BOUNDARY: frame ${frame} unexpected events between samples: ${gap}`);
    }

    const pose = events.slice(start + 1, split);
    const draw = events.slice(split + 1, end);
    const finishes = draw.filter((event) => event === 'finish').length;
    if (pose.length) {
      throw new Error(`BENCH_TIMING_BOUNDARY: frame ${frame} expected no GL calls during pose, found ${pose}`);
    }
    if (!draw.includes('draw') || finishes !== Number(complete) ||
        (complete && draw.at(-1) !== 'finish')) {
      throw new Error(`BENCH_TIMING_BOUNDARY: frame ${frame} pose=${pose} draw=${draw}; expected finish=${Number(complete)} after draw and before timestamp`);
    }
  }
  const tail = events.slice(clocks.at(-1) + 1);
  if (!complete && (tail.length !== 1 || tail[0] !== 'finish')) {
    throw new Error(`BENCH_TIMING_BOUNDARY: expected one final CPU batch drain, found ${tail.length} events: ${tail}`);
  }
}
