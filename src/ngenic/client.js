// -----------------------------------------------------------------------------
// The Ngenic Tune Public API v3, as documented at https://developer.ngenic.se
// (routes in src/constants.js). One personal access token per account, sent
// as `authorization: Bearer <token>`; no sign-in, no renewal.
//
// - The token lives in a private field only: never on a property a log could
//   print, never in an error.
// - Only GET /tunes decides that the token is refused (401 there: REFUSED).
//   A 401/403 on any other route is a failure of that route only (the app
//   reads it again later), never a refusal of the token.
// - Every answer is read whole (bounded), whatever its Content-Type (the real
//   service may answer an error in HTML), and parsed only on a 2xx.
// - The X-RateLimit-* headers, Retry-After and Date of every answer are
//   handed to `onRate`: the app pauses before the limit, against Ngenic's
//   clock (the Date header) when it has one.
// -----------------------------------------------------------------------------

import { LIMITS, NGENIC, TIMINGS } from '../constants.js';
import { CODES, NgenicError } from './errors.js';
import { httpsRequest } from './http.js';

const header = (headers, name) => {
  const value = headers?.[name];
  return Array.isArray(value) ? value[0] : value;
};

/** An HTTP date or an ISO date of a header -> ms since the epoch, else undefined. */
export function dateOf(text) {
  if (typeof text !== 'string' || text.length > 64 || text.trim() === '') {
    return undefined;
  }
  const ms = Date.parse(text);
  return Number.isFinite(ms) ? ms : undefined;
}

/**
 * A wait announced by Ngenic (Retry-After or X-RateLimit-Reset): seconds, or
 * a date compared with the Date header of the same answer (Ngenic's clock),
 * or with ours when the answer has none. In ms, undefined when unreadable.
 */
export function waitOf(value, serverNow, localNow) {
  if (typeof value !== 'string' || value.length > 64) {
    return undefined;
  }
  if (/^\s*\d{1,7}\s*$/.test(value)) {
    return Number(value) * 1000;
  }
  const at = dateOf(value);
  if (at === undefined) {
    return undefined;
  }
  return Math.max(0, at - (serverNow ?? localNow));
}

/** The rate limit of one answer: { remaining, resetMs, retryAfterMs, serverNow }. */
export function rateOf(headers, localNow) {
  const serverNow = dateOf(header(headers, 'date'));
  const remainingText = header(headers, 'x-ratelimit-remaining');
  const remaining =
    typeof remainingText === 'string' && /^\s*\d{1,9}\s*$/.test(remainingText)
      ? Number(remainingText)
      : undefined;
  return {
    remaining,
    resetMs: waitOf(header(headers, 'x-ratelimit-reset'), serverNow, localNow),
    retryAfterMs: waitOf(header(headers, 'retry-after'), serverNow, localNow),
    serverNow,
  };
}

const UNSAFE_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

/** JSON, keys that could reach a prototype dropped; BAD_ANSWER when it is not JSON. */
export function parseJson(text) {
  try {
    return JSON.parse(text, (key, value) => (UNSAFE_KEYS.has(key) ? undefined : value));
  } catch {
    throw new NgenicError(CODES.BAD_ANSWER, { sent: true });
  }
}

const ID = /^[A-Za-z0-9-]{1,64}$/;

/** A Tune, room or node id that may go into a path, else an error. */
export function segment(value) {
  const text = String(value);
  if (!ID.test(text)) {
    throw new Error('bad id');
  }
  return text;
}

/** A personal access token we may put in a header: printable ASCII, no space. */
export const TOKEN = new RegExp(`^[\\x21-\\x7e]{${LIMITS.tokenMin},${LIMITS.tokenMax}}$`);

export class NgenicClient {
  #token;

  /**
   * @param {object} options
   * @param {string} options.token the personal access token (checked by src/config.js)
   * @param {string} options.userAgent `gladys-ngenic/<version> (+https://github.com/...)`
   * @param {Function} [options.request] the HTTPS transport (tests inject a fake Ngenic)
   * @param {string} [options.apiUrl] the API base (tests: the test kit's HTTPS server)
   * @param {string} [options.ca] its certificate authority (tests only)
   * @param {() => number} [options.now] the monotonic clock of the deadlines
   * @param {() => number} [options.wallNow] the wall clock, for a date without a Date header
   * @param {(rate: object) => void} [options.onRate] the rate limit of every answer
   */
  constructor({
    token,
    userAgent,
    request = httpsRequest,
    apiUrl = NGENIC.apiUrl,
    ca,
    now = () => performance.now(),
    wallNow = Date.now,
    onRate = () => {},
  }) {
    this.#token = token;
    this.userAgent = userAgent;
    this.request = request;
    this.apiUrl = apiUrl;
    this.ca = ca;
    this.now = now;
    this.wallNow = wallNow;
    this.onRate = onRate;
    this.closed = false;
  }

  close() {
    this.closed = true;
    this.#token = null;
  }

  /**
   * One request. `answerBy`, `startBy`: absolute times (monotonic clock of
   * the app); `beforeSend`: the last check, right before the request leaves.
   * Resolves { data, serverNow } (data null for an empty 2xx, e.g. 204).
   */
  async exchange(method, path, { body, answerBy, startBy, beforeSend } = {}) {
    if (this.closed || this.#token === null) {
      throw new NgenicError(CODES.CLOSED);
    }
    const now = this.now();
    const timeout = answerBy === undefined ? TIMINGS.requestTimeout : answerBy - now;
    if (timeout <= 0 || (startBy !== undefined && startBy <= now)) {
      throw new NgenicError(CODES.LATE);
    }
    let answer;
    try {
      answer = await this.request({
        method,
        url: `${this.apiUrl}${path}`,
        headers: {
          authorization: `Bearer ${this.#token}`,
          ...(this.userAgent ? { 'user-agent': this.userAgent } : {}),
        },
        body: body === undefined ? undefined : JSON.stringify(body),
        timeout,
        ...(startBy === undefined ? {} : { sendWithin: startBy - now }),
        maxBytes: LIMITS.responseBytes,
        ...(beforeSend ? { beforeSend } : {}),
        ...(this.ca ? { ca: this.ca } : {}),
      });
    } catch (err) {
      if (err instanceof NgenicError || err?.beforeSend) {
        throw err;
      }
      throw new NgenicError(CODES.UNREACHABLE);
    }
    if (this.closed) {
      throw new NgenicError(CODES.CLOSED, { sent: true });
    }
    const rate = rateOf(answer.headers, this.wallNow());
    try {
      this.onRate(rate);
    } catch {
      // The rate bookkeeping never breaks a request.
    }
    if (answer.status < 200 || answer.status > 299) {
      throw new NgenicError(CODES.HTTP, {
        status: answer.status,
        retryAfterMs: rate.retryAfterMs ?? (answer.status === 429 ? rate.resetMs : undefined),
        sent: true,
      });
    }
    const text = String(answer.body ?? '');
    return { data: text.trim() === '' ? null : parseJson(text), serverNow: rate.serverNow };
  }

  // --- Reads --------------------------------------------------------------------

  /** The Tune systems of the account. A 401 here is the token refused. */
  async tunes() {
    try {
      return await this.exchange('GET', `/tunes?page=0&pageSize=${LIMITS.tunes}`);
    } catch (err) {
      if (err.code === CODES.HTTP && err.status === 401) {
        throw new NgenicError(CODES.REFUSED, { status: 401, sent: true });
      }
      throw err;
    }
  }

  nodes(tune) {
    return this.exchange('GET', `/tunes/${segment(tune)}/gateway/nodes`);
  }

  rooms(tune) {
    return this.exchange('GET', `/tunes/${segment(tune)}/rooms`);
  }

  latest(tune, type) {
    return this.exchange(
      'GET',
      `/tunes/${segment(tune)}/measurements/latest?type=${encodeURIComponent(type)}`,
    );
  }

  nodeStatus(tune) {
    return this.exchange('GET', `/tunes/${segment(tune)}/nodestatus`);
  }

  // --- Commands: deadlines given by the app -------------------------------------

  room(tune, room, options) {
    return this.exchange('GET', `/tunes/${segment(tune)}/rooms/${segment(room)}`, options);
  }

  /** A new setpoint: PUT the room with `targetTemperature` (official example). */
  putRoom(tune, room, body, options) {
    return this.exchange('PUT', `/tunes/${segment(tune)}/rooms/${segment(room)}`, {
      body,
      ...options,
    });
  }
}
