# Third-party notices

## Ngenic Tune Public API

This integration calls the Ngenic Tune Public API v3
(https://app.ngenic.se/api/v3), documented at https://developer.ngenic.se.
The routes, field names and behaviours were taken from that official
documentation only; no code was copied. Its terms, accepted by the user when
creating a personal access token: the API is intended for personal use only;
no commercial usage without written consent from Ngenic; Ngenic is not liable
for any damage or loss caused by its usage; no guaranteed support.

Ngenic and Ngenic Tune are trademarks of Ngenic Energi AB. This integration is
unofficial, not affiliated with nor endorsed by Ngenic Energi AB. No logo of
Ngenic is used.

## Read as documentation, not copied

- ngenicpy 0.5.2 (MIT, Copyright (c) 2025 dotnetdummy) and the Ngenic Homey app
  se.ngenic.tune (MIT, Copyright (c) 2025 Simon Andersson): read to confirm the
  measurement type names and the 12–25 °C setpoint range of the Homey app.
  Nothing of them is included.

## gladys-testkit (tests only, test/kit)

Copied in `test/kit` (test servers, clocks, test certificates made for tests
only), Apache License 2.0, see `test/kit/LICENSE`. Not shipped in the image.

## Runtime dependency

- @gladysassistant/integration-sdk (Apache-2.0), and its dependencies (see
  package-lock.json).
