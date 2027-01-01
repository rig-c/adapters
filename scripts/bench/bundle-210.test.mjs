import { expect, test } from 'bun:test';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { devNull, tmpdir } from 'node:os';
import { join } from 'node:path';
import { gzipSync } from 'node:zlib';
import { parseCompareBundleArgs, prepareCompareBundle } from './bundles.mjs';

const direct = 'const a=()=>{},b=class{};export{a as loadModel,b as PixiRig};';
const play = 'export function loadModel(){} export class RigPlayer{}';
const decoy = 'export const text="export { loadModel, PixiRig }";';

// Exercise the public resolver on disk, substituting only the compiler output.
async function fixture(check, emit = () => direct) {
  const scratch = mkdtempSync(join(tmpdir(), 'bundle-entry-'));
  const dir = join(scratch, 'candidate');
  const calls = [];
  const original = Bun.build;
  try {
    mkdirSync(dir);
    Bun.build = async options => {
      calls.push(options);
      return { success: true, outputs: [new Blob([emit(options)])] };
    };
    const file = (name, content = direct) => {
      const path = join(dir, name);
      writeFileSync(path, content);
      return path;
    };
    const manifest = value => file('package.json', JSON.stringify(value));
    await check({ dir, file, manifest, calls });
  } finally {
    Bun.build = original;
    rmSync(scratch, { recursive: true, force: true });
  }
}

test('RED210 bundle blank-cli', () => {
  expect(() => parseCompareBundleArgs(['--compare-bundle', ' \t'])).toThrow('BENCH_COMPARE_BUNDLE');
});

test('RED210 bundle nul-cli', () => {
  expect(() => parseCompareBundleArgs(['--compare-bundle=a\0.js'])).toThrow('BENCH_COMPARE_BUNDLE');
});

test('RED210 bundle type-cli', () => {
  expect(() => parseCompareBundleArgs(['--compare-bundle', 42])).toThrow('BENCH_COMPARE_BUNDLE');
});

test('RED210 bundle empty-input', () => fixture(async () => {
  await expect(prepareCompareBundle('')).rejects.toThrow(/BENCH_COMPARE_BUNDLE: .*non-empty path/);
}));

test('RED210 bundle invalid-input', async () => {
  await expect(prepareCompareBundle(null)).rejects.toThrow('BENCH_COMPARE_BUNDLE');
});

test('RED210 bundle special-file', () => fixture(async ({ calls }) => {
  await expect(prepareCompareBundle(devNull)).rejects.toThrow(/BENCH_COMPARE_BUNDLE: .*regular file/);
  expect(calls).toHaveLength(0);
}));

// A real conventional entry makes silent fallback observable in every refusal.
for (const [id, setup, reason] of [
  ['json', ({ file }) => file('package.json', '{'), /cannot read package.json/],
  ['shape', ({ manifest }) => manifest([]), /package.json object/],
  ['main-type', ({ manifest }) => manifest({ main: 3 }), /main path/],
  ['export-type', ({ manifest }) => manifest({ exports: { '.': { import: false } } }), /exports entry/],
  ['missing-target', ({ manifest }) => manifest({ main: 'absent.js' }), /absent.js.*not found/],
  ['directory', ({ manifest }) => manifest({ main: './dist' }), /regular file/],
  ['absolute', ({ file, manifest }) => manifest({ main: file('../other.js') }), /package-relative/],
  ['traversal', ({ file, manifest }) => {
    file('../other.js');
    manifest({ exports: { '.': { import: '../other.js' } } });
  }, /package-relative/],
  ['manifest-link', ({ dir, file }) => {
    symlinkSync(file('../other.json', '{}'), join(dir, 'package.json'));
  }, /package.json.*outside/],
  ['entry-link', ({ dir, file, manifest }) => {
    symlinkSync(file('../other.js'), join(dir, 'entry.js'));
    manifest({ main: 'entry.js' });
  }, /entry.js.*outside/],
  ['parent-link', ({ dir, file, manifest }) => {
    const sibling = join(dir, '../candidate-copy');
    mkdirSync(sibling);
    file('../candidate-copy/index.js');
    symlinkSync(sibling, join(dir, 'linked'), 'dir');
    manifest({ main: 'linked/index.js' });
  }, /linked.*outside/],
  ['dangling', ({ dir }) => {
    symlinkSync('missing.json', join(dir, 'package.json'));
  }, /package.json/],
  ['loop', ({ dir }) => {
    symlinkSync('package.json', join(dir, 'package.json'));
  }, /package.json/],
]) {
  test(`RED210 bundle ${id}`, () => fixture(async context => {
    mkdirSync(join(context.dir, 'dist'));
    context.file('dist/index.js');
    setup(context);
    await expect(prepareCompareBundle(context.dir)).rejects.toThrow(
      new RegExp(`^BENCH_COMPARE_BUNDLE: .*${reason.source}`),
    );
    expect(context.calls).toHaveLength(0);
  }));
}

test('RED210 bundle fallback-link', () => fixture(async ({ dir, file, calls }) => {
  mkdirSync(join(dir, 'src'));
  symlinkSync(file('../other.ts'), join(dir, 'src/index.ts'));
  await expect(prepareCompareBundle(dir)).rejects.toThrow(/BENCH_COMPARE_BUNDLE: .*outside/);
  expect(calls).toHaveLength(0);
}));

test('RED210 bundle shorthand', () => fixture(async ({ dir, file, manifest }) => {
  const entry = file('candidate.mjs');
  file('legacy.js');
  manifest({ exports: './candidate.mjs', main: './legacy.js' });
  expect((await prepareCompareBundle(dir)).resolvedPath).toBe(entry);
}));

test('RED210 bundle conditional', () => fixture(async ({ dir, file, manifest }) => {
  const entry = file('module.js');
  file('legacy.js');
  manifest({ exports: { '.': { import: { default: './module.js' } } }, main: './legacy.js' });
  expect((await prepareCompareBundle(dir)).resolvedPath).toBe(entry);
}));

test('RED210 bundle fake-exports', () => fixture(async ({ file }) => {
  await expect(prepareCompareBundle(file('fake.js', decoy))).rejects.toThrow(/must export/);
}, () => decoy));

test('RED210 bundle fake-browser-exports', () => fixture(async ({ file }) => {
  await expect(prepareCompareBundle(file('entry.js'))).rejects.toThrow(/compiled bundle .*missing/);
}, ({ plugins }) => plugins.length ? decoy : direct));

test('RED210 bundle duplicate-build', () => fixture(async ({ file, calls }) => {
  const entry = file('entry with spaces.js');
  const bundle = await prepareCompareBundle(entry);
  expect(calls.filter(call => call.external.includes('pixi.js'))).toHaveLength(1);
  expect(calls).toHaveLength(3);
  const sizes = { rawBytes: Buffer.byteLength(direct), gzipBytes: gzipSync(direct, { level: 9 }).byteLength };
  expect(bundle).toEqual({
    sourcePath: entry, resolvedPath: entry, mode: 'rig-pixi-bundle',
    sha256: createHash('sha256').update(direct).digest('hex'),
    adapterAndRuntime: sizes, includingPixiHost: sizes, browserCode: direct,
  });
}));

test('linked play install keeps its path and wraps the player for each variant', () => fixture(
  async ({ dir, file, manifest, calls }) => {
    const linked = join(dir, '../play');
    symlinkSync(dir, linked, 'dir');
    mkdirSync(join(dir, 'dist'));
    file('dist/play.js', play);
    symlinkSync('play.js', join(dir, 'dist/index.js'));
    manifest({ exports: { '.': { types: './dist/index.d.ts', import: './dist/index.js' } } });
    const bundle = await prepareCompareBundle(linked);
    expect(bundle.sourcePath).toBe(linked);
    expect(bundle.resolvedPath).toBe(join(linked, 'dist/index.js'));
    expect(bundle.mode).toBe('rig-play');
    expect(calls).toHaveLength(4);
    for (const call of calls.slice(1)) {
      expect(call.plugins[0].name).toBe('alias-compare-rig-play');
    }
    expect(calls[3].plugins[1].name).toBe('shim-pixi-host');
  },
  ({ plugins }) => plugins.length ? direct : play,
));

test('CLI keeps original path spelling and rejects duplicate selectors', () => {
  expect(parseCompareBundleArgs(['--smoke'])).toBeNull();
  expect(parseCompareBundleArgs(['--compare-bundle=../a b.js'])).toBe('../a b.js');
  expect(parseCompareBundleArgs(['--compare-bundle', './a=b.js'])).toBe('./a=b.js');
  expect(() => parseCompareBundleArgs(['--compare-bundle=a', '--compare-bundle=b'])).toThrow(/multiple/);
});

test('conventional entries without a declared module prefer dist, then src', () => fixture(
  async ({ dir, file, manifest }) => {
    mkdirSync(join(dir, 'src'));
    const source = file('src/index.ts');
    expect((await prepareCompareBundle(dir)).resolvedPath).toBe(source);
    manifest({ type: 'module' });
    mkdirSync(join(dir, 'dist'));
    const built = file('dist/index.js');
    expect((await prepareCompareBundle(dir)).resolvedPath).toBe(built);
  },
));
