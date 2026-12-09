// -----------------------------------------------------------------------------
// The integration: the Ngenic account of the personal access token typed in
// the configuration, one read of its Tune systems every poll interval (5 min
// by default: the nodes report every 5 min), one Gladys device per room and
// one per Tune system, the transport badge, the "Test the connection"
// button, and the setpoint command. index.js only wires the SDK handlers.
//
// Failures:
//   - the token refused by GET /tunes (401): a stop, persisted (two 8-bit
//     fingerprints in /data), no automatic try at all; lifted by a new token
//     or a successful "Test the connection". A 401/403 of any other route is
//     never a refusal of the token: that route only is read again later
//     (10 min, doubled up to 1 h);
//   - HTTP 429, or X-RateLimit-Remaining at 0: a pause of the account (the
//     limit is per account and IP address), Retry-After / X-RateLimit-Reset
//     kept, 1 min to 6 h, persisted; a 5xx pauses only the Tune system whose
//     route failed (persisted too), a 5xx of the list of Tune systems the
//     account ("Ngenic is failing"); every path honours them, the floor
//     setpoint (protective) excepted;
//   - anything else: 30 s, 1, 2, 5 min, never sooner than the interval;
//   - one Tune system failing never stops the others; a reconnection to
//     Gladys clears none of these.
//
// The setpoint command (src/devices.js COMMAND_ROLES):
//   - refused unless "Allow setpoint changes" is ticked (checked on arrival,
//     after the fresh read and right before the request leaves), within
//     12 °C and the configured ceiling (25 °C at most);
//   - decided on a fresh read of the room, never on the values kept in
//     memory, refused when the current setpoint is missing; the body is
//     `{ targetTemperature }` only (the official example), never activeControl;
//   - sent within 2.7 s of the click or refused unsent; a success only when
//     a read-back shows the value asked; equal to the previous value = "not
//     yet applied"; a write that may have reached Ngenic (silence, a dropped
//     connection, a 429, a 5xx, a status the documentation does not list) is
//     "sent, without confirmation", never "not sent", never sent again on its
//     own; spaced reads follow (5 s, 20 s), skipped during a pause;
//   - one command at a time per room, rooms in parallel (a scene setting
//     five rooms sets them all);
//   - the floor (exactly 12 °C, frost protection) is protective: never
//     refused by the option, a pause, a missing read, another command or
//     /data; refused unsent without a usable token (none, or the refused one).
//     Its body is `{ targetTemperature: 12 }` only. Kept in /data with the
//     setpoints it replaced (`from`: the value last read, and the value of a
//     command of the room that may still land), until a read shows it.
//     A re-send (3 at most, 24 h at most) is decided only on a GET of that
//     room made for it (after a poll, at start, after a new token, when /data
//     comes back, and 5 s and 20 s after the click, which only see it
//     applied; never on the poll's own read nor on memory), at least 1 min
//     after its last send, and only when that read still shows a value of
//     `from`: any other value (changed in the Ngenic app) or an unknown `from`
//     drops it. A command that arrived before it and has not left is refused
//     unsent; one that arrived after it cancels its re-sends as soon as it
//     leaves, whatever its answer, unless Ngenic surely did not apply it
//     (3xx, 4xx, 429); an older one never does.
//
// Clocks: `monotonic` for every wait, pause, guard and decision; the wall
// clock only for /data (and the age of a measurement, against the Date header
// of Ngenic when it has one).
// -----------------------------------------------------------------------------

import { DEVICE_TRANSPORTS, createLogger } from '@gladysassistant/integration-sdk';
import { connectionKey, normalizeConfig } from './config.js';
import {
  FEATURES as F,
  LIMITS,
  MEASUREMENTS,
  MINUTE,
  SECOND,
  SETPOINT,
  TIMINGS,
} from './constants.js';
import {
  COMMAND_ROLES,
  buildRoomDevice,
  buildTuneDevice,
  parseDeviceId,
  parseFeatureId,
  roomIds,
  tuneIds,
} from './devices.js';
import { ERRORS, T, TUNE_STATUS, age, word } from './i18n.js';
import { controllerOf, latestOf, nodesOf, roomOf, roomsOf, statusOf, tunesOf } from './model.js';
import { NgenicClient } from './ngenic/client.js';
import {
  CODES,
  NgenicError,
  isAuthRefused,
  isRateLimited,
  isServerError,
  reasonOf,
} from './ngenic/errors.js';
import { StatePublisher } from './publisher.js';
import {
  fingerprintsOf,
  matchesRefused,
  memoryStore,
  normalizeMemory,
  serializeMemory,
} from './store.js';

/** A number sent by Gladys: a finite number, or a plain decimal text ('' and null are not 0). */
function numberOf(value) {
  if (typeof value === 'number') {
    return Number.isFinite(value) ? value : undefined;
  }
  if (typeof value === 'string' && /^-?\d{1,3}(\.\d{1,3})?$/.test(value)) {
    return Number(value);
  }
  return undefined;
}

/** Setpoints compare in tenths of °C. */
const tenthsOf = (celsius) => (celsius === undefined ? undefined : Math.round(celsius * 10));
const FLOOR = SETPOINT.min * 10;
const TIMED_OUT = Symbol('timed out');

const roomKey = (tuneId, roomId) => `${tuneId}_${roomId}`;

/**
 * Whether a write that failed left for Ngenic (fiche § 4: a redirection, a
 * 4xx or a 429 do not count; a silence, a dropped connection, a 5xx do).
 */
const leftFor = (err) =>
  Boolean(err?.sent) && !(err.code === CODES.HTTP && err.status >= 300 && err.status <= 499);

const defaultMonotonic = () => performance.now();

export class NgenicApp {
  constructor({
    gladys,
    logger = createLogger({ name: 'ngenic' }),
    userAgent,
    request,
    apiUrl,
    ca,
    store = memoryStore(),
    monotonic = defaultMonotonic,
    now = Date.now,
    timers = globalThis,
  }) {
    this.gladys = gladys;
    this.logger = logger;
    this.userAgent = userAgent;
    /** The HTTPS transport, the API base and its CA (tests); node:https and Ngenic otherwise. */
    this.request = request;
    this.apiUrl = apiUrl;
    this.ca = ca;
    this.store = store;
    this.mono = monotonic;
    this.wall = now;
    this.timers = timers;
    this.publisher = new StatePublisher({ gladys, logger, now: monotonic, timers });
    this.config = normalizeConfig();
    this.account = undefined;
    /** What survives a restart (src/store.js); `storeState`: 'loading' | 'ok' | 'unreadable'. */
    this.memory = normalizeMemory(null, now());
    this.storeState = 'loading';
    this.storeCode = undefined;
    this.storeTimer = undefined;
    this.storeLoading = undefined;
    this.saveWarned = false;
    /** The token refused during this run (memory only): another one is always tried. */
    this.refusedToken = undefined;
    /** `${tune}_${room}` -> the roles seen during this run (a feature never disappears). */
    this.seen = new Map();
    this.generation = 0;
    this.started = false;
    this.stopped = false;
    this.lastStatus = undefined;
    this.published = undefined;
    this.badge = undefined;
    this.lastTestAt = -Infinity;
    /** Rooms with a command in flight ({ tenths, floors }: its value, the floors seen on arrival), and the end of their spacing. */
    this.inFlight = new Map();
    this.quietUntil = new Map();
    /** `${tune}_${room}` -> { from, expected, moved, until }: a setpoint sent, not seen yet. */
    this.guards = new Map();
    /** Increases at every write that may have left: a read begun before it is not trusted. */
    this.writes = 0;
    /** `${tune}_${room}` -> floor arrivals: a command older than one is never sent. */
    this.floorSeq = new Map();
    /** Floors under a fresh read (one at a time per room), and their last send (monotonic). */
    this.floorChecks = new Set();
    this.floorSentAt = new Map();
    this.floorGivenUp = false;
    /** The token of the first start (the one a restart reads from Gladys). */
    this.firstToken = undefined;
    /** Why the account pauses: 'rate' (429, X-RateLimit) or 'down' (5xx of the list). */
    this.pauseKind = 'rate';
    /** The account pause (429), in monotonic time; mirrors memory.pausedUntil. */
    this.pausedUntil = 0;
    this.tunePausedUntil = new Map();
    this.configTimer = undefined;
    this.configAttempt = 0;
    this.configFailures = 0;
  }

  /** `promise`, or `TIMED_OUT` after `ms` (the app's timers): /data never holds anything unbounded. */
  within(promise, ms) {
    let handle;
    const limit = new Promise((resolve) => {
      handle = this.timers.setTimeout(() => resolve(TIMED_OUT), ms);
    });
    return Promise.race([promise, limit]).finally(() => this.timers.clearTimeout(handle));
  }

  // --- /data -----------------------------------------------------------------

  /** Loads /data (one read at a time); unreadable: again in 10 s, never overwritten meanwhile. */
  loadMemory() {
    if (!this.storeLoading) {
      this.storeLoading = this.readStore().finally(() => {
        this.storeLoading = undefined;
      });
    }
    return this.storeLoading;
  }

  async readStore() {
    let result;
    try {
      // A slow or frozen /data is "unreadable" after 3 s: read again 10 s later.
      // One load of /data in flight at a time: a frozen one is never piled
      // on (each would hold a thread of libuv, the DNS lookups among them);
      // the next try waits on it again until it ends.
      if (!this.storeRead) {
        this.storeRead = Promise.resolve()
          .then(() => this.store.load())
          .finally(() => {
            this.storeRead = undefined;
          });
      }
      result = await this.within(this.storeRead, TIMINGS.storeBound);
      if (result === TIMED_OUT) {
        result = { status: 'unreadable', code: 'timeout' };
      }
    } catch (err) {
      result = { status: 'unreadable', code: String(err?.code ?? 'error').slice(0, 20) };
    }
    if (this.stopped) {
      return;
    }
    if (result?.status === 'unreadable') {
      if (this.storeState !== 'unreadable') {
        this.logger.warn(`The state in /data cannot be read (${result.code}): again in 10 s`);
      }
      this.storeState = 'unreadable';
      this.storeCode = result.code;
      this.timers.clearTimeout(this.storeTimer);
      this.storeTimer = this.timers.setTimeout(() => {
        this.storeTimer = undefined;
        void this.loadMemory().then(() => this.afterStoreLoad());
      }, TIMINGS.storeRetry);
      return;
    }
    if (result?.status === 'corrupt') {
      this.logger.warn('The state in /data is not readable JSON: started afresh');
    }
    const loaded = normalizeMemory(result?.status === 'ok' ? result.data : null, this.wall());
    // What this run learnt meanwhile (a refusal, a pause, a floor) is kept.
    this.memory = {
      ...loaded,
      refused: this.memory.refusedThisRun ? this.memory.refused : loaded.refused,
      pausedUntil: Math.max(loaded.pausedUntil, this.memory.pausedUntil),
      floors: { ...loaded.floors, ...this.memory.floors },
    };
    this.storeState = 'ok';
    this.storeCode = undefined;
    this.syncPauses();
    this.pinRefused();
  }

  /**
   * After a restart, the token read from Gladys matches the refused
   * fingerprints: it is that token (kept in memory), so a new one is always
   * tried even when its fingerprints coincide. Never for a token typed since.
   */
  pinRefused() {
    if (
      this.refusedToken === undefined &&
      this.firstToken !== undefined &&
      this.config.token === this.firstToken &&
      matchesRefused(this.memory.refused, this.memory.salt, this.firstToken)
    ) {
      this.refusedToken = this.firstToken;
    }
  }

  /** /data became readable after a failure: the floors it holds are checked, the reads resume. */
  async afterStoreLoad() {
    if (this.storeState !== 'ok' || this.stopped) {
      return;
    }
    this.verifyFloors(this.account);
    if (this.account && !this.account.running) {
      this.schedule(0);
    }
    await this.updateStatus();
  }

  saveMemory() {
    if (this.storeState !== 'ok') {
      // Unreadable: never overwritten with a state built without it.
      return Promise.resolve(false);
    }
    return this.store.save(serializeMemory(this.memory)).then(
      () => true,
      (err) => {
        if (!this.saveWarned) {
          this.saveWarned = true;
          this.logger.warn(`The state could not be saved in /data: ${err?.code ?? 'error'}`);
        }
        return false;
      },
    );
  }

  /** The persisted pauses (wall clock) -> monotonic deadlines. */
  syncPauses() {
    const wall = this.wall();
    const mono = this.mono();
    const toMono = (until) => (until > wall ? mono + Math.min(until - wall, TIMINGS.pauseMax) : 0);
    this.pausedUntil = Math.max(this.pausedUntil, toMono(this.memory.pausedUntil));
    for (const [id, until] of Object.entries(this.memory.tunePauses)) {
      this.tunePausedUntil.set(id, Math.max(this.tunePausedUntil.get(id) ?? 0, toMono(until)));
    }
  }

  // --- Lifecycle -------------------------------------------------------------

  freshAccount(config) {
    return {
      client: new NgenicClient({
        token: config.token,
        userAgent: this.userAgent,
        now: this.mono,
        wallNow: this.wall,
        onRate: (rate) => this.rated(rate),
        ...(this.request ? { request: this.request } : {}),
        ...(this.apiUrl ? { apiUrl: this.apiUrl } : {}),
        ...(this.ca ? { ca: this.ca } : {}),
      }),
      /** The Tune systems (src/model.js tunesOf) and when they were listed (monotonic). */
      tunes: undefined,
      listedAt: -Infinity,
      /** tuneId -> what the reads of that Tune system gave. */
      data: new Map(),
      online: undefined,
      failures: 0,
      wait: undefined,
      /** 'auth', 'busy', 'storage', or a short reason. */
      error: undefined,
      timer: undefined,
      running: undefined,
      followUps: new Set(),
    };
  }

  freshTune() {
    return {
      types: undefined,
      nodesAt: -Infinity,
      rooms: undefined,
      temperatures: new Map(),
      humidities: new Map(),
      statuses: new Map(),
      /** Ngenic's clock minus ours (Date header), for the age of the measurements. */
      skew: 0,
      /** Whether the rooms of the last round were read; the reason otherwise. */
      ok: false,
      error: undefined,
      /** route -> { until (monotonic), step }: a secondary route refused. */
      secondary: new Map(),
    };
  }

  /** Whether this token is the refused one: compared exactly during the run, by fingerprints after a restart. */
  isRefused(token) {
    if (this.refusedToken !== undefined) {
      return token === this.refusedToken;
    }
    return matchesRefused(this.memory.refused, this.memory.salt, token);
  }

  async start(raw = {}) {
    const previous = this.account;
    this.stopAccount();
    // The read of the old token ends muted (generation); never awaited unbounded.
    if (previous?.running) {
      await this.within(previous.running, TIMINGS.storeBound);
    }
    this.stopped = false;
    this.config = normalizeConfig(raw);
    if (this.firstToken === undefined) {
      this.firstToken = this.config.token ?? null;
    }
    // The client exists as soon as the token is known: a floor never waits for /data.
    this.account = this.config.problem ? undefined : this.freshAccount(this.config);
    const generation = this.generation;
    this.seen.clear();
    this.published = undefined;
    this.badge = undefined;
    this.lastStatus = undefined;
    this.publisher.start();
    if (this.account) {
      await this.setStatus(false, T.connecting);
    }
    if (this.storeState === 'loading') {
      // Bounded (3 s): slow or frozen, it is "unreadable" and read again in 10 s.
      await this.loadMemory();
    }
    if (generation !== this.generation || this.stopped) {
      return;
    }
    this.pinRefused();
    if (!this.account) {
      // The devices already created are shown unreachable.
      await this.publishAll();
      return;
    }
    // Floors kept in /data: each decided on a fresh read of its room (never sent blind).
    this.verifyFloors(this.account);
    await this.tick();
  }

  stopAccount() {
    this.generation += 1;
    if (this.account) {
      this.clearTimer();
      for (const handle of this.account.followUps) {
        this.timers.clearTimeout(handle);
      }
      this.account.followUps.clear();
      this.account.client.close();
    }
    this.publisher.stop();
  }

  /** Shutdown: every timer cleared, /data written once, never awaited more than 2 s. */
  async stop() {
    this.stopped = true;
    this.stopAccount();
    this.timers.clearTimeout(this.storeTimer);
    this.timers.clearTimeout(this.configTimer);
    this.storeTimer = undefined;
    this.configTimer = undefined;
    await this.within(this.saveMemory(), 2 * SECOND);
  }

  clearTimer() {
    if (this.account?.timer) {
      this.timers.clearTimeout(this.account.timer);
      this.account.timer = undefined;
    }
  }

  /**
   * Gladys connected (first time or again): its configuration read, retried
   * without end while it fails (5 s doubled up to 1 min, the status says so).
   */
  async gladysConnected(getConfig) {
    this.timers.clearTimeout(this.configTimer);
    this.configTimer = undefined;
    const attempt = ++this.configAttempt;
    let raw;
    try {
      raw = await getConfig();
    } catch (err) {
      if (attempt !== this.configAttempt || this.stopped) {
        return;
      }
      const wait = Math.min(MINUTE, 5 * SECOND * 2 ** Math.min(this.configFailures, 4));
      this.configFailures += 1;
      this.logger.warn(`Reading the configuration from Gladys failed (${err?.message ?? 'error'})`);
      await this.setStatus(false, T.configUnreadable(age(wait)));
      this.configTimer = this.timers.setTimeout(() => {
        this.configTimer = undefined;
        void this.gladysConnected(getConfig);
      }, wait);
      return;
    }
    if (attempt !== this.configAttempt || this.stopped) {
      return;
    }
    this.configFailures = 0;
    this.lastStatus = undefined;
    await this.connected(raw);
  }

  /**
   * The configuration is known. The first time, start; after a reconnection
   * (Gladys restarted), resend what Gladys keeps in memory only (status,
   * Discovery list, badges) and the current values. The client, the pauses
   * and the stop on a refused token stay.
   */
  async connected(raw = {}) {
    if (!this.started) {
      this.started = true;
      await this.start(raw);
      return;
    }
    const next = normalizeConfig(raw);
    if (
      next.pollInterval !== this.config.pollInterval ||
      connectionKey(next) !== connectionKey(this.config)
    ) {
      await this.configUpdated(raw);
      return;
    }
    this.config = next;
    this.published = undefined;
    this.badge = undefined;
    this.lastStatus = undefined;
    this.gladys.forgetPublishedStates?.();
    await this.publishAll({ republish: true });
  }

  /**
   * Saved by the user. A new token is tried at once (never the pause). The
   * option, the ceiling and the language apply at once.
   */
  async configUpdated(raw = {}) {
    const next = normalizeConfig(raw);
    if (connectionKey(next) !== connectionKey(this.config)) {
      await this.start(raw);
      return;
    }
    const previous = this.config;
    this.config = next;
    if (next.pollInterval !== previous.pollInterval && this.account && !this.account.running) {
      this.schedule();
    }
    if (next.allowSetpoints !== previous.allowSetpoints) {
      this.logger.info(`Ngenic setpoint changes ${next.allowSetpoints ? 'allowed' : 'off'}`);
    }
    if (next.language !== previous.language) {
      this.published = undefined;
      await this.publishAll({ republish: true });
    }
  }

  async setStatus(connected, message) {
    const key = JSON.stringify([connected, message ?? null]);
    if (key === this.lastStatus) {
      return;
    }
    this.lastStatus = key;
    await this.gladys.setConnectionStatus(connected, message).catch((err) => {
      this.lastStatus = undefined;
      this.logger.warn(`setConnectionStatus failed: ${err.message}`);
    });
  }

  // --- Rate limits and pauses -----------------------------------------------------

  get interval() {
    return this.config.pollInterval * SECOND;
  }

  /** X-RateLimit-Remaining at 0: the account waits for the reset (persisted). */
  rated({ remaining, resetMs }) {
    if (remaining === 0) {
      this.pauseAccount(resetMs ?? TIMINGS.pauseMin, 'X-RateLimit-Remaining 0');
    }
  }

  /**
   * A pause of the whole account: 1 min to 6 h, persisted. `kind`: 'rate'
   * (429, X-RateLimit) or 'down' (a 5xx of the list of Tune systems).
   */
  pauseAccount(ms, why, kind = 'rate') {
    const wait = Math.min(TIMINGS.pauseMax, Math.max(TIMINGS.pauseMin, ms));
    const until = this.mono() + wait;
    if (until <= this.pausedUntil) {
      return;
    }
    this.pausedUntil = until;
    this.pauseKind = kind;
    this.memory.pausedUntil = this.wall() + wait;
    void this.saveMemory();
    this.logger.warn(
      `Ngenic ${kind === 'down' ? 'server error' : 'rate limit'} (${why}): paused for ${Math.round(wait / 1000)} s`,
    );
  }

  /** A pause of one Tune system after a 5xx: 1 min to 6 h, persisted. */
  pauseTune(tuneId, err, failures) {
    const step = TIMINGS.backoff[Math.min(failures, TIMINGS.backoff.length - 1)];
    const wait = Math.min(
      TIMINGS.pauseMax,
      Math.max(TIMINGS.pauseMin, this.interval, err.retryAfterMs ?? step),
    );
    this.tunePausedUntil.set(tuneId, this.mono() + wait);
    this.memory.tunePauses = { ...this.memory.tunePauses, [tuneId]: this.wall() + wait };
    void this.saveMemory();
    this.logger.warn(
      `Ngenic ${err.message} on a Tune system: it pauses for ${Math.round(wait / 1000)} s`,
    );
  }

  /** A 429 met anywhere: the account pause; a 5xx: the pause of `tuneId` (or the account). */
  block(err, tuneId) {
    if (isRateLimited(err)) {
      this.pauseAccount(err.retryAfterMs ?? TIMINGS.backoff[1], 'HTTP 429');
      return true;
    }
    if (isServerError(err)) {
      if (tuneId) {
        const tune = this.account?.data.get(tuneId);
        const failures = (tune?.failures ?? 0) + 1;
        if (tune) {
          tune.failures = failures;
        }
        this.pauseTune(tuneId, err, failures - 1);
      } else {
        this.pauseAccount(err.retryAfterMs ?? this.interval, err.message, 'down');
      }
      return true;
    }
    return false;
  }

  accountPaused() {
    return this.pausedUntil > this.mono();
  }

  tunePaused(tuneId) {
    return (this.tunePausedUntil.get(tuneId) ?? 0) > this.mono();
  }

  // --- Polling ---------------------------------------------------------------

  /** The next read: after a backoff or a pause when the last one failed, else the interval. */
  schedule(delay) {
    const account = this.account;
    if (!account || this.stopped) {
      return;
    }
    this.clearTimer();
    let wait = delay;
    if (wait === undefined) {
      const base = account.online === false ? (account.wait ?? this.interval) : this.interval;
      wait = Math.max(base, this.pausedUntil - this.mono(), 0);
    }
    const generation = this.generation;
    account.timer = this.timers.setTimeout(() => {
      account.timer = undefined;
      if (generation === this.generation) {
        this.tick().catch(() => this.logger.error('Ngenic refresh failed'));
      }
    }, wait);
  }

  /** One read at a time: a tick during a read joins it. `force`: the user asked. */
  tick({ force = false } = {}) {
    const account = this.account;
    if (!account) {
      return Promise.resolve();
    }
    if (!account.running) {
      account.running = this.run(account, { force }).finally(() => {
        account.running = undefined;
      });
    }
    return account.running;
  }

  async run(account, { force }) {
    const generation = this.generation;
    if (this.storeState !== 'ok' && !force) {
      this.halted(account, 'storage', undefined);
      // The reads resume when /data is read again (afterStoreLoad).
      await this.publishAll();
      return;
    }
    if (this.accountPaused()) {
      this.halted(account, 'busy', this.pausedUntil - this.mono());
    } else if (this.isRefused(this.config.token) && !force) {
      this.halted(account, 'auth', undefined);
      await this.publishAll();
      // No automatic try: a new token or the button only.
      return;
    } else {
      try {
        await this.read(account, generation);
      } catch (err) {
        if (generation !== this.generation) {
          return;
        }
        await this.failed(account, err);
      }
    }
    if (generation !== this.generation) {
      return;
    }
    await this.publishAll();
    if (generation === this.generation && account.error !== 'auth') {
      this.schedule();
    }
  }

  /** Nothing requested: a pause, a stop or /data holds. */
  halted(account, error, wait) {
    account.online = false;
    account.error = error;
    account.wait = wait;
  }

  async read(account, generation) {
    const { client } = account;
    const writes = this.writes;
    const refused = this.memory.refused !== null || this.refusedToken !== undefined;
    // While a refusal stands, only GET /tunes (the route that decides) can lift it.
    if (!account.tunes || refused || this.mono() - account.listedAt >= TIMINGS.listInterval) {
      try {
        const tunes = tunesOf((await client.tunes()).data);
        if (!tunes) {
          throw new NgenicError(CODES.BAD_ANSWER, { sent: true });
        }
        account.tunes = tunes;
        account.listedAt = this.mono();
        if (refused) {
          // The token went through on the main route: the refusal is lifted.
          this.memory.refused = null;
          this.memory.refusedThisRun = false;
          this.refusedToken = undefined;
          void this.saveMemory();
        }
      } catch (err) {
        // A list that fails while the Tunes are known never stops their reads.
        if (
          !account.tunes ||
          refused ||
          isAuthRefused(err) ||
          isRateLimited(err) ||
          isServerError(err)
        ) {
          throw err;
        }
        this.logger.warn(`Ngenic: the list of Tune systems failed (${reasonOf(err)})`);
        account.listedAt = this.mono() - TIMINGS.listInterval + TIMINGS.backoff.at(-1);
      }
    }
    if (generation !== this.generation) {
      return;
    }
    for (const tune of account.tunes) {
      if (!account.data.has(tune.id)) {
        account.data.set(tune.id, this.freshTune());
      }
    }
    for (const id of [...account.data.keys()]) {
      if (!account.tunes.some((t) => t.id === id)) {
        account.data.delete(id);
      }
    }
    for (const tune of account.tunes) {
      if (this.accountPaused()) {
        // A 429 met meanwhile: the rest waits for the pause.
        break;
      }
      await this.readTune(account, tune, generation, writes);
      if (generation !== this.generation) {
        return;
      }
    }
    account.online = true;
    account.failures = 0;
    account.wait = undefined;
    account.error = undefined;
    this.observe(account);
    this.verifyFloors(account);
  }

  /** The reads of one Tune system: its failure stays its own. */
  async readTune(account, tune, generation, writes) {
    const data = account.data.get(tune.id);
    if (this.tunePaused(tune.id)) {
      data.ok = false;
      data.error = 'paused';
      return;
    }
    const hold = data.secondary.get('rooms');
    if (hold && hold.until > this.mono()) {
      data.ok = false;
      data.error = hold.reason;
      return;
    }
    const { client } = account;
    try {
      if (!data.types || this.mono() - data.nodesAt >= TIMINGS.listInterval) {
        await this.secondary(data, 'nodes', async () => {
          const types = nodesOf((await client.nodes(tune.id)).data);
          if (!types) {
            throw new NgenicError(CODES.BAD_ANSWER, { sent: true });
          }
          data.types = types;
          data.nodesAt = this.mono();
        });
      }
      const answer = await client.rooms(tune.id);
      const rooms = roomsOf(answer.data);
      if (!rooms) {
        throw new NgenicError(CODES.BAD_ANSWER, { sent: true });
      }
      if (generation !== this.generation) {
        return;
      }
      // A command wrote meanwhile: this read may predate it; the follow-ups read again.
      if (this.writes === writes || !data.rooms) {
        data.rooms = new Map(rooms.map((r) => [r.id, r]));
      }
      // Read again: a refusal of this route met before no longer doubles the next one.
      data.secondary.delete('rooms');
      data.ok = true;
      data.error = undefined;
      data.failures = 0;
      for (const [type, field] of [
        [MEASUREMENTS.TEMPERATURE, 'temperatures'],
        [MEASUREMENTS.HUMIDITY, 'humidities'],
      ]) {
        await this.secondary(data, type, async () => {
          const result = await client.latest(tune.id, type);
          const map = latestOf(result.data, type);
          if (!map) {
            throw new NgenicError(CODES.BAD_ANSWER, { sent: true });
          }
          data[field] = map;
          data.skew = result.serverNow === undefined ? 0 : result.serverNow - this.wall();
        });
      }
      await this.secondary(data, 'status', async () => {
        const map = statusOf((await client.nodeStatus(tune.id)).data);
        if (!map) {
          throw new NgenicError(CODES.BAD_ANSWER, { sent: true });
        }
        data.statuses = map;
      });
    } catch (err) {
      if (isAuthRefused(err) || isRateLimited(err)) {
        if (isRateLimited(err)) {
          this.block(err);
        }
        data.ok = false;
        data.error = reasonOf(err);
        return;
      }
      if (err instanceof NgenicError && err.code === CODES.CLOSED) {
        throw err;
      }
      data.ok = false;
      data.error = reasonOf(err);
      if (!this.block(err, tune.id) && err.code === CODES.HTTP) {
        // Refused (401, 403, 404...): never a refusal of the token (GET /tunes
        // went through); this Tune is read again after 10 min, doubled up to 1 h.
        const step = hold ? Math.min(TIMINGS.secondaryMax, hold.step * 2) : TIMINGS.secondaryMin;
        data.secondary.set('rooms', { until: this.mono() + step, step, reason: data.error });
      }
      this.logger.warn(`Ngenic: a Tune system was not read (${reasonOf(err)})`);
    }
  }

  /**
   * A secondary route (nodes, measurements, status): refused (4xx), it is
   * read again after 10 min, doubled up to 1 h, and the rest goes on; its
   * last values stay (with their source time: never published once old).
   * A 429 or a 5xx goes up (a pause).
   */
  async secondary(data, route, fn) {
    const entry = data.secondary.get(route);
    if (entry && entry.until > this.mono()) {
      return;
    }
    try {
      await fn();
      data.secondary.delete(route);
    } catch (err) {
      if (isRateLimited(err) || isServerError(err) || err.code === CODES.CLOSED) {
        throw err;
      }
      const step = entry
        ? Math.min(TIMINGS.secondaryMax, entry.step * 2)
        : err.code === CODES.HTTP
          ? TIMINGS.secondaryMin
          : this.interval;
      data.secondary.set(route, { until: this.mono() + step, step });
      this.logger.warn(
        `Ngenic: ${route} not read (${reasonOf(err)}); again in ${Math.round(step / 60_000)} min`,
      );
    }
  }

  async failed(account, err) {
    account.online = false;
    if (isAuthRefused(err)) {
      // The token is refused: a stop, persisted, no automatic try.
      this.refusedToken = this.config.token;
      this.memory.refused = fingerprintsOf(this.memory.salt, this.config.token);
      this.memory.refusedThisRun = true;
      // Never awaited unbounded: a frozen /data never holds the read (nor a new token).
      await this.within(this.saveMemory(), TIMINGS.storeBound);
      account.error = 'auth';
      account.wait = undefined;
      this.logger.warn(
        'Ngenic refused the token (HTTP 401): nothing is read until a new token or a click on "Test the connection"',
      );
      return;
    }
    if (this.block(err)) {
      account.error = 'busy';
      account.wait = Math.max(0, this.pausedUntil - this.mono());
      account.failures += 1;
      return;
    }
    const reason = reasonOf(err);
    const wait = Math.max(
      this.interval,
      TIMINGS.backoff[Math.min(account.failures, TIMINGS.backoff.length - 1)],
    );
    account.failures += 1;
    account.wait = wait;
    account.error = reason;
    this.logger.warn(`Ngenic: ${reason}; next try in ${Math.round(wait / 1000)} s`);
  }

  // --- What the account gives -------------------------------------------------

  createdDevice(externalId) {
    return (this.gladys.devices ?? []).find((d) => d?.external_id === externalId);
  }

  /** Our created devices: [{ device, tuneId, roomId? }]. */
  ourDevices() {
    const list = [];
    for (const device of this.gladys.devices ?? []) {
      const key = parseDeviceId(device?.external_id);
      if (!key) {
        continue;
      }
      const ids = key.roomId
        ? roomIds(this.gladys, key.tuneId, key.roomId)
        : tuneIds(this.gladys, key.tuneId);
      if (ids.device === device.external_id) {
        list.push({ device, ...key });
      }
    }
    return list;
  }

  /**
   * How a created device stands: 'online', 'offline' (not read) or 'gone' (no
   * longer on the account). undefined while a first read is under way.
   */
  standing(tuneId, roomId) {
    const account = this.account;
    if (!account || account.online === false) {
      return 'offline';
    }
    if (account.online !== true || !account.tunes) {
      return undefined;
    }
    const data = account.data.get(tuneId);
    if (!data) {
      return 'gone';
    }
    if (!data.ok || !data.rooms) {
      return 'offline';
    }
    if (roomId && !data.rooms.has(roomId)) {
      return 'gone';
    }
    return 'online';
  }

  /** A measurement of a node, if fresh (2 h at most by Ngenic's clock). */
  fresh(data, field, nodeId) {
    const m = nodeId ? data[field].get(nodeId) : undefined;
    if (!m) {
      return undefined;
    }
    const nowThere = this.wall() + data.skew;
    const old = nowThere - m.time;
    // A time well in the future is not trusted either.
    return old <= TIMINGS.staleAfter && old >= -5 * 60 * SECOND ? m : undefined;
  }

  /** The current values of a room and of a Tune: { role: { value, time? } }. */
  roomValues(data, room) {
    const values = {};
    const temperature = this.fresh(data, 'temperatures', room.nodeId);
    const humidity = this.fresh(data, 'humidities', room.nodeId);
    if (temperature) {
      values[F.TEMPERATURE] = temperature;
    }
    if (humidity) {
      values[F.HUMIDITY] = humidity;
    }
    if (room.target !== undefined) {
      values[F.TARGET] = { value: room.target };
    }
    const status = room.nodeId ? data.statuses.get(room.nodeId) : undefined;
    if (status?.battery !== undefined && status.connected === true) {
      values[F.BATTERY] = { value: status.battery };
    }
    return values;
  }

  tuneValues(data) {
    const values = {};
    const outdoor = this.fresh(data, 'temperatures', controllerOf(data.types));
    if (outdoor) {
      values[F.OUTDOOR] = outdoor;
    }
    return values;
  }

  /** The roles of a device: those seen during this run, plus those the values report. */
  rolesFor(key, values) {
    const seen = this.seen.get(key) ?? new Set();
    for (const role of Object.keys(values)) {
      seen.add(role);
    }
    this.seen.set(key, seen);
    return seen;
  }

  // --- Gladys ----------------------------------------------------------------

  async publishAll({ republish = false } = {}) {
    await this.publishDevices();
    this.queueStates({ republish });
    await this.flush();
    await this.publishBadge();
    await this.updateStatus();
  }

  async flush() {
    await this.publisher
      .flush()
      .catch((err) => this.logger.warn(`Sending to Gladys failed: ${err.message}`));
  }

  /** The Discovery list: the Tunes and rooms of the last read, and the devices already created. */
  async publishDevices() {
    const tuneKeys = new Set();
    const roomKeys = new Map();
    for (const [tuneId, data] of this.account?.data ?? []) {
      tuneKeys.add(tuneId);
      for (const roomId of data.rooms?.keys() ?? []) {
        roomKeys.set(roomKey(tuneId, roomId), { tuneId, roomId });
      }
    }
    for (const { tuneId, roomId } of this.ourDevices()) {
      if (roomId) {
        roomKeys.set(roomKey(tuneId, roomId), { tuneId, roomId });
      } else {
        tuneKeys.add(tuneId);
      }
    }
    const language = this.config.language;
    const devices = [];
    for (const tuneId of tuneKeys) {
      const data = this.account?.data.get(tuneId);
      const values = data ? this.tuneValues(data) : {};
      const roles = this.rolesFor(tuneId, values);
      roles.add(F.STATUS);
      devices.push(
        buildTuneDevice(
          this.gladys,
          { tuneId },
          {
            roles,
            tune: this.account?.tunes?.find((t) => t.id === tuneId),
            language,
            created: this.createdDevice(tuneIds(this.gladys, tuneId).device),
          },
        ),
      );
    }
    for (const [key, { tuneId, roomId }] of roomKeys) {
      const data = this.account?.data.get(tuneId);
      const room = data?.rooms?.get(roomId);
      const values = data && room ? this.roomValues(data, room) : {};
      devices.push(
        buildRoomDevice(
          this.gladys,
          { tuneId, roomId },
          {
            roles: this.rolesFor(key, values),
            room,
            language,
            created: this.createdDevice(roomIds(this.gladys, tuneId, roomId).device),
          },
        ),
      );
    }
    const list = devices.filter((d) => d.features.length > 0);
    if (list.length === 0) {
      return;
    }
    const json = JSON.stringify(list);
    if (json === this.published) {
      return;
    }
    try {
      await this.gladys.publishDiscoveredDevices(list);
      this.published = json;
    } catch (err) {
      this.logger.warn(`Publishing the discovered devices failed: ${err.message}`);
    }
  }

  createdFeatures() {
    return new Set(
      (this.gladys.devices ?? []).flatMap((d) => (d.features ?? []).map((f) => f.external_id)),
    );
  }

  /**
   * The states of the created devices. A measurement is pushed when its
   * source time is newer than the last one published (kept in /data), or
   * again on `republish` (Gladys restarted, a device created) while it is
   * still fresh; never once older than 2 h.
   */
  queueStates({ republish = false, created = this.createdFeatures() } = {}) {
    let times = false;
    const push = (ids, role, key, entry) => {
      const id = ids.feature(role);
      if (!created.has(id)) {
        return;
      }
      if (entry.time !== undefined) {
        const timeKey = `${key}:${role}`;
        const last = this.memory.sourceTimes[timeKey];
        if (!republish && last !== undefined && entry.time <= last) {
          return;
        }
        if (last !== entry.time) {
          this.memory.sourceTimes[timeKey] = entry.time;
          times = true;
        }
      }
      this.publisher.push(id, { state: entry.value });
    };
    const language = this.config.language;
    for (const { tuneId, roomId } of this.ourDevices()) {
      const status = this.standing(tuneId, roomId);
      const data = this.account?.data.get(tuneId);
      if (!roomId) {
        const ids = tuneIds(this.gladys, tuneId);
        if (status === 'online') {
          for (const [role, entry] of Object.entries(this.tuneValues(data))) {
            push(ids, role, tuneId, entry);
          }
        }
        if (status !== undefined && created.has(ids.feature(F.STATUS))) {
          const tune = this.account?.tunes?.find((t) => t.id === tuneId);
          const text =
            status === 'gone'
              ? TUNE_STATUS.gone
              : status === 'offline'
                ? TUNE_STATUS.offline
                : tune?.connected === true
                  ? TUNE_STATUS.ok
                  : tune?.connected === false
                    ? TUNE_STATUS.gatewayOffline
                    : TUNE_STATUS.unknown;
          this.publisher.push(ids.feature(F.STATUS), { text: word(text, language) });
        }
        continue;
      }
      if (status !== 'online') {
        // Not read: Gladys keeps the last values; the badge says unreachable.
        continue;
      }
      const ids = roomIds(this.gladys, tuneId, roomId);
      const key = roomKey(tuneId, roomId);
      for (const [role, entry] of Object.entries(this.roomValues(data, data.rooms.get(roomId)))) {
        push(ids, role, key, entry);
      }
    }
    if (times) {
      void this.saveMemory();
    }
  }

  async publishBadge() {
    const entries = [];
    for (const { device, tuneId, roomId } of this.ourDevices()) {
      const status = this.standing(tuneId, roomId);
      if (status === undefined) {
        continue;
      }
      entries.push({
        external_id: device.external_id,
        transport: status === 'online' ? DEVICE_TRANSPORTS.CLOUD : DEVICE_TRANSPORTS.UNREACHABLE,
      });
    }
    const json = JSON.stringify(entries);
    if (entries.length === 0 || json === this.badge) {
      return;
    }
    try {
      await this.gladys.publishTransports(entries);
      this.badge = json;
    } catch (err) {
      this.logger.warn(`Transport badge failed: ${err.message}`);
    }
  }

  /** The connection status of the configuration screen. */
  async updateStatus() {
    const [connected, message] = this.status();
    await this.setStatus(connected, message);
  }

  status() {
    const account = this.account;
    if (!account) {
      return [false, T.problem(this.config.problem)];
    }
    const withFloor = (text) => (this.floorGivenUp ? T.join(text, T.floorGivenUp) : text);
    if (account.online === false) {
      switch (account.error) {
        case 'auth':
          return [false, T.refused];
        case 'storage':
          return [false, T.storage(this.storeCode ?? 'error')];
        case 'busy':
          return [false, withFloor(this.busyText(account.wait ?? this.interval))];
        default:
          return [
            false,
            withFloor(T.unreachable(account.error ?? 'error', age(account.wait ?? this.interval))),
          ];
      }
    }
    if (account.online !== true || !account.tunes) {
      return [false, T.connecting];
    }
    if (this.accountPaused()) {
      // A 429 met by a route of a Tune: the real end of the pause.
      return [false, withFloor(this.busyText(this.pausedUntil - this.mono()))];
    }
    if (account.tunes.length === 0) {
      return [true, T.noTune];
    }
    let rooms = 0;
    const failed = [];
    for (const tune of account.tunes) {
      const data = account.data.get(tune.id);
      if (data?.ok) {
        rooms += data.rooms?.size ?? 0;
      } else {
        failed.push(`${tune.name} (${data?.error ?? '?'})`);
      }
    }
    if (failed.length === account.tunes.length) {
      // Every Tune system failed: never "Connected".
      return [false, withFloor(T.unreachable(failed.join(', ').slice(0, 200), age(this.interval)))];
    }
    return [
      true,
      withFloor(T.connected(account.tunes.length, rooms, failed.join(', ').slice(0, 200))),
    ];
  }

  busyText(wait) {
    return this.pauseKind === 'down' ? T.down(age(wait)) : T.busy(age(wait));
  }

  /** A device was created (or updated): send its current values at once. */
  async deviceCreated(device) {
    this.badge = undefined;
    const created = this.createdFeatures();
    for (const f of device?.features ?? []) {
      created.add(f.external_id);
    }
    this.queueStates({ republish: true, created });
    await this.flush();
    await this.publishBadge();
    await this.updateStatus();
  }

  async deviceDeleted(device) {
    this.badge = undefined;
    if (typeof device?.external_id === 'string') {
      this.publisher.forget(device.external_id);
    }
  }

  /** The Discovery tab asks for a scan: the Tunes listed again at the next read. */
  async scan() {
    if (this.account) {
      this.account.listedAt = -Infinity;
    }
    this.published = undefined;
    await this.publishDevices();
  }

  // --- Configuration button --------------------------------------------------

  /**
   * Reads now, at most every 10 s: even after a refused token or with /data
   * unreadable (the user asked); a pause (429/5xx) still holds.
   */
  async testConnection() {
    if (!this.account) {
      return this.status()[1];
    }
    if (this.mono() - this.lastTestAt < TIMINGS.testCooldown) {
      const last = JSON.parse(this.lastStatus ?? '[false,null]')[1];
      return last ? T.join(T.test.cooldown, last) : T.test.cooldown;
    }
    this.lastTestAt = this.mono();
    this.floorGivenUp = false;
    let handle;
    const limit = new Promise((resolve) => {
      handle = this.timers.setTimeout(resolve, TIMINGS.testBudget);
    });
    await Promise.race([this.tick({ force: true }), limit]);
    this.timers.clearTimeout(handle);
    return JSON.parse(this.lastStatus ?? '[false,null]')[1] ?? T.connecting;
  }

  // --- The setpoint command ------------------------------------------------------

  refusal(text) {
    return new Error(word(text, this.config.language));
  }

  /** The bounds of a setpoint, in tenths of °C: 12 °C to the configured ceiling. */
  bounds() {
    return { low: SETPOINT.min * 10, high: Math.min(SETPOINT.max, this.config.ceiling) * 10 };
  }

  /** The value of a command in tenths, checked strictly (null, '' or 'abc' are not a number). */
  parseSetpoint(value) {
    const number = numberOf(value);
    if (number === undefined) {
      throw this.refusal(ERRORS.badNumber);
    }
    if (Math.abs(number * 10 - Math.round(number * 10)) > 1e-6) {
      throw this.refusal(ERRORS.badStep);
    }
    return Math.round(number * 10);
  }

  checkBounds(tenths) {
    const { low, high } = this.bounds();
    if (tenths < low || tenths > high) {
      throw this.refusal(ERRORS.outOfRange(low / 10, high / 10));
    }
  }

  async setValue(_device, feature, value) {
    // The deadlines count from the arrival of the command, before any wait.
    const received = this.mono();
    const target = parseFeatureId(feature?.external_id);
    if (!target || !target.roomId || !COMMAND_ROLES.includes(target.role)) {
      throw this.refusal(ERRORS.readOnly);
    }
    const tenths = this.parseSetpoint(value);
    if (tenths === FLOOR) {
      // Protective: no option, no pause, no fresh read, no queue.
      return this.floorCommand(target, received);
    }
    if (!this.config.allowSetpoints) {
      throw this.refusal(ERRORS.setpointsDisabled);
    }
    this.checkBounds(tenths);
    const key = roomKey(target.tuneId, target.roomId);
    if (this.inFlight.has(key) || received < (this.quietUntil.get(key) ?? -Infinity)) {
      throw this.refusal(ERRORS.stillRunning);
    }
    this.inFlight.set(key, { tenths, floors: this.floorSeq.get(key) ?? 0 });
    try {
      return await this.command(target, tenths, received);
    } finally {
      this.inFlight.delete(key);
    }
  }

  /** The checks before sending a (non protective) setpoint, on the latest configuration. */
  checkBeforeSend(generation, account, target, tenths, floors) {
    if (!this.config.allowSetpoints) {
      throw this.refusal(ERRORS.setpointsDisabled);
    }
    if (this.accountPaused() || this.tunePaused(target.tuneId)) {
      throw this.refusal(ERRORS.paused);
    }
    if (generation !== this.generation || this.account !== account || this.stopped) {
      throw this.refusal(ERRORS.unknownDevice);
    }
    if (this.isRefused(this.config.token)) {
      throw this.refusal(ERRORS.noToken);
    }
    // A floor asked since this command arrived: this one never leaves after it.
    if ((this.floorSeq.get(roomKey(target.tuneId, target.roomId)) ?? 0) !== floors) {
      throw this.refusal(ERRORS.floorFirst);
    }
    // The ceiling may have been lowered since the command arrived.
    this.checkBounds(tenths);
  }

  async command(target, tenths, received) {
    const generation = this.generation;
    const account = this.account;
    const { tuneId, roomId } = target;
    const key = roomKey(tuneId, roomId);
    const floors = this.floorSeq.get(key) ?? 0;
    const sendBy = received + TIMINGS.commandSendBy;
    const answerBy = received + TIMINGS.commandAnswerBy;
    if (!account) {
      throw this.refusal(ERRORS.noToken);
    }
    this.checkBeforeSend(generation, account, target, tenths, floors);
    if (!account.data.get(tuneId)?.rooms?.has(roomId)) {
      throw this.refusal(ERRORS.unknownDevice);
    }
    const readBy = Math.min(this.mono() + TIMINGS.commandReadMax, sendBy - TIMINGS.commandMinSend);
    if (readBy - this.mono() < TIMINGS.commandMinRead) {
      throw this.refusal(ERRORS.tooSlow);
    }
    // The fresh read: the room now, never the values in memory.
    let room;
    try {
      room = roomOf((await account.client.room(tuneId, roomId, { answerBy: readBy })).data);
    } catch (err) {
      if (!(err instanceof NgenicError)) {
        throw err;
      }
      if (err.code === CODES.LATE || err.code === CODES.TIMEOUT) {
        throw this.refusal(ERRORS.tooSlow);
      }
      if (err.code === CODES.HTTP && err.status === 404) {
        throw this.refusal(ERRORS.unknownDevice);
      }
      this.block(err, tuneId);
      throw this.refusal(ERRORS.unknownState(reasonOf(err)));
    }
    if (!room || room.id !== roomId) {
      throw this.refusal(ERRORS.missingValue);
    }
    const before = tenthsOf(room.target);
    if (before === undefined) {
      throw this.refusal(ERRORS.missingValue);
    }
    if (before === tenths && !this.guardActive(key)) {
      // Already so, read just now: nothing sent.
      return;
    }
    // The option may have been turned off during the read: checked again.
    this.checkBeforeSend(generation, account, target, tenths, floors);
    if (this.mono() > sendBy) {
      throw this.refusal(ERRORS.tooSlow);
    }
    this.logger.info(`Ngenic setpoint: ${tenths / 10} °C`);
    // The floor of this room this command replaces, taken out when it leaves.
    let replaced;
    try {
      await account.client.putRoom(
        tuneId,
        roomId,
        // The official example: targetTemperature only (activeControl, the room
        // that drives the heating, is the Ngenic app's choice: never sent).
        { targetTemperature: tenths / 10 },
        {
          startBy: sendBy,
          answerBy,
          // The very last check, right before the request leaves.
          beforeSend: () => {
            this.checkBeforeSend(generation, account, target, tenths, floors);
            replaced = this.leaveFloor(key);
          },
        },
      );
    } catch (err) {
      if (err.beforeSend) {
        throw err;
      }
      if (replaced && !leftFor(err)) {
        // Surely not applied (never sent, a 3xx, a 4xx, a 429): the floor it
        // replaced is kept again, with its re-sends.
        this.keepFloor(key, replaced, floors);
      }
      const reason = reasonOf(err);
      this.logger.warn(`Ngenic setpoint failed (${reason})`);
      if (!err.sent) {
        throw this.refusal(err.code === CODES.LATE ? ERRORS.tooSlow : ERRORS.notSent(reason));
      }
      if (err.code === CODES.HTTP && (err.status === 401 || err.status === 404)) {
        // Documented refusals of PUT /rooms/{room}: not applied.
        this.followUp(account, key);
        throw this.refusal(ERRORS.refused(reason));
      }
      // A silence, a dropped connection, a 429, a 5xx, a status the
      // documentation does not list: it may have been applied.
      this.block(err, tuneId);
      this.guard(key, { from: before, expected: tenths });
      this.followUp(account, key);
      throw this.refusal(ERRORS.sentUnconfirmed(reason));
    }
    this.guard(key, { from: before, expected: tenths });
    this.followUp(account, key);
    await this.readBack(account, target, tenths, before, answerBy);
  }

  /** The read-back of a write: a success only when it shows the value asked. */
  async readBack(account, { tuneId, roomId }, tenths, before, answerBy) {
    if (answerBy - this.mono() < TIMINGS.commandMinRead) {
      throw this.refusal(ERRORS.sentUnconfirmed('no time to read back'));
    }
    let room;
    try {
      room = roomOf((await account.client.room(tuneId, roomId, { answerBy })).data);
    } catch (err) {
      if (err instanceof NgenicError) {
        this.block(err, tuneId);
        throw this.refusal(ERRORS.sentUnconfirmed(reasonOf(err)));
      }
      throw err;
    }
    const shown = tenthsOf(room?.target);
    if (shown === tenths) {
      this.observeRoom(account, tuneId, roomId, room);
      return;
    }
    if (shown === undefined) {
      throw this.refusal(ERRORS.sentUnconfirmed('no setpoint read back'));
    }
    throw this.refusal(shown === before ? ERRORS.notYetApplied : ERRORS.otherValue(shown / 10));
  }

  /** A room read by a command: its setpoint in the data, published in the background. */
  observeRoom(account, tuneId, roomId, room) {
    const data = account.data.get(tuneId);
    if (data?.rooms?.has(roomId) && account === this.account) {
      data.rooms.set(roomId, { ...data.rooms.get(roomId), target: room.target });
      this.observe(account);
      this.queueStates();
      // The ack never waits for Gladys.
      void this.flush();
    }
  }

  /** Reads after a command, spaced: its effect, then a check. */
  followUp(account, key) {
    const generation = this.generation;
    this.writes += 1;
    this.quietUntil.set(key, this.mono() + TIMINGS.commandSpacing);
    for (const delay of TIMINGS.followUps) {
      const handle = this.timers.setTimeout(() => {
        account.followUps.delete(handle);
        // Never during a backoff or a pause: an account that stopped
        // answering is read again on its own schedule only.
        if (
          generation === this.generation &&
          this.account?.online !== false &&
          !this.accountPaused()
        ) {
          this.tick().catch(() => this.logger.error('Ngenic refresh failed'));
        }
      }, delay);
      account.followUps.add(handle);
    }
  }

  // --- The floor (protective) ----------------------------------------------------

  /**
   * Exactly 12 °C: frost protection. Kept in /data first (without waiting for
   * it), sent at once without a fresh read (a click), tried again within
   * 250 ms when it did not leave; a success only when a read-back shows it.
   * Refused unsent without a usable token. Its re-sends: verifyFloor.
   */
  async floorCommand({ tuneId, roomId }, received) {
    const key = roomKey(tuneId, roomId);
    this.floorSeq.set(key, (this.floorSeq.get(key) ?? 0) + 1);
    this.floorGivenUp = false;
    const account = this.account;
    if (!account || this.isRefused(this.config.token)) {
      // Nothing can leave: nothing kept either (a later token never sends it blind).
      delete this.memory.floors[key];
      void this.saveMemory();
      throw this.refusal(account ? ERRORS.floorTokenRefused : ERRORS.floorNoToken);
    }
    this.memory.floors[key] = { at: this.wall(), sends: 0, from: this.replacedBy(key) };
    void this.saveMemory();
    // Any guard of this room: the floor is what is expected now.
    this.guards.delete(key);
    const answerBy = received + TIMINGS.commandAnswerBy;
    const result = await this.sendFloor(account, tuneId, roomId, { answerBy, retry: true });
    // Reads of the room at 5 s and 20 s: they only see it applied, early.
    this.floorFollowUps(account, key);
    if (result === 'refused') {
      throw this.refusal(ERRORS.refused('HTTP 401/404'));
    }
    const resend = this.memory.floors[key]?.from.length > 0;
    if (result !== 'accepted') {
      throw this.refusal(
        result === 'not sent'
          ? ERRORS.floorNotSent('network', resend)
          : ERRORS.floorPending(resend),
      );
    }
    let room;
    try {
      if (answerBy - this.mono() < TIMINGS.commandMinRead) {
        throw new NgenicError(CODES.LATE);
      }
      room = roomOf((await account.client.room(tuneId, roomId, { answerBy })).data);
    } catch {
      throw this.refusal(ERRORS.floorPending(resend));
    }
    if (tenthsOf(room?.target) !== FLOOR) {
      throw this.refusal(ERRORS.floorPending(resend));
    }
    this.floorSeen(key);
    this.observeRoom(account, tuneId, roomId, room);
  }

  /**
   * The setpoints (°C) a floor of this room replaces, at its arrival: the
   * value last read, and those of commands of the room that may still land
   * (in flight, or sent without confirmation). Empty when the value last read
   * is unknown or already 12 °C: such a floor is never re-sent.
   */
  replacedBy(key) {
    const [tuneId, roomId] = key.split('_');
    const known = tenthsOf(this.account?.data.get(tuneId)?.rooms?.get(roomId)?.target);
    if (known === undefined || known === FLOOR) {
      return [];
    }
    const values = new Set([known]);
    const flying = this.inFlight.get(key);
    if (flying) {
      values.add(flying.tenths);
    }
    if (this.guardActive(key)) {
      values.add(this.guards.get(key).expected);
    }
    values.delete(FLOOR);
    return [...values].map((v) => v / 10);
  }

  /**
   * A setpoint of the room leaves (beforeSend), asked after its floor: it
   * replaces the floor for good, re-sends included, even if its answer never
   * comes (fiche § 4: "seulement si elle est partie"). Returns the floor taken out.
   */
  leaveFloor(key) {
    const floor = this.memory.floors[key];
    if (floor) {
      delete this.memory.floors[key];
      void this.saveMemory();
    }
    return floor;
  }

  /** That setpoint surely not applied (3xx, 4xx, 429, never sent): its floor is kept again. */
  keepFloor(key, floor, floors) {
    if (!this.memory.floors[key] && (this.floorSeq.get(key) ?? 0) === floors) {
      this.memory.floors[key] = floor;
      void this.saveMemory();
    }
  }

  /** The early reads of a floor (5 s, 20 s): seen at 12 °C, it is done; never a re-send. */
  floorFollowUps(account, key) {
    const generation = this.generation;
    for (const delay of TIMINGS.followUps) {
      const handle = this.timers.setTimeout(() => {
        account.followUps.delete(handle);
        if (generation === this.generation && account === this.account) {
          this.checkFloor(account, key);
        }
      }, delay);
      account.followUps.add(handle);
    }
  }

  /** The floor seen applied (or dropped): it leaves /data. */
  floorSeen(key) {
    if (this.memory.floors[key]) {
      delete this.memory.floors[key];
      void this.saveMemory();
    }
  }

  /**
   * One send of the floor: `{ targetTemperature: 12 }` only (no option, no
   * pause). Resolves 'accepted' (2xx), 'refused' (401/404), 'uncertain' (it
   * may have left) or 'not sent'. `retry`: a second try within 250 ms if the
   * first did not leave.
   */
  async sendFloor(account, tuneId, roomId, { answerBy, retry = false }) {
    const key = roomKey(tuneId, roomId);
    const started = this.mono();
    for (let attempt = 0; ; attempt += 1) {
      if (this.isRefused(this.config.token)) {
        return 'not sent';
      }
      this.floorSentAt.set(key, this.mono());
      try {
        this.logger.info('Ngenic floor setpoint (frost protection): 12 °C');
        await account.client.putRoom(
          tuneId,
          roomId,
          { targetTemperature: SETPOINT.min },
          {
            ...(answerBy === undefined ? {} : { answerBy }),
          },
        );
        this.writes += 1;
        return 'accepted';
      } catch (err) {
        const sent = Boolean(err?.sent);
        if (sent) {
          this.writes += 1;
          this.block(err, tuneId);
          if (err.code === CODES.HTTP && err.status === 404) {
            // The room is gone: nothing to protect any more.
            this.floorSeen(key);
            return 'refused';
          }
          return err.code === CODES.HTTP && err.status === 401 ? 'refused' : 'uncertain';
        }
        if (!retry || attempt > 0 || this.mono() - started >= TIMINGS.floorBudget) {
          return 'not sent';
        }
      } finally {
        this.floorSentAt.set(key, this.mono());
      }
    }
  }

  /**
   * The floors kept (this run or /data): each one decided on a GET of its
   * room made for it, never on the poll's read nor on memory. Called after a
   * poll, at start (a restart, a new token) and when /data comes back.
   */
  verifyFloors(account) {
    if (!account || account !== this.account || this.stopped) {
      return;
    }
    if (this.isRefused(this.config.token)) {
      return;
    }
    for (const key of Object.keys(this.memory.floors)) {
      this.checkFloor(account, key);
    }
  }

  /** One read at a time per floor. */
  checkFloor(account, key) {
    if (this.floorChecks.has(key) || !this.memory.floors[key] || this.stopped) {
      return;
    }
    this.floorChecks.add(key);
    this.verifyFloor(account, key)
      .catch(() => {})
      .finally(() => this.floorChecks.delete(key));
  }

  /**
   * A kept floor: read the room now (through a pause: protective); 12 °C
   * shown: seen; a value of `from` shown: sent again (3 times at most); any
   * other value (changed in the Ngenic app), or `from` unknown: dropped, never
   * sent. Less than 1 min after its last send, a read only sees it applied
   * (the early reads, 5 s and 20 s); a command of the room newer than the
   * floor and still running: decided at the next poll.
   */
  async verifyFloor(account, key) {
    const floor = this.memory.floors[key];
    const [tuneId, roomId] = key.split('_');
    if (!floor || !tuneId || !roomId) {
      return;
    }
    const generation = this.generation;
    const seq = this.floorSeq.get(key) ?? 0;
    let room;
    try {
      room = roomOf((await account.client.room(tuneId, roomId)).data);
    } catch (err) {
      if (err?.code === CODES.HTTP && err.status === 404 && this.memory.floors[key] === floor) {
        this.logger.info('Ngenic floor: the room is no longer on the account: dropped');
        this.floorSeen(key);
        return;
      }
      if (err instanceof NgenicError) {
        this.block(err, tuneId);
      }
      // Not read: decided by the next poll.
      return;
    }
    // A new floor, a newer command accepted, another token: this read decides nothing.
    if (
      generation !== this.generation ||
      this.memory.floors[key] !== floor ||
      (this.floorSeq.get(key) ?? 0) !== seq ||
      this.isRefused(this.config.token)
    ) {
      return;
    }
    const shown = tenthsOf(room?.target);
    if (!room || room.id !== roomId || shown === undefined) {
      return;
    }
    if (shown === FLOOR) {
      this.floorSeen(key);
      return;
    }
    // Sent less than 1 min ago: Ngenic may not show it yet; nothing else decided.
    if (this.mono() - (this.floorSentAt.get(key) ?? -Infinity) < TIMINGS.floorSettle) {
      return;
    }
    if (floor.from.length === 0) {
      this.logger.warn(
        'Ngenic floor: not seen applied, and the setpoint it replaced is unknown: not sent again',
      );
      this.floorGivenUp = true;
      this.floorSeen(key);
      void this.updateStatus();
      return;
    }
    if (!floor.from.some((value) => tenthsOf(value) === shown)) {
      this.logger.info('Ngenic floor: the room shows another setpoint set since: not sent again');
      this.floorSeen(key);
      return;
    }
    if (floor.sends >= LIMITS.floorResends) {
      this.logger.warn('Ngenic floor: not seen applied after 3 re-sends: given up');
      this.floorGivenUp = true;
      this.floorSeen(key);
      void this.updateStatus();
      return;
    }
    const flying = this.inFlight.get(key);
    if (flying && flying.floors === seq) {
      // A command asked after this floor is running: it may replace it.
      return;
    }
    floor.sends += 1;
    void this.saveMemory();
    this.logger.info('Ngenic floor: the room still shows the setpoint it replaced: sent again');
    await this.sendFloor(account, tuneId, roomId, {});
  }

  // --- Guards ----------------------------------------------------------------------

  /**
   * After a setpoint sent, until a read shows it: a new command is always
   * sent, never answered "already so" on a value that may not show the
   * previous one yet. The start value is kept: a read equal to it lifts
   * nothing until a move was seen.
   */
  guard(key, plan) {
    this.guards.set(key, { ...plan, moved: false, until: this.mono() + TIMINGS.guard });
  }

  guardActive(key) {
    const guard = this.guards.get(key);
    if (guard && this.mono() >= guard.until) {
      this.guards.delete(key);
      return false;
    }
    return Boolean(guard);
  }

  /** A read, through the guards: never lifted on an unknown value. */
  observe(account) {
    for (const [key, guard] of [...this.guards]) {
      if (!this.guardActive(key)) {
        continue;
      }
      const [tuneId, roomId] = key.split('_');
      const value = tenthsOf(account.data.get(tuneId)?.rooms?.get(roomId)?.target);
      if (value === undefined) {
        continue;
      }
      if (value !== guard.from) {
        guard.moved = true;
      }
      if (guard.moved && value === guard.expected) {
        this.guards.delete(key);
      }
    }
  }
}
