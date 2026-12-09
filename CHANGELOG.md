# Changelog

All notable changes to this integration are documented in this file. The format
follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and the project
uses [semantic versioning](https://semver.org/).

Describe each change under `## [Unreleased]` as you make it. The Release
workflow moves that section under the version it ships, and the section becomes
the notes of the version's GitHub Release.

## [Unreleased]

## [0.1.1] - 2026-12-09

### Added

- Ngenic Tune through the Ngenic Tune Public API v3 and a personal access
  token: one device per room (temperature, humidity, setpoint, battery) and
  one per Tune system (outdoor temperature, status), read every 5 minutes.
- Setpoint changes, off by default, within 12 °C and a ceiling (22 °C by
  default, 25 °C at most), confirmed by a read-back, one command at a time
  per room, never sent again on its own; the frost floor (12 °C) is
  protective (no option, no pause), sent once in the room's turn, never kept
  in /data nor re-sent.
- Token refused: stop persisted (two 8-bit fingerprints), lifted by a new
  token or the "Test the connection" button; rate limits (429,
  X-RateLimit-*) paused and persisted.

[Unreleased]: https://github.com/LM1LC3N7/gladys-ngenic/compare/v0.1.1...HEAD
[0.1.1]: https://github.com/LM1LC3N7/gladys-ngenic/releases/tag/v0.1.1
