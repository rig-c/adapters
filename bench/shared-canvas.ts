import type { BenchArm } from './bench-types.ts';
import type { PreparedStage } from './stages.ts';
import { CANVAS_WIDTH, CANVAS_HEIGHT } from './placement.ts';
import {
  WHOLE_CANVAS_MAE_LIMIT,
  CONTENT_UNION_MAE_LIMIT,
  BAD_RATIO_LIMIT,
  CONTENT_MISMATCH_LIMIT,
  readPixelsTopDown,
  comparePixelBuffers,
} from './pixels.ts';

export function checkHalves(gl: WebGLRenderingContext | WebGL2RenderingContext,
  prepared: PreparedStage[], arms: BenchArm[], clear: () => void, drawArm: (index: number) => void) {
  const halves: Array<{ time: number; arm: BenchArm; pass: boolean; wholeCanvasMae: number; contentUnionMae: number; badRatio: number; contentMismatch: number }> = [];
  // Compare each shared half to its isolated arm at the same phase and
  // placement. The existing cross-runtime oracle also runs before CLI sampling.
  for (const time of [0, 0.35, 0.7]) {
    for (const stage of prepared) { stage.resetPhase(); stage.poseAll(time); }
    clear();
    drawArm(0); drawArm(1); gl.finish();
    const combined = readPixelsTopDown(gl, CANVAS_WIDTH * 2, CANVAS_HEIGHT);
    for (let i = 0; i < 2; i++) {
      const half = new Uint8Array(CANVAS_WIDTH * CANVAS_HEIGHT * 4);
      for (let y = 0; y < CANVAS_HEIGHT; y++) {
        const start = (y * CANVAS_WIDTH * 2 + i * CANVAS_WIDTH) * 4;
        half.set(combined.subarray(start, start + CANVAS_WIDTH * 4), y * CANVAS_WIDTH * 4);
      }
      clear(); drawArm(i); gl.finish();
      const isolated = readPixelsTopDown(gl, CANVAS_WIDTH * 2, CANVAS_HEIGHT);
      const reference = new Uint8Array(half.length);
      for (let y = 0; y < CANVAS_HEIGHT; y++) {
        const start = (y * CANVAS_WIDTH * 2 + i * CANVAS_WIDTH) * 4;
        reference.set(isolated.subarray(start, start + CANVAS_WIDTH * 4), y * CANVAS_WIDTH * 4);
      }
      const diff = comparePixelBuffers(half, reference, CANVAS_WIDTH, CANVAS_HEIGHT);
      const pass = diff.contentUnion > 0 && diff.wholeCanvasMae <= WHOLE_CANVAS_MAE_LIMIT &&
        diff.contentUnionMae <= CONTENT_UNION_MAE_LIMIT && diff.badRatio <= BAD_RATIO_LIMIT && diff.contentMismatch <= CONTENT_MISMATCH_LIMIT;
      halves.push({ time, arm: arms[i], pass, wholeCanvasMae: diff.wholeCanvasMae, contentUnionMae: diff.contentUnionMae, badRatio: diff.badRatio, contentMismatch: diff.contentMismatch });
    }
  }
  if (!halves.every(h => h.pass)) throw new Error(`BENCH_SAME_FRAME_PIXELS: ${JSON.stringify(halves)}`);
  return halves;
}
