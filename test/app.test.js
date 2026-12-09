// -----------------------------------------------------------------------------
// End to end: the real SDK wiring (src/handlers.js) against the SDK's fake
// Gladys and a fake Ngenic API behind the injected transport. Timers and
// Date are mocked: the tests move the clock, and the clocks of the app also
// move by 1 µs at every read (never a frozen clock between two ticks). The
// cleanup (stop()) is bounded by a real timer: a regression fails, never hangs.
// -----------------------------------------------------------------------------

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DEVICE_TRANSPORTS } from '@gladysassistant/integration-sdk';
import { createFakeGladys } from '@gladysassistant/integration-sdk/testing';
import { NgenicApp } from '../src/app.js';
import { ACTIONS, HOUR, MINUTE, SECOND } from '../src/constants.js';
import { registerHandlers } from '../src/handlers.js';
import { fingerprintsOf, memoryStore } from '../src/store.js';
import {
  ATTIC,
  BEDROOM,
  LIVING,
  NOW,
  OTHER_TOKEN,
  SENSOR1,
  SENSOR3,
  TOKEN,
  TUNE,
  TUNE2,
  fakeNgenic,
  room,
  settle,
} from './fixtures/fakeNgenic.js';

// Real timers, taken before any test mocks them.
const realSetTimeout = globalThis.setTimeout;
const realClearTimeout = globalThis.clearTimeout;

/** `promise` within `ms` of real time, else a failure (never a hung test). */
function bounded(promise, what, ms = 5000) {
  let handle;
  const limit = new Promise((_, reject) => {
    handle = realSetTimeout(() => reject(new Error(`${what} did not end within ${ms} ms`)), ms);
  });
  return Promise.race([promise, limit]).finally(() => realClearTimeout(handle));
}

const CONFIG = { token: TOKEN };
const SETPOINTS = { ...CONFIG, allow_setpoints: true };
const roomDevice = (roomId, tune = TUNE) => `ext:test-integration:ngenic:${tune}_${roomId}`;
const tuneDevice = (tune = TUNE) => `ext:test-integration:ngenic:${tune}`;
const feature = (device, role) => `${device}:${role}`;

async function setup(
  t,
  {
    config = CONFIG,
    ngenic = fakeNgenic(),
    create = true,
    store = memoryStore(),
    logs = [],
    getConfig,
  } = {},
) {
  t.mock.timers.enable({ apis: ['setTimeout', 'setInterval', 'Date'], now: NOW });
  const gladys = createFakeGladys({ config });
  if (getConfig) {
    gladys.getConfig = getConfig(gladys.getConfig.bind(gladys));
  }
  let drift = 0;
  const app = new NgenicApp({
    gladys,
    logger: recorder(logs),
    userAgent: 'gladys-ngenic/test (+https://github.com/LM1LC3N7/gladys-ngenic)',
    request: ngenic.request,
    store,
    monotonic: () => Date.now() + (drift += 0.001),
    now: () => Date.now() + drift,
  });
  registerHandlers(gladys, app);
  const advance = async (ms, step = 100) => {
    for (let elapsed = 0; elapsed < ms; elapsed += step) {
      t.mock.timers.tick(Math.min(step, ms - elapsed));
      await settle();
    }
  };
  // The first read runs inside the 'connected' event: the clock moves until it ends (bounded).
  let connected = false;
  const connecting = gladys.connect().finally(() => (connected = true));
  await settle();
  for (let elapsed = 0; elapsed < MINUTE && !connected; elapsed += 50) {
    await advance(50, 50);
  }
  await connecting;
  t.after(async () => {
    // The real timers back: the 2 s bound of stop() runs even in the cleanup.
    t.mock.timers.reset();
    await bounded(app.stop(), 'stop()');
  });
  if (create) {
    for (const d of [...gladys.fake.discoveredDevices]) {
      await gladys.fake.deviceCreated(d);
    }
    await settle();
  }
  /** A command on a feature of a created device; resolves with the ack. */
  const command = async (device, role, value, { wait = 5 * SECOND } = {}) => {
    const ack = start(device, role, value);
    await settle();
    await advance(wait, 50);
    return ack.value;
  };
  /** A command started; `.value` holds the ack once it came. */
  const start = (device, role, value) => {
    const d = gladys.fake.devices.find((x) => x.external_id === device) ?? { external_id: device };
    const target = d.features?.find((f) => f.external_id === feature(device, role)) ?? {
      external_id: feature(device, role),
    };
    const holder = {};
    gladys.fake.setValue(d, target, value).then((a) => (holder.value = a));
    return holder;
  };
  return { gladys, app, ngenic, advance, logs, command, start, store };
}

const recorder = (logs) =>
  Object.fromEntries(
    ['debug', 'info', 'warn', 'error'].map((level) => [
      level,
      (...args) => logs.push(args.map((a) => (a instanceof Error ? a.stack : String(a))).join(' ')),
    ]),
  );

const last = (gladys, device, role) => gladys.fake.lastState(feature(device, role));
const message = (gladys) => gladys.fake.connectionStatus?.message ?? {};
const puts = (ngenic) => ngenic.requests.filter((r) => r.method === 'PUT');
const ok = (ack) => ack?.success === true;
const error = (ack) => ack?.error ?? ack?.message ?? JSON.stringify(ack);

// --- Configuration and reads ---------------------------------------------------------

test('an empty configuration asks for the token and reads nothing', async (t) => {
  const { gladys, ngenic } = await setup(t, { config: {} });
  assert.equal(gladys.fake.connectionStatus.connected, false);
  assert.match(message(gladys).fr, /jeton d’accès personnel/);
  assert.equal(ngenic.requests.length, 0);
  const ack = await gladys.fake.action(ACTIONS.TEST_CONNECTION);
  assert.match(ack.data.message.en, /personal access token/);
});

test('a token with a space inside is refused before any request', async (t) => {
  const { gladys, ngenic } = await setup(t, { config: { token: 'abc def ghi jkl' } });
  assert.match(message(gladys).en, /not a personal access token/);
  assert.equal(ngenic.requests.length, 0);
});

test('reads the Tune, its rooms and measurements; devices and states', async (t) => {
  const { gladys, ngenic } = await setup(t);
  assert.equal(gladys.fake.connectionStatus.connected, true);
  assert.match(message(gladys).en, /Connected: 1 Tune system\(s\), 2 room\(s\)/);
  const ids = gladys.fake.discoveredDevices.map((d) => d.external_id).sort();
  assert.deepEqual(ids, [tuneDevice(), roomDevice(LIVING), roomDevice(BEDROOM)].sort());
  const living = gladys.fake.discoveredDevices.find((d) => d.external_id === roomDevice(LIVING));
  assert.equal(living.name, 'Living room (Ngenic)');
  assert.ok(living.name.length <= 30);
  assert.deepEqual(
    living.features.map((f) => f.external_id.slice(living.external_id.length + 1)),
    ['temperature', 'humidity', 'target-temperature', 'battery'],
  );
  assert.equal(last(gladys, roomDevice(LIVING), 'temperature'), 21.875);
  assert.equal(last(gladys, roomDevice(LIVING), 'humidity'), 41.2);
  assert.equal(last(gladys, roomDevice(LIVING), 'target-temperature'), 21.5);
  assert.equal(last(gladys, roomDevice(LIVING), 'battery'), 86);
  assert.equal(last(gladys, roomDevice(BEDROOM), 'battery'), 100);
  assert.equal(last(gladys, tuneDevice(), 'outdoor-temperature'), -3.5);
  assert.equal(last(gladys, tuneDevice(), 'status'), 'Connecté');
  // The principal user's name and e-mail never reach Gladys.
  assert.doesNotMatch(JSON.stringify(gladys.fake.discoveredDevices), /Jane|jane@/);
  // The module's own User-Agent, the token as a bearer.
  assert.ok(ngenic.requests.every((r) => /^gladys-ngenic\//.test(r.userAgent)));
  assert.ok(ngenic.requests.every((r) => r.auth === `Bearer ${TOKEN}`));
  const badge = gladys.fake.transports?.find?.((b) => b.external_id === roomDevice(LIVING));
  if (badge) {
    assert.equal(badge.transport, DEVICE_TRANSPORTS.CLOUD);
  }
});

test('polls every 5 minutes, never sooner; the Tune list every 6 h', async (t) => {
  const { ngenic, advance } = await setup(t);
  const rooms = () => ngenic.count('GET /tunes/' + TUNE + '/rooms');
  const first = rooms();
  await advance(4 * MINUTE, SECOND);
  assert.equal(rooms(), first);
  await advance(MINUTE + SECOND, SECOND);
  assert.equal(rooms(), first + 1);
  assert.equal(ngenic.requests.filter((r) => r.path === '/tunes').length, 1);
});

test('a stale, empty or unknown measurement is never published (never 0)', async (t) => {
  const ngenic = fakeNgenic();
  ngenic.measurementAge = 3 * HOUR;
  ngenic.measurements[TUNE].humidity_relative_percent = [
    { uuid: SENSOR1, value: 50, hasValue: false },
  ];
  const { gladys } = await setup(t, { ngenic });
  assert.equal(last(gladys, roomDevice(LIVING), 'temperature'), undefined);
  assert.equal(last(gladys, roomDevice(LIVING), 'humidity'), undefined);
  assert.equal(last(gladys, tuneDevice(), 'outdoor-temperature'), undefined);
  // The setpoint is not a measurement: read now, published.
  assert.equal(last(gladys, roomDevice(LIVING), 'target-temperature'), 21.5);
});

test('a measurement is published once per source time, again when Gladys reconnects', async (t) => {
  const ngenic = fakeNgenic();
  const fixed = NOW - 60_000;
  for (const m of ngenic.measurements[TUNE].temperature_C) {
    m.time = fixed;
  }
  const store = memoryStore();
  const { gladys, advance, app } = await setup(t, { ngenic, store });
  const count = () =>
    gladys.fake.states.filter(
      (s) => s.device_feature_external_id === feature(roomDevice(LIVING), 'temperature'),
    ).length;
  const first = count();
  assert.equal(first, 1);
  // Past the 30 min heartbeat of the publisher: still not published again.
  await advance(40 * MINUTE, 5 * SECOND);
  assert.equal(count(), first, 'same source time: not published again');
  assert.equal(store.data.sourceTimes[`${TUNE}_${LIVING}:temperature`] > 0, true);
  await app.connected(CONFIG);
  await settle();
  assert.equal(count(), first + 1, 'Gladys restarted: published again while fresh');
});

test('a restart does not publish an old measurement again as new', async (t) => {
  const ngenic = fakeNgenic();
  const fixed = NOW - 60_000;
  for (const m of ngenic.measurements[TUNE].temperature_C) {
    m.time = fixed;
  }
  const store = memoryStore({ sourceTimes: { [`${TUNE}_${LIVING}:temperature`]: fixed } });
  const { gladys } = await setup(t, { ngenic, store, create: false });
  for (const d of [...gladys.fake.discoveredDevices]) {
    gladys.fake.devices.push(d);
  }
  await gladys.fake.configUpdated({ ...CONFIG, poll_interval: 301 });
  await settle();
  const states = gladys.fake.states.filter(
    (s) => s.device_feature_external_id === feature(roomDevice(LIVING), 'temperature'),
  );
  assert.equal(states.length, 0);
});

// --- Token ---------------------------------------------------------------------------

test('a token refused by GET /tunes stops every read, persisted; a new token is tried', async (t) => {
  const ngenic = fakeNgenic({ token: OTHER_TOKEN });
  const store = memoryStore();
  const logs = [];
  const { gladys, advance } = await setup(t, { ngenic, store, logs });
  assert.equal(gladys.fake.connectionStatus.connected, false);
  assert.match(message(gladys).en, /refused this token/);
  const before = ngenic.requests.length;
  await advance(3 * HOUR, 10 * SECOND);
  assert.equal(ngenic.requests.length, before, 'no automatic try');
  assert.equal(store.data.refused.length, 2);
  assert.doesNotMatch(JSON.stringify(store.data), new RegExp(TOKEN));
  assert.ok(logs.every((l) => !l.includes(TOKEN)));
  assert.doesNotMatch(JSON.stringify(message(gladys)), new RegExp(TOKEN));
  // A new token: tried at once.
  const saved = gladys.fake.configUpdated({ token: OTHER_TOKEN });
  await advance(SECOND, 50);
  await saved;
  assert.equal(gladys.fake.connectionStatus.connected, true);
  assert.equal(store.data.refused, null);
});

test('after a restart, the refused token is not sent; the button tries it', async (t) => {
  const ngenic = fakeNgenic({ token: OTHER_TOKEN });
  const salt = 'a'.repeat(24);
  const store = memoryStore({ salt, refused: fingerprintsOf(salt, TOKEN) });
  const { gladys, advance } = await setup(t, { ngenic, store });
  assert.equal(ngenic.requests.length, 0);
  assert.match(message(gladys).en, /refused this token/);
  ngenic.tokens.add(TOKEN);
  const ack = gladys.fake.action(ACTIONS.TEST_CONNECTION);
  await advance(SECOND, 50);
  assert.match((await ack).data.message.en, /Connected/);
  assert.equal(store.data.refused, null);
});

test('a new token whose fingerprints coincide with the refused one is still tried in the run', async (t) => {
  const salt = 'b'.repeat(24);
  // A bounded search for a second token with the same two 8-bit fingerprints.
  const target = fingerprintsOf(salt, TOKEN);
  let twin;
  for (let i = 0; i < 2_000_000 && !twin; i += 1) {
    const candidate = `twin-token-${i}`;
    const fp = fingerprintsOf(salt, candidate);
    if (fp[0] === target[0] && fp[1] === target[1]) {
      twin = candidate;
    }
  }
  assert.ok(twin, 'a coinciding token was found within the bound');
  const ngenic = fakeNgenic({ token: twin });
  const store = memoryStore({ salt });
  const { gladys, advance } = await setup(t, { ngenic, store });
  assert.match(message(gladys).en, /refused this token/);
  const saved = gladys.fake.configUpdated({ token: twin });
  await advance(SECOND, 50);
  await saved;
  assert.equal(gladys.fake.connectionStatus.connected, true, 'the new token was sent');
});

test('a 401 on a secondary route is not a refusal of the token', async (t) => {
  const ngenic = fakeNgenic();
  ngenic.fail('measurements/latest', { status: 401, times: 10 });
  ngenic.fail('nodestatus', { status: 403, times: 10 });
  const { gladys, advance } = await setup(t, { ngenic });
  assert.equal(gladys.fake.connectionStatus.connected, true);
  assert.equal(last(gladys, roomDevice(LIVING), 'target-temperature'), 21.5);
  const latest = ngenic.count('measurements/latest');
  await advance(6 * MINUTE, SECOND);
  // Spaced: 10 min before the refused route is asked again.
  assert.equal(ngenic.count('measurements/latest'), latest);
  await advance(5 * MINUTE, SECOND);
  assert.ok(ngenic.count('measurements/latest') > latest);
});

// --- Pauses ----------------------------------------------------------------------------

test('a 429 pauses the account for its Retry-After, persisted, and holds across a restart', async (t) => {
  const ngenic = fakeNgenic();
  ngenic.fail('GET /tunes', { status: 429, headers: { 'retry-after': '1800' } });
  const store = memoryStore();
  const { gladys, advance } = await setup(t, { ngenic, store });
  assert.match(message(gladys).en, /slow down/);
  const count = ngenic.requests.length;
  await advance(25 * MINUTE, 10 * SECOND);
  assert.equal(ngenic.requests.length, count);
  assert.ok(store.data.pausedUntil > Date.now());
  await advance(6 * MINUTE, 10 * SECOND);
  assert.ok(ngenic.requests.length > count);
});

test('a 429 with a Retry-After date counts against the Date header of Ngenic', async (t) => {
  const ngenic = fakeNgenic();
  // Ngenic's clock is 1 h ahead of ours: the date means 10 minutes from now.
  const theirs = Date.now() + HOUR;
  ngenic.fail('GET /tunes', {
    status: 429,
    headers: {
      date: new Date(theirs).toUTCString(),
      'retry-after': new Date(theirs + 10 * MINUTE).toUTCString(),
    },
  });
  const { advance } = await setup(t, { ngenic });
  const count = ngenic.requests.length;
  await advance(9 * MINUTE, 10 * SECOND);
  assert.equal(ngenic.requests.length, count);
  await advance(2 * MINUTE, 10 * SECOND);
  assert.ok(ngenic.requests.length > count);
});

test('X-RateLimit-Remaining at 0 pauses until the reset', async (t) => {
  const ngenic = fakeNgenic();
  ngenic.headers = {
    'x-ratelimit-remaining': '0',
    'x-ratelimit-reset': new Date(NOW + 20 * MINUTE).toUTCString(),
  };
  const { advance } = await setup(t, { ngenic });
  ngenic.headers = {};
  const count = ngenic.requests.length;
  await advance(15 * MINUTE, 10 * SECOND);
  assert.equal(ngenic.requests.length, count);
  await advance(10 * MINUTE, 10 * SECOND);
  assert.ok(ngenic.requests.length > count);
});

test('a 5xx of one Tune system pauses it only; the other is read', async (t) => {
  const ngenic = fakeNgenic();
  ngenic.tunes.push({ ...ngenic.tunes[0], tuneUuid: TUNE2, tuneName: 'Cabin' });
  ngenic.rooms[TUNE2] = [room(ATTIC, 'Attic', SENSOR3, 18, true)];
  ngenic.nodes[TUNE2] = [];
  ngenic.fail(`GET /tunes/${TUNE}/rooms`, { status: 503, times: 100 });
  const { gladys } = await setup(t, { ngenic });
  assert.equal(gladys.fake.connectionStatus.connected, true);
  assert.match(message(gladys).en, /Not read this time: Villa Test \(HTTP 503\)/);
  assert.equal(last(gladys, roomDevice(ATTIC, TUNE2), 'target-temperature'), 18);
});

test('every Tune system failing is never "Connected"', async (t) => {
  const ngenic = fakeNgenic();
  ngenic.fail('/rooms', { status: 500, times: 100 });
  const { gladys } = await setup(t, { ngenic });
  assert.equal(gladys.fake.connectionStatus.connected, false);
  assert.equal(last(gladys, tuneDevice(), 'status'), 'Ngenic ne répond pas');
});

test('an answer that is not JSON (HTML) is a failure, never a refusal', async (t) => {
  const ngenic = fakeNgenic();
  ngenic.fail('GET /tunes', { status: 200, body: '<html>maintenance</html>' });
  const { gladys } = await setup(t, { ngenic });
  assert.equal(gladys.fake.connectionStatus.connected, false);
  assert.match(message(gladys).en, /bad answer/);
});

// --- Gladys and /data ----------------------------------------------------------------------

test('getConfig failing in "connected" is retried with a status, then the reads start', async (t) => {
  // The SDK reads the configuration once while connecting; the app's reads fail twice.
  let calls = 0;
  let failures = 2;
  const { gladys, advance, ngenic } = await setup(t, {
    getConfig: (original) => async () => {
      calls += 1;
      if (calls > 1 && failures > 0) {
        failures -= 1;
        throw new Error('Gladys busy');
      }
      return original();
    },
  });
  assert.match(message(gladys).en, /configuration could not be read/);
  assert.equal(ngenic.requests.length, 0);
  await advance(20 * SECOND, 100);
  assert.equal(gladys.fake.connectionStatus.connected, true);
});

test('/data unreadable: no read, retried every 10 s, never overwritten; then the reads start', async (t) => {
  const store = memoryStore({ pausedUntil: 0 }, { unreadable: 'EIO' });
  const { gladys, advance, ngenic, start } = await setup(t, { store });
  assert.match(message(gladys).en, /cannot be read \(EIO\)/);
  assert.equal(ngenic.requests.length, 0);
  const loads = store.loads;
  await advance(25 * SECOND, SECOND);
  assert.ok(store.loads >= loads + 2);
  assert.equal(store.saves, 0);
  // The floor still leaves, /data is not overwritten.
  const floor = start(roomDevice(LIVING), 'target-temperature', 12);
  await advance(5 * SECOND, 50);
  assert.ok(floor.value);
  assert.equal(puts(ngenic).length, 1);
  assert.equal(store.saves, 0);
  store.unreadable = undefined;
  await advance(10 * SECOND, SECOND);
  await advance(2 * SECOND, 50);
  assert.equal(gladys.fake.connectionStatus.connected, true);
});

test('stop() leaves no timer and sends nothing afterwards', async (t) => {
  const { app, ngenic, advance } = await setup(t);
  await bounded(app.stop(), 'stop()');
  const count = ngenic.requests.length;
  await advance(2 * HOUR, MINUTE);
  assert.equal(ngenic.requests.length, count);
});

// --- The setpoint ---------------------------------------------------------------------------

test('setpoints are off by default: refused, nothing sent', async (t) => {
  const { command, ngenic } = await setup(t);
  const ack = await command(roomDevice(LIVING), 'target-temperature', 20);
  assert.equal(ok(ack), false);
  assert.match(error(ack), /désactivés/);
  // Even out of range: the option is told first, and nothing is read.
  const high = await command(roomDevice(LIVING), 'target-temperature', 30, { wait: 200 });
  assert.match(error(high), /désactivés/);
  assert.equal(puts(ngenic).length, 0);
  assert.equal(ngenic.count(`/rooms/${LIVING}`), 0);
});

test('a setpoint is written, read back, confirmed', async (t) => {
  const { command, ngenic, gladys } = await setup(t, { config: SETPOINTS });
  const ack = await command(roomDevice(LIVING), 'target-temperature', 20.5);
  assert.equal(ok(ack), true, error(ack));
  // targetTemperature only (the official example): never activeControl.
  assert.deepEqual(puts(ngenic)[0].body, { targetTemperature: 20.5 });
  assert.equal(ngenic.room(TUNE, LIVING).targetTemperature, 20.5);
  // Fresh read, write, read-back.
  const forRoom = ngenic.requests.filter((r) => r.path.endsWith(`/rooms/${LIVING}`));
  assert.deepEqual(
    forRoom.map((r) => r.method),
    ['GET', 'PUT', 'GET'],
  );
  assert.equal(last(gladys, roomDevice(LIVING), 'target-temperature'), 20.5);
});

test('strict values and bounds: nothing sent', async (t) => {
  const { command, ngenic } = await setup(t, { config: SETPOINTS });
  for (const value of ['', null, 'abc', '20,5', 20.25, 22.5, 26, 11.9, 5]) {
    const ack = await command(roomDevice(LIVING), 'target-temperature', value, { wait: 200 });
    assert.equal(ok(ack), false, `${value}`);
  }
  assert.equal(puts(ngenic).length, 0);
  const read = await command(tuneDevice(), 'outdoor-temperature', 20, { wait: 200 });
  assert.match(error(read), /lecture seule/);
});

test('the ceiling of the configuration is checked again right before sending', async (t) => {
  const ngenic = fakeNgenic();
  ngenic.connectDelay = 400;
  const { start, advance, gladys } = await setup(t, { config: SETPOINTS, ngenic });
  const ack = start(roomDevice(LIVING), 'target-temperature', 21);
  await advance(300, 50);
  // Not awaited: the fake Gladys answers it while the command is under way.
  void gladys.fake.configUpdated({ ...SETPOINTS, allow_setpoints: false });
  await advance(5 * SECOND, 50);
  assert.equal(ok(ack.value), false);
  assert.equal(puts(ngenic).length, 0);
});

test('equal to the previous value on the read-back: "not yet applied"', async (t) => {
  const ngenic = fakeNgenic();
  ngenic.applyDelay = null;
  const { command } = await setup(t, { config: SETPOINTS, ngenic });
  const ack = await command(roomDevice(LIVING), 'target-temperature', 20);
  assert.equal(ok(ack), false);
  assert.match(error(ack), /pas encore appliquée/);
  assert.equal(puts(ngenic).length, 1, 'never sent again on its own');
});

test('a write without answer is "sent, without confirmation", never sent again', async (t) => {
  const ngenic = fakeNgenic();
  const { command, advance } = await setup(t, { config: SETPOINTS, ngenic });
  ngenic.fail('PUT', { hang: true });
  const ack = await command(roomDevice(LIVING), 'target-temperature', 20);
  assert.equal(ok(ack), false);
  assert.match(error(ack), /sans confirmation/);
  await advance(2 * MINUTE, SECOND);
  assert.equal(puts(ngenic).length, 1);
});

test('a 429 on the write: it may have left; the pause holds; 401 is a clear refusal', async (t) => {
  const ngenic = fakeNgenic();
  const { command, advance } = await setup(t, { config: SETPOINTS, ngenic });
  ngenic.fail('PUT', { status: 429, headers: { 'retry-after': '120' } });
  const ack = await command(roomDevice(LIVING), 'target-temperature', 20);
  assert.match(error(ack), /sans confirmation/);
  const paused = await command(roomDevice(BEDROOM), 'target-temperature', 20, { wait: 500 });
  assert.match(error(paused), /ralentir/);
  await advance(3 * MINUTE, SECOND);
  ngenic.fail('PUT', { status: 401 });
  const refused = await command(roomDevice(BEDROOM), 'target-temperature', 20);
  assert.match(error(refused), /refusé la consigne/);
});

test('one command at a time per room; a scene sets five slow rooms', async (t) => {
  const ngenic = fakeNgenic();
  const rooms = [];
  for (let i = 0; i < 5; i += 1) {
    const id = `dddddddd-0000-4000-8000-00000000000${i}`;
    rooms.push(id);
    ngenic.rooms[TUNE].push(room(id, `Room ${i}`, undefined, 19, true));
  }
  ngenic.delay = 700;
  ngenic.connectDelay = 100;
  const { start, advance } = await setup(t, { config: SETPOINTS, ngenic });
  const acks = rooms.map((id) => start(roomDevice(id), 'target-temperature', 21));
  const twice = start(roomDevice(rooms[0]), 'target-temperature', 20);
  await advance(6 * SECOND, 50);
  for (const ack of acks) {
    assert.equal(ok(ack.value), true, error(ack.value));
  }
  assert.match(error(twice.value), /en cours/);
  for (const id of rooms) {
    assert.equal(ngenic.room(TUNE, id).targetTemperature, 21);
  }
});

test('a slow fresh read: refused unsent', async (t) => {
  const ngenic = fakeNgenic();
  const { command } = await setup(t, { config: SETPOINTS, ngenic });
  ngenic.fail(`GET /tunes/${TUNE}/rooms/${LIVING}`, { delay: 4000 });
  const ack = await command(roomDevice(LIVING), 'target-temperature', 20);
  assert.match(error(ack), /trop lentement/);
  assert.equal(puts(ngenic).length, 0);
});

// --- The floor (protective) -------------------------------------------------------------------

test('the floor leaves with the option off, during a pause, with /data failing; confirmed', async (t) => {
  const ngenic = fakeNgenic();
  const store = memoryStore();
  const { command, ngenic: api, app } = await setup(t, { ngenic, store });
  store.failing = true;
  app.pauseAccount(HOUR, 'test');
  const ack = await command(roomDevice(LIVING), 'target-temperature', 12);
  assert.equal(ok(ack), true, error(ack));
  // Exactly this body: never an activeControl kept in memory (I4).
  assert.deepEqual(puts(api)[0].body, { targetTemperature: 12 });
  // No fresh read before it.
  const forRoom = api.requests.filter((r) => r.path.endsWith(`/rooms/${LIVING}`));
  assert.equal(forRoom[0].method, 'PUT');
});

test('a floor not applied is re-sent by the reads, 3 times at most', async (t) => {
  const ngenic = fakeNgenic();
  ngenic.applyDelay = null;
  const store = memoryStore();
  const logs = [];
  const { command, advance, gladys } = await setup(t, { ngenic, store, logs });
  const ack = await command(roomDevice(LIVING), 'target-temperature', 12);
  assert.match(error(ack), /la renvoient \(3 fois au plus\)/);
  assert.ok(store.data.floors[`${TUNE}_${LIVING}`]);
  await advance(30 * MINUTE, 10 * SECOND);
  assert.equal(puts(ngenic).length, 4, 'the first send, then 3 re-sends');
  assert.equal(store.data.floors[`${TUNE}_${LIVING}`], undefined);
  assert.match(message(gladys).en, /not seen applied \(after 3 re-sends/);
});

test('a command that has not left yet is dropped by a floor; one accepted later cancels its re-sends', async (t) => {
  const ngenic = fakeNgenic();
  ngenic.connectDelay = 300;
  const store = memoryStore();
  const { start, advance } = await setup(t, { config: SETPOINTS, ngenic, store });
  const older = start(roomDevice(LIVING), 'target-temperature', 21);
  await advance(100, 50);
  const floor = start(roomDevice(LIVING), 'target-temperature', 12);
  await advance(6 * SECOND, 50);
  assert.match(error(older.value), /hors gel|Rien envoyé/);
  assert.equal(ok(floor.value), true, error(floor.value));
  assert.deepEqual(
    puts(ngenic).map((r) => r.body.targetTemperature),
    [12],
  );
  // The floor applied; a newer setpoint accepted: no re-send of the floor.
  ngenic.applyDelay = 0;
  const newer = start(roomDevice(LIVING), 'target-temperature', 20);
  await advance(6 * SECOND, 50);
  assert.equal(ok(newer.value), true, error(newer.value));
  await advance(20 * MINUTE, 10 * SECOND);
  assert.deepEqual(
    puts(ngenic).map((r) => r.body.targetTemperature),
    [12, 20],
  );
});

test('a floor kept in /data is sent again at start only after a fresh read of the room', async (t) => {
  const key = `${TUNE}_${LIVING}`;
  const store = memoryStore({ floors: { [key]: { at: NOW - MINUTE, sends: 0, from: [21.5] } } });
  const ngenic = fakeNgenic();
  await setup(t, { ngenic, store, create: false });
  const forRoom = ngenic.requests.filter((r) => r.path.endsWith(`/rooms/${LIVING}`));
  assert.deepEqual(
    forRoom.map((r) => r.method),
    ['GET', 'PUT'],
  );
  assert.deepEqual(forRoom[1].body, { targetTemperature: 12 });
  assert.ok(ngenic.requests.indexOf(forRoom[0]) < ngenic.requests.indexOf(forRoom[1]));
  // Seen applied by the next decision: it leaves /data.
  assert.equal(ngenic.room(TUNE, LIVING).targetTemperature, 12);
});

test('a floor kept in /data is never sent at start over a setpoint changed in the app (I2)', async (t) => {
  const key = `${TUNE}_${LIVING}`;
  // Kept 23 h ago over 18 °C; the Ngenic app set 21.5 °C while Gladys was off.
  const store = memoryStore({
    floors: { [key]: { at: NOW - 23 * HOUR, sends: 0, from: [18] } },
  });
  const ngenic = fakeNgenic();
  const logs = [];
  const { advance } = await setup(t, { ngenic, store, create: false, logs });
  await advance(10 * MINUTE, 10 * SECOND);
  assert.equal(puts(ngenic).length, 0);
  assert.equal(ngenic.room(TUNE, LIVING).targetTemperature, 21.5);
  assert.equal(store.data.floors[key], undefined);
  assert.ok(logs.some((l) => /another setpoint set since/.test(l)));
});

test('the re-sends of a kept floor are counted across restarts: 3 at most (I7)', async (t) => {
  const key = `${TUNE}_${LIVING}`;
  const store = memoryStore({ floors: { [key]: { at: NOW - MINUTE, sends: 2, from: [21.5] } } });
  const ngenic = fakeNgenic();
  ngenic.applyDelay = null;
  const { app, advance, gladys } = await setup(t, { ngenic, store, create: false });
  assert.equal(puts(ngenic).length, 1);
  assert.equal(store.data.floors[key].sends, 3);
  // A restart: the room read again, no fourth send; given up, said in the status.
  await bounded(app.stop(), 'stop()');
  const again = new NgenicApp({
    gladys,
    logger: recorder([]),
    request: ngenic.request,
    store,
    monotonic: () => Date.now(),
    now: () => Date.now(),
  });
  t.after(() => bounded(again.stop(), 'stop()'));
  const started = again.start(CONFIG);
  await advance(5 * SECOND, 50);
  await started;
  await advance(MINUTE, SECOND);
  assert.equal(puts(ngenic).length, 1);
  assert.equal(store.data.floors[key], undefined);
  assert.match(message(gladys).en, /not seen applied \(after 3 re-sends/);
});

test('a floor date in the future in /data is invalid', async (t) => {
  const key = `${TUNE}_${LIVING}`;
  const store = memoryStore({ floors: { [key]: { at: NOW + HOUR, sends: 0, from: 21.5 } } });
  const ngenic = fakeNgenic();
  await setup(t, { ngenic, store, create: false });
  assert.equal(puts(ngenic).length, 0);
});

test('a floor is not re-sent over a setpoint changed in the Ngenic app since', async (t) => {
  const ngenic = fakeNgenic();
  ngenic.applyDelay = null;
  const store = memoryStore();
  const { command, advance } = await setup(t, { ngenic, store });
  await command(roomDevice(LIVING), 'target-temperature', 12);
  assert.equal(puts(ngenic).length, 1);
  ngenic.room(TUNE, LIVING).targetTemperature = 23;
  await advance(30 * MINUTE, 10 * SECOND);
  assert.equal(puts(ngenic).length, 1);
  assert.equal(store.data.floors[`${TUNE}_${LIVING}`], undefined);
});

test('a setpoint accepted after an unapplied floor cancels its re-sends', async (t) => {
  const key = `${TUNE}_${LIVING}`;
  const store = memoryStore({ floors: { [key]: { at: NOW - MINUTE, sends: 0, from: [21.5] } } });
  const ngenic = fakeNgenic();
  ngenic.applyDelay = null;
  const { command, advance } = await setup(t, { config: SETPOINTS, ngenic, store });
  ngenic.applyDelay = 0;
  const ack = await command(roomDevice(LIVING), 'target-temperature', 21);
  assert.equal(ok(ack), true, error(ack));
  await advance(30 * MINUTE, 10 * SECOND);
  const sent = puts(ngenic).map((r) => r.body.targetTemperature);
  assert.equal(sent.at(-1), 21, sent.join(' '));
  assert.equal(store.data.floors[key], undefined);
});

// --- Review r1: the floor's re-sends ---------------------------------------------------------

/** Moves the clock until `predicate()` holds (bounded). */
async function until(advance, predicate, max = 10 * MINUTE, step = 100) {
  for (let elapsed = 0; elapsed < max && !predicate(); elapsed += step) {
    await advance(step, step);
  }
  assert.ok(predicate(), 'reached within the bound');
}

const livingPuts = (ngenic) => puts(ngenic).filter((r) => r.path.endsWith(`/rooms/${LIVING}`));

test('a floor whose replaced setpoint is unknown (room already at 12 °C) is never re-sent (I1)', async (t) => {
  const ngenic = fakeNgenic();
  ngenic.room(TUNE, LIVING).targetTemperature = 12;
  const store = memoryStore();
  const { command, advance, gladys } = await setup(t, { ngenic, store });
  ngenic.fail('PUT', { hang: true });
  const ack = await command(roomDevice(LIVING), 'target-temperature', 12);
  assert.match(error(ack), /jamais renvoyée seule/);
  // The Ngenic app sets 21 °C: never overwritten.
  ngenic.room(TUNE, LIVING).targetTemperature = 21;
  await advance(30 * MINUTE, 10 * SECOND);
  assert.equal(livingPuts(ngenic).length, 1);
  assert.equal(ngenic.room(TUNE, LIVING).targetTemperature, 21);
  assert.equal(store.data.floors[`${TUNE}_${LIVING}`], undefined);
  // Not seen applied, never re-sent: the status says so.
  assert.match(message(gladys).en, /not seen applied/);
});

test('a floor is decided on a read of its room made for it, never on a stale poll (I1)', async (t) => {
  const ngenic = fakeNgenic();
  ngenic.room(TUNE, LIVING).targetTemperature = 18;
  const { command, start, advance } = await setup(t, { config: SETPOINTS, ngenic });
  ngenic.fail('PUT', { drop: true });
  const ack = await command(roomDevice(LIVING), 'target-temperature', 12);
  assert.match(error(ack), /la renvoient/);
  // The Ngenic app sets 21 °C; the next poll's GET /rooms is slow and a
  // command of the bedroom writes meanwhile: the poll keeps its old map (18).
  ngenic.room(TUNE, LIVING).targetTemperature = 21;
  const roomsPath = `/tunes/${TUNE}/rooms`;
  const before = ngenic.requests.filter((r) => r.path === roomsPath).length;
  ngenic.fail(`GET ${roomsPath}`, { delay: 1500 });
  await until(advance, () => ngenic.requests.filter((r) => r.path === roomsPath).length > before);
  const bedroom = start(roomDevice(BEDROOM), 'target-temperature', 20);
  await advance(5 * SECOND, 50);
  assert.equal(ok(bedroom.value), true, error(bedroom.value));
  await advance(20 * MINUTE, 10 * SECOND);
  assert.equal(livingPuts(ngenic).length, 1, 'the floor was not sent over 21 °C');
  assert.equal(ngenic.room(TUNE, LIVING).targetTemperature, 21);
});

test('an older setpoint accepted after the floor never cancels it (I3)', async (t) => {
  const ngenic = fakeNgenic();
  const store = memoryStore();
  const { start, advance } = await setup(t, { config: SETPOINTS, ngenic, store });
  ngenic.fail('PUT', { delay: 1500 });
  ngenic.fail('PUT', { drop: true });
  const older = start(roomDevice(LIVING), 'target-temperature', 20);
  await until(advance, () => puts(ngenic).length === 1, 2 * SECOND, 50);
  await advance(400, 50);
  const floor = start(roomDevice(LIVING), 'target-temperature', 12);
  await advance(5 * SECOND, 50);
  assert.equal(ok(older.value), true, error(older.value));
  assert.match(error(floor.value), /la renvoient/);
  // The 20 °C landed after the floor: the floor is still kept, and sent again.
  assert.ok(store.data.floors[`${TUNE}_${LIVING}`]);
  assert.equal(ngenic.room(TUNE, LIVING).targetTemperature, 20);
  await advance(6 * MINUTE, 10 * SECOND);
  assert.deepEqual(
    livingPuts(ngenic).map((r) => r.body.targetTemperature),
    [20, 12, 12],
  );
  assert.equal(ngenic.room(TUNE, LIVING).targetTemperature, 12);
});

test('the floor with the refused token: refused clearly, nothing sent nor kept (m1)', async (t) => {
  const ngenic = fakeNgenic({ token: OTHER_TOKEN });
  const store = memoryStore();
  const { command, advance } = await setup(t, { ngenic, store });
  const ack = await command(roomDevice(LIVING), 'target-temperature', 12);
  assert.match(error(ack), /a refusé ce jeton/);
  assert.equal(puts(ngenic).length, 0);
  assert.deepEqual(store.data.floors, {});
  await advance(HOUR, MINUTE);
  assert.equal(puts(ngenic).length, 0);
});

test('a 401 on the floor PUT is a refusal, not "kept" (I7)', async (t) => {
  const ngenic = fakeNgenic();
  const { command } = await setup(t, { ngenic });
  ngenic.fail('PUT', { status: 401 });
  const ack = await command(roomDevice(LIVING), 'target-temperature', 12);
  assert.match(error(ack), /refusé la consigne \(HTTP 401\/404\)/);
});

// --- Review r1: /data slow or frozen, stop(), tokens ------------------------------------------

test('/data frozen at start: the start goes on, the floor leaves at once, the load retried (I5)', async (t) => {
  const store = memoryStore(null, { frozenLoad: true });
  const { gladys, start, advance, ngenic } = await setup(t, { store, create: false });
  assert.match(message(gladys).en, /cannot be read \(timeout\)/);
  const floor = start(roomDevice(LIVING), 'target-temperature', 12);
  await advance(4 * SECOND, 50);
  assert.ok(floor.value);
  assert.doesNotMatch(error(floor.value), /jeton|token/);
  assert.equal(puts(ngenic).length, 1);
  store.thaw();
  await advance(20 * SECOND, 100);
  assert.equal(gladys.fake.connectionStatus.connected, true);
});

test('a frozen /data is never loaded twice at once: one load in flight, waited on again (m9)', async (t) => {
  const store = memoryStore(null, { frozenLoad: true });
  const { gladys, advance } = await setup(t, { store, create: false });
  await advance(45 * SECOND, 500);
  // 45 s, four tries of 3 s every 10 s: still the one load of the start.
  assert.equal(store.loads, 1);
  assert.match(message(gladys).en, /cannot be read \(timeout\)/);
  // It ends: the next try reads /data again, and the reads start.
  store.thaw();
  await advance(12 * SECOND, 100);
  assert.equal(gladys.fake.connectionStatus.connected, true);
});

test('/data frozen on the save of a refusal: a new token is still tried at once (I5)', async (t) => {
  const ngenic = fakeNgenic({ token: OTHER_TOKEN });
  const store = memoryStore(null, { frozenSave: true });
  const { gladys, advance } = await setup(t, { ngenic, store });
  assert.match(message(gladys).en, /refused this token/);
  const saved = gladys.fake.configUpdated({ token: OTHER_TOKEN });
  await advance(5 * SECOND, 50);
  await saved;
  assert.ok(ngenic.requests.some((r) => r.auth === `Bearer ${OTHER_TOKEN}`));
  assert.equal(gladys.fake.connectionStatus.connected, true);
});

test('stop() never waits for a frozen /data more than 2 s (I6)', async (t) => {
  const store = memoryStore();
  const { app, advance } = await setup(t, { store });
  store.frozenSave = true;
  let done = false;
  const stopping = app.stop().then(() => (done = true));
  await advance(2100, 100);
  assert.equal(done, true);
  await stopping;
});

const twins = new Map();
/** A token whose two 8-bit fingerprints coincide with TOKEN's under `salt` (bounded search). */
function twinOf(salt) {
  if (!twins.has(salt)) {
    const target = fingerprintsOf(salt, TOKEN);
    let twin;
    for (let i = 0; i < 2_000_000 && !twin; i += 1) {
      const fp = fingerprintsOf(salt, `twin-token-${i}`);
      if (fp[0] === target[0] && fp[1] === target[1]) {
        twin = `twin-token-${i}`;
      }
    }
    assert.ok(twin, 'a coinciding token was found within the bound');
    twins.set(salt, twin);
  }
  return twins.get(salt);
}

test('after a restart with the refused token, a new token with coinciding fingerprints is tried (m2)', async (t) => {
  const salt = 'c'.repeat(24);
  const twin = twinOf(salt);
  const ngenic = fakeNgenic({ token: twin });
  const store = memoryStore({ salt, refused: fingerprintsOf(salt, TOKEN) });
  const { gladys, advance } = await setup(t, { ngenic, store });
  assert.equal(ngenic.requests.length, 0);
  const saved = gladys.fake.configUpdated({ token: twin });
  await advance(SECOND, 50);
  await saved;
  assert.ok(ngenic.requests.length > 0, 'the new token was sent');
  assert.equal(gladys.fake.connectionStatus.connected, true);
});

// --- Review r1: pauses, statuses, guards --------------------------------------------------------

test('a 5xx of the list of Tune systems: "Ngenic is failing", never a rate limit (m3)', async (t) => {
  const ngenic = fakeNgenic();
  ngenic.fail('GET /tunes', { status: 502 });
  const logs = [];
  const { gladys } = await setup(t, { ngenic, logs });
  assert.match(message(gladys).en, /Ngenic is failing \(HTTP 5xx/);
  assert.ok(logs.some((l) => /server error \(HTTP 502\)/.test(l)));
  assert.ok(logs.every((l) => !/rate limit/.test(l)));
});

test('a 429 on the rooms of a Tune: the status tells the pause (m4)', async (t) => {
  const ngenic = fakeNgenic();
  ngenic.fail(`GET /tunes/${TUNE}/rooms`, { status: 429, headers: { 'retry-after': '3600' } });
  const { gladys } = await setup(t, { ngenic });
  assert.match(message(gladys).en, /slow down/);
  assert.doesNotMatch(message(gladys).en, /5 min/);
});

test('a 5xx of a Tune: paused for its Retry-After, persisted, held across a restart (I7)', async (t) => {
  const ngenic = fakeNgenic();
  ngenic.fail(`GET /tunes/${TUNE}/rooms`, {
    status: 503,
    headers: { 'retry-after': '3600' },
  });
  const store = memoryStore();
  const { app, advance, gladys } = await setup(t, { ngenic, store });
  assert.ok(store.data.tunePauses[TUNE] > Date.now() + 50 * MINUTE);
  const rooms = () => ngenic.count(`GET /tunes/${TUNE}/rooms`);
  const count = rooms();
  await advance(30 * MINUTE, 10 * SECOND);
  assert.equal(rooms(), count, 'paused 1 h, not the 10 min of a refused route');
  // A restart: the pause read back from /data.
  await bounded(app.stop(), 'stop()');
  const again = new NgenicApp({
    gladys,
    logger: recorder([]),
    request: ngenic.request,
    store,
    monotonic: () => Date.now(),
    now: () => Date.now(),
  });
  t.after(() => bounded(again.stop(), 'stop()'));
  const started = again.start(CONFIG);
  await advance(2 * SECOND, 50);
  await started;
  assert.equal(rooms(), count);
  await advance(35 * MINUTE, 10 * SECOND);
  assert.ok(rooms() > count);
});

test('a rooms route read again after a refusal starts its spacing afresh (m7)', async (t) => {
  const ngenic = fakeNgenic();
  const path = `GET /tunes/${TUNE}/rooms`;
  const at = (n) => ngenic.requests.filter((r) => `${r.method} ${r.path}` === path)[n]?.at;
  ngenic.fail(path, { status: 403 });
  const { advance } = await setup(t, { ngenic });
  await until(advance, () => at(1) !== undefined, 20 * MINUTE, SECOND);
  assert.ok(at(1) - at(0) >= 10 * MINUTE, 'read again after 10 min');
  // Refused again: 10 min again (doubled, 20 min, only while it keeps failing).
  ngenic.fail(path, { status: 403 });
  await until(advance, () => at(2) !== undefined, 20 * MINUTE, SECOND);
  await until(advance, () => at(3) !== undefined, 30 * MINUTE, SECOND);
  assert.ok(at(3) - at(2) < 16 * MINUTE, `${(at(3) - at(2)) / MINUTE} min`);
});

test('the option turned off while the PUT connects: nothing leaves (beforeSend, I7)', async (t) => {
  const ngenic = fakeNgenic();
  const { start, advance, gladys } = await setup(t, { config: SETPOINTS, ngenic });
  ngenic.fail('PUT', { connectDelay: 800 });
  const ack = start(roomDevice(LIVING), 'target-temperature', 20);
  // The fresh read ends by ~50 ms; the PUT is connecting until ~850 ms.
  await advance(300, 50);
  void gladys.fake.configUpdated({ ...SETPOINTS, allow_setpoints: false });
  await advance(4 * SECOND, 50);
  assert.match(error(ack.value), /désactivés/);
  assert.equal(puts(ngenic).length, 0);
});

test('a PUT whose connection is too slow is refused unsent (sendWithin, I7)', async (t) => {
  const ngenic = fakeNgenic();
  const { command } = await setup(t, { config: SETPOINTS, ngenic });
  ngenic.fail('PUT', { connectDelay: 3000 });
  const ack = await command(roomDevice(LIVING), 'target-temperature', 20);
  assert.match(error(ack), /trop lentement/);
  assert.equal(puts(ngenic).length, 0);
});

test('the value already read is sent again while a guard holds (I7)', async (t) => {
  const ngenic = fakeNgenic();
  const { command, advance } = await setup(t, { config: SETPOINTS, ngenic });
  ngenic.fail('PUT', { hang: true });
  const first = await command(roomDevice(LIVING), 'target-temperature', 20);
  assert.match(error(first), /sans confirmation/);
  await advance(SECOND, 100);
  // 21.5 is what Ngenic shows; the 20 may still land: 21.5 is sent.
  const again = await command(roomDevice(LIVING), 'target-temperature', 21.5);
  assert.equal(ok(again), true, error(again));
  assert.deepEqual(
    puts(ngenic).map((r) => r.body.targetTemperature),
    [20, 21.5],
  );
});

test('a write spaces the next command of the room by 2 s (I7)', async (t) => {
  const ngenic = fakeNgenic();
  const { command, start, advance } = await setup(t, { config: SETPOINTS, ngenic });
  const first = start(roomDevice(LIVING), 'target-temperature', 20);
  await until(advance, () => first.value !== undefined, 5 * SECOND, 20);
  assert.equal(ok(first.value), true, error(first.value));
  const second = await command(roomDevice(LIVING), 'target-temperature', 21, { wait: 300 });
  assert.match(error(second), /en cours/);
  await advance(2 * SECOND, 100);
  const third = await command(roomDevice(LIVING), 'target-temperature', 21);
  assert.equal(ok(third), true, error(third));
});

test('a poll begun before a write never brings back the value it replaced (I7)', async (t) => {
  const ngenic = fakeNgenic();
  const { start, advance, gladys } = await setup(t, { config: SETPOINTS, ngenic });
  const roomsPath = `/tunes/${TUNE}/rooms`;
  const before = ngenic.requests.filter((r) => r.path === roomsPath).length;
  // The next poll's answer is the state before the write (21.5 °C), late.
  ngenic.fail(`GET ${roomsPath}`, {
    status: 200,
    body: JSON.parse(JSON.stringify(ngenic.rooms[TUNE])),
    delay: 1500,
  });
  await until(advance, () => ngenic.requests.filter((r) => r.path === roomsPath).length > before);
  const ack = start(roomDevice(LIVING), 'target-temperature', 20);
  await advance(3 * SECOND, 50);
  assert.equal(ok(ack.value), true, error(ack.value));
  assert.equal(last(gladys, roomDevice(LIVING), 'target-temperature'), 20);
});

test('the ack of a write without answer comes within 3.5 s (m5)', async (t) => {
  const ngenic = fakeNgenic();
  const { start, advance } = await setup(t, { config: SETPOINTS, ngenic });
  ngenic.fail('PUT', { hang: true });
  const began = Date.now();
  const ack = start(roomDevice(LIVING), 'target-temperature', 20);
  await until(advance, () => ack.value !== undefined, 5 * SECOND, 20);
  assert.ok(Date.now() - began <= 3500, `${Date.now() - began} ms`);
  assert.match(error(ack.value), /sans confirmation/);
});

test('a kept floor is never re-sent by a read less than 1 min after its send', async (t) => {
  const ngenic = fakeNgenic();
  ngenic.applyDelay = null;
  const { command, advance } = await setup(t, { config: SETPOINTS, ngenic });
  const floor = await command(roomDevice(LIVING), 'target-temperature', 12, { wait: 500 });
  assert.match(error(floor), /la renvoient/);
  // A bedroom command: its follow-up reads (5 s, 20 s) decide nothing for the floor.
  ngenic.applyDelay = 0;
  await command(roomDevice(BEDROOM), 'target-temperature', 20);
  ngenic.applyDelay = null;
  await advance(30 * SECOND, SECOND);
  assert.equal(livingPuts(ngenic).length, 1);
  // The poll, 5 min after the last read: sent again.
  await advance(7 * MINUTE, SECOND);
  assert.equal(livingPuts(ngenic).length, 2);
});

test('the floor without a token: refused clearly, nothing kept to send blind later', async (t) => {
  const store = memoryStore();
  const { command, ngenic, gladys, advance } = await setup(t, { config: {}, store, create: false });
  const ack = await command(roomDevice(LIVING), 'target-temperature', 12);
  assert.match(error(ack), /aucun jeton connu/);
  const saved = gladys.fake.configUpdated(CONFIG);
  await advance(5 * SECOND, 50);
  await saved;
  assert.equal(puts(ngenic).length, 0);
});

test('a newer setpoint accepted cancels the floor even if the room returns to the value it replaced', async (t) => {
  const key = `${TUNE}_${LIVING}`;
  const store = memoryStore({ floors: { [key]: { at: NOW - MINUTE, sends: 0, from: [21.5] } } });
  const ngenic = fakeNgenic();
  ngenic.applyDelay = null;
  const { command, advance } = await setup(t, { config: SETPOINTS, ngenic, store });
  ngenic.applyDelay = 0;
  assert.equal(ok(await command(roomDevice(LIVING), 'target-temperature', 20)), true);
  // The user sets 21.5 °C again (a value the floor replaced): never overwritten by a re-send.
  assert.equal(ok(await command(roomDevice(LIVING), 'target-temperature', 21.5)), true);
  await advance(15 * MINUTE, 10 * SECOND);
  const sent = livingPuts(ngenic).map((r) => r.body.targetTemperature);
  assert.deepEqual(sent.slice(-2), [20, 21.5], sent.join(' '));
  assert.equal(ngenic.room(TUNE, LIVING).targetTemperature, 21.5);
});

// --- Review r2: a newer setpoint that left replaces the floor (I8), the guards of its re-sends (I9) ---

const floorKept = async ({ command, ngenic, store }) => {
  ngenic.fail('PUT', { drop: true });
  const ack = await command(roomDevice(LIVING), 'target-temperature', 12, { wait: 2 * SECOND });
  assert.match(error(ack), /la renvoient/);
  assert.deepEqual(store.data.floors[`${TUNE}_${LIVING}`].from, [18]);
};

for (const [name, failure] of [
  ['without answer', { hang: true }],
  ['on a dropped connection', { drop: true }],
  ['answered 503', { status: 503 }],
]) {
  test(`a setpoint asked after the floor that left, ${name}: the floor is never re-sent over it (I8)`, async (t) => {
    const ngenic = fakeNgenic();
    ngenic.room(TUNE, LIVING).targetTemperature = 18;
    const store = memoryStore();
    const { command, advance } = await setup(t, { config: SETPOINTS, ngenic, store });
    await floorKept({ command, ngenic, store });
    ngenic.fail('PUT', failure);
    const ack = await command(roomDevice(LIVING), 'target-temperature', 21);
    assert.equal(ok(ack), false);
    assert.equal(store.data.floors[`${TUNE}_${LIVING}`], undefined);
    // Ngenic still shows 18 (a value the floor replaced): the 21 °C asked last is never overwritten by 12.
    await advance(30 * MINUTE, 10 * SECOND);
    assert.deepEqual(
      livingPuts(ngenic).map((r) => r.body.targetTemperature),
      [12, 21],
    );
  });
}

for (const [name, failure] of [
  ['a 429', { status: 429, headers: { 'retry-after': '60' } }],
  ['a 400', { status: 400 }],
  ['a 401', { status: 401 }],
]) {
  test(`a setpoint asked after the floor refused by ${name}: the floor keeps its re-sends (I8)`, async (t) => {
    const ngenic = fakeNgenic();
    ngenic.room(TUNE, LIVING).targetTemperature = 18;
    const store = memoryStore();
    const { command, advance } = await setup(t, { config: SETPOINTS, ngenic, store });
    await floorKept({ command, ngenic, store });
    ngenic.fail('PUT', failure);
    const ack = await command(roomDevice(LIVING), 'target-temperature', 21);
    assert.equal(ok(ack), false);
    assert.ok(store.data.floors[`${TUNE}_${LIVING}`]);
    await advance(30 * MINUTE, 10 * SECOND);
    assert.deepEqual(
      livingPuts(ngenic)
        .map((r) => r.body.targetTemperature)
        .slice(0, 3),
      [12, 21, 12],
    );
    assert.equal(ngenic.room(TUNE, LIVING).targetTemperature, 12);
  });
}

/** A floor kept (not applied, from [18]), 1 min later; then the poll's read made for it, slowed by `delay`. */
async function slowFloorRead(t, delay) {
  const ngenic = fakeNgenic();
  ngenic.room(TUNE, LIVING).targetTemperature = 18;
  const store = memoryStore();
  const ctx = await setup(t, { config: SETPOINTS, ngenic, store });
  await floorKept({ ...ctx, ngenic, store });
  await ctx.advance(MINUTE, SECOND);
  const roomPath = `/tunes/${TUNE}/rooms/${LIVING}`;
  const reads = () =>
    ngenic.requests.filter((r) => r.method === 'GET' && r.path === roomPath).length;
  const before = reads();
  ngenic.fail(`GET ${roomPath}`, { delay });
  await until(ctx.advance, () => reads() > before);
  return { ...ctx, ngenic, store };
}

test('a setpoint about to leave during the read made for the floor: the floor waits (I9)', async (t) => {
  const { start, advance, ngenic } = await slowFloorRead(t, 1500);
  // Its PUT connects for 2 s: the floor's read ends while it is still on its way.
  ngenic.fail('PUT', { connectDelay: 2000 });
  const newer = start(roomDevice(LIVING), 'target-temperature', 21);
  await advance(5 * SECOND, 50);
  assert.equal(ok(newer.value), true, error(newer.value));
  await advance(20 * MINUTE, 10 * SECOND);
  assert.deepEqual(
    livingPuts(ngenic).map((r) => r.body.targetTemperature),
    [12, 21],
  );
});

test('a setpoint accepted (not applied yet) during the read made for the floor: that read decides nothing (I9)', async (t) => {
  const { start, advance, ngenic } = await slowFloorRead(t, 4000);
  ngenic.applyDelay = null;
  const newer = start(roomDevice(LIVING), 'target-temperature', 21);
  await advance(6 * SECOND, 50);
  assert.match(error(newer.value), /pas encore appliquée|not yet applied/i);
  assert.deepEqual(
    livingPuts(ngenic).map((r) => r.body.targetTemperature),
    [12, 21],
  );
});

test('an older setpoint sent without confirmation, landing after the floor: the floor is re-sent over it (I9)', async (t) => {
  const ngenic = fakeNgenic();
  ngenic.room(TUNE, LIVING).targetTemperature = 18;
  const store = memoryStore();
  const { command, advance } = await setup(t, { config: SETPOINTS, ngenic, store });
  ngenic.fail('PUT', { hang: true });
  const older = await command(roomDevice(LIVING), 'target-temperature', 20, { wait: 3500 });
  assert.match(error(older), /sans confirmation/);
  ngenic.fail('PUT', { drop: true });
  const floor = await command(roomDevice(LIVING), 'target-temperature', 12, { wait: 500 });
  assert.match(error(floor), /la renvoient/);
  assert.deepEqual(store.data.floors[`${TUNE}_${LIVING}`].from.sort(), [18, 20]);
  // The 20 °C lands late: the floor is still owed.
  ngenic.room(TUNE, LIVING).targetTemperature = 20;
  await advance(10 * MINUTE, 10 * SECOND);
  assert.deepEqual(
    livingPuts(ngenic).map((r) => r.body.targetTemperature),
    [20, 12, 12],
  );
  assert.equal(ngenic.room(TUNE, LIVING).targetTemperature, 12);
});

test('a new token never waits more than 3 s for a read of the old one (I9)', async (t) => {
  const ngenic = fakeNgenic();
  ngenic.tokens.add(OTHER_TOKEN);
  const { gladys, advance } = await setup(t, { ngenic });
  const roomsPath = `/tunes/${TUNE}/rooms`;
  const reads = () => ngenic.requests.filter((r) => r.path === roomsPath).length;
  const before = reads();
  // The next poll's rooms never answer (15 s, the request timeout).
  ngenic.fail(`GET ${roomsPath}`, { hang: true });
  await until(advance, () => reads() > before);
  const saved = gladys.fake.configUpdated({ token: OTHER_TOKEN });
  await advance(4 * SECOND, 50);
  assert.ok(
    ngenic.requests.some((r) => r.auth === `Bearer ${OTHER_TOKEN}`),
    'the new token read within 4 s',
  );
  await advance(15 * SECOND, 100);
  await saved;
});

test('a floor applied whose answer was lost: seen at 12 °C by the early read (5 s), long before any re-send (m8)', async (t) => {
  const ngenic = fakeNgenic();
  ngenic.room(TUNE, LIVING).targetTemperature = 18;
  const store = memoryStore();
  const { command, advance } = await setup(t, { ngenic, store });
  ngenic.fail('PUT', { drop: true });
  ngenic.applyDelay = 0;
  // The fake applies nothing on a dropped answer: Ngenic applied it.
  const ack = await command(roomDevice(LIVING), 'target-temperature', 12, { wait: 500 });
  assert.match(error(ack), /la renvoient/);
  ngenic.room(TUNE, LIVING).targetTemperature = 12;
  await advance(6 * SECOND, 100);
  assert.equal(store.data.floors[`${TUNE}_${LIVING}`], undefined, 'seen applied at 5 s');
  // The user sets 18 again in the Ngenic app 10 s later: never overwritten.
  ngenic.room(TUNE, LIVING).targetTemperature = 18;
  await advance(20 * MINUTE, 10 * SECOND);
  assert.equal(livingPuts(ngenic).length, 1);
  assert.equal(ngenic.room(TUNE, LIVING).targetTemperature, 18);
});

test('a setpoint refused (429) after a newer floor confirmed never brings back the older floor (I8)', async (t) => {
  const ngenic = fakeNgenic();
  ngenic.room(TUNE, LIVING).targetTemperature = 18;
  const store = memoryStore();
  const { command, start, advance } = await setup(t, { config: SETPOINTS, ngenic, store });
  await floorKept({ command, ngenic, store });
  // 21 °C leaves (the older floor taken out); its answer, a 429, comes 1.5 s later.
  ngenic.fail('PUT', { delay: 1500, status: 429, headers: { 'retry-after': '60' } });
  const newer = start(roomDevice(LIVING), 'target-temperature', 21);
  await until(advance, () => livingPuts(ngenic).length === 2, 2 * SECOND, 50);
  // Meanwhile a new floor, applied and confirmed.
  const floor = start(roomDevice(LIVING), 'target-temperature', 12);
  await advance(2 * SECOND, 50);
  assert.equal(ok(floor.value), true, error(floor.value));
  assert.equal(ok(newer.value), false);
  assert.equal(store.data.floors[`${TUNE}_${LIVING}`], undefined);
  // At once (before any read of the room), the user sets 18 in the Ngenic app: no floor owed any more.
  ngenic.room(TUNE, LIVING).targetTemperature = 18;
  await advance(20 * MINUTE, 10 * SECOND);
  assert.equal(ngenic.room(TUNE, LIVING).targetTemperature, 18);
  assert.equal(livingPuts(ngenic).length, 3);
});
