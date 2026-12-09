// -----------------------------------------------------------------------------
// The answers of the API -> checked values; the configuration; the ids.
// -----------------------------------------------------------------------------

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createFakeGladys } from '@gladysassistant/integration-sdk/testing';
import { ceilingOf, normalizeConfig } from '../src/config.js';
import { parseDeviceId, parseFeatureId, roomIds, tuneIds } from '../src/devices.js';
import { roomDeviceName, tuneDeviceName } from '../src/i18n.js';
import {
  controllerOf,
  latestOf,
  nameOf,
  nodesOf,
  roomsOf,
  statusOf,
  timeOf,
  tunesOf,
} from '../src/model.js';
import { parseJson, rateOf, segment, waitOf } from '../src/ngenic/client.js';

test('API datetimes: IANA zone names, offsets, Z; around the changes of hour', () => {
  assert.equal(timeOf('2019-01-31T10:29:57 Europe/Stockholm'), Date.UTC(2019, 0, 31, 9, 29, 57));
  assert.equal(timeOf('2019-07-01T10:00:00 Europe/Stockholm'), Date.UTC(2019, 6, 1, 8, 0, 0));
  assert.equal(timeOf('2019-01-01T00:00:00 Etc/UTC'), Date.UTC(2019, 0, 1));
  assert.equal(timeOf('2017-01-02T07:21:29+01:00'), Date.UTC(2017, 0, 2, 6, 21, 29));
  assert.equal(timeOf('2017-01-02T00:00Z'), Date.UTC(2017, 0, 2));
  // Sunday 2026-03-29: 02:00 -> 03:00 in Stockholm; 2026-10-25: 03:00 -> 02:00.
  assert.equal(timeOf('2026-03-29T03:30:00 Europe/Stockholm'), Date.UTC(2026, 2, 29, 1, 30));
  assert.equal(timeOf('2026-03-29T01:30:00 Europe/Stockholm'), Date.UTC(2026, 2, 29, 0, 30));
  assert.equal(timeOf('2026-10-25T04:00:00 Europe/Stockholm'), Date.UTC(2026, 9, 25, 3, 0));
  // Midnight west and east.
  assert.equal(timeOf('2026-12-31T00:00:00 America/Los_Angeles'), Date.UTC(2026, 11, 31, 8));
  assert.equal(timeOf('2026-12-31T00:00:00 Asia/Tokyo'), Date.UTC(2026, 11, 30, 15));
  for (const bad of [
    '',
    'yesterday',
    '2019-01-31T10:29:57',
    '2019-01-31T10:29:57 Not/AZone',
    '2019-01-31T10:29:57 ../../etc',
    null,
    17,
    'x'.repeat(100),
  ]) {
    assert.equal(timeOf(bad), undefined, String(bad));
  }
});

test('Tunes: never the principal user name; bounded; ids checked', () => {
  const list = tunesOf([
    {
      tuneUuid: 'a-1',
      tuneName: 'Villa',
      name: 'Jane Doe',
      userName: 'jane@x',
      isNetworkConnected: true,
    },
    { tuneUuid: 'a-1', tuneName: 'Duplicate' },
    { tuneUuid: '../x', tuneName: 'Bad id' },
    { uuid: 'a-2', name: 'Only the user name', isNetworkConnected: 'yes' },
    ...Array.from({ length: 20 }, (_, i) => ({ tuneUuid: `b-${i}` })),
  ]);
  assert.deepEqual(list[0], { id: 'a-1', name: 'Villa', connected: true });
  assert.deepEqual(list[1], { id: 'a-2', name: 'Ngenic Tune', connected: undefined });
  assert.equal(list.length, 8);
  assert.equal(tunesOf({ not: 'a list' }), undefined);
});

test('nodes: children walked, bounded, the controller found', () => {
  const types = nodesOf([
    {
      uuid: 'g',
      type: 2,
      children: [
        { uuid: 'c', type: 1 },
        { uuid: 's', type: 0 },
      ],
    },
  ]);
  assert.deepEqual(
    [...types],
    [
      ['g', 2],
      ['s', 0],
      ['c', 1],
    ],
  );
  assert.equal(controllerOf(types), 'c');
  // A deep or huge tree is cut, never walked whole.
  let deep = { uuid: 'z0', type: 0 };
  for (let i = 1; i < 1000; i += 1) {
    deep = { uuid: `z${i}`, type: 0, children: [deep] };
  }
  assert.ok(nodesOf([deep]).size <= 5);
  const wide = nodesOf([
    {
      uuid: 'w',
      type: 2,
      children: Array.from({ length: 10_000 }, (_, i) => ({ uuid: `n${i}`, type: 0 })),
    },
  ]);
  assert.ok(wide.size <= 64);
});

test('rooms: setpoints checked, never guessed', () => {
  const rooms = roomsOf([
    {
      uuid: 'r1',
      name: ' Hall\u0000 ',
      nodeUuid: 'n1',
      targetTemperature: 21.5,
      activeControl: true,
    },
    { uuid: 'r2', targetTemperature: '21' },
    { uuid: 'r3', targetTemperature: 99, activeControl: 'no' },
    { name: 'no id' },
    JSON.parse('{"uuid":"r4","__proto__":{"targetTemperature":5}}'),
  ]);
  assert.deepEqual(rooms[0], {
    id: 'r1',
    name: 'Hall',
    nodeId: 'n1',
    target: 21.5,
    activeControl: true,
  });
  assert.equal(rooms[1].target, undefined);
  assert.equal(rooms[2].target, undefined);
  assert.equal(rooms[2].activeControl, undefined);
  assert.equal(rooms[3].target, undefined);
  assert.equal(rooms.length, 4);
});

test('latest measurements: hasValue, ranges and times checked; 204 is unknown, never 0', () => {
  const time = '2026-12-09T12:00:00 Europe/Stockholm';
  const map = latestOf(
    [
      {
        uuid: 'a',
        measurementType: 'temperature_C',
        measurement: { hasValue: true, time, value: 21.5 },
      },
      {
        uuid: 'b',
        measurementType: 'temperature_C',
        measurement: { hasValue: false, time, value: 0 },
      },
      {
        uuid: 'c',
        measurementType: 'temperature_C',
        measurement: { hasValue: true, time, value: '0' },
      },
      {
        uuid: 'd',
        measurementType: 'temperature_C',
        measurement: { hasValue: true, time, value: 500 },
      },
      { uuid: 'e', measurementType: 'temperature_C', measurement: { hasValue: true, value: 20 } },
      {
        uuid: 'f',
        measurementType: 'humidity_relative_percent',
        measurement: { hasValue: true, time, value: 20 },
      },
    ],
    'temperature_C',
  );
  assert.deepEqual([...map.keys()], ['a']);
  assert.equal(map.get('a').time, Date.UTC(2026, 11, 9, 11));
  assert.equal(latestOf(null, 'temperature_C').size, 0);
  assert.equal(latestOf('text', 'temperature_C'), undefined);
  assert.equal(
    latestOf(
      [{ uuid: 'h', measurement: { hasValue: true, time, value: 101 } }],
      'humidity_relative_percent',
    ).size,
    0,
  );
});

test('node status: a battery only for a node on batteries', () => {
  const map = statusOf([
    { nodeUuid: 'a', battery: 7, maxBattery: 7, isConnected: true },
    { nodeUuid: 'b', battery: 0, maxBattery: 0, isConnected: true },
    { nodeUuid: 'c', battery: 9, maxBattery: 7 },
    { nodeUuid: 'd', battery: 3, maxBattery: 7, isConnected: false },
  ]);
  assert.equal(map.get('a').battery, 100);
  assert.equal(map.get('b').battery, undefined);
  assert.equal(map.get('c').battery, undefined);
  assert.equal(map.get('d').battery, 43);
  assert.equal(map.get('d').connected, false);
});

test('rate limits and Retry-After: seconds or a date against the Date header', () => {
  const ours = Date.UTC(2026, 11, 9, 12);
  const theirs = ours + 3_600_000;
  const rate = rateOf(
    {
      date: new Date(theirs).toUTCString(),
      'x-ratelimit-remaining': '0',
      'x-ratelimit-reset': new Date(theirs + 30_000).toISOString(),
      'retry-after': '90',
    },
    ours,
  );
  assert.deepEqual(rate, {
    remaining: 0,
    resetMs: 30_000,
    retryAfterMs: 90_000,
    serverNow: theirs,
  });
  assert.equal(waitOf(new Date(ours + 60_000).toUTCString(), undefined, ours), 60_000);
  assert.equal(waitOf('soon', undefined, ours), undefined);
  assert.equal(rateOf({ 'x-ratelimit-remaining': '' }, ours).remaining, undefined);
  assert.equal(rateOf({ 'x-ratelimit-remaining': '-1' }, ours).remaining, undefined);
});

test('JSON without prototype pollution; ids safe in a path', () => {
  const data = parseJson('{"__proto__":{"polluted":1},"a":{"constructor":{"x":1}}}');
  assert.equal({}.polluted, undefined);
  assert.equal(data.a.constructor, Object);
  assert.throws(() => parseJson('<html>'), /bad answer/);
  assert.equal(segment('aaaa-bbbb'), 'aaaa-bbbb');
  for (const bad of ['../x', 'a/b', 'a:b', 'a\r\nb', '', 'a'.repeat(65)]) {
    assert.throws(() => segment(bad));
  }
});

test('configuration: token checked, setpoints off, ceiling and interval bounded', () => {
  assert.equal(normalizeConfig({}).problem, 'empty');
  assert.equal(normalizeConfig({ token: 'short' }).problem, 'badToken');
  assert.equal(normalizeConfig({ token: 'has a space inside' }).problem, 'badToken');
  assert.equal(normalizeConfig({ token: 'abc\r\ndefghijk' }).problem, 'badToken');
  const c = normalizeConfig({
    token: '  abcdefgh12345678  ',
    allow_setpoints: 'yes',
    poll_interval: '60',
  });
  assert.equal(c.token, 'abcdefgh12345678');
  assert.equal(c.allowSetpoints, false);
  assert.equal(c.pollInterval, 300);
  assert.equal(normalizeConfig({ poll_interval: '' }).pollInterval, 300);
  assert.equal(normalizeConfig({ poll_interval: 99999 }).pollInterval, 3600);
  assert.equal(normalizeConfig({ allow_setpoints: 'true' }).allowSetpoints, true);
  assert.equal(ceilingOf(40), 25);
  assert.equal(ceilingOf(3), 16);
  assert.equal(ceilingOf(''), 22);
  assert.equal(ceilingOf(null), 22);
  assert.equal(ceilingOf(23.9), 23);
  assert.equal(
    normalizeConfig(JSON.parse('{"__proto__":{"token":"abcdefgh12345678"}}')).problem,
    'empty',
  );
});

test('ids: round trip, nothing else accepted; names of 30 characters at most', () => {
  const gladys = createFakeGladys({ config: {} });
  const room = roomIds(gladys, 'tune-1', 'room-2');
  assert.deepEqual(parseDeviceId(room.device), { tuneId: 'tune-1', roomId: 'room-2' });
  assert.deepEqual(parseFeatureId(room.feature('target-temperature')), {
    tuneId: 'tune-1',
    roomId: 'room-2',
    role: 'target-temperature',
  });
  assert.deepEqual(parseFeatureId(tuneIds(gladys, 'tune-1').feature('outdoor-temperature')), {
    tuneId: 'tune-1',
    roomId: undefined,
    role: 'outdoor-temperature',
  });
  assert.equal(parseFeatureId(tuneIds(gladys, 'tune-1').feature('target-temperature')), undefined);
  assert.equal(parseFeatureId(room.feature('outdoor-temperature')), undefined);
  assert.equal(parseFeatureId('ext:x:other:tune_room:target-temperature'), undefined);
  for (const name of [
    roomDeviceName('A very long name of a living room upstairs'),
    tuneDeviceName('x'.repeat(80)),
  ]) {
    assert.ok(name.en.length <= 30 && name.fr.length <= 30, name.en);
  }
  assert.equal(nameOf('\u0007'), undefined);
});
