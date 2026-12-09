# gladys-ngenic

Gladys Assistant external integration for the **Ngenic Tune** smart thermostat
(Sweden), through the official Ngenic Tune Public API
(`https://app.ngenic.se/api/v3`) and a personal access token created by the
user at developer.ngenic.se ("intended for personal use only", per Ngenic's
terms).

- One device per room: temperature, humidity, setpoint, battery.
- One device per Tune system: outdoor temperature, status.
- Setpoint changes off by default, bounded to 12 °C and a ceiling (22 °C by
  default, 25 °C at most), read back to confirm, one command at a time per
  room, never sent again on its own; exactly 12 °C (frost floor) is
  protective, allowed even with the option off, sent once.

Unofficial, not affiliated with Ngenic Energi AB. Ngenic and Ngenic Tune are
trademarks of Ngenic Energi AB; no logo is used (no brand permission is
published). This integration was **never tested with a real** Ngenic Tune nor
a real account: it follows the official API documentation and is tested
against a fake API written from it.

User guide: [English](docs/en.md) · [Français](docs/fr.md).

## Development

```bash
npm install
npm test              # node --test (60 s per test at most)
npm run lint
npm run format:check
npm run audit         # npm audit --omit=dev
npm run cover         # cover.png, plain Node
npm run mutants       # scripts/mutants.mjs: the suite must catch each mutant
```

See [CLAUDE.md](CLAUDE.md) for the architecture and the rules, and
[TODO.md](TODO.md) for the decisions.

## License

Apache-2.0, see [LICENSE](LICENSE) and [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).
