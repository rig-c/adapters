import { expect, spyOn, test } from 'bun:test';
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createServer } from 'vite';
import { listenSmokeServer } from './install-smoke-server.mjs';

test('concurrent installed consumers bind once on port zero and serve separate modules', async () => {
  const consumers = [];
  const roots = [];
  try {
    for (const name of ['first', 'second']) {
      const root = realpathSync(mkdtempSync(join(tmpdir(), 'install-smoke-')));
      roots.push(root);
      writeFileSync(join(root, 'main.ts'), `export const consumer: string = '${name}';`);
      const server = await createServer({
        configFile: false, root, server: { host: '127.0.0.1', port: 0 }, logLevel: 'error',
      });
      consumers.push({ server, name, listen: spyOn(server.httpServer, 'listen') });
    }
    const results = await Promise.allSettled(consumers.map(async ({ server, name, listen }) => {
      const address = await listenSmokeServer(server);
      // Vite can silently retry on 5174. Distinct URLs alone miss that collision.
      expect(listen.mock.calls.map(args => args.slice(0, 2))).toEqual([[0, '127.0.0.1']]);
      expect(address.address).toBe('127.0.0.1');
      expect(address.port).toBeGreaterThan(0);
      const response = await fetch(`http://127.0.0.1:${address.port}/main.ts`);
      expect(response.status).toBe(200);
      const body = await response.text();
      expect(body).toContain(name);
      expect(body).not.toContain(': string');
      return address.port;
    }));
    const ports = results.map(result => {
      if (result.status === 'rejected') throw result.reason;
      return result.value;
    });
    expect(new Set(ports).size).toBe(2);
  } finally {
    try {
      await Promise.all(consumers.map(({ server }) => server.close()));
    } finally {
      for (const { listen } of consumers) listen.mockRestore();
      for (const root of roots) rmSync(root, { recursive: true, force: true });
    }
  }
  for (const { server } of consumers) expect(server.httpServer.listening).toBe(false);
});
