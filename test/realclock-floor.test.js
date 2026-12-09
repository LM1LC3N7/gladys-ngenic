// -----------------------------------------------------------------------------
// Real clock (x2 only: the full minute before a floor is decided is 30 s of
// real time), the real timers of the app: the floor's re-sends against a newer
// setpoint. Its own file, so it runs beside the others (Node 22 bounds a whole
// file by --test-timeout: 60 s).
// -----------------------------------------------------------------------------

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createFakeGladys } from '@gladysassistant/integration-sdk/testing';
import { NgenicApp } from '../src/app.js';
import { registerHandlers } from '../src/handlers.js';
import { memoryStore } from '../src/store.js';
import { LIVING, TOKEN, TUNE, fakeNgenic } from './fixtures/fakeNgenic.js';
import { realClock } from './kit/index.mjs';

const quiet = { debug() {}, info() {}, warn() {}, error() {} };

// Review r2, scenario 2k on the real clock (x2: the minute before a floor is
// decided, ~35 s of real time): a floor kept, then 21 °C asked from Gladys
// leaves and Ngenic never answers. Ngenic still shows 18 °C (a value the
// floor replaced) a minute later: the room never goes back to 12 °C by a re-send.
test(
  '2k: a setpoint asked after the floor that left without answer is never overwritten by a re-send (I8)',
  { timeout: 55_000 },
  async (t) => {
    const ngenic = fakeNgenic();
    ngenic.connectDelay = 5;
    ngenic.delay = 5;
    ngenic.room(TUNE, LIVING).targetTemperature = 18;
    const gladys = createFakeGladys({ config: { token: TOKEN, allow_setpoints: true } });
    const clock = realClock({ speed: 2 });
    const app = new NgenicApp({
      gladys,
      logger: quiet,
      request: ngenic.request,
      store: memoryStore(),
      monotonic: clock.monotonic,
      now: clock.now,
      timers: clock.timers,
    });
    t.after(async () => {
      await app.stop();
      clock.close();
      await gladys.disconnect?.();
    });
    registerHandlers(gladys, app, quiet);
    await gladys.connect();
    for (const d of [...gladys.fake.discoveredDevices]) {
      await gladys.fake.deviceCreated(d);
    }
    const device = gladys.fake.devices.find((d) => d.external_id.endsWith(`${TUNE}_${LIVING}`));
    const setpoint = device.features.find((f) => f.external_id.endsWith(':target-temperature'));
    const livingPuts = () =>
      ngenic.requests.filter((r) => r.method === 'PUT' && r.path.endsWith(`/rooms/${LIVING}`));
    /** `ms` of the app's clock (x2). */
    const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms / 2));

    ngenic.fail('PUT', { drop: true });
    const floorAt = clock.monotonic();
    const floor = await gladys.fake.setValue(device, setpoint, 12);
    assert.notEqual(floor?.success, true);
    await sleep(2200);
    ngenic.fail('PUT', { hang: true });
    const newer = await gladys.fake.setValue(device, setpoint, 21);
    assert.notEqual(newer?.success, true);
    assert.equal(livingPuts().length, 2, 'the floor, then 21 °C: both left');
    // More than the minute before a kept floor is decided, then a read.
    await sleep(Math.max(0, floorAt + 61_500 - clock.monotonic()));
    await app.tick();
    await sleep(2000);
    assert.deepEqual(
      livingPuts().map((r) => r.body.targetTemperature),
      [12, 21],
    );
    assert.notEqual(ngenic.room(TUNE, LIVING).targetTemperature, 12);
  },
);
