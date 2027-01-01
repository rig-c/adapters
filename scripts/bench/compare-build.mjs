import { writeFileSync } from 'node:fs';

// Node callers launch this same builder in Bun. Both routes must resolve the
// candidate player and the browser's Pixi host identically.
export async function buildCompareEntry({ entryPath, external, aliasPlayTarget, shimPixiPath, inspect }) {
  const plugins = [];
  if (aliasPlayTarget) {
    plugins.push({
      name: 'alias-compare-rig-play',
      setup(build) {
        build.onResolve({ filter: /^@rig-c\/play$/ }, () => ({ path: aliasPlayTarget }));
      },
    });
  }
  if (shimPixiPath) {
    plugins.push({
      name: 'shim-pixi-host',
      setup(build) {
        build.onResolve({ filter: /^pixi\.js$/ }, () => ({ path: shimPixiPath }));
      },
    });
  }
  const result = await Bun.build({
    entrypoints: [entryPath],
    minify: true,
    format: 'esm',
    target: 'browser',
    external,
    plugins,
  });
  if (!result.success || !result.outputs.length) throw new Error(JSON.stringify(result.logs));
  const buf = Buffer.from(await result.outputs[0].arrayBuffer());
  const names = inspect ? new Bun.Transpiler({ loader: 'js' }).scan(buf).exports : [];
  return { buf, names };
}

if (import.meta.main) {
  const [options, output] = process.argv.slice(2);
  const { buf, names } = await buildCompareEntry(JSON.parse(options));
  writeFileSync(output, buf);
  console.log(JSON.stringify(names));
}
