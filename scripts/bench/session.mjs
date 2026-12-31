import { spawn } from 'node:child_process';
import { createServer } from 'node:net';
import { chromium } from '@playwright/test';
import { root } from '../workspaces.mjs';

export const BENCH_CHROMIUM_ARGS = Object.freeze([
  '--enable-gpu',
  '--ignore-gpu-blocklist',
  '--js-flags=--expose-gc',
  '--enable-precise-memory-info',
  '--disable-renderer-backgrounding',
  '--disable-background-timer-throttling',
  '--disable-backgrounding-occluded-windows',
]);

async function allocatePort() {
  const srv = createServer();
  await new Promise((res) => srv.listen(0, '127.0.0.1', res));
  const addr = srv.address();
  if (!addr || typeof addr === 'string') throw new Error('BENCH_PORT: failed to allocate TCP port');
  const port = addr.port;
  await new Promise((res) => srv.close(() => res()));
  return port;
}

async function startViteServer(port) {
  const child = spawn(
    'bunx',
    ['--no-install', 'vite', '--host', '127.0.0.1', '--port', String(port), '--strictPort'],
    { cwd: root, stdio: 'ignore', env: { ...process.env, RIG_BENCH: '1' } },
  );
  const url = `http://127.0.0.1:${port}/bench/index.html`;
  const deadline = Date.now() + 20_000;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(url);
      if (res.ok) return { child, baseUrl: `http://127.0.0.1:${port}` };
    } catch {
      // wait for server
    }
    await new Promise((r) => setTimeout(r, 150));
  }
  child.kill('SIGTERM');
  throw new Error(`BENCH_SERVER_TIMEOUT: Vite server did not start on port ${port}`);
}

export async function withBenchSession(run) {
  const port = await allocatePort();
  const { child: server, baseUrl } = await startViteServer(port);

  try {
    const browser = await chromium.launch({
      headless: true,
      args: [...BENCH_CHROMIUM_ARGS],
    });
    try {
      return await run(browser, baseUrl);
    } finally {
      await browser.close();
    }
  } finally {
    server.kill('SIGTERM');
  }
}
