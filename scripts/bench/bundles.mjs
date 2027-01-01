import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { lstatSync, mkdtempSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { isAbsolute, join, relative, resolve, sep, win32 } from 'node:path';
import { fileURLToPath } from 'node:url';
import { gzipSync } from 'node:zlib';
import { root } from '../workspaces.mjs';
import { buildCompareEntry } from './compare-build.mjs';

function isPath(value) {
  return typeof value === 'string' && value.trim() !== '' && !value.includes('\0');
}

export function parseCompareBundleArgs(args) {
  const selectors = args.flatMap((value, index) =>
    value === '--compare-bundle' || (typeof value === 'string' && value.startsWith('--compare-bundle=')) ? [index] : [],
  );
  if (selectors.length === 0) return null;
  if (selectors.length > 1) {
    throw new Error('BENCH_COMPARE_BUNDLE: multiple selectors; expected one --compare-bundle path');
  }
  const index = selectors[0];
  const selector = args[index];
  const value = selector.startsWith('--compare-bundle=')
    ? selector.slice('--compare-bundle='.length)
    : (args[index + 1] ?? '');
  if (!isPath(value) || value.startsWith('--')) {
    throw new Error('BENCH_COMPARE_BUNDLE: missing path after --compare-bundle');
  }
  return value;
}

// Follow the caller's package link (including linked installs), then check every
// link below it. Only a genuinely absent file may trigger a conventional fallback.
function packageFile(directory, physicalRoot, target) {
  if (!isPath(target) || win32.parse(target).root || target.split(/[\\/]/).includes('..')) {
    throw new Error(`expected a package-relative file, got ${JSON.stringify(target)}`);
  }
  const file = resolve(directory, target);
  let current = directory;
  let stat;
  for (const component of relative(directory, file).split(sep)) {
    current = join(current, component);
    stat = lstatSync(current, { throwIfNoEntry: false });
    if (!stat) return null;
    if (stat.isSymbolicLink()) {
      const destination = realpathSync(current);
      const rel = relative(physicalRoot, destination);
      if (isAbsolute(rel) || rel === '..' || rel.startsWith(`..${sep}`)) {
        throw new Error(`"${current}" links outside the package to "${destination}"`);
      }
      stat = statSync(destination);
    }
  }
  if (!stat.isFile()) throw new Error(`expected a regular file at "${file}"`);
  return file;
}

function isRecord(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function manifestEntry(path) {
  let pkg;
  try {
    pkg = JSON.parse(readFileSync(path, 'utf8').replace(/^\uFEFF/, ''));
  } catch (error) {
    throw new Error(`cannot read package.json: ${error.message}`);
  }
  if (!isRecord(pkg)) throw new Error('expected a package.json object');
  if (Object.hasOwn(pkg, 'exports')) {
    let entry = pkg.exports;
    if (isRecord(entry) && Object.hasOwn(entry, '.')) entry = entry['.'];
    while (isRecord(entry)) {
      const condition = ['import', 'browser', 'default'].find(key => Object.hasOwn(entry, key));
      if (!condition) break;
      entry = entry[condition];
    }
    if (!isPath(entry)) throw new Error('expected a package.json exports entry for the root module');
    return entry;
  }
  if (!Object.hasOwn(pkg, 'main')) return null;
  if (!isPath(pkg.main)) throw new Error('expected a package.json main path');
  return pkg.main;
}

function resolveCompareBundleEntry(input) {
  if (!isPath(input)) throw new Error('BENCH_COMPARE_BUNDLE: expected a non-empty path without NUL');
  const directory = resolve(root, input);
  try {
    const stat = statSync(directory, { throwIfNoEntry: false });
    if (!stat) throw new Error(`path not found "${directory}"`);
    if (stat.isFile()) return directory;
    if (!stat.isDirectory()) throw new Error('expected a regular file or package directory');

    const physicalRoot = realpathSync(directory);
    const find = target => packageFile(directory, physicalRoot, target);
    const manifest = find('package.json');
    const declared = manifest && manifestEntry(manifest);
    if (declared) {
      const entry = find(declared);
      if (!entry) throw new Error(`package.json entry "${declared}" not found`);
      return entry;
    }
    const fallback = find('dist/index.js') ?? find('src/index.ts');
    if (fallback) return fallback;
  } catch (error) {
    throw new Error(`BENCH_COMPARE_BUNDLE: ${error.message} in "${input}"`);
  }
  throw new Error(
    `BENCH_COMPARE_BUNDLE: no entry module found in directory "${input}" (${directory})`,
  );
}

const PIXI_HOST_SHIM_CODE = `
const p = globalThis.__rigBenchPixi;
if (!p) throw new Error('BENCH_COMPARE_BUNDLE: globalThis.__rigBenchPixi is not initialized');
export const {
  ColorMatrixFilter,
  Container,
  Graphics,
  ImageSource,
  Matrix,
  Mesh,
  MeshGeometry,
  Rectangle,
  Sprite,
  Texture,
  Ticker,
} = p;
export default p;
`;

function sizes(buf) {
  return { rawBytes: buf.byteLength, gzipBytes: gzipSync(buf, { level: 9 }).byteLength };
}

export async function prepareCompareBundle(compareBundleInput) {
  const entryFile = resolveCompareBundleEntry(compareBundleInput);
  const tmpDir = mkdtempSync(join(tmpdir(), 'bench-compare-'));

  async function build(options) {
    try {
      if (typeof Bun !== 'undefined' && typeof Bun.build === 'function') {
        return await buildCompareEntry(options);
      }
      const builder = fileURLToPath(new URL('./compare-build.mjs', import.meta.url));
      const output = join(tmpDir, 'out.mjs');
      const sub = spawnSync('bun', [builder, JSON.stringify(options), output], { cwd: root, encoding: 'utf8' });
      if (sub.error) throw sub.error;
      if (sub.status !== 0) throw new Error(sub.stderr);
      return { buf: readFileSync(output), names: JSON.parse(sub.stdout) };
    } catch (error) {
      throw new Error(
        `BENCH_COMPARE_BUNDLE: failed to bundle "${compareBundleInput}": ${error.message}`,
      );
    }
  }

  try {
    const direct = await build({ entryPath: entryFile, external: ['pixi.js'], inspect: true });
    const hasLoader = direct.names.includes('loadModel');
    const hasPixi = direct.names.includes('PixiRig');
    let entryPath = entryFile;
    let mode = 'rig-pixi-bundle';
    if (hasPixi && !hasLoader) {
      throw new Error(
        `BENCH_COMPARE_BUNDLE: "${compareBundleInput}" is an @rig-c/pixi package (exports PixiRig without loadModel) and is not a comparison input; pass an @rig-c/play package/bundle or a module exporting { loadModel, PixiRig }`,
      );
    }
    if (!hasPixi) {
      if (!hasLoader || !direct.names.includes('RigPlayer')) {
        throw new Error(
          `BENCH_COMPARE_BUNDLE: "${compareBundleInput}" must export { loadModel, PixiRig } or an @rig-c/play package/bundle exporting { loadModel, RigPlayer }`,
        );
      }
      mode = 'rig-play';
      entryPath = join(tmpDir, 'compare-rig-entry.ts');
      writeFileSync(
        entryPath,
        `export { loadModel, RigPlayer } from ${JSON.stringify(entryFile)};
export { PixiRenderer, PixiRig } from ${JSON.stringify(resolve(root, 'packages/pixi/src/index.ts'))};\n`,
      );
    }

    const shimPixiPath = join(tmpDir, 'pixi-host-shim.mjs');
    writeFileSync(shimPixiPath, PIXI_HOST_SHIM_CODE);
    const options = { entryPath, aliasPlayTarget: hasPixi ? null : entryFile };
    const [adapterAndRuntime, includingPixiHost, browserBuild] = await Promise.all([
      hasPixi ? direct : build({ ...options, external: ['pixi.js'] }),
      build({ ...options, external: [] }),
      build({ ...options, external: [], shimPixiPath, inspect: true }),
    ]);

    if (!browserBuild.names.includes('loadModel') || !browserBuild.names.includes('PixiRig')) {
      throw new Error(
        `BENCH_COMPARE_BUNDLE: compiled bundle for "${compareBundleInput}" is missing { loadModel, PixiRig } exports`,
      );
    }

    return {
      sourcePath: compareBundleInput,
      resolvedPath: entryFile,
      mode,
      sha256: createHash('sha256').update(adapterAndRuntime.buf).digest('hex'),
      adapterAndRuntime: sizes(adapterAndRuntime.buf),
      includingPixiHost: sizes(includingPixiHost.buf),
      browserCode: browserBuild.buf.toString('utf8'),
    };
  } finally {
    rmSync(tmpDir, { recursive: true, force: true });
  }
}

export async function measureBundles() {
  const tmpDir = mkdtempSync(join(tmpdir(), 'bench-bundles-'));

  const spineEntryPath = join(tmpDir, 'spine-entry.ts');
  const rigEntryPath = join(tmpDir, 'rig-entry.ts');

  writeFileSync(
    spineEntryPath,
    `export {
      AtlasAttachmentLoader,
      SkeletonJson,
      Spine,
      SpineTexture,
      TextureAtlas,
    } from ${JSON.stringify(resolve(root, 'tests/oracle/pixi-spine-bridge.ts'))};\n`,
  );
  writeFileSync(
    rigEntryPath,
    `export { loadModel, RigPlayer } from ${JSON.stringify(resolve(root, 'node_modules/@rig-c/play/dist/index.js'))};
export { PixiRenderer, PixiRig } from ${JSON.stringify(resolve(root, 'packages/pixi/src/index.ts'))};\n`,
  );

  const bundleEntry = async (entryPath, external) => {
    const result = await Bun.build({
      entrypoints: [entryPath],
      minify: true,
      format: 'esm',
      target: 'browser',
      external,
    });
    if (!result.success || result.outputs.length === 0) {
      throw new Error(`BENCH_BUNDLE_FAILED: ${JSON.stringify(result.logs)}`);
    }
    return sizes(Buffer.from(await result.outputs[0].arrayBuffer()));
  };

  try {
    const [spineAdapterOnly, spineWithPixi, rigAdapterOnly, rigWithPixi] = await Promise.all([
      bundleEntry(spineEntryPath, ['pixi.js']),
      bundleEntry(spineEntryPath, []),
      bundleEntry(rigEntryPath, ['pixi.js']),
      bundleEntry(rigEntryPath, []),
    ]);

    return {
      'spine-pixi-v8': {
        adapterAndRuntime: spineAdapterOnly,
        includingPixiHost: spineWithPixi,
      },
      'rig-c-pixi': {
        adapterAndRuntime: rigAdapterOnly,
        includingPixiHost: rigWithPixi,
      },
    };
  } finally {
    rmSync(tmpDir, { recursive: true, force: true });
  }
}
