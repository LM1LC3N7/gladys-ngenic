// -----------------------------------------------------------------------------
// The answers of the Ngenic API -> plain, checked values (pure). The shapes
// are those of the official documentation (Schema Definitions: TuneListItem,
// Node, Room, NodeMeasurement, Measurement, NodeStatus). Only own keys are
// read, every number is checked against a plausible range, lists are cut to
// LIMITS, names to LIMITS.nameLength; one pass over each list. A value that
// does not fit is left out (undefined), never guessed, never 0.
// -----------------------------------------------------------------------------

import { LIMITS, NODE_TYPES } from './constants.js';

const isObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
const own = (object, key) =>
  isObject(object) && Object.hasOwn(object, key) ? object[key] : undefined;
const finite = (value, min, max) =>
  typeof value === 'number' && Number.isFinite(value) && value >= min && value <= max
    ? value
    : undefined;
const int = (value, min, max) =>
  Number.isInteger(value) && value >= min && value <= max ? value : undefined;

const ID = /^[A-Za-z0-9-]{1,64}$/;
const idOf = (value) => (typeof value === 'string' && ID.test(value) ? value : undefined);

/** A name: printable, trimmed, cut; undefined when empty. */
export function nameOf(value, length = LIMITS.nameLength) {
  if (typeof value !== 'string') {
    return undefined;
  }
  // eslint-disable-next-line no-control-regex
  const text = value.replace(/[\u0000-\u001f\u007f-\u009f]/g, ' ').trim();
  const cut = text.slice(0, length).trim();
  return cut === '' ? undefined : cut;
}

// --- Time ---------------------------------------------------------------------

const LOCAL = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2})(?:\.(\d{1,9}))?)?$/;
const ZONE = /^[A-Za-z][A-Za-z0-9_+-]{0,40}(?:\/[A-Za-z0-9_+-]{1,40}){0,3}$/;

/** The offset (ms, local minus UTC) of an IANA time zone at an instant, else undefined. */
function zoneOffset(zone, at) {
  try {
    const parts = new Intl.DateTimeFormat('en-US', {
      timeZone: zone,
      hourCycle: 'h23',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
    }).formatToParts(new Date(at));
    const get = (type) => Number(parts.find((p) => p.type === type)?.value);
    const local = Date.UTC(
      get('year'),
      get('month') - 1,
      get('day'),
      get('hour'),
      get('minute'),
      get('second'),
    );
    return Number.isFinite(local) ? local - Math.floor(at / 1000) * 1000 : undefined;
  } catch {
    return undefined;
  }
}

/**
 * A datetime of the API -> ms since the epoch, else undefined. The API writes
 * `2019-01-31T10:29:57 Europe/Stockholm` (a local time and an IANA zone name),
 * `2019-01-02T07:21:29+01:00` or `2017-01-02T00:00Z`.
 */
export function timeOf(value) {
  if (typeof value !== 'string' || value.length > 80) {
    return undefined;
  }
  const text = value.trim();
  const space = text.indexOf(' ');
  if (space === -1) {
    if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d{1,9})?)?(Z|[+-]\d{2}:\d{2})$/.test(text)) {
      return undefined;
    }
    const ms = Date.parse(text);
    return Number.isFinite(ms) ? ms : undefined;
  }
  const local = LOCAL.exec(text.slice(0, space));
  const zone = text.slice(space + 1).trim();
  if (!local || !ZONE.test(zone)) {
    return undefined;
  }
  const [, y, mo, d, h, mi, s = '0', frac = '0'] = local;
  const naive = Date.UTC(+y, +mo - 1, +d, +h, +mi, +s, Number(`0.${frac}`) * 1000);
  if (!Number.isFinite(naive)) {
    return undefined;
  }
  // Two passes: the offset of the instant found, around a change of hour too.
  const first = zoneOffset(zone, naive);
  if (first === undefined) {
    return undefined;
  }
  const second = zoneOffset(zone, naive - first);
  return second === undefined ? undefined : naive - second;
}

// --- Tunes, nodes, rooms ----------------------------------------------------------

/** GET /tunes -> [{ id, name, connected }], or undefined when it is not a list. */
export function tunesOf(data) {
  if (!Array.isArray(data)) {
    return undefined;
  }
  const list = [];
  const seen = new Set();
  for (const entry of data.slice(0, LIMITS.tunes * 4)) {
    // The list item names it `tuneUuid`; a full Tune `uuid`. Its `name` and
    // `userName` are the principal user's (personal data): never read.
    const id = idOf(own(entry, 'tuneUuid')) ?? idOf(own(entry, 'uuid'));
    if (!id || seen.has(id)) {
      continue;
    }
    seen.add(id);
    const connected = own(entry, 'isNetworkConnected');
    list.push({
      id,
      name: nameOf(own(entry, 'tuneName')) ?? 'Ngenic Tune',
      connected: typeof connected === 'boolean' ? connected : undefined,
    });
    if (list.length >= LIMITS.tunes) {
      break;
    }
  }
  return list;
}

/**
 * GET /tunes/{tune}/gateway/nodes -> Map(nodeId -> type), the children
 * walked too (bounded in depth and count); undefined when it is not a list.
 */
export function nodesOf(data) {
  if (!Array.isArray(data)) {
    return undefined;
  }
  const types = new Map();
  const stack = data.slice(0, LIMITS.nodes).map((node) => [node, 0]);
  let visited = 0;
  while (stack.length > 0 && visited < LIMITS.nodes * 2) {
    const [node, depth] = stack.pop();
    visited += 1;
    const id = idOf(own(node, 'uuid'));
    const type = int(own(node, 'type'), 0, 99);
    if (id && type !== undefined && !types.has(id) && types.size < LIMITS.nodes) {
      types.set(id, type);
    }
    const children = own(node, 'children');
    if (Array.isArray(children) && depth < 4) {
      for (const child of children.slice(0, LIMITS.nodes)) {
        stack.push([child, depth + 1]);
      }
    }
  }
  return types;
}

/** The controller of a Tune (it measures the outdoor temperature), else undefined. */
export const controllerOf = (types) =>
  [...(types ?? new Map())].find(([, type]) => type === NODE_TYPES.CONTROLLER)?.[0];

/** A setpoint as the API gives it: a plausible number of °C, else undefined. */
export const setpointOf = (value) => finite(value, 0, 40);

/** One Room -> { id, name, nodeId, target, activeControl }, or undefined without an id. */
export function roomOf(entry) {
  const id = idOf(own(entry, 'uuid'));
  if (!id) {
    return undefined;
  }
  const active = own(entry, 'activeControl');
  return {
    id,
    name: nameOf(own(entry, 'name')),
    nodeId: idOf(own(entry, 'nodeUuid')),
    target: setpointOf(own(entry, 'targetTemperature')),
    activeControl: typeof active === 'boolean' ? active : undefined,
  };
}

/** GET /tunes/{tune}/rooms -> [room], or undefined when it is not a list. */
export function roomsOf(data) {
  if (!Array.isArray(data)) {
    return undefined;
  }
  const list = [];
  const seen = new Set();
  for (const entry of data.slice(0, LIMITS.rooms * 2)) {
    const room = roomOf(entry);
    if (!room || seen.has(room.id)) {
      continue;
    }
    seen.add(room.id);
    list.push(room);
    if (list.length >= LIMITS.rooms) {
      break;
    }
  }
  return list;
}

// --- Measurements and node status ------------------------------------------------------

const RANGES = {
  temperature_C: [-50, 70],
  humidity_relative_percent: [0, 100],
};

/**
 * GET /tunes/{tune}/measurements/latest?type=... -> Map(nodeId -> { value,
 * time }). Only measurements with `hasValue: true`, a value in the range of
 * their type and a readable time; 204 (null) gives an empty map: unknown,
 * never 0.
 */
export function latestOf(data, type) {
  const map = new Map();
  if (!Array.isArray(data)) {
    return data === null ? map : undefined;
  }
  const [min, max] = RANGES[type] ?? [-1e6, 1e6];
  for (const entry of data.slice(0, LIMITS.nodes)) {
    const id = idOf(own(entry, 'uuid'));
    const kind = own(entry, 'measurementType');
    const m = own(entry, 'measurement');
    if (!id || (kind !== undefined && kind !== type) || own(m, 'hasValue') !== true) {
      continue;
    }
    const value = finite(own(m, 'value'), min, max);
    const time = timeOf(own(m, 'time'));
    if (value !== undefined && time !== undefined && !map.has(id)) {
      map.set(id, { value, time });
    }
  }
  return map;
}

/**
 * GET /tunes/{tune}/nodestatus -> Map(nodeId -> { battery, connected }).
 * The battery in % only for a node on batteries (maxBattery 7); a node
 * without batteries (maxBattery 0) has none, never 100 % nor 0 %.
 */
export function statusOf(data) {
  if (!Array.isArray(data)) {
    return undefined;
  }
  const map = new Map();
  for (const entry of data.slice(0, LIMITS.nodes)) {
    const id = idOf(own(entry, 'nodeUuid'));
    if (!id || map.has(id)) {
      continue;
    }
    const max = int(own(entry, 'maxBattery'), 1, 100);
    const level = max === undefined ? undefined : int(own(entry, 'battery'), 0, max);
    const connected = own(entry, 'isConnected');
    map.set(id, {
      battery: level === undefined ? undefined : Math.round((level / max) * 100),
      connected: typeof connected === 'boolean' ? connected : undefined,
    });
  }
  return map;
}
