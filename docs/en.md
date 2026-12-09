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
  sent within 2.7 s or refused unsent, then read back: success only when
  Ngenic shows the value asked (the answer comes within about 3.3 s). Otherwise
  the answer says "not yet applied" or "sent, without confirmation" and Ngenic
  is read again 5 and 20 s later, unless a rate-limit pause holds the reads
  (then at the end of the pause); such a setpoint is never sent again on its
  own (the frost floor below excepted);
- only `targetTemperature` is sent: the room that drives the heating
  (`activeControl`, chosen in the Ngenic app) is never changed;
- one command at a time per room (rooms in parallel);
- Ngenic takes hours to reach a new setpoint (water heating is slow).

**Exactly 12 °C is the frost floor** and is protective: a click sends it even
with the box unticked, during a rate-limit pause, while `/data` is slow or
unreadable and without reading the room first. Only `{"targetTemperature": 12}`
is sent. When Ngenic does not confirm it, it is kept in `/data` with the
setpoint(s) it replaced (the one last read, and that of a command of the room
still under way), and the following reads decide: each one reads **that room
again for it** (a dedicated GET, never the values kept in memory); the room is
also read 5 s and 20 s after the click. If the room shows 12 °C, done. Nothing
else is decided sooner than 1 min after its last send. If it still
shows a setpoint it replaced, the floor is sent again (3 times at most, for
24 h at most, restarts included). Any other value read (changed in the Ngenic
app meanwhile) is not overwritten: the floor is dropped (only a change made in
the instant between that read and the re-send could be). If the setpoint it
replaced is unknown (no read yet, or the room already showed 12 °C), it is
**never sent again on its own**. After a restart or a new token, a kept floor
is never sent blind: the room is read first, with the same rules.

Ngenic does not date a change. A floor applied whose answer was lost looks
like a floor not applied as long as no read shows 12 °C: if, in that time,
the setpoint it replaced is set again in the Ngenic app (back to 18 °C after
a floor over 18 °C, for example), that value can be taken for the floor not
applied, and the floor sent again over it. The reads at 5 s and 20 s shorten
that window to the first seconds after the click; past them, a setpoint put
back in the app is not overwritten.
The floor is refused, nothing sent: without a token in the configuration, with
the token Ngenic refused, when Ngenic answers 401 or 404 to it (the room is
gone), or when the room is no longer on the account. A command of the same room
that had not left yet when the floor was asked is dropped. One asked after it
that leaves cancels its re-sends for good (until a new floor), even without an
answer, on a dropped connection or a 5xx: the floor is sent again only if
that command surely did not apply (Ngenic answered a 3xx, a 4xx or a 429, or it
never left). One asked before it never cancels them.
Ngenic heats according to the room chosen as `activeControl` in its app: a
floor confirmed on another room may change nothing to the heating. If not seen
applied after 3 re-sends (or its replaced setpoint unknown), the status says
so.

## Failures

- **Token refused** (Ngenic answers 401 on the list of Tune systems): nothing
  is read any more, not even after a restart, until a new token is saved or
  **Test the connection** is clicked. A refusal on another route is never
  taken as a refused token: that route is read again after 10 min, then up
  to every hour.
- **Rate limit** (HTTP 429, or `X-RateLimit-Remaining` at 0): a pause of 1 min
  to 6 h following Ngenic's `Retry-After` / reset time, kept across restarts;
  only the frost floor goes through. A 5xx pauses only the Tune system that
  failed; a 5xx of the list of Tune systems pauses the account (status
  "Ngenic is failing").
- `/data` unreadable, or not answering within 3 s: nothing is read, the file
  is read again every 10 s and never overwritten meanwhile; the button reads
  Ngenic anyway, and a frost floor click still leaves.

## Privacy

The token never appears in a log, a status, an error nor `/data` (after a
refusal, `/data` keeps only two 8-bit fingerprints of it). The name and
e-mail of the account holder that Ngenic returns are never read.
