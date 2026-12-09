# CLAUDE.md

Project rules for coding assistants and human contributors. Read
**[TODO.md](./TODO.md) first**: status, decisions already taken, next steps.

## What this is

A Gladys Assistant **external integration** of type `device`: a Node.js
service (Node 22+, ESM, no build step) in its own sandboxed Docker container,
talking to Gladys through `@gladysassistant/integration-sdk`, its only runtime
dependency (HTTPS through our own client on `node:https`). It reads the Ngenic
Tune systems of a personal access token through the Ngenic Tune Public API v3
(cloud) and shows one Gladys device per room and per Tune; the setpoint can
be changed behind an off-by-default option, bounded. Never tested with a real
Ngenic Tune nor a real account, not affiliated with Ngenic.

## Commands

```bash
npm install
npm test                   # node --test --test-timeout=60000
npm run lint
npm run format:check
npm run audit              # npm audit --omit=dev
npm run cover              # cover.png (800x534), plain Node
npm run mutants            # scripts/mutants.mjs (one mutant at a time)
```

## Architecture

```
index.js                  SDK bootstrap only (User-Agent from package.json)
src/handlers.js           every SDK handler -> the app (shared with the tests)
src/app.js                NgenicApp: polling, pauses, refusal, devices, states,
                          badge, status, the button, the setpoint, the frost floor
src/ngenic/client.js      API routes, bearer token (private), rate headers
src/ngenic/http.js        node:https transport: deadline, size cap, `sent`, beforeSend
src/ngenic/errors.js      NgenicError codes
src/model.js              answers -> checked values (official schema), API datetimes
src/devices.js            -> Gladys devices (pure), kept features, ids
src/store.js              /data/ngenic-state.json: pauses, refused fingerprints,
                          source times; never a secret (an old `floors` key dropped)
src/publisher.js          states within 300/min
src/config.js             config_schema normalized
src/constants.js          routes, roles, limits, timings, setpoint bounds
src/i18n.js               runtime texts (en/fr)
test/fixtures/fakeNgenic.js  fake API from the official documentation
test/kit/                 gladys-testkit copy (Apache-2.0), tests only
scripts/cover.mjs, scripts/mutants.mjs (+ scripts/mutants.json)
```

## Rules

- **External ids are forever**: devices `ngenic:<tune>_<room>` and
  `ngenic:<tune>`; roles `temperature`, `humidity`, `target-temperature`,
  `battery`, `outdoor-temperature`, `status`. A republished device never
  loses a feature.
- Manifest keys (`token`, `allow_setpoints`, `max_setpoint`,
  `poll_interval`, `language`, the action `test_connection`) are frozen.
- **Secrets**: the token never reaches a log, a status, an error, `/data`. A
  secret field is "kept by Gladys in its database, never shown again", never
  said to be protected by a cipher. The account holder's name and e-mail
  (TuneListItem `name`, `userName`) are never read.
- **Token refused** only on a 401 of GET /tunes; no automatic retry; a new
  token is always tried.
- **Pauses**: 429 / X-RateLimit-Remaining 0 pause the account; a 5xx pauses
  what failed only (GET /tunes: the account; the rooms: the Tune; a secondary
  route: that route of that Tune, the round still published); persisted with
  their cause (`pauseKind`, `routePauses`); every path honours them except a
  frost floor click; a refused command says the real cause (429 or 5xx).
- **Setpoint**: never a switch nor a writable binary; option checked on
  arrival, after the fresh read and in beforeSend; 12 °C to the ceiling (25 °C
  at most); a success only on a read-back showing the value; never sent again
  on its own; body `{ targetTemperature }` only; one command at a time per
  room (`takeRoom`). Exactly 12 °C is protective (no option, no pause, no
  fresh read) but takes the room's place too (`waitRoom`, 2.7 s), sent once,
  read back; **never** kept in /data nor re-sent (removed in review r3, see
  TODO.md: do not bring an automatic re-send back).
- Monotonic clock for every decision; the wall clock only for /data and the
  age of measurements (against Ngenic's Date header).
- Units only from the core's `DEVICE_FEATURE_UNITS_BY_CATEGORY`.
- Files are UTF-8 without BOM; tests never touch the network outside 127.0.0.1.
- Code, comments, README in English; `docs/en.md` and `docs/fr.md` in sync.
- Every user-visible change adds a line under `## [Unreleased]` in CHANGELOG.md.
