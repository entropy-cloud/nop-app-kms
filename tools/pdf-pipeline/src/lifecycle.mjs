// src/lifecycle.mjs — bind, track sockets, and drain on close.
//
// close() defaults to config.server.shutdownGraceMs; after the grace period the
// remaining sockets are destroyed. `routes` is injectable for tests only.

import { createServer } from 'node:http';

import { createRequestHandler } from './router.mjs';

export async function startServer({ config, log = () => {}, now = Date.now, routes }) {
  if (!Array.isArray(routes)) throw new TypeError('startServer requires a routes array');

  const routerLog =
    typeof log === 'function'
      ? log
      : (message, details) => log?.error?.({ event: 'request.error', message, ...details });

  const handler = createRequestHandler({ routes, log: routerLog, now });
  const server = createServer(handler);

  const sockets = new Set();
  server.on('connection', (socket) => {
    sockets.add(socket);
    socket.on('close', () => sockets.delete(socket));
  });

  let closing = false;
  let inFlight = 0;
  server.on('request', (req, res) => {
    inFlight += 1;
    res.on('close', () => {
      inFlight -= 1;
      // a keep-alive socket that just finished its last request is idle now;
      // closing it here lets a drain finish as soon as the work is done
      if (closing && inFlight === 0) server.closeIdleConnections?.();
    });
  });

  try {
    await new Promise((resolve, reject) => {
      const onError = (error) => {
        server.off('listening', onListening);
        reject(error);
      };
      const onListening = () => {
        server.off('error', onError);
        resolve();
      };
      server.once('error', onError);
      server.once('listening', onListening);
      server.listen(config.server.port, config.server.host);
    });
  } catch (error) {
    const bindError = new Error(
      `cannot bind ${config.server.host}:${config.server.port}: ${error.code ?? error.message}`,
    );
    bindError.name = 'BindError';
    bindError.code = 'bind-failed';
    bindError.details = { code: error.code ?? null };
    throw bindError;
  }

  const address = server.address();
  const port = address && typeof address === 'object' ? address.port : config.server.port;
  const host = config.server.host;
  const displayHost = host === '0.0.0.0' ? '127.0.0.1' : host === '::' ? '::1' : host;

  let closed = false;
  async function close({ graceMs = config.server.shutdownGraceMs } = {}) {
    if (closed) return;
    closed = true;
    closing = true;
    const finished = new Promise((resolve) => server.close(() => resolve()));
    server.closeIdleConnections?.();
    const timer = setTimeout(
      () => {
        for (const socket of sockets) socket.destroy();
      },
      Math.max(0, Number(graceMs) || 0),
    );
    timer.unref?.();
    await finished;
    clearTimeout(timer);
    for (const socket of sockets) socket.destroy();
  }

  return { server, port, url: `http://${displayHost}:${port}`, close };
}
