import { once } from 'node:events';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { createServer } from 'vite';

export function createSmokeServer(root, dependencies) {
  // Serve the document verbatim. A dev HTML transform injects /@vite/client
  // even with HMR disabled. The browser imports the consumer after load.
  writeFileSync(join(root, 'public/smoke.html'), '<!doctype html><title>Installed adapter</title>');
  return createServer({
    root, configFile: false, logLevel: 'error',
    server: { host: '127.0.0.1', port: 0, watch: null, hmr: false, ws: false },
    // With explicit entries Vite awaits the prebundle before binding. The
    // first page request never has to trigger dependency discovery.
    optimizeDeps: { noDiscovery: true, include: dependencies },
  });
}

export async function listenSmokeServer(server) {
  // Vite 6's server.listen() turns port zero into 5173. Bind Vite's own
  // HTTP server directly so the OS allocates and holds the port in one step.
  const { httpServer } = server;
  await Promise.all([
    once(httpServer, 'listening'),
    httpServer.listen(0, '127.0.0.1'),
  ]);
  return httpServer.address();
}
