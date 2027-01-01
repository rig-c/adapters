import assert from 'node:assert/strict';
import { cpSync, existsSync, mkdtempSync, mkdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { chromium } from '@playwright/test';
import { createServer } from 'vite';
import { listenSmokeServer } from './install-smoke-server.mjs';
import { packListing, publishable, root, run } from './workspaces.mjs';

const SPEC_PATTERN = /^(@[a-z0-9._-]+\/[a-z0-9._-]+|[a-z0-9._-]+)@((?:0|[1-9][0-9]*)\.(?:0|[1-9][0-9]*)\.(?:0|[1-9][0-9]*)(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?)$/;
export const DEFAULT_REGISTRY_MAX_ATTEMPTS = 10;
export const DEFAULT_REGISTRY_INTERVAL_MS = 5000;

export function parseSpec(spec, packages = publishable()) {
  if (typeof spec !== 'string' || spec.length === 0) {
    throw new Error('SMOKE_SPEC_FORM: --spec requires <name>@<version>');
  }
  const match = SPEC_PATTERN.exec(spec);
  if (!match) {
    throw new Error(`SMOKE_SPEC_FORM: "${spec}" expected <name>@<version>`);
  }
  const [, name, version] = match;
  const pkg = packages.find((item) => item.name === name && item.private !== true);
  if (!pkg) {
    const allowed = packages.filter((item) => item.private !== true).map((item) => item.name).join(', ');
    throw new Error(`SMOKE_SPEC_PACKAGE: "${name}" is not a publishable package here (expected one of: ${allowed})`);
  }
  return { spec: `${name}@${version}`, name, version, pkg };
}

export function parseSmokeArgs(argv, packages = publishable()) {
  let specValue = null;
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--spec') {
      if (specValue !== null) throw new Error('SMOKE_ARGS: --spec may only be passed once');
      const next = argv[i + 1];
      if (!next || next.startsWith('-')) throw new Error('SMOKE_SPEC_FORM: --spec requires <name>@<version>');
      specValue = next;
      i++;
    } else if (arg.startsWith('--spec=')) {
      if (specValue !== null) throw new Error('SMOKE_ARGS: --spec may only be passed once');
      specValue = arg.slice('--spec='.length);
    } else {
      throw new Error(`SMOKE_ARGS: unknown argument "${arg}"`);
    }
  }
  if (specValue === null) return { mode: 'pack', targets: packages.map((pkg) => ({ pkg, spec: null, version: null })) };
  const parsed = parseSpec(specValue, packages);
  return { mode: 'spec', targets: [{ pkg: parsed.pkg, spec: parsed.spec, version: parsed.version }] };
}

export async function waitForRegistry(spec, expectedVersion, options = {}) {
  const maxAttempts = options.maxAttempts ?? DEFAULT_REGISTRY_MAX_ATTEMPTS;
  const intervalMs = options.intervalMs ?? DEFAULT_REGISTRY_INTERVAL_MS;
  const view = options.view ?? ((target) => run('npm', ['view', target, 'version']).trim());
  const sleep = options.sleep ?? ((ms) => new Promise((done) => setTimeout(done, ms)));
  let lastError = 'no version returned';
  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    try {
      const served = String(view(spec)).trim();
      if (served === expectedVersion) return served;
      lastError = served ? `registry returned "${served}", expected "${expectedVersion}"` : 'empty version response';
    } catch (error) {
      lastError = error instanceof Error ? error.message.split('\n')[0] : String(error);
    }
    if (attempt < maxAttempts) await sleep(intervalMs);
  }
  throw new Error(`SMOKE_REGISTRY_TIMEOUT: ${spec} was not served after ${maxAttempts} attempts (${lastError})`);
}

export function readInstalledMetadata(consumerDir, pkgName, expectedVersion = null) {
  const installedDir = join(consumerDir, 'node_modules', ...pkgName.split('/'));
  const pkgJsonPath = join(installedDir, 'package.json');
  if (!existsSync(pkgJsonPath)) {
    throw new Error(`INSTALL_PATH: ${pkgName} package.json not found in installed consumer node_modules`);
  }
  const installedPkg = JSON.parse(readFileSync(pkgJsonPath, 'utf8'));
  if (installedPkg.name !== pkgName) {
    throw new Error(`INSTALL_PATH: expected installed package "${pkgName}", found "${installedPkg.name}"`);
  }
  if (expectedVersion !== null && installedPkg.version !== expectedVersion) {
    throw new Error(`INSTALL_VERSION: expected ${pkgName}@${expectedVersion}, installed ${installedPkg.name}@${installedPkg.version}`);
  }
  const rootExport = installedPkg.exports?.['.'];
  const typesRel = typeof rootExport === 'object' && rootExport !== null && typeof rootExport.types === 'string'
    ? rootExport.types
    : (typeof installedPkg.types === 'string' ? installedPkg.types : './dist/index.d.ts');
  const declarationPath = resolve(installedDir, typesRel);
  if (!existsSync(declarationPath)) {
    throw new Error(`INSTALL_TYPES: ${pkgName} installed declaration missing at ${typesRel}`);
  }
  const declaration = readFileSync(declarationPath, 'utf8');
  return { installedDir, installedPkg, declarationPath, declaration };
}

function publishedPeers(spec) {
  const raw = run('npm', ['view', spec, 'peerDependencies', '--json']).trim();
  if (!raw) return [];
  const parsed = JSON.parse(raw);
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error(`INSTALL_PEERS: ${spec} returned invalid peerDependencies metadata`);
  }
  return Object.entries(parsed).map(([name, version]) => `${name}@${version}`);
}

export async function runInstallSmoke(argv = process.argv.slice(2)) {
  const parsed = parseSmokeArgs(argv);
  run('bun', ['run', 'fetch-assets']);
  for (const { pkg, spec, version } of parsed.targets) {
    const temp = realpathSync(mkdtempSync(join(tmpdir(), 'adapters-install-smoke-')));
    let server;
    let browser;
    try {
      const consumer = join(temp, 'consumer'); mkdirSync(consumer);
      writeFileSync(join(consumer, 'package.json'), JSON.stringify({ name: 'adapter-installed-smoke', private: true, type: 'module' }));
      if (spec) {
        await waitForRegistry(spec, version);
        const peers = publishedPeers(spec);
        console.log(run('npm', ['install', '--ignore-scripts', '--no-audit', '--no-fund', spec, ...peers], { cwd: consumer }));
      } else {
        const packDir = join(temp, 'tarballs'); mkdirSync(packDir);
        const listing = packListing(run('npm', ['pack', '--json', '--ignore-scripts', '--pack-destination', packDir], { cwd: pkg.dir }), pkg.name);
        const peers = Object.entries(pkg.peerDependencies).map(([name, ver]) => `${name}@${ver}`);
        console.log(run('npm', ['install', '--ignore-scripts', '--no-audit', '--no-fund', join(packDir, listing.filename), ...peers], { cwd: consumer }));
      }
      const graph = run('npm', ['ls', '--all', '--json'], { cwd: consumer });
      assert(!/@esotericsoftware|spine-core/.test(graph), `INSTALL_RUNTIME: ${pkg.name} dependency tree contains prohibited runtime`);
      console.log(`[bar4:installed-tree] ${pkg.name}: prohibited runtime (empty); PASS`);
      mkdirSync(join(consumer, 'public/rigs'), { recursive: true });
      cpSync(join(root, 'public/rigs/walk'), join(consumer, 'public/rigs/walk'), { recursive: true });
      cpSync(join(pkg.dir, 'smoke.ts'), join(consumer, 'smoke.ts'));
      let exportsMap = pkg.exports;
      let declaration;
      if (spec) {
        const installed = readInstalledMetadata(consumer, pkg.name, version);
        exportsMap = installed.installedPkg.exports ?? {};
        declaration = installed.declaration;
      } else {
        declaration = readFileSync(join(pkg.dir, 'dist/index.d.ts'), 'utf8');
      }
      const runtimeKeys = Object.keys(exportsMap).filter((key) => !key.includes('*'));
      assert(runtimeKeys.length > 0, `INSTALL_EXPORTS: ${pkg.name} exposes no runtime entries`);
      const namespaces = runtimeKeys.map((key, i) => `import * as api${i} from ${JSON.stringify(key === '.' ? pkg.name : pkg.name + key.slice(1))};`).join('\n');
      // Compare every runtime name with the built entry, not a second hand-kept list.
      writeFileSync(join(consumer, 'main.ts'), `${namespaces}\nimport { loadModel } from '@rig-c/play';\nimport { smoke } from './smoke.ts';\nconst namespaces = [${runtimeKeys.map((_, i) => `api${i}`).join(',')}];\nwindow.smokeResult = (async () => { const exported = namespaces.map((api) => Object.keys(api).sort()); if (exported.some((names) => names.length === 0)) throw new Error('INSTALL_EXPORTS: empty public entry'); const assets = await loadModel({ modelUrl: '/rigs/walk/skeleton.model.json' }); const pixels = await smoke(assets); return { exported, pixels }; })().catch((error) => ({ error: String(error) }));\n`);
      writeFileSync(join(consumer, 'index.html'), '<!doctype html><script type="module" src="/main.ts"></script>');
      // Type-only import all declared names: use the shipped declaration's own AST.
      const ts = await import('typescript-api');
      const ast = ts.createSourceFile('index.d.ts', declaration, ts.ScriptTarget.Latest, true);
      const names = [];
      for (const statement of ast.statements) {
        if (ts.isExportDeclaration(statement) && statement.exportClause && ts.isNamedExports(statement.exportClause)) for (const element of statement.exportClause.elements) names.push(element.name.text);
      }
      assert(names.length > 0, `INSTALL_TYPES: ${pkg.name} declarations expose no names`);
      // Referencing all imports is sufficient to force their resolution, including type-only exports.
      writeFileSync(join(consumer, 'type-smoke.ts'), `import type { ${names.join(', ')} } from '${pkg.name}';\n`);
      run('bun', [join(root, 'node_modules/typescript/bin/tsc'), '--noEmit', '--strict', '--skipLibCheck', '--target', 'ES2022', '--module', 'ESNext', '--moduleResolution', 'bundler', '--lib', 'ES2022,DOM', 'type-smoke.ts'], { cwd: consumer });
      server = await createServer({ configFile: false, root: consumer, server: { host: '127.0.0.1', port: 0 }, logLevel: 'error' });
      const address = await listenSmokeServer(server);
      browser = await chromium.launch({ args: ['--no-sandbox', '--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'] });
      const page = await browser.newPage();
      await page.goto(`http://127.0.0.1:${address.port}`);
      await page.waitForFunction(() => window.smokeResult !== undefined);
      const result = await page.evaluate(() => window.smokeResult);
      assert(!result.error, result.error);
      assert(result.pixels > 0);
      const label = spec ?? pkg.name;
      console.log(`[bar3:installed-smoke] ${label}: entries=${runtimeKeys.join(',')}, runtime exports=${JSON.stringify(result.exported)}, declared names=${names.length}, walk@0.5s pixels=${result.pixels}; PASS`);
    } finally {
      if (browser) await browser.close();
      if (server) await server.close();
      rmSync(temp, { recursive: true, force: true });
    }
  }
}

if (import.meta.main) {
  await runInstallSmoke();
}
