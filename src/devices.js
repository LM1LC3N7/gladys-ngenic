// -----------------------------------------------------------------------------
// The Tune systems and their rooms -> Gladys devices (pure).
//
// Two kinds of devices, keyed by the UUIDs Ngenic gives (stable when renamed):
//   - `ext:<selector>:ngenic:<tune>_<room>`: one device per room (an indoor
//     sensor): temperature, humidity, setpoint, battery;
//   - `ext:<selector>:ngenic:<tune>`: one device per Tune system: the outdoor
//     temperature measured by its controller and a status text.
// The UUIDs hold only letters, digits and "-": "_" separates them. The
// feature roles (the last part of their external ids) are published
// forever: never rename them.
//
// A feature appears once its value was seen; a device published again never
// loses a feature: those of the device already created in Gladys are kept as
// they are (the core would mark it `structure_changed`, and "Update" would
// delete the missing feature and its history).
//
// No switch, no writable binary: a "turn everything off" (Google Home,
// Alexa, HomeKit, MCP, `switch.*` scenes) must never reach the heating. The
// only command is the setpoint (`thermostat/target-temperature`), refused
// unless the configuration allows it, the floor (frost protection) excepted
// (src/app.js).
//
// Units are those the core lists (DEVICE_FEATURE_UNITS_BY_CATEGORY): °C on
// `temperature-sensor` and `thermostat`, % on `humidity-sensor` and
// `battery`; none on the status text.
// -----------------------------------------------------------------------------

import {
  DEVICE_FEATURE_CATEGORIES as C,
  DEVICE_FEATURE_TYPES as T,
  DEVICE_FEATURE_UNITS as U,
} from '@gladysassistant/integration-sdk';
import { FEATURES as F, SETPOINT } from './constants.js';
import { FEATURE_NAMES, roomDeviceName, tuneDeviceName, word } from './i18n.js';

const sensor = (definition) => ({
  read_only: true,
  has_feedback: false,
  keep_history: true,
  ...definition,
});

const temperature = sensor({
  category: C.TEMPERATURE_SENSOR,
  type: T.SENSOR.DECIMAL,
  unit: U.CELSIUS,
  min: -50,
  max: 70,
});

/** The features, by role. */
export function definitionOf(role) {
  switch (role) {
    case F.TEMPERATURE:
    case F.OUTDOOR:
      return temperature;
    case F.HUMIDITY:
      return sensor({
        category: C.HUMIDITY_SENSOR,
        type: T.SENSOR.DECIMAL,
        unit: U.PERCENT,
        min: 0,
        max: 100,
      });
    case F.TARGET:
      return {
        category: C.THERMOSTAT,
        type: T.THERMOSTAT.TARGET_TEMPERATURE,
        unit: U.CELSIUS,
        // The slider stops at the hard bounds; the configured ceiling refuses below them.
        min: SETPOINT.min,
        max: SETPOINT.max,
        read_only: false,
        has_feedback: true,
        keep_history: true,
      };
    case F.BATTERY:
      return sensor({
        category: C.BATTERY,
        type: T.BATTERY.INTEGER,
        unit: U.PERCENT,
        min: 0,
        max: 100,
      });
    case F.STATUS:
      return sensor({ category: C.TEXT, type: T.TEXT.TEXT, min: 0, max: 0, keep_history: false });
    default:
      throw new Error(`unknown role ${role}`);
  }
}

/** Display order. */
export const ROOM_ROLES = [F.TEMPERATURE, F.HUMIDITY, F.TARGET, F.BATTERY];
export const TUNE_ROLES = [F.OUTDOOR, F.STATUS];
export const COMMAND_ROLES = [F.TARGET];

/** The fields of a feature Gladys stores (what is kept of a created feature). */
const DECLARED = [
  'name',
  'external_id',
  'category',
  'type',
  'unit',
  'min',
  'max',
  'read_only',
  'has_feedback',
  'keep_history',
  'supported_options',
];

export const roomIds = (gladys, tuneId, roomId) =>
  gladys.externalIds('ngenic', `${tuneId}_${roomId}`);
export const tuneIds = (gladys, tuneId) => gladys.externalIds('ngenic', tuneId);

const PART = '([A-Za-z0-9-]{1,64})';
const DEVICE = new RegExp(`:ngenic:${PART}(?:_${PART})?$`);
const FEATURE = new RegExp(`:ngenic:${PART}(?:_${PART})?:([a-z-]{1,40})$`);

/** { tuneId, roomId? } of one of our device external ids, else undefined. */
export function parseDeviceId(externalId) {
  const match = DEVICE.exec(String(externalId ?? ''));
  return match ? { tuneId: match[1], roomId: match[2] } : undefined;
}

/** { tuneId, roomId?, role } of one of our feature external ids, else undefined. */
export function parseFeatureId(externalId) {
  if (typeof externalId !== 'string') {
    return undefined;
  }
  const match = FEATURE.exec(externalId);
  if (!match) {
    return undefined;
  }
  const roles = match[2] === undefined ? TUNE_ROLES : ROOM_ROLES;
  return roles.includes(match[3])
    ? { tuneId: match[1], roomId: match[2], role: match[3] }
    : undefined;
}

/** The features of the created device that the new build lacks, kept as they are. */
export function keepCreatedFeatures(built, created) {
  if (!created) {
    return built;
  }
  const have = new Set(built.features.map((f) => f.external_id));
  const kept = (created.features ?? [])
    .filter((f) => typeof f?.external_id === 'string' && !have.has(f.external_id))
    .map((f) =>
      Object.fromEntries(
        DECLARED.filter((k) => f[k] !== undefined && f[k] !== null).map((k) => [k, f[k]]),
      ),
    );
  return { ...built, features: [...built.features, ...kept] };
}

function build(ids, { name, model, roles, order, language, created, params }) {
  const built = {
    name: created?.name ?? word(name, language),
    external_id: ids.device,
    model,
    should_poll: false,
    features: order
      .filter((role) => roles.has(role))
      .map((role) => ({
        name: word(FEATURE_NAMES[role], language),
        external_id: ids.feature(role),
        ...definitionOf(role),
      })),
    params,
  };
  return keepCreatedFeatures(built, created);
}

/** The Gladys device of a room. `roles`: those seen; `created`: the device in Gladys. */
export function buildRoomDevice(gladys, { tuneId, roomId }, { roles, room, language, created }) {
  return build(roomIds(gladys, tuneId, roomId), {
    name: roomDeviceName(room?.name),
    model: 'Ngenic Tune (room sensor)',
    roles,
    order: ROOM_ROLES,
    language,
    created,
    params: [
      { name: 'tune', value: tuneId },
      { name: 'room', value: roomId },
    ],
  });
}

/** The Gladys device of a Tune system: outdoor temperature and status. */
export function buildTuneDevice(gladys, { tuneId }, { roles, tune, language, created }) {
  return build(tuneIds(gladys, tuneId), {
    name: tuneDeviceName(tune?.name),
    model: 'Ngenic Tune',
    roles,
    order: TUNE_ROLES,
    language,
    created,
    params: [{ name: 'tune', value: tuneId }],
  });
}
