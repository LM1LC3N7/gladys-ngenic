// -----------------------------------------------------------------------------
// NgenicError: every failure of a request to the Ngenic API, with a code the
// app maps to a status, a retry policy or a message. Messages are built here
// from codes and HTTP statuses only: never the text of an answer, never a
// header (the token).
// -----------------------------------------------------------------------------

export const CODES = Object.freeze({
  UNREACHABLE: 'unreachable', // no connection, or it dropped
  TIMEOUT: 'timeout', // no answer in time
  HTTP: 'http', // an HTTP status other than 2xx (see `status`)
  BAD_ANSWER: 'bad answer', // not the JSON expected
  TOO_LARGE: 'answer too large', // above the size cap
  LATE: 'late', // could not start before its deadline: nothing sent
  CLOSED: 'closed', // the client was replaced (new configuration)
  REFUSED: 'token refused', // GET /tunes answered 401: the token is refused
});

export class NgenicError extends Error {
  /**
   * @param {string} code one of CODES
   * @param {object} [details]
   * @param {number} [details.status] the HTTP status
   * @param {number} [details.retryAfterMs] a Retry-After, in ms
   * @param {boolean} [details.sent] the request may have reached Ngenic
   */
  constructor(code, { status, retryAfterMs, sent = false } = {}) {
    super(status === undefined ? code : `HTTP ${status}`);
    this.name = 'NgenicError';
    this.code = code;
    this.sent = sent;
    if (status !== undefined) {
      this.status = status;
    }
    if (retryAfterMs !== undefined && retryAfterMs !== null) {
      this.retryAfterMs = retryAfterMs;
    }
  }
}

/** The token was refused on the main route (GET /tunes answered 401). */
export const isAuthRefused = (err) => err?.code === CODES.REFUSED;

/** Too many requests (429): a pause of the whole account, persisted. */
export const isRateLimited = (err) => err?.code === CODES.HTTP && err.status === 429;

/** Failing (5xx): a pause of what failed, persisted. */
export const isServerError = (err) =>
  err?.code === CODES.HTTP && err.status >= 500 && err.status <= 599;

/** A short reason for a status or a log: a code or an HTTP status, nothing else. */
export const reasonOf = (err) =>
  err instanceof NgenicError ? err.message : String(err?.code ?? 'error').slice(0, 40);
