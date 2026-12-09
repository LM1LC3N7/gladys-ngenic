// -----------------------------------------------------------------------------
// What must survive a restart, in /data (the only writable place of the
// container), in ngenic-state.json, readable by the container user only
// (0600):
//   - `pausedUntil`: the end of an account pause after an HTTP 429 (wall clock);
//   - `tunePauses`: { tuneId: until } after a 5xx of that Tune's routes;
//   - `refused`: two 8-bit fingerprints (salted, different labels) of a token
//     Ngenic refused, so that a restart never sends it again on its own; a
//     new token is always tried (src/app.js also compares the refused value,
//     kept in memory only, during the run);
//   - `floors`: the floor setpoints (protective) not yet seen applied, with
//     the setpoints they replaced (`from`, °C; empty: unknown, never re-sent);
//     re-sent only after a fresh read of the room still showing one of them
//     (3 times at most, 24 h at most);
//   - `sourceTimes`: the source time of the last measurement published per
//     feature, so that a restart never publishes an old measurement as new.
// Never a secret: no token, no hash of a whole token. Read back bounded
// (a clock moved or a file edited by hand never gives a pause longer than its
// maximum; a date in the future is invalid), only known keys of the expected
// shape (never an inherited or `__proto__` key).
//
// load() tells "missing" (first start) from "unreadable" (EACCES, EIO,
// EISDIR...: retried every 10 s by the app, never overwritten meanwhile) and
// "corrupt" (not our JSON, cut, or above 64 KB: started afresh, written again).
// -----------------------------------------------------------------------------

import { createHash, randomBytes } from 'node:crypto';
import { open, rename, writeFile } from 'node:fs/promises';
import { LIMITS, TIMINGS } from './constants.js';

export const STATE_FILE = '/data/ngenic-state.json';

const isObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
const own = (object, key) =>
  isObject(object) && Object.hasOwn(object, key) ? object[key] : undefined;

/** Reads at most `max` bytes: more is "corrupt", without reading the rest. */
async function readBounded(path, max, openFile) {
  const handle = await openFile(path, 'r');
  try {
    const buffer = Buffer.alloc(max + 1);
    let size = 0;
    while (size <= max) {
      const { bytesRead } = await handle.read(buffer, size, max + 1 - size, size);
      if (bytesRead === 0) {
        break;
      }
      size += bytesRead;
    }
    return size > max ? null : buffer.subarray(0, size).toString('utf8');
  } finally {
    await handle.close();
  }
}

/** Parses the text of the state file: an object, else undefined (corrupt). */
export function parseState(text) {
  if (typeof text !== 'string') {
    return undefined;
  }
  try {
    const data = JSON.parse(text);
    return isObject(data) ? data : undefined;
  } catch {
    return undefined;
  }
}

/** `openFile`: node:fs/promises `open` (the tests inject EACCES or EIO without chmod). */
export function fileStore(
  path = STATE_FILE,
  { maxBytes = LIMITS.stateBytes, openFile = open } = {},
) {
  // One write at a time: two saves never share the temporary file.
  let chain = Promise.resolve();
  return {
    /** -> { status: 'ok', data } | { status: 'missing' | 'corrupt' } | { status: 'unreadable', code } */
    async load() {
      let text;
      try {
        text = await readBounded(path, maxBytes, openFile);
      } catch (err) {
        if (err?.code === 'ENOENT') {
          return { status: 'missing' };
        }
        return { status: 'unreadable', code: String(err?.code ?? 'error').slice(0, 20) };
      }
      const data = parseState(text);
      return data === undefined ? { status: 'corrupt' } : { status: 'ok', data };
    },
    save(data) {
      const text = JSON.stringify(data);
      const write = chain.then(async () => {
        const temporary = `${path}.tmp`;
        await writeFile(temporary, text, { mode: 0o600 });
        await rename(temporary, path);
      });
      chain = write.catch(() => {});
      return write;
    },
  };
}

/**
 * For the tests: the same JSON round trip as the file. `failing` refuses
 * every save; `unreadable` (an error code) fails every load; `frozenLoad` /
 * `frozenSave`: the promise does not settle (a frozen load settles at `thaw()`).
 */
export function memoryStore(initial = null, options = {}) {
  return {
    data: initial === null ? null : JSON.parse(JSON.stringify(initial)),
    saves: 0,
    loads: 0,
    failing: options.failing ?? false,
    unreadable: options.unreadable,
    frozenLoad: options.frozenLoad ?? false,
    frozenSave: options.frozenSave ?? false,
    parked: [],
    /** The volume answers again: the loads held settle now. */
    thaw() {
      this.frozenLoad = false;
      for (const resolve of this.parked.splice(0)) {
        resolve(this.load());
      }
    },
    async load() {
      this.loads += 1;
      if (this.frozenLoad) {
        return new Promise((resolve) => this.parked.push(resolve));
      }
      if (this.unreadable) {
        return { status: 'unreadable', code: this.unreadable };
      }
      return this.data === null
        ? { status: 'missing' }
        : { status: 'ok', data: JSON.parse(JSON.stringify(this.data)) };
    },
    async save(data) {
      if (this.frozenSave) {
        return new Promise(() => {});
      }
      if (this.failing) {
        throw Object.assign(new Error('EROFS'), { code: 'EROFS' });
      }
      this.data = JSON.parse(JSON.stringify(data));
      this.saves += 1;
    },
  };
}

// --- Refused token: two 8-bit fingerprints -------------------------------------------

const LABELS = ['ngenic-refused-a', 'ngenic-refused-b'];

/** One 8-bit fingerprint of a token, under a label and the salt of this installation. */
export const fingerprint = (label, salt, token) =>
  createHash('sha256').update(`${label}\n${salt}\n${token}`).digest()[0];

/** The two fingerprints of a refused token. */
export const fingerprintsOf = (salt, token) => LABELS.map((l) => fingerprint(l, salt, token));

/** Whether a token matches the refused fingerprints (both: 1 in 65,536 by chance). */
export const matchesRefused = (refused, salt, token) =>
  Array.isArray(refused) && fingerprintsOf(salt, token).every((value, i) => value === refused[i]);

export const newSalt = () => randomBytes(12).toString('hex');

// --- The state, repaired ----------------------------------------------------------------

const KEY = /^[A-Za-z0-9:_-]{1,200}$/;
const ID = /^[A-Za-z0-9-]{1,64}$/;

/** The persisted state, repaired and bounded against the wall clock `now`. */
export function normalizeMemory(raw, now) {
  const until = (value, max) =>
    Number.isFinite(value) && value > now ? Math.min(value, now + max) : 0;
  const salt = own(raw, 'salt');
  const refused = own(raw, 'refused');
  const tunePauses = {};
  for (const [id, value] of Object.entries(own(raw, 'tunePauses') ?? {}).slice(0, LIMITS.tunes)) {
    const end = until(value, TIMINGS.pauseMax);
    if (ID.test(id) && end > 0) {
      tunePauses[id] = end;
    }
  }
  const floors = {};
  for (const [key, floor] of Object.entries(own(raw, 'floors') ?? {}).slice(0, LIMITS.rooms)) {
    const at = own(floor, 'at');
    const sends = own(floor, 'sends');
    const from = own(floor, 'from');
    // A floor from the future is invalid; an old one is dropped.
    if (
      KEY.test(key) &&
      Number.isFinite(at) &&
      at <= now &&
      now - at < TIMINGS.floorKeep &&
      Number.isInteger(sends) &&
      sends >= 0
    ) {
      floors[key] = {
        at,
        sends: Math.min(sends, LIMITS.floorResends),
        // The setpoints the floor replaced (none: unknown, never re-sent).
        from: (Array.isArray(from) ? from : [])
          .filter((v) => Number.isFinite(v) && v >= 0 && v <= 40)
          .slice(0, 4),
      };
    }
  }
  const sourceTimes = {};
  for (const [key, time] of Object.entries(own(raw, 'sourceTimes') ?? {}).slice(0, 256)) {
    if (KEY.test(key) && Number.isFinite(time) && time > 0 && time <= now + TIMINGS.staleAfter) {
      sourceTimes[key] = time;
    }
  }
  return {
    salt: typeof salt === 'string' && /^[0-9a-f]{24}$/.test(salt) ? salt : newSalt(),
    refused:
      Array.isArray(refused) &&
      refused.length === 2 &&
      refused.every((v) => Number.isInteger(v) && v >= 0 && v <= 255)
        ? [...refused]
        : null,
    pausedUntil: until(own(raw, 'pausedUntil'), TIMINGS.pauseMax),
    tunePauses,
    floors,
    sourceTimes,
  };
}

export const serializeMemory = (m) => ({
  salt: m.salt,
  refused: m.refused,
  pausedUntil: m.pausedUntil,
  tunePauses: m.tunePauses,
  floors: m.floors,
  sourceTimes: m.sourceTimes,
});
