import { once } from 'node:events';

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
