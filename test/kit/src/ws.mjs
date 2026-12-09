// A minimal WebSocket device on 127.0.0.1, on the `ws` package of the
// calling repo (the kit itself depends on nothing): pass `WebSocketServer`,
// or `from` (a directory whose node_modules holds ws, default the cwd).

import { createRequire } from 'node:module';
import { join } from 'node:path';
import { HOST } from './util.mjs';

/** The `ws` module as resolved from `dir` (a repo with ws in its node_modules). */
export function loadWs(dir = process.cwd()) {
  try {
    return createRequire(join(dir, 'package.json'))('ws');
  } catch {
    throw new Error(`ws not found from ${dir}: pass { from: '<repo with ws>' } or { WebSocketServer }`);
  }
}

/**
 * - onConnection(client, request): what to send at once, or nothing;
 * - onMessage(text, client): the answer (object -> JSON, string), or nothing.
 */
export async function wsServer({ WebSocketServer, from, onConnection, onMessage, ...options } = {}) {
  const Server = WebSocketServer ?? loadWs(from).WebSocketServer;
  const wss = new Server({ host: HOST, port: 0, ...options });
  await new Promise((resolve, reject) => {
    wss.once('listening', resolve);
    wss.once('error', reject);
  });
  const send = (client, data) => {
    if (data != null) client.send(typeof data === 'string' || Buffer.isBuffer(data) ? data : JSON.stringify(data));
  };
  const srv = {
    host: HOST,
    port: wss.address().port,
    url: '',
    connections: 0,
    clients: wss.clients,
    /** { at, data (text) } of every message received. */
    messages: [],
    broadcast(data) {
      for (const client of wss.clients) send(client, data);
    },
    async close() {
      for (const client of wss.clients) client.terminate();
      await new Promise((resolve) => wss.close(() => resolve()));
    },
  };
  srv.url = `ws://${HOST}:${srv.port}`;
  wss.on('connection', (client, request) => {
    srv.connections += 1;
    client.on('error', () => {});
    client.on('message', async (raw) => {
      const data = raw.toString();
      srv.messages.push({ at: performance.now(), data });
      send(client, await onMessage?.(data, client));
    });
    send(client, onConnection?.(client, request));
  });
  return srv;
}
