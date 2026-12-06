import { resolve } from 'node:path';
import { defineConfig } from 'vite';

// Launch from the checkout root, including when packages/ is a lane symlink.
const root = process.cwd();
const playEntry = process.env.PA_PLAY;

export default defineConfig({
  root,
  server: {
    headers: {
      'Cross-Origin-Opener-Policy': 'same-origin',
      'Cross-Origin-Embedder-Policy': 'require-corp',
    },
  },
  resolve: {
    preserveSymlinks: true,
    dedupe: ['pixi.js', '@rig-c/play'],
    alias: [
      ...(playEntry ? [{ find: /^@rig-c\/play$/, replacement: resolve(playEntry) }] : []),
      { find: /^@rig-c\/pixi$/, replacement: resolve(root, 'packages/pixi/src/index.ts') },
    ],
  },
});
