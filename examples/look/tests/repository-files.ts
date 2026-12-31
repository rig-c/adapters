import { readdirSync } from 'node:fs';
import { join } from 'node:path';

// Keep the original page suite's exact allowlist and assertions intact.
// Check the split TypeScript modules separately and require every listed file.
const splitModules = [
  'demo-api.ts',
  'dial-reader.ts',
  'inspection.ts',
  'rig-session.ts',
  'tests/look-hosts.ts',
  'tests/repository-files.ts',
  'tests/look-190-boundaries.spec.ts',
];

export function walkRepoFiles(root: string): string[] {
  const files = new Set(collectFiles(root));
  for (const name of splitModules) {
    if (!files.delete(join(root, 'examples/look', name))) {
      throw new Error(`Missing examples/look module: ${name}`);
    }
  }
  return [...files];
}

function collectFiles(dir: string): string[] {
  const ignoredDirs = new Set([
    '.git',
    'node_modules',
    'dist',
    'test-results',
    'playwright-report',
    '.worktrees',
  ]);
  const out: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (ignoredDirs.has(entry.name)) continue;
    const full = join(dir, entry.name);
    if (entry.isDirectory()) {
      out.push(...collectFiles(full));
    } else if (entry.isFile()) {
      out.push(full);
    }
  }
  return out.sort();
}
