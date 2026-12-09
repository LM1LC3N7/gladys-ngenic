// -----------------------------------------------------------------------------
// End to end: the real SDK wiring (src/handlers.js) against the SDK's fake
// Gladys and a fake Ngenic API behind the injected transport. Timers and
// Date are mocked: the tests move the clock (and it moves on its own with
// every tick: never a frozen clock).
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
  const app = new NgenicApp({
    gladys,
    logger: recorder(logs),
    userAgent: 'gladys-ngenic/test (+https://github.com/LM1LC3N7/gladys-ngenic)',
    request: ngenic.request,
    store,
    monotonic: () => Date.now(),
    now: () => Date.now(),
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
  t.after(() => app.stop());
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
  await app.stop();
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
  assert.deepEqual(puts(ngenic)[0].body, { targetTemperature: 20.5, activeControl: true });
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
  assert.deepEqual(puts(api)[0].body, { targetTemperature: 12, activeControl: true });
  // No fresh read before it.
  const forRoom = api.requests.filter((r) => r.path.endsWith(`/rooms/${LIVING}`));
  assert.equal(forRoom[0].method, 'PUT');
});

test('a floor not applied is re-sent by the reads, 3 times at most', async (t) => {
  const ngenic = fakeNgenic();
  ngenic.applyDelay = null;
  const store = memoryStore();
  const { command, advance, gladys } = await setup(t, { ngenic, store });
  const ack = await command(roomDevice(LIVING), 'target-temperature', 12);
  assert.match(error(ack), /gardée et renvoyée/);
  assert.ok(store.data.floors[`${TUNE}_${LIVING}`]);
  await advance(30 * MINUTE, 10 * SECOND);
  assert.equal(puts(ngenic).length, 4, 'the first send, then 3 re-sends');
  assert.equal(store.data.floors[`${TUNE}_${LIVING}`], undefined);
  assert.match(message(gladys).en, /not seen applied after 3 re-sends/);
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

test('a floor kept in /data leaves at start, before any read', async (t) => {
  const key = `${TUNE}_${LIVING}`;
  const store = memoryStore({ floors: { [key]: { at: NOW - MINUTE, sends: 0, from: 21.5 } } });
  const ngenic = fakeNgenic();
  await setup(t, { ngenic, store, create: false });
  assert.equal(ngenic.requests[0].method, 'PUT');
  assert.deepEqual(ngenic.requests[0].body, { targetTemperature: 12 });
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
  // A floor from /data whose replaced setpoint is unknown: every other value contradicts it.
  const key = `${TUNE}_${LIVING}`;
  const store = memoryStore({ floors: { [key]: { at: NOW - MINUTE, sends: 0, from: null } } });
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
