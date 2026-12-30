import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { gzipSync } from 'node:zlib';
import { root } from '../workspaces.mjs';

export function parseCompareBundleArgs(args) {
  const selectors = args.flatMap((value, index) =>
    value === '--compare-bundle' || value.startsWith('--compare-bundle=') ? [index] : [],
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
  if (!value || value.startsWith('--')) {
    throw new Error('BENCH_COMPARE_BUNDLE: missing path after --compare-bundle');
  }
  return value;
}

function resolveCompareBundleEntry(compareBundleInput) {
  const resolvedInput = resolve(root, compareBundleInput);
  if (!existsSync(resolvedInput)) {
    throw new Error(
      `BENCH_COMPARE_BUNDLE: path not found "${compareBundleInput}" (${resolvedInput})`,
    );
  }
  const st = statSync(resolvedInput);
  if (!st.isDirectory()) return resolvedInput;

  const candidates = [];
  const pkgPath = join(resolvedInput, 'package.json');
  if (existsSync(pkgPath)) {
    try {
      const pkg = JSON.parse(readFileSync(pkgPath, 'utf8'));
      const exp = pkg.exports?.['.'];
      const exportImport = typeof exp === 'string' ? exp : exp?.import;
      if (typeof exportImport === 'string') candidates.push(resolve(resolvedInput, exportImport));
      if (typeof pkg.main === 'string') candidates.push(resolve(resolvedInput, pkg.main));
    } catch {
      // fall through to standard entry paths
    }
  }
  candidates.push(
    join(resolvedInput, 'dist/index.js'),
    join(resolvedInput, 'src/index.ts'),
  );
  for (const candidate of candidates) {
    if (existsSync(candidate) && !statSync(candidate).isDirectory()) {
      return candidate;
    }
  }
  throw new Error(
    `BENCH_COMPARE_BUNDLE: no entry module found in directory "${compareBundleInput}" (${resolvedInput})`,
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

function hasNamedExports(esmText, names) {
  const exportMatches = [...esmText.matchAll(/export\s*\{([^}]*)\}/g)];
  const exported = new Set();
  for (const m of exportMatches) {
    for (const part of m[1].split(',')) {
      const tokens = part.trim().split(/\s+as\s+/);
      const exportedName = (tokens[1] ?? tokens[0] ?? '').trim();
      if (exportedName) exported.add(exportedName);
    }
  }
  for (const m of esmText.matchAll(/export\s+(?:async\s+)?(?:function|class|const|let|var)\s+([A-Za-z0-9_$]+)/g)) {
    exported.add(m[1]);
  }
  return names.every((n) => exported.has(n));
}

export async function prepareCompareBundle(compareBundleInput) {
  const entryFile = resolveCompareBundleEntry(compareBundleInput);
  const tmpDir = mkdtempSync(join(tmpdir(), 'bench-compare-'));

  const buildEsm = async (entryPath, external, plugins = [], aliasPlayTarget = null, shimPixiPath = null) => {
    let buf;
    if (typeof Bun !== 'undefined' && typeof Bun.build === 'function') {
      const result = await Bun.build({
        entrypoints: [entryPath],
        minify: true,
        format: 'esm',
        target: 'browser',
        external,
        plugins,
      });
      if (!result.success || result.outputs.length === 0) {
        throw new Error(
          `BENCH_COMPARE_BUNDLE: failed to build "${compareBundleInput}": ${JSON.stringify(result.logs)}`,
        );
      }
      buf = Buffer.from(await result.outputs[0].arrayBuffer());
    } else {
      const outPath = join(
        tmpDir,
        `out-${Math.random().toString(36).slice(2)}.mjs`,
      );
      const scriptPath = join(
        tmpDir,
        `build-${Math.random().toString(36).slice(2)}.mjs`,
      );
      writeFileSync(
        scriptPath,
        `import { writeFileSync } from 'node:fs';
const plugins = [];
const aliasPlayTarget = ${JSON.stringify(aliasPlayTarget)};
const shimPixiPath = ${JSON.stringify(shimPixiPath)};
if (aliasPlayTarget) {
  plugins.push({
    name: 'alias-compare-rig-play',
    setup(build) {
      build.onResolve({ filter: /^@rig-c\\/play$/ }, () => ({ path: aliasPlayTarget }));
    },
  });
}
if (shimPixiPath) {
  plugins.push({
    name: 'shim-pixi-host',
    setup(build) {
      build.onResolve({ filter: /^pixi\\.js$/ }, () => ({ path: shimPixiPath }));
    },
  });
}
const res = await Bun.build({
  entrypoints: [${JSON.stringify(entryPath)}],
  minify: true,
  format: 'esm',
  target: 'browser',
  external: ${JSON.stringify(external)},
  plugins,
});
if (!res.success || res.outputs.length === 0) {
  console.error(JSON.stringify(res.logs));
  process.exit(1);
}
writeFileSync(${JSON.stringify(outPath)}, Buffer.from(await res.outputs[0].arrayBuffer()));
`,
      );
      const sub = spawnSync('bun', [scriptPath], { cwd: root, stdio: 'pipe' });
      if (sub.status !== 0 || !existsSync(outPath)) {
        throw new Error(
          `BENCH_COMPARE_BUNDLE: failed to build "${compareBundleInput}": ${sub.stderr.toString('utf8')}`,
        );
      }
      buf = readFileSync(outPath);
    }
    return {
      buf,
      text: buf.toString('utf8'),
      rawBytes: buf.byteLength,
      gzipBytes: gzipSync(buf, { level: 9 }).byteLength,
    };
  };

  try {
    let directBuild = null;
    try {
      directBuild = await buildEsm(entryFile, ['pixi.js']);
    } catch (err) {
      throw new Error(
        `BENCH_COMPARE_BUNDLE: failed to bundle "${compareBundleInput}": ${err instanceof Error ? err.message : String(err)}`,
      );
    }

    let finalEntryPath = entryFile;
    let aliasPlugins = [];
    let mode = 'rig-pixi-bundle';

    if (hasNamedExports(directBuild.text, ['loadModel', 'PixiRig'])) {
      finalEntryPath = entryFile;
    } else if (hasNamedExports(directBuild.text, ['loadModel', 'RigPlayer'])) {
      mode = 'rig-play';
      finalEntryPath = join(tmpDir, 'compare-rig-entry.ts');
      writeFileSync(
        finalEntryPath,
        `export { loadModel, RigPlayer } from ${JSON.stringify(entryFile)};
export { PixiRenderer, PixiRig } from ${JSON.stringify(resolve(root, 'packages/pixi/src/index.ts'))};\n`,
      );
      aliasPlugins = [
        {
          name: 'alias-compare-rig-play',
          setup(build) {
            build.onResolve({ filter: /^@rig-c\/play$/ }, () => ({ path: entryFile }));
          },
        },
      ];
    } else if (hasNamedExports(directBuild.text, ['PixiRig'])) {
      throw new Error(
        `BENCH_COMPARE_BUNDLE: "${compareBundleInput}" is an @rig-c/pixi package (exports PixiRig without loadModel) and is not a comparison input; pass an @rig-c/play package/bundle or a module exporting { loadModel, PixiRig }`,
      );
    } else {
      throw new Error(
        `BENCH_COMPARE_BUNDLE: "${compareBundleInput}" must export { loadModel, PixiRig } or an @rig-c/play package/bundle exporting { loadModel, RigPlayer }`,
      );
    }

    const pixiShimPath = join(tmpDir, 'pixi-host-shim.mjs');
    writeFileSync(pixiShimPath, PIXI_HOST_SHIM_CODE);
    const browserPlugins = [
      ...aliasPlugins,
      {
        name: 'shim-pixi-host',
        setup(build) {
          build.onResolve({ filter: /^pixi\.js$/ }, () => ({ path: pixiShimPath }));
        },
      },
    ];

    const [adapterAndRuntime, includingPixiHost, browserBuild] = await Promise.all([
      buildEsm(finalEntryPath, ['pixi.js'], aliasPlugins, mode === 'rig-play' ? entryFile : null, null),
      buildEsm(finalEntryPath, [], aliasPlugins, mode === 'rig-play' ? entryFile : null, null),
      buildEsm(finalEntryPath, [], browserPlugins, mode === 'rig-play' ? entryFile : null, pixiShimPath),
    ]);

    if (!hasNamedExports(browserBuild.text, ['loadModel', 'PixiRig'])) {
      throw new Error(
        `BENCH_COMPARE_BUNDLE: compiled bundle for "${compareBundleInput}" is missing { loadModel, PixiRig } exports`,
      );
    }

    const sha256 = createHash('sha256').update(adapterAndRuntime.buf).digest('hex');

    return {
      sourcePath: compareBundleInput,
      resolvedPath: entryFile,
      mode,
      sha256,
      adapterAndRuntime: {
        rawBytes: adapterAndRuntime.rawBytes,
        gzipBytes: adapterAndRuntime.gzipBytes,
      },
      includingPixiHost: {
        rawBytes: includingPixiHost.rawBytes,
        gzipBytes: includingPixiHost.gzipBytes,
      },
      browserCode: browserBuild.text,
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
    const buf = Buffer.from(await result.outputs[0].arrayBuffer());
    return {
      rawBytes: buf.byteLength,
      gzipBytes: gzipSync(buf, { level: 9 }).byteLength,
    };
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
