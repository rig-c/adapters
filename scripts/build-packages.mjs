// Builds each publishable package into its `dist/`: `bun scripts/build-packages.mjs [--package <path>]`.
//
// 1. **The module** — Vite bundles `src/index.ts` into one ESM file. Peer
//    dependencies stay bare imports; the private shared workspace is inlined.
// 2. **The types** — `tsc` writes one `.d.ts` per source module, with the shared
//    workspace's declarations beside them in `dist/shared/`. A consumer does not
//    have that workspace, so its specifier is rewritten to the shipped file.
//    `tsc` also keeps the sources' `./x.ts` specifiers in declarations (even
//    under `rewriteRelativeImportExtensions`); they ship as `./x.js`.
import { readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { build } from 'vite';
import { publishable, root, run } from './workspaces.mjs';

const SHARED = /(["'])@rig-c\/adapters-shared\1/g;
const RELATIVE_TS = /(["'])(\.{1,2}\/[^"']+)\.ts\1/g;
const tsc = (...args) => run('node', [join(root, 'node_modules/typescript/bin/tsc'), ...args]);

const selected = process.argv.includes('--package') ? process.argv[process.argv.indexOf('--package') + 1] : undefined;
const packages = publishable().filter((pkg) => selected === undefined || pkg.path === selected);
if (packages.length === 0) throw new Error(`BUILD_PACKAGE: no publishable package matches ${selected ?? '(all)'}`);
for (const pkg of packages) {
  const dist = join(pkg.dir, 'dist');
  const peers = Object.keys(pkg.peerDependencies ?? {});
  await build({
    root: pkg.dir,
    configFile: false,
    publicDir: false,
    logLevel: 'warn',
    build: {
      outDir: dist,
      emptyOutDir: true,
      minify: false,
      target: 'es2022',
      lib: { entry: resolve(pkg.dir, 'src/index.ts'), formats: ['es'], fileName: () => 'index.js' },
      rollupOptions: { external: (id) => peers.some((name) => id === name || id.startsWith(`${name}/`)) },
    },
  });
  tsc('-p', join(pkg.dir, 'tsconfig.build.json'));
  tsc('-p', join(root, 'packages/shared/tsconfig.build.json'), '--outDir', join(dist, 'shared'));
  for (const file of readdirSync(dist, { recursive: true }).filter((name) => name.endsWith('.d.ts'))) {
    const path = join(dist, file);
    const shared = `./${relative(dirname(path), join(dist, 'shared/index.js'))}`;
    writeFileSync(path, readFileSync(path, 'utf8').replace(SHARED, `'${shared}'`).replace(RELATIVE_TS, "'$2.js'"));
  }
  console.log(`BUILD_PACKAGE: ${pkg.name} -> ${pkg.path}/dist (ESM + declarations)`);
}
