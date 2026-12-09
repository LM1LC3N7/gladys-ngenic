// -----------------------------------------------------------------------------
// The configuration: the manifest `config_schema` values, normalized so the
// rest of the code never deals with strings typed in a form. The token is
// kept here and in the client only: never logged, never in /data (only two
// 8-bit fingerprints of a refused one, src/store.js), never in a status or
// an error.
// -----------------------------------------------------------------------------

import { POLL_INTERVAL, SETPOINT } from './constants.js';
import { TOKEN } from './ngenic/client.js';

/** Defaults, mirrored by the manifest (checked by test/manifest.test.js). */
export const DEFAULT_CONFIG = {
  allow_setpoints: false,
  max_setpoint: SETPOINT.ceilingDefault,
  poll_interval: POLL_INTERVAL.default,
  language: 'fr',
};

/** Only `true` (or the text "true") allows: anything else, missing included, refuses. */
const strictTrue = (value) => value === true || value === 'true';

/** A number typed in the form: a finite number, or undefined ('' and null are not 0). */
export function numberOf(value) {
  if (typeof value === 'number') {
    return Number.isFinite(value) ? value : undefined;
  }
  if (typeof value === 'string' && /^\s*-?\d{1,6}(\.\d{1,6})?\s*$/.test(value)) {
    return Number(value);
  }
  return undefined;
}

/**
 * The setpoint ceiling: whole degrees between SETPOINT.ceilingMin and
 * SETPOINT.max, else the default (22 °C). Never above 25 °C, whatever was typed.
 */
export function ceilingOf(value) {
  const number = numberOf(value);
  if (number === undefined) {
    return SETPOINT.ceilingDefault;
  }
  return Math.min(SETPOINT.max, Math.max(SETPOINT.ceilingMin, Math.floor(number)));
}

export function normalizeConfig(raw = {}) {
  const source = raw && typeof raw === 'object' ? raw : {};
  const value = (key) => (Object.hasOwn(source, key) ? source[key] : undefined);
  const typed = value('token');
  // Spaces around a pasted token are dropped; one inside it is not a token.
  const token = typeof typed === 'string' ? typed.trim() : '';
  let problem;
  if (token === '') {
    problem = 'empty';
  } else if (!TOKEN.test(token)) {
    problem = 'badToken';
  }
  const interval = numberOf(value('poll_interval'));
  return {
    /** Why the configuration cannot be used (shown in the status), else undefined. */
    problem,
    token: problem ? '' : token,
    allowSetpoints: strictTrue(value('allow_setpoints')),
    ceiling: ceilingOf(value('max_setpoint')),
    pollInterval:
      interval === undefined
        ? POLL_INTERVAL.default
        : Math.min(POLL_INTERVAL.max, Math.max(POLL_INTERVAL.min, Math.round(interval))),
    language: value('language') === 'en' ? 'en' : 'fr',
  };
}

/** What a restart of the reads depends on: the token (compared in memory only, never stored). */
export const connectionKey = (config) => JSON.stringify([config.problem ?? null, config.token]);
