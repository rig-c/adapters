import { expect, test } from 'bun:test';
import { assertBoundary } from './timing-guards.mjs';

const submit = ['now', 'now', 'draw', 'now'];
const complete = ['now', 'now', 'draw', 'finish', 'now'];

test('GPU completion drains warm-up after the last draw in each pass', () => {
  const first = ['draw', 'finish', 'finish', ...complete];
  assertBoundary([...first, 'draw', 'finish', ...complete, 'finish'], 2, true, 1);
  expect(() => assertBoundary(['finish', 'draw', ...complete], 1, true)).toThrow(/frame 0 expected warm-up drain/);
  expect(() => assertBoundary([...first, 'draw', ...complete], 2, true, 1)).toThrow(/frame 1 expected warm-up drain/);
});

test('CPU submission drains once after the last pass', () => {
  const first = ['draw', ...submit];
  assertBoundary([...first, 'draw', ...submit, 'finish'], 2, false, 1);
  for (const tail of [[], ['finish', 'finish'], ['draw']]) {
    expect(() => assertBoundary([...first, ...tail], 1, false)).toThrow(/one final CPU batch drain/);
  }
  expect(() => assertBoundary([...first, 'finish', 'draw', ...submit, 'finish'], 2, false, 1))
    .toThrow(/frame 1 unexpected finish before CPU batch/);
  expect(() => assertBoundary([...complete, 'finish'], 1, false)).toThrow(/expected finish=0/);
});

for (const event of ['draw', 'finish']) {
  test(`${event} cannot leak into pose or between measured frames`, () => {
    expect(() => assertBoundary(['now', event, 'now', 'draw', 'now', 'finish'], 1, false))
      .toThrow(/frame 0 expected no GL calls during pose/);
    expect(() => assertBoundary([...submit, event, ...submit, 'finish'], 2, false))
      .toThrow(/frame 1 unexpected events between samples/);
  });
}

test('each GPU sample needs a draw followed by exactly one completion before its last clock', () => {
  const sample = (...draw) => ['finish', 'now', 'now', ...draw, 'now', 'finish'];
  assertBoundary(sample('draw', 'draw', 'finish'), 1, true);
  for (const draw of [['finish'], ['draw'], ['finish', 'draw'], ['draw', 'finish', 'finish']]) {
    expect(() => assertBoundary(sample(...draw), 1, true)).toThrow(/frame 0 .*expected finish=1/);
  }
  expect(() => assertBoundary(['finish', ...complete.slice(1)], 1, true)).toThrow(/expected 3 timestamps, found 2/);
});
