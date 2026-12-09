# TODO

## Status

Milestone 1 (lot 30, 2026-12-09): reads, devices, setpoint command, frost
floor, tests on a fake API. Not pushed, not released. Never run against the
real Ngenic API (no account): first real user feedback needed.

## Next

- Confirm on a real account: that PUT /rooms/{room} applies a body with only
  `targetTemperature` (the official example; both commands now send only
  that), the real X-RateLimit numbers, and the 400/204 answers of
  `measurements/latest` for a type a node lacks.
- Maybe: the setpoint schedules (vacation, `lowestSetpoint`), the energy of
  Ngenic Track (`energy_kWH`), the radio signal.

## Decisions

- 2026-12-09 — Version 0.1.0 set by hand (package.json, lock, manifest,
  docker_image); never written in the code nor the tests (User-Agent read
  from package.json).
- 2026-12-09 — API checked before any code: `app.ngenic.se/api/v3/tunes`
  answers 401 with `WWW-Authenticate: Bearer` (alive), `api.ngenic.se` no
  longer resolves. The developer portal still lets any Ngenic user create a
  personal access token; its terms (read in the portal's own texts): personal
  use only, no commercial use without written consent, no liability, no
  guaranteed support. A Gladys user using their own token for their own home
  is personal use: kept (default of Louis's go for the lot).
- 2026-12-09 — Logo: none. ngenic.se (footer © Ngenic Energi AB) publishes no
  brand guidelines, press kit nor permission; the API terms say nothing of it.
  Cover without logo, trademark notice in README, docs, THIRD_PARTY_NOTICES.
- 2026-12-09 — Reference: the official documentation (Spectacle page of
  developer.ngenic.se). ngenicpy 0.5.2 (MIT) and the Homey app se.ngenic.tune
  (MIT) only read as confirmation; nothing ported. No GPL code read
  (gurksnutt/ngenic_diff, GPL-3.0, left aside).
- Setpoint bounds: 12 °C (Auto Tune's lowest indoor temperature in the
  official SetpointSchedule doc; the Homey app's minimum) to 25 °C (Homey
  app's maximum); ceiling 22 °C by default, 16–25 °C. Tenths accepted.
- Frost floor = exactly 12 °C, protective (fiche: "consigne plancher"):
  a click sends it without the option, the pause, the fresh read nor /data;
  one retry within 250 ms when it did not leave. Since review r3 it takes
  the room's place like any command (below).
- 2026-12-09 (review r4) — I11: a 5xx of a secondary route pauses that
  route only (above), the battery comes only from a node status read in that
  round (m13), a command refused by a pause says its real cause. I12: a test
  per floor guard (its guard, follow-ups, 250 ms retry, 404 refused, "never
  left" = nothing sent, timeout before connect = not sent) and per other
  guard (refused token on a command, measurement in the future, `stopped`,
  refusal of this run kept when /data comes back, now under the salt of the
  file read); all in `scripts/mutants.json`. Q12 (generation check after
  `waitRoom`) and Q24 (refused token re-checked in `sendFloor`) are
  equivalent mutants (the closed client and the check just before answer
  "nothing sent" anyway): kept, no test. m11: `start()` never goes on when
  `stop()` (or a newer start) came during its wait; m12: `followUp` arms
  nothing after `stop()` or for an older client. m14: docs say when the floor
  leaves and what a scene sees. The floor still has no automatic re-send
  (r3 decision kept; review r4 found that departure acceptable).
- 2026-12-09 (review r3, I10, m10; orchestrator's decision) — **The
  automatic re-send of the frost floor is removed.** Three reviews in a row
  (r1, r2, r3) found a way for it to overwrite a setpoint of the user (r3:
  a slow re-send did not hold the room, a 21 °C confirmed in between ended at
  12 °C). The floor is now a command like the others: sent once when asked
  (no option, no pause, no fresh read: it protects), in the room's single
  queue (`takeRoom` / `waitRoom`: one command at a time; it waits for a
  command already sent within its 2.7 s, skipping that command's read-back,
  else "nothing sent"; a command not left yet is dropped by `floorSeq`), read
  back, a success only when the read-back shows 12 °C. Never kept in /data,
  never sent again by a read, a restart or a new token. A `floors` key left in
  /data by the earlier build is dropped by `normalizeMemory` (tested). This
  departs from the fiche's "protectrices hors file, gardées dans /data et
  renvoyées par les lectures" on purpose: a setpoint is not a stop, and the
  Ngenic app stays the user's. m10: a write answered 400 or 429 is "sent,
  without confirmation" (the documentation does not say "not processed"),
  and when a pause holds the reads the answer says the first read after the
  pause tells, not "5 and 20 s".
- 2026-12-09 (review r1, I1-I5; superseded by review r3) — The automatic re-send of the floor made
  safe rather than removed: kept in /data with `from` = the setpoints it
  replaced (the value last read, plus the value of a command of the room in
  flight or under guard), re-sent only after a GET of that room made for it
  (never the poll's map, never memory), at least 1 min after its last send,
  and only when that read shows a value of `from` (3 re-sends at most, 24 h,
  counted across restarts). Any other value = changed in the app: dropped.
  `from` unknown (no read yet, or the room already at 12 °C): never re-sent
  (said in the ack and the status). At start, after a new token and when
  /data comes back, a kept floor is read first, never sent blind (the fiche's
  "arrêt d'état gardé part d'après /data" gives way to "never overwrite the
  Ngenic app": a floor is a setpoint, not a stop). Its body is
  `{ targetTemperature: 12 }` only, never a remembered `activeControl`. An
  older command landing late never cancels its re-sends. Refused unsent,
  nothing kept, without a token or with the refused one.
- 2026-12-09 (review r2, I8; superseded by review r3) — A command of the room asked after the floor
  replaces it as soon as it leaves (`beforeSend`: the floor leaves /data
  there), for good until a new floor, whatever its answer: silence, dropped
  connection, 5xx (fiche § 4: "seulement si elle est partie"). The floor is
  kept again only when that command surely did not apply: never sent, or
  answered 3xx/4xx/429 (`leftFor`), and no new floor meanwhile. A command
  still on its way (not left yet) holds the decision to the next read.
- 2026-12-09 (review r2, m8; superseded by review r3) — Ngenic does not date a change: a floor
  applied whose answer was lost, then the replaced value put back in the app,
  cannot be told from a floor not applied (A-B-A, said in the docs). Reads of
  the room at 5 s and 20 s after the floor shorten that window: they only see
  12 °C (floor done), never re-send; re-sends still wait 1 min.
- 2026-12-09 (review r2, m9) — One `store.load()` in flight at a time: a
  frozen /data is waited on again (3 s each try, status "unreadable
  (timeout)"), never loaded twice at once (each frozen `open` would hold a
  thread of libuv, the DNS lookups among them).
- 2026-12-09 (review r1, I4) — The normal setpoint sends `targetTemperature`
  only too (official example): `activeControl` picks the room that drives the
  heating, the Ngenic app's choice; the command no longer needs it in the
  read.
- 2026-12-09 (review r1, I5, m5) — /data load bounded to 3 s ("unreadable
  (timeout)", read again in 10 s); the client exists as soon as the token is
  known; no save awaited unbounded on the read path; start() waits for the
  old read 3 s at most. Commands: sent by 2.7 s, answered by 3.3 s (ack under
  ~3.5 s).
- 2026-12-09 (review r1, I6) — `timeout-minutes` on the CI jobs; the test
  cleanup restores the real timers before stop() and bounds it (5 s, real
  timer). The real-clock test runs at x20 (two periods, ~30 s).
- Devices: one per room (`ngenic:<tune>_<room>`) and one per Tune
  (`ngenic:<tune>`); the outdoor temperature is the controller's
  `temperature_C` (node type 1). No switch, no writable binary.
- Reads per round: rooms, latest temperature_C and humidity (all nodes in one
  request each), nodestatus; Tune list and nodes every 6 h. Poll 300–3600 s.
- Token refused only by a 401 of GET /tunes; any other 401/403/400 is the
  failure of that route (10 min, doubled up to 1 h). No automatic retry of a
  refused token: two 8-bit fingerprints (salted, labels a/b) in /data, the
  exact value compared in memory during the run.
- 429 or X-RateLimit-Remaining 0: account pause (the limit is per account and
  IP), Retry-After / X-RateLimit-Reset read as seconds or date against the
  Date header; 5xx: pause of what failed only (review r4, I11): the list ->
  the account, the rooms -> that Tune, a secondary route (nodes, a
  measurement type, nodestatus) -> that route of that Tune (`routePauses`),
  the rest of the round read and published. All persisted (wall clock), the
  account pause with its cause (`pauseKind`: rate, down, or either for an
  older file) so a refused command never says "slow down" without a 429.
  A 5xx of a command's own room requests (GET/PUT /rooms/{room}) still
  pauses its Tune: those are the rooms of that Tune.
- Measurement freshness: source time (`2019-01-31T10:29:57 Europe/Stockholm`,
  parsed with Intl) against Ngenic's Date header; > 2 h = unknown; published
  once per source time (kept in /data), again at a Gladys reconnection or a
  device creation while fresh.
- Commands per room, rooms in parallel (a scene on 5 rooms); success only on
  a read-back showing the value. A PUT answered 401/404 (documented) =
  refused; anything else after sending (400, 429, 5xx...) = "sent, without
  confirmation", never sent again on its own.
  Normal setpoint guards live in memory only (90 s): nothing persisted needs
  a save before the first byte.
- /data: unreadable (EACCES, EIO, EISDIR) = reads wait, reloaded every 10 s,
  never overwritten; corrupt (bad JSON, > 64 KB) = started afresh.
- No `keywords` in the manifest (store rule). `countries: ["SE"]`,
  `gladys_version: ">=5.3.0"`, category `climate`.
- `test/kit`: copy of gladys-testkit (Apache-2.0) so the CI has it.

## Next patch

Review r5 minors: correct the docs of 5xx pauses (a Tune pause never shorter than the read interval, not doubled; a 5xx on a setpoint pauses the whole Tune), add tests for the 3 route-pause guards (mutants Q29, Q36, Q37).
