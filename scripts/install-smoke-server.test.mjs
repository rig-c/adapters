import { expect, spyOn, test } from 'bun:test';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createSmokeServer, listenSmokeServer } from './install-smoke-server.mjs';

test('concurrent installed consumers bind once on port zero and serve separate modules', async () => {
  const consumers = [];
  const roots = [];
  try {
    for (const name of ['first', 'second']) {
      const root = realpathSync(mkdtempSync(join(tmpdir(), 'install-smoke-')));
      roots.push(root);
      writeFileSync(join(root, 'package.json'), JSON.stringify({ name, private: true, type: 'module' }));
      mkdirSync(join(root, 'public'));
      const dependency = join(root, 'node_modules/smoke-peer');
      mkdirSync(dependency, { recursive: true });
      writeFileSync(join(dependency, 'package.json'), JSON.stringify({ name: 'smoke-peer', exports: './index.js' }));
      writeFileSync(join(dependency, 'index.js'), `export const peer = 'peer-${name}';`);
      writeFileSync(join(root, 'main.ts'), `import { peer } from 'smoke-peer'; export const consumer: string = '${name}' + peer;`);
      const server = await createSmokeServer(root, ['smoke-peer']);
      consumers.push({ server, name, listen: spyOn(server.httpServer, 'listen') });
    }
    const results = await Promise.allSettled(consumers.map(async ({ server, name, listen }) => {
      const address = await listenSmokeServer(server);
      // Vite can silently retry on 5174. Distinct URLs alone miss that collision.
      expect(listen.mock.calls.map(args => args.slice(0, 2))).toEqual([[0, '127.0.0.1']]);
      expect(address.address).toBe('127.0.0.1');
      expect(address.port).toBeGreaterThan(0);
      // A cold server must finish preparing bare imports before the first request.
      const optimized = server.environments.client.depsOptimizer?.metadata.optimized;
      expect(Object.keys(optimized ?? {})).toEqual(['smoke-peer']);
      const origin = `http://127.0.0.1:${address.port}`;
      const document = await fetch(`${origin}/smoke.html`, { headers: { Accept: 'text/html' } });
      expect(document.status).toBe(200);
      const html = await document.text();
      expect(html).toContain('<title>Installed adapter</title>');
      expect(html).not.toContain('<script');
      const response = await fetch(`${origin}/main.ts`);
      expect(response.status).toBe(200);
      const body = await response.text();
      expect(body).toContain(name);
      expect(body).not.toContain(': string');
      const path = body.match(/from\s+["']([^"']+)["']/)?.[1];
      expect(path).toStartWith('/node_modules/.vite/deps/');
      const peer = await fetch(new URL(path, origin));
      expect(peer.status).toBe(200);
      expect(await peer.text()).toContain(`peer-${name}`);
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
