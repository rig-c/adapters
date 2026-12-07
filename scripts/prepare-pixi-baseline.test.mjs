import { afterAll, expect, test } from 'bun:test';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

// The script runs end to end, but a preload replaces fetch: the first call
// prints the headers it was given and exits, so no request leaves the machine.
const scratch = mkdtempSync(join(tmpdir(), 'baseline-token-'));
const preload = join(scratch, 'fetch-stub.mjs');
writeFileSync(preload, `globalThis.fetch = (url, init) => {
  console.log('FETCH_HEADERS ' + JSON.stringify(Object.fromEntries(new Headers(init?.headers))));
  process.exit(3);
};\n`);
afterAll(() => rmSync(scratch, { recursive: true, force: true }));

const script = resolve(import.meta.dir, 'prepare-pixi-baseline.mjs');
const args = ['--commit', '0'.repeat(40), '--pixi-sha256', '1'.repeat(64), '--index-sha256', '2'.repeat(64), '--out', join(scratch, 'out')];

function run(extra) {
  const env = { ...process.env };
  delete env.CI;
  delete env.GITHUB_TOKEN;
  const child = Bun.spawnSync(['bun', '--preload', preload, script, ...args], { env: { ...env, ...extra } });
  const stdout = child.stdout.toString();
  const line = stdout.split('\n').find(text => text.startsWith('FETCH_HEADERS '));
  return { code: child.exitCode, stdout, stderr: child.stderr.toString(), headers: line ? JSON.parse(line.slice(14)) : null };
}

for (const [label, extra] of [['unset', {}], ['empty', { GITHUB_TOKEN: '' }]]) test(`CI with the token ${label} refuses by name before any fetch`, () => {
  const result = run({ CI: 'true', ...extra });
  expect(result.code).not.toBe(0);
  expect(result.stderr).toContain('BASELINE_TOKEN: GITHUB_TOKEN is required in CI for the contents API');
  expect(result.headers).toBeNull();
});

test('a set token is sent as a bearer header and never printed', () => {
  const result = run({ CI: 'true', GITHUB_TOKEN: 'test-token-value' });
  expect(result.code).toBe(3);
  expect(result.headers?.authorization).toBe('Bearer test-token-value');
  expect(result.headers?.accept).toBe('application/vnd.github+json');
  expect(result.stderr).not.toContain('test-token-value');
});

test('outside CI without a token the fetch stays unauthenticated', () => {
  const result = run({});
  expect(result.code).toBe(3);
  expect(result.headers).toEqual({ accept: 'application/vnd.github+json' });
});
