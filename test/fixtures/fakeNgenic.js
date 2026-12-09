// -----------------------------------------------------------------------------
// A fake Ngenic Tune API behind the injected transport (the contract of
// src/ngenic/http.js), built from the official documentation only: synthetic
// data, never a captured answer. Latencies go through setTimeout (mocked by
// the tests), so the deadlines of the commands are exercised.
//
// `ngenic.fail(match, failure)`: the next requests whose 'METHOD /path'
// contains `match` get `failure` ({ status, body, headers, times, hang,
// drop, delay, connectDelay, unsent }); `unsent`: the connection fails
// before any byte is written (refused, reset), nothing reaches the API;
// `ngenic.headers`: added to every answer.
// -----------------------------------------------------------------------------

import { CODES, NgenicError } from '../../src/ngenic/errors.js';

export const NOW = Date.UTC(2026, 11, 9, 12, 0, 0);
// Built at run time: never a string that looks like a real token in the sources.
export const TOKEN = ['test', 'only', 'pat', '0042'].join('-');
export const OTHER_TOKEN = ['test', 'only', 'pat', '0043'].join('-');

export const TUNE = 'aaaaaaaa-0000-4000-8000-000000000001';
export const TUNE2 = 'aaaaaaaa-0000-4000-8000-000000000002';
export const LIVING = 'bbbbbbbb-0000-4000-8000-000000000001';
export const BEDROOM = 'bbbbbbbb-0000-4000-8000-000000000002';
export const ATTIC = 'bbbbbbbb-0000-4000-8000-000000000003';
export const SENSOR1 = 'cccccccc-0000-4000-8000-000000000001';
export const SENSOR2 = 'cccccccc-0000-4000-8000-000000000002';
export const SENSOR3 = 'cccccccc-0000-4000-8000-000000000003';
export const CONTROLLER = 'cccccccc-0000-4000-8000-0000000000c1';
export const GATEWAY = 'cccccccc-0000-4000-8000-0000000000a1';

export const settle = async (rounds = 20) => {
  for (let i = 0; i < rounds; i += 1) {
    await new Promise((resolve) => setImmediate(resolve));
  }
};

/** A datetime as the API writes it: local time and an IANA zone name. */
export function stockholm(ms) {
  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Europe/Stockholm',
    hourCycle: 'h23',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  }).formatToParts(new Date(ms));
  const get = (type) => parts.find((p) => p.type === type).value;
  return `${get('year')}-${get('month')}-${get('day')}T${get('hour')}:${get('minute')}:${get('second')} Europe/Stockholm`;
}

const node = (uuid, type, children = []) => ({
  uuid,
  active: true,
  dateCreated: '2025-01-13T13:57:06Z',
  dateModified: '2025-01-13T13:57:06Z',
  parentUuid: null,
  type,
  device: { uuid: `${uuid.slice(0, -2)}ff`, isConnected: true, type },
  children,
});

export function fakeNgenic({ token = TOKEN } = {}) {
  const ngenic = {
    tokens: new Set([token]),
    requests: [],
    /** ms before the connection is up, and before the answer. */
    connectDelay: 20,
    delay: 30,
    headers: {},
    failures: [],
    /** PUT accepted but applied only after this many ms (null: never). */
    applyDelay: 0,
    tunes: [
      {
        isInstalled: true,
        isNetworkConnected: true,
        // The principal user: personal data the integration must never show.
        name: 'Jane Principal',
        userName: 'jane@example.invalid',
        priceArea: 3,
        tuneName: 'Villa Test',
        tuneUuid: TUNE,
      },
    ],
    nodes: {
      [TUNE]: [node(GATEWAY, 2, [node(CONTROLLER, 1), node(SENSOR1, 0), node(SENSOR2, 0)])],
    },
    rooms: {
      [TUNE]: [
        room(LIVING, 'Living room', SENSOR1, 21.5, true),
        room(BEDROOM, 'Bedroom', SENSOR2, 19, false),
      ],
    },
    /** tune -> type -> [{ uuid, value, time (ms), hasValue }] */
    measurements: {
      [TUNE]: {
        temperature_C: [
          { uuid: SENSOR1, value: 21.875 },
          { uuid: SENSOR2, value: 19.25 },
          { uuid: CONTROLLER, value: -3.5 },
        ],
        humidity_relative_percent: [
          { uuid: SENSOR1, value: 41.2 },
          { uuid: SENSOR2, value: 45 },
        ],
      },
    },
    /** Age (ms) of the measurements at each read. */
    measurementAge: 60_000,
    statuses: {
      [TUNE]: [
        status(SENSOR1, 6),
        status(SENSOR2, 7),
        {
          battery: 0,
          isConnected: true,
          maxBattery: 0,
          maxRadioStatus: 4,
          nodeUuid: CONTROLLER,
          radioStatus: 4,
        },
      ],
    },
    fail(match, failure) {
      ngenic.failures.push({ match, times: 1, ...failure });
    },
    count(match) {
      return ngenic.requests.filter((r) => `${r.method} ${r.path}`.includes(match)).length;
    },
    room(tune, id) {
      return ngenic.rooms[tune]?.find((r) => r.uuid === id);
    },
    request: (options) => request(ngenic, options),
  };
  return ngenic;
}

export function room(uuid, name, nodeUuid, targetTemperature, activeControl) {
  return { uuid, hasDefaultValues: false, name, nodeUuid, targetTemperature, activeControl };
}

export function status(nodeUuid, battery) {
  return { battery, isConnected: true, maxBattery: 7, maxRadioStatus: 4, nodeUuid, radioStatus: 3 };
}

const answer = (ngenic, status, body, headers = {}) => ({
  status,
  headers: {
    date: new Date(Date.now()).toUTCString(),
    ...ngenic.headers,
    ...headers,
  },
  body: body === undefined ? '' : typeof body === 'string' ? body : JSON.stringify(body),
});

function takeFailure(ngenic, key) {
  const index = ngenic.failures.findIndex((f) => key.includes(f.match));
  if (index === -1) {
    return undefined;
  }
  const failure = ngenic.failures[index];
  failure.times -= 1;
  if (failure.times <= 0) {
    ngenic.failures.splice(index, 1);
  }
  return failure;
}

function request(ngenic, { method, url, headers = {}, body, timeout, sendWithin, beforeSend }) {
  return new Promise((resolve, reject) => {
    const parsed = new URL(url);
    const path = parsed.pathname.replace(/^\/api\/v3/, '');
    const key = `${method} ${path}`;
    const failure = takeFailure(ngenic, key);
    let sent = false;
    const connectDelay = failure?.connectDelay ?? ngenic.connectDelay;
    const timer = setTimeout(() => reject(new NgenicError(CODES.TIMEOUT, { sent })), timeout);
    if (sendWithin !== undefined && connectDelay > sendWithin) {
      clearTimeout(timer);
      setTimeout(() => reject(new NgenicError(CODES.LATE)), Math.max(0, sendWithin));
      return;
    }
    setTimeout(() => {
      if (failure?.unsent) {
        clearTimeout(timer);
        reject(new NgenicError(CODES.UNREACHABLE, { sent: false }));
        return;
      }
      if (beforeSend) {
        try {
          beforeSend();
        } catch (err) {
          clearTimeout(timer);
          err.beforeSend = true;
          err.sent = false;
          reject(err);
          return;
        }
      }
      sent = true;
      const entry = {
        method,
        path,
        query: Object.fromEntries(parsed.searchParams),
        auth: headers.authorization,
        userAgent: headers['user-agent'],
        body: body === undefined ? undefined : JSON.parse(body),
        at: Date.now(),
      };
      ngenic.requests.push(entry);
      if (failure?.hang) {
        return;
      }
      setTimeout(() => {
        clearTimeout(timer);
        if (failure?.drop) {
          reject(new NgenicError(CODES.UNREACHABLE, { sent: true }));
          return;
        }
        if (failure?.status) {
          resolve(
            answer(ngenic, failure.status, failure.body ?? '<html>error</html>', failure.headers),
          );
          return;
        }
        resolve(route(ngenic, entry));
      }, failure?.delay ?? ngenic.delay);
    }, connectDelay);
  });
}

function route(ngenic, { method, path, query, auth, body }) {
  const token = /^Bearer (.+)$/.exec(auth ?? '')?.[1];
  if (!token || !ngenic.tokens.has(token)) {
    return answer(ngenic, 401, '');
  }
  if (method === 'GET' && path === '/tunes') {
    return answer(ngenic, 200, ngenic.tunes);
  }
  const match = /^\/tunes\/([^/]+)(\/.*)?$/.exec(path);
  const tune = match?.[1];
  const rest = match?.[2] ?? '';
  if (!tune || !ngenic.tunes.some((t) => t.tuneUuid === tune)) {
    return answer(ngenic, 404, '');
  }
  if (method === 'GET' && rest === '/gateway/nodes') {
    return answer(ngenic, 200, ngenic.nodes[tune] ?? []);
  }
  if (method === 'GET' && rest === '/rooms') {
    return answer(ngenic, 200, ngenic.rooms[tune] ?? []);
  }
  const roomMatch = /^\/rooms\/([^/]+)$/.exec(rest);
  if (roomMatch) {
    const found = ngenic.room(tune, roomMatch[1]);
    if (!found) {
      return answer(ngenic, 404, '');
    }
    if (method === 'GET') {
      return answer(ngenic, 200, found);
    }
    if (method === 'PUT') {
      if (typeof body?.targetTemperature === 'number') {
        const apply = () => {
          found.targetTemperature = body.targetTemperature;
        };
        if (ngenic.applyDelay === 0) {
          apply();
        } else if (ngenic.applyDelay !== null) {
          setTimeout(apply, ngenic.applyDelay);
        }
      }
      if (typeof body?.activeControl === 'boolean') {
        found.activeControl = body.activeControl;
      }
      return answer(ngenic, 200, found);
    }
  }
  if (method === 'GET' && rest === '/measurements/latest') {
    const list = ngenic.measurements[tune]?.[query.type];
    if (!list) {
      return answer(ngenic, 204, '');
    }
    return answer(
      ngenic,
      200,
      list.map((m) => ({
        uuid: m.uuid,
        measurementType: query.type,
        measurement: {
          hasValue: m.hasValue ?? true,
          time: stockholm(m.time ?? Date.now() - ngenic.measurementAge),
          value: m.value,
        },
      })),
    );
  }
  if (method === 'GET' && rest === '/nodestatus') {
    return answer(ngenic, 200, ngenic.statuses[tune] ?? []);
  }
  return answer(ngenic, 404, '');
}
