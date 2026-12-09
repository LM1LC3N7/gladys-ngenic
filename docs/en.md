# Ngenic Tune for Gladys

Brings an [Ngenic Tune](https://ngenic.se/) smart thermostat into Gladys
through the official **Ngenic Tune Public API** (`app.ngenic.se/api/v3`) and a
personal access token. Unofficial integration, not affiliated with, endorsed
or supported by Ngenic Energi AB. **Never tested with a real Ngenic Tune nor a
real account**: it was built from the official API documentation
(developer.ngenic.se) and tested against a fake API written from it.

Ngenic and Ngenic Tune are trademarks of Ngenic Energi AB. No logo is shown:
Ngenic publishes no brand guidelines nor permission to use it.

## What you get

- One device per **room** (indoor sensor): temperature, humidity (when the
  sensor measures it), **setpoint**, battery.
- One device per **Tune system**: the outdoor temperature measured by the
  controller, and a status text (connected, gateway offline, Ngenic not
  answering, no longer on the account).

Values are read every 5 minutes by default (300 to 3600 s): Ngenic's sensors
report every 5 minutes and the API limits the requests (per minute and per
hour). A measurement older than 2 hours (by Ngenic's clock) is never
published; a missing value stays unknown, never 0.

## Configuration

1. Sign in to [developer.ngenic.se](https://developer.ngenic.se/) with your
   Ngenic account and create a **personal access token**. Ngenic's terms: the
   API is intended for **personal use only**, no commercial use without its
   written consent, no guaranteed support.
2. Paste the token in **Personal access token** and save. It is kept by
   Gladys in its database, never shown again, sent only to Ngenic.
3. Add the devices from the **Discovery** tab.

**Test the connection** reads Ngenic once now (at most every 10 s).

## Changing the setpoint

Off by default. Tick **Allow setpoint changes** to change the setpoint of a
room from Gladys:

- only between **12 °C** and the **ceiling** (22 °C by default, 16 to 25 °C);
  one decimal at most; anything else is refused, nothing sent;
- the room is read first (never a value kept in memory), the new setpoint is
  sent within 3.5 s or refused unsent, then read back: success only when
  Ngenic shows the value asked. Otherwise the answer says "not yet applied" or
  "sent, without confirmation" and Ngenic is read again 5 and 20 s later; such a
  setpoint is never sent again on its own (the frost floor below excepted);
- one command at a time per room (rooms in parallel);
- Ngenic takes hours to reach a new setpoint (water heating is slow).

**Exactly 12 °C is the frost floor** and is protective: it is sent even with
the box unticked, during a rate-limit pause and without reading the room
first. It is kept in `/data` until a read shows it applied, and sent again by
the next reads while the room still shows the setpoint it replaced (3 times at
most, for 24 h at most); a setpoint changed in the Ngenic app meanwhile is not
overwritten. A command of the same room that had not left yet when the floor
was asked is dropped. It needs a valid token: without a configuration it waits
for one. If not seen applied after 3 re-sends, the status says so.

## Failures

- **Token refused** (Ngenic answers 401 on the list of Tune systems): nothing
  is read any more, not even after a restart, until a new token is saved or
  **Test the connection** is clicked. A refusal on another route is never
  taken as a refused token: that route is read again after 10 min, then up
  to every hour.
- **Rate limit** (HTTP 429, or `X-RateLimit-Remaining` at 0): a pause of 1 min
  to 6 h following Ngenic's `Retry-After` / reset time, kept across restarts;
  only the frost floor goes through. A 5xx pauses only the Tune system that
  failed.
- `/data` unreadable: nothing is read, the file is read again every 10 s and
  never overwritten meanwhile; the button reads Ngenic anyway.

## Privacy

The token never appears in a log, a status, an error nor `/data` (after a
refusal, `/data` keeps only two 8-bit fingerprints of it). The name and
e-mail of the account holder that Ngenic returns are never read.
