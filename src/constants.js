// -----------------------------------------------------------------------------
// Constants: the Ngenic Tune API, feature roles, manifest keys, limits and
// timings.
//
// Ngenic Tune is a Swedish smart thermostat for central heating: a gateway, a
// controller wired to the heat system (it also measures the outdoor
// temperature) and one or more indoor sensors, each in a "room". Everything
// is read and set through the Ngenic Tune Public API v3
// (https://app.ngenic.se/api/v3, documented at https://developer.ngenic.se),
// with a personal access token the user creates in the Ngenic developer
// portal, sent as `authorization: Bearer <token>`. The older host
// api.ngenic.se no longer resolves (checked 2026-12-09).
//
// Routes used (from the official documentation):
//   GET  /tunes                                       the Tune systems
//   GET  /tunes/{tune}/gateway/nodes                  the nodes (sensor, controller...)
//   GET  /tunes/{tune}/rooms                          the rooms and their setpoints
//   GET  /tunes/{tune}/rooms/{room}                   one room (commands)
//   PUT  /tunes/{tune}/rooms/{room}                   a new setpoint (targetTemperature)
//   GET  /tunes/{tune}/measurements/latest?type=...   latest value of every node
//   GET  /tunes/{tune}/nodestatus                     battery and radio of the nodes
// The API limits requests per minute and per hour (per IP address and per
// account), says so in X-RateLimit-* headers, and answers 429 with
// Retry-After beyond. Nodes report every five minutes.
// -----------------------------------------------------------------------------

export const NGENIC = {
  apiUrl: 'https://app.ngenic.se/api/v3',
};

/** Feature roles (the last part of the feature external ids): frozen. */
export const FEATURES = {
  TEMPERATURE: 'temperature',
  HUMIDITY: 'humidity',
  TARGET: 'target-temperature',
  BATTERY: 'battery',
  OUTDOOR: 'outdoor-temperature',
  STATUS: 'status',
};

/** The measurement types of the API this integration reads. */
export const MEASUREMENTS = {
  TEMPERATURE: 'temperature_C',
  HUMIDITY: 'humidity_relative_percent',
};

/** Node types (Node.type of the API). */
export const NODE_TYPES = { SENSOR: 0, CONTROLLER: 1, GATEWAY: 2 };

export const ACTIONS = {
  TEST_CONNECTION: 'test_connection',
};

/** The poll interval of the configuration, in seconds: never below the 5 min of the nodes. */
export const POLL_INTERVAL = {
  min: 300,
  max: 3600,
  default: 300,
};

/**
 * The setpoints Gladys may send, in °C. 12 °C is the lowest indoor
 * temperature Ngenic's own Auto Tune keeps (official API documentation,
 * SetpointSchedule) and the bottom of the range of the Ngenic Homey app;
 * 25 °C its top. The configuration lowers the ceiling (22 °C by default,
 * 16 to 25 °C). A setpoint of exactly `min` is the floor (frost protection):
 * protective, never blocked by the option (src/app.js).
 */
export const SETPOINT = {
  min: 12,
  max: 25,
  ceilingMin: 16,
  ceilingDefault: 22,
};

export const LIMITS = {
  /** Gladys: 300 states per minute; a margin is kept. */
  statesPerMinute: 250,
  statesPerRequest: 100,
  /** An answer of Ngenic is read up to this size, then dropped. */
  responseBytes: 512 * 1024,
  /** What one account may hold: more is ignored. */
  tunes: 8,
  rooms: 32,
  nodes: 64,
  /** Names (Tunes, rooms) are cut to this length; device names to `deviceName`. */
  nameLength: 60,
  deviceName: 30,
  /** A personal access token: printable ASCII, no space. */
  tokenMin: 8,
  tokenMax: 512,
  /** /data: the state file is read up to this size. */
  stateBytes: 64 * 1024,
  /** Re-sends of a floor setpoint a read finds contradicted. */
  floorResends: 3,
};

export const SECOND = 1_000;
export const MINUTE = 60 * SECOND;
export const HOUR = 60 * MINUTE;

export const TIMINGS = {
  /** One request of the polling. */
  requestTimeout: 15 * SECOND,
  /** The list of Tunes and their nodes: at start, on a scan, then every 6 hours. */
  listInterval: 6 * HOUR,
  /** Failed polls: 30 s, 1, 2, then 5 minutes, never shorter than the interval. */
  backoff: [30 * SECOND, MINUTE, 2 * MINUTE, 5 * MINUTE],
  /** An HTTP 429 or 5xx: a pause of 1 min to 6 h, persisted in /data. */
  pauseMin: MINUTE,
  pauseMax: 6 * HOUR,
  /** A secondary route refused (401/403/400...): read again after 10 min, doubled up to 1 h. */
  secondaryMin: 10 * MINUTE,
  secondaryMax: HOUR,
  /** A measurement older than this (source time against Ngenic's clock) is unknown. */
  staleAfter: 2 * HOUR,
  /** /data unreadable: read again every 10 s, one read at a time. */
  storeRetry: 10 * SECOND,
  /** /data slow or frozen: a load is "unreadable" after this; a save never holds a read longer. */
  storeBound: 3 * SECOND,
  /** The publisher sends what is pending every second; unchanged states again every 30 min. */
  flushInterval: SECOND,
  stateHeartbeat: 30 * MINUTE,
  /** The "Test the connection" button reads at most this often. */
  testCooldown: 10 * SECOND,
  /** The button waits 30 s in Gladys: it answers by 25 s, the read going on if longer. */
  testBudget: 25 * SECOND,
  /**
   * Commands (Gladys waits 5 s for the ack, ~3.5 s is the rule): the fresh
   * read and the write must leave by 2.7 s after the click, or the command
   * is refused unsent; the write and its read-back are awaited until 3.3 s,
   * after which the command is "sent, without confirmation".
   */
  commandSendBy: 2_700,
  commandAnswerBy: 3_300,
  /** The fresh read of a command: 2 s at most, and 0.3 s left to send after it. */
  commandReadMax: 2_000,
  commandMinRead: 300,
  commandMinSend: 300,
  /** After a write that may have left, the next command of the same room waits this long. */
  commandSpacing: 2 * SECOND,
  /** Reads after a command, spaced: its effect, then a check. */
  followUps: [5 * SECOND, 20 * SECOND],
  /** A sent command keeps its guard until a read shows what it asked, or 90 s. */
  guard: 90 * SECOND,
  /** The floor (protective): a second try within this budget when the first did not leave. */
  floorBudget: 250,
  /** A floor kept in /data is re-sent for 24 h at most. */
  floorKeep: 24 * HOUR,
  /** A kept floor is decided (fresh read, maybe re-sent) at least this long after its last send. */
  floorSettle: MINUTE,
};
