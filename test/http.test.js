// -----------------------------------------------------------------------------
// The HTTPS transport against a real local HTTPS server (the test kit, its
// test certificate trusted through `ca`): size cap, deadline, beforeSend,
// late start, error bodies of any type; and the client on top of it.
// -----------------------------------------------------------------------------

import { createServer } from 'node:net';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { CODES } from '../src/ngenic/errors.js';
import { httpsRequest } from '../src/ngenic/http.js';
import { NgenicClient } from '../src/ngenic/client.js';
import { certs, httpsServer, reply } from './kit/index.mjs';

// The test certificate is issued to "device": that name points to 127.0.0.1.
const lookup = (_host, options, callback) =>
  options?.all
    ? callback(null, [{ address: '127.0.0.1', family: 4 }])
    : callback(null, '127.0.0.1', 4);

async function server(t, options) {
  const srv = await httpsServer(options);
  t.after(() => srv.close());
  const base = `https://device:${srv.port}`;
  const call = (path, extra = {}) =>
    httpsRequest({
      method: 'GET',
      url: `${base}${path}`,
      timeout: 2000,
      maxBytes: 1024,
      ca: certs.device.cert,
      lookup,
      ...extra,
    });
  return { srv, base, call };
}

test('an answer of any status and type is read whole; above the cap it is cut', async (t) => {
  const { srv, call } = await server(t, {
    routes: {
      '/ok': { a: 1 },
      '/html': reply(500, '<html>Internal error</html>'),
      '/big': reply(200, 'x'.repeat(10_000)),
    },
  });
  assert.equal((await call('/ok')).body, '{"a":1}');
  const html = await call('/html');
  assert.equal(html.status, 500);
  assert.match(html.body, /Internal error/);
  await assert.rejects(call('/big'), (err) => err.code === CODES.TOO_LARGE && err.sent === true);
  assert.equal(srv.count('/ok'), 1);
});

test('silence: a timeout, sent; beforeSend refusing: nothing reaches the server', async (t) => {
  const { srv, call } = await server(t, { routes: { '/silent': 'silent', '/x': {} } });
  await assert.rejects(
    call('/silent', { timeout: 300 }),
    (err) => err.code === CODES.TIMEOUT && err.sent,
  );
  await assert.rejects(
    call('/x', {
      beforeSend: () => {
        throw new Error('option off');
      },
    }),
    (err) => err.beforeSend === true && err.sent === false,
  );
  assert.equal(srv.count('/x'), 0);
});

test('a connection not up in time: LATE, nothing sent', async (t) => {
  const { srv, call } = await server(t, { routes: { '/x': {} } });
  await assert.rejects(
    call('/x', { sendWithin: 0 }),
    (err) => err.code === CODES.LATE && !err.sent,
  );
  assert.equal(srv.count('/x'), 0);
});

test('a deadline met before the connection is up: a timeout, never "sent" (r4, Q17)', async (t) => {
  // A server that accepts TCP but never answers the TLS handshake.
  const sockets = new Set();
  const srv = createServer((socket) => {
    sockets.add(socket);
    socket.on('error', () => {});
  });
  await new Promise((resolve) => srv.listen(0, '127.0.0.1', resolve));
  t.after(() => {
    for (const socket of sockets) {
      socket.destroy();
    }
    srv.close();
  });
  await assert.rejects(
    httpsRequest({
      method: 'PUT',
      url: `https://device:${srv.address().port}/x`,
      body: '{}',
      timeout: 300,
      maxBytes: 1024,
      ca: certs.device.cert,
      lookup,
    }),
    (err) => err.code === CODES.TIMEOUT && err.sent === false,
  );
});

test('an unknown certificate is refused before any request', async (t) => {
  const { srv, base } = await server(t, { routes: { '/x': {} } });
  await assert.rejects(
    httpsRequest({ method: 'GET', url: `${base}/x`, timeout: 2000, maxBytes: 1024, lookup }),
    (err) => err.code === CODES.UNREACHABLE,
  );
  assert.equal(srv.count('/x'), 0);
});

test('the client: bearer, User-Agent, 401 of /tunes refused, 401 elsewhere not; rate headers', async (t) => {
  const token = ['kit', 'token', '1234'].join('-');
  const rates = [];
  const { srv, base } = await server(t, {
    routes: {
      '/api/v3/tunes': (r) =>
        r.headers.authorization === `Bearer ${token}`
          ? reply(200, [], { 'x-ratelimit-remaining': '7' })
          : reply(401, ''),
      '/api/v3/tunes/t1/rooms': reply(401, '<html>no</html>', { 'content-type': 'text/html' }),
    },
  });
  const client = (value) =>
    new NgenicClient({
      token: value,
      userAgent: 'gladys-ngenic/test (+https://github.com/LM1LC3N7/gladys-ngenic)',
      apiUrl: `${base}/api/v3`,
      ca: certs.device.cert,
      request: (options) => httpsRequest({ ...options, lookup }),
      onRate: (rate) => rates.push(rate),
    });
  assert.deepEqual((await client(token).tunes()).data, []);
  assert.equal(rates.at(-1).remaining, 7);
  assert.equal(
    srv.requests[0].headers['user-agent'],
    'gladys-ngenic/test (+https://github.com/LM1LC3N7/gladys-ngenic)',
  );
  await assert.rejects(client('wrong-token').tunes(), (err) => err.code === CODES.REFUSED);
  await assert.rejects(
    client(token).rooms('t1'),
    (err) => err.code === CODES.HTTP && err.status === 401 && !String(err.message).includes(token),
  );
});
