import { realpathSync } from 'node:fs';
import { resolve } from 'node:path';
import { defineConfig, searchForWorkspaceRoot } from 'vite';

// Launch from the checkout root, including when packages/ is a lane symlink.
const root = process.cwd();
const playEntry = process.env.PA_PLAY;

export default defineConfig({
  root,
  server: {
    fs: {
      allow: [
        searchForWorkspaceRoot(root),
        realpathSync(resolve(root, 'packages')),
        ...(playEntry ? [resolve(playEntry, '..', '..')] : []),
      ],
    },
    headers: {
      'Cross-Origin-Opener-Policy': 'same-origin',
      'Cross-Origin-Embedder-Policy': 'require-corp',
    },
  },
  optimizeDeps: { entries: ['bench/scratch-direct-write/index.html'] },
  resolve: {
    dedupe: ['pixi.js', '@rig-c/play'],
    alias: [
      ...(playEntry ? [{ find: /^@rig-c\/play$/, replacement: resolve(playEntry) }] : []),
      { find: /^@rig-c\/pixi$/, replacement: resolve(root, 'packages/pixi/src/index.ts') },
    ],
  },
});
