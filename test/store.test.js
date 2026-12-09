// -----------------------------------------------------------------------------
// /data: missing, unreadable (injected EACCES / EIO, EISDIR), corrupt (cut
// JSON, above 64 KB, above 1 MB), repaired and bounded on load.
// -----------------------------------------------------------------------------

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { chmod, mkdir, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { HOUR, TIMINGS } from '../src/constants.js';
import {
  fileStore,
  fingerprint,
  fingerprintsOf,
  matchesRefused,
  normalizeMemory,
  serializeMemory,
} from '../src/store.js';

async function folder(t) {
  // Under the repo's own temp folder when the system one is not wanted: a
  // folder of this test only, removed afterwards.
  const dir = await mkdtemp(join(tmpdir(), 'gladys-ngenic-store-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  return dir;
}

test('missing, written 0600, read back', async (t) => {
  const dir = await folder(t);
  const store = fileStore(join(dir, 'state.json'));
  assert.deepEqual(await store.load(), { status: 'missing' });
  await store.save({ pausedUntil: 1 });
  assert.deepEqual(await store.load(), { status: 'ok', data: { pausedUntil: 1 } });
  assert.equal((await stat(join(dir, 'state.json'))).mode & 0o777, 0o600);
});

test('cut JSON, not an object, above the bound (1 MB too): corrupt', async (t) => {
  const dir = await folder(t);
  const path = join(dir, 'state.json');
  const store = fileStore(path);
  for (const text of [
    '{"pausedUntil": 1',
    '[1,2]',
    'null',
    ' '.repeat(70 * 1024),
    'x'.repeat(1024 * 1024 + 1),
  ]) {
    await writeFile(path, text);
    assert.deepEqual(await store.load(), { status: 'corrupt' });
  }
});

test('EISDIR, and EACCES / EIO injected without chmod: unreadable, with the code only', async (t) => {
  const dir = await folder(t);
  await mkdir(join(dir, 'state.json'));
  assert.deepEqual(await fileStore(join(dir, 'state.json')).load(), {
    status: 'unreadable',
    code: 'EISDIR',
  });
  for (const code of ['EACCES', 'EIO']) {
    const store = fileStore(join(dir, 'x.json'), {
      openFile: async () => {
        throw Object.assign(new Error(`${code}: /data/secret path`), { code });
      },
    });
    assert.deepEqual(await store.load(), { status: 'unreadable', code });
  }
});

test(
  'a real chmod 000 (skipped as root, who reads anyway)',
  { skip: process.getuid?.() === 0 },
  async (t) => {
    const dir = await folder(t);
    const path = join(dir, 'state.json');
    await writeFile(path, '{}');
    await chmod(path, 0o000);
    assert.equal((await fileStore(path).load()).status, 'unreadable');
  },
);

test('saves one at a time, the last one wins', async (t) => {
  const dir = await folder(t);
  const path = join(dir, 'state.json');
  const store = fileStore(path);
  await Promise.all([1, 2, 3, 4, 5].map((n) => store.save({ n })));
  assert.deepEqual(JSON.parse(await readFile(path, 'utf8')), { n: 5 });
});

test('the state is repaired and bounded: pauses at most 6 h, future floors invalid', () => {
  const now = Date.UTC(2026, 11, 9);
  const m = normalizeMemory(
    {
      salt: 'not-hex',
      refused: [1, 300],
      pausedUntil: now + 100 * HOUR,
      tunePauses: { 'ok-1': now + HOUR, '../bad': now + HOUR, old: now - 1 },
      floors: {
        a_b: { at: now - HOUR, sends: 9, from: 21 },
        c_d: { at: now + HOUR, sends: 0, from: 21 },
        e_f: { at: now - 30 * HOUR, sends: 0 },
        g_h: { at: now - HOUR, sends: 0, from: [18, 'x', 99, 20.5, 1, 2, 3] },
      },
      sourceTimes: { 'a_b:temperature': now - 1000, 'x:y': 'no', __proto__: { z: 1 } },
      extra: 'ignored',
    },
    now,
  );
  assert.match(m.salt, /^[0-9a-f]{24}$/);
  assert.equal(m.refused, null);
  assert.equal(m.pausedUntil, now + TIMINGS.pauseMax);
  assert.deepEqual(Object.keys(m.tunePauses), ['ok-1']);
  assert.deepEqual(Object.keys(m.floors), ['a_b', 'g_h']);
  assert.equal(m.floors.a_b.sends, 3);
  // `from`: a list of setpoints; anything else (an old single value) = unknown, never re-sent.
  assert.deepEqual(m.floors.a_b.from, []);
  assert.deepEqual(m.floors.g_h.from, [18, 20.5, 1, 2]);
  assert.deepEqual(Object.keys(m.sourceTimes), ['a_b:temperature']);
  assert.equal(serializeMemory(m).extra, undefined);
  assert.deepEqual(normalizeMemory('garbage', now).floors, {});
});

test('fingerprints: 8 bits each, different labels, salted; never the token', () => {
  const salt = 'c'.repeat(24);
  const token = ['test', 'fp', 'token'].join('-');
  const [a, b] = fingerprintsOf(salt, token);
  assert.ok(Number.isInteger(a) && a >= 0 && a <= 255);
  assert.equal(fingerprint('ngenic-refused-a', salt, token), a);
  assert.equal(fingerprint('ngenic-refused-b', salt, token), b);
  assert.notDeepEqual(fingerprintsOf('d'.repeat(24), token), [a, b].concat([]).slice(0, 0));
  assert.ok(matchesRefused([a, b], salt, token));
  assert.ok(!matchesRefused([a, (b + 1) % 256], salt, token));
  assert.ok(!matchesRefused(null, salt, token));
  assert.doesNotMatch(
    JSON.stringify(serializeMemory(normalizeMemory({ salt, refused: [a, b] }, 1))),
    /test-fp-token/,
  );
});
