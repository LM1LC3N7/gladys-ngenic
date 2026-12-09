# TODO

## Status

Milestone 1 (lot 30, 2026-12-09): reads, devices, setpoint command, frost
floor, tests on a fake API. Not pushed, not released. Never run against the
real Ngenic API (no account): first real user feedback needed.

## Next

- Confirm on a real account: whether PUT /rooms/{room} accepts a body with
  only `targetTemperature` (the floor sends `activeControl` only when a read
  gave it), the real X-RateLimit numbers, and the 400/204 answers of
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
  without the option, the pause, the fresh read, /data nor the room queue;
  one retry within 250 ms when it did not leave; kept in /data with the
  setpoint it replaced (`from`), re-sent by reads still showing `from` (3 at
  most, 24 h at most), dropped when a third value appears (changed in the
  app). Cannot leave without the token (getConfig): it waits for it. A
  command of the room not yet sent when a floor arrives is dropped
  (beforeSend); a later command accepted (2xx) cancels its re-sends; an
  uncertain one does not ("in doubt, the floor goes").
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
  Date header; 5xx: pause of that Tune only. Both persisted (wall clock).
- Measurement freshness: source time (`2019-01-31T10:29:57 Europe/Stockholm`,
  parsed with Intl) against Ngenic's Date header; > 2 h = unknown; published
  once per source time (kept in /data), again at a Gladys reconnection or a
  device creation while fresh.
- Commands per room, rooms in parallel (a scene on 5 rooms); success only on
  a read-back showing the value. A PUT answered 401/404 (documented) =
  refused; anything else after sending = "sent, without confirmation".
  Normal setpoint guards live in memory only (90 s): nothing persisted needs
  a save before the first byte.
- /data: unreadable (EACCES, EIO, EISDIR) = reads wait, reloaded every 10 s,
  never overwritten; corrupt (bad JSON, > 64 KB) = started afresh.
- No `keywords` in the manifest (store rule). `countries: ["SE"]`,
  `gladys_version: ">=5.3.0"`, category `climate`.
- `test/kit`: copy of gladys-testkit (Apache-2.0) so the CI has it.
