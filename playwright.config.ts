import { join } from 'node:path';
import { defineConfig } from '@playwright/test';

const DEFAULT_PORT = 4322;

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

// Playwright prepends "**/" to string testIgnore globs and matches them against
// full paths, so anchor a RegExp to this checkout's root to ignore only a
// nested .worktrees directory inside it (not an ancestor segment).
const nestedWorktreesIgnore = new RegExp(
  `^${escapeRegExp(join(import.meta.dirname, '.worktrees').replaceAll('\\', '/'))}(?:/|$)`,
);

function resolveTestPort(raw: string | undefined): number {
  if (raw === undefined) return DEFAULT_PORT;
  const port = Number(raw);
  if (!/^\d+$/.test(raw) || !Number.isInteger(port) || port < 1024 || port > 65535) {
    throw new Error(
      `TEST_PORT must be an integer between 1024 and 65535, got "${raw}".`,
    );
  }
  return port;
}

const port = resolveTestPort(process.env.TEST_PORT);

export default defineConfig({
  testDir: '.',
  testMatch: ['packages/**/tests/*.spec.ts', 'examples/**/tests/*.spec.ts'],
  testIgnore: [nestedWorktreesIgnore],
  timeout: 60_000,
  expect: { timeout: 30_000 },
  workers: 2,
  retries: 0,
  forbidOnly: !!process.env.CI,
  reporter: 'list',
  use: {
    baseURL: `http://localhost:${port}`,
    viewport: { width: 900, height: 640 },
    deviceScaleFactor: 1,
  },
  projects: [
    { name: 'chromium', use: { browserName: 'chromium' } },
    { name: 'webkit', workers: 1, use: { browserName: 'webkit' } },
  ],
  webServer: {
    command: `bun run build && bunx vite preview --port ${port} --strictPort`,
    port,
    reuseExistingServer: process.env.TEST_PORT === undefined && !process.env.CI,
    timeout: 180_000,
  },
});
