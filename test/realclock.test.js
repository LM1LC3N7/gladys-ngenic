// -----------------------------------------------------------------------------
// Real clock, sped up (the test kit's realClock): the period between two
// reads is measured on the real timers of the app, never half nor a cycle
// late; nothing runs after stop(). Every wait is bounded; the cleanup runs
// in t.after (a test fails, it never hangs).
// -----------------------------------------------------------------------------

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createFakeGladys } from '@gladysassistant/integration-sdk/testing';
import { NgenicApp } from '../src/app.js';
import { registerHandlers } from '../src/handlers.js';
import { memoryStore } from '../src/store.js';
import { TOKEN, fakeNgenic } from './fixtures/fakeNgenic.js';
import { measurePeriod, realClock, spyOn } from './kit/index.mjs';

const quiet = { debug() {}, info() {}, warn() {}, error() {} };

test('reads every poll interval on the real clock (x20), and nothing after stop()', async (t) => {
  const clock = realClock({ speed: 20 });
  const ngenic = fakeNgenic();
  ngenic.connectDelay = 0;
  ngenic.delay = 0;
  const gladys = createFakeGladys({ config: { token: TOKEN, poll_interval: 300 } });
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
  const spy = spyOn(app, 'run', clock);
  registerHandlers(gladys, app, quiet);
  await gladys.connect();
  // 300 s simulated = 15 s real; the first read at start, then two periods
  // (wide margins: 0.9 to 1.5 period, 45 s at most).
  const gaps = await measurePeriod(spy, { count: 3, period: 300_000, timeoutMs: 45_000 });
  assert.equal(gaps.length, 2);
  await app.stop();
  // A request already handed to the transport before stop() may still land: let it.
  await new Promise((resolve) => setTimeout(resolve, 50));
  const requests = ngenic.requests.length;
  await new Promise((resolve) => setTimeout(resolve, 2000));
  assert.equal(ngenic.requests.length, requests, 'no read after stop()');
});
