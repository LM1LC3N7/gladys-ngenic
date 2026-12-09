// -----------------------------------------------------------------------------
// The manifest is the contract with Gladys and the store: these tests tie it
// to the code, so a key renamed on one side only fails here.
// -----------------------------------------------------------------------------

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { createFakeGladys } from '@gladysassistant/integration-sdk/testing';
import { DEFAULT_CONFIG } from '../src/config.js';
import { ACTIONS, FEATURES, POLL_INTERVAL, SETPOINT } from '../src/constants.js';
import { ROOM_ROLES, TUNE_ROLES, buildRoomDevice, buildTuneDevice } from '../src/devices.js';

const read = (path) => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8');
const manifest = JSON.parse(read('gladys-assistant-integration.json'));
const handlers = read('src/handlers.js');

function* texts(node, path = '') {
  if (Array.isArray(node)) {
    for (const [i, entry] of node.entries()) {
      yield* texts(entry, `${path}[${i}]`);
    }
  } else if (node && typeof node === 'object') {
    if ('en' in node || 'fr' in node) {
      yield [path, node];
      return;
    }
    for (const [key, value] of Object.entries(node)) {
      yield* texts(value, `${path}.${key}`);
    }
  }
}

const fields = Object.fromEntries(manifest.config_schema.map((f) => [f.key, f]));

test('the store basics; the same version everywhere, never written in the tests', () => {
  assert.equal(manifest.manifest_version, 1);
  assert.equal(manifest.type, 'device');
  assert.equal(manifest.gladys_version, '>=5.3.0');
  const pkg = JSON.parse(read('package.json'));
  const lock = JSON.parse(read('package-lock.json'));
  assert.equal(pkg.name, 'gladys-ngenic');
  assert.match(pkg.version, /^\d+\.\d+\.\d+$/);
  assert.equal(pkg.license, 'Apache-2.0');
  assert.equal(manifest.version, pkg.version);
  assert.equal(lock.version, pkg.version);
  assert.equal(lock.packages[''].version, pkg.version);
  assert.equal(manifest.docker_image, `ghcr.io/lm1lc3n7/gladys-ngenic:${manifest.version}`);
  assert.equal(
    manifest.cover_image,
    'https://raw.githubusercontent.com/LM1LC3N7/gladys-ngenic/main/cover.png',
  );
  assert.match(pkg.scripts.test, /--test-timeout=60000/);
  assert.deepEqual(manifest.transports, ['cloud']);
  assert.deepEqual(manifest.categories, ['climate']);
  assert.deepEqual(manifest.countries, ['SE']);
  assert.equal(manifest.keywords, undefined);
  assert.ok(manifest.name.length <= 30);
  for (const lang of ['en', 'fr']) {
    const length = manifest.description[lang].length;
    assert.ok(length >= 10 && length <= 100, `description.${lang}: ${length} characters`);
    const docs = read(`docs/${lang}.md`);
    assert.ok(docs.length >= 300, `docs/${lang}.md is too short for the store`);
    assert.match(docs, /not\s+affiliated\s+with|sans\s+lien\s+avec/i);
    assert.match(docs, /never\s+tested\s+with\s+a\s+real|jamais\s+testé\s+avec\s+un\s+vrai/i);
    assert.match(docs, /22\s*°C/, 'document the ceiling');
    assert.match(docs, /12\s*°C/, 'document the floor');
    assert.match(docs, /personal use|usage personnel/i);
  }
  assert.match(manifest.config_schema[0].description.fr, /Jamais testé avec un vrai Ngenic Tune/);
  assert.match(manifest.config_schema[0].description.en, /Never tested with a real Ngenic Tune/);
  assert.match(read('README.md'), /never tested with a real/i);
});

test('the version is never written in the code: read from package.json', () => {
  const version = JSON.parse(read('package.json')).version;
  for (const path of ['index.js', 'src/version.js', 'src/app.js', 'src/ngenic/client.js']) {
    assert.ok(!read(path).includes(`'${version}'`), path);
  }
  assert.match(read('index.js'), /package\.json/);
});

test('every text is in English and French', () => {
  for (const [path, text] of texts(manifest)) {
    for (const lang of ['en', 'fr']) {
      assert.ok(text[lang]?.trim(), `${path} needs ${lang}`);
    }
  }
});

test('no capture, no sub-container, no widget nor scene', () => {
  for (const key of [
    'network_discovery',
    'network_wake',
    'containers',
    'scene_actions',
    'scene_triggers',
    'widgets',
  ]) {
    assert.equal(manifest[key], undefined, key);
  }
});

test('the configuration matches the code; the setpoints are off; bounds', () => {
  for (const [key, value] of Object.entries(DEFAULT_CONFIG)) {
    assert.ok(fields[key], `${key} is not in the config_schema`);
    assert.deepEqual(fields[key].default, value, key);
  }
  for (const field of manifest.config_schema.filter((f) => f.default !== undefined)) {
    assert.ok(field.key in DEFAULT_CONFIG, `${field.key} has no default in the code`);
    assert.ok(!field.key.startsWith('gladys_'), field.key);
  }
  assert.equal(fields.allow_setpoints.type, 'boolean');
  assert.equal(fields.allow_setpoints.default, false);
  assert.deepEqual(
    [fields.max_setpoint.default, fields.max_setpoint.min, fields.max_setpoint.max],
    [SETPOINT.ceilingDefault, SETPOINT.ceilingMin, SETPOINT.max],
  );
  assert.deepEqual(
    [fields.poll_interval.default, fields.poll_interval.min, fields.poll_interval.max],
    [POLL_INTERVAL.default, POLL_INTERVAL.min, POLL_INTERVAL.max],
  );
  assert.ok(POLL_INTERVAL.min >= 300, 'never more often than the 5 minutes of the nodes');
  for (const section of manifest.config_schema.filter((f) => f.type === 'section')) {
    assert.equal(section.required ?? section.default ?? section.placeholder, undefined);
    assert.ok(!(section.key in DEFAULT_CONFIG), section.key);
    for (const lang of ['en', 'fr']) {
      assert.ok(section.description[lang].length <= 1000, `${section.key}.${lang}`);
    }
    assert.ok((section.links ?? []).every((l) => l.url.startsWith('https://')));
  }
});

test('the token is a secret, never said to be encrypted, no default', () => {
  assert.equal(fields.token.type, 'secret');
  assert.equal(fields.token.default, undefined);
  assert.match(
    fields.token.description.fr,
    /dans sa base, jamais réaffiché, envoyé seulement à Ngenic/,
  );
  assert.match(
    fields.token.description.en,
    /in its database, never shown again, sent only to Ngenic/,
  );
  for (const path of [
    'gladys-assistant-integration.json',
    'docs/en.md',
    'docs/fr.md',
    'README.md',
    'TODO.md',
    'CHANGELOG.md',
    'CLAUDE.md',
    'src/i18n.js',
  ]) {
    assert.doesNotMatch(read(path), /chiffré|chiffrement|crypté|encrypt/i, path);
  }
});

test('the actions are the ones the code handles', () => {
  assert.deepEqual(manifest.actions.map((a) => a.key).sort(), Object.values(ACTIONS).sort());
  for (const name of Object.keys(ACTIONS)) {
    assert.ok(handlers.includes(`onAction(ACTIONS.${name}`), `ACTIONS.${name} has no handler`);
  }
  assert.ok(manifest.actions.every((a) => a.timeout_seconds === 30));
});

// The rules the core applies to supported_options (normalizeSupportedOptions),
// with the core's own function when its clone is here.
const corePath = join(homedir(), 'code/Gladys/server/utils/normalizeSupportedOptions.js');

test('every published feature: no switch nor writable binary; supported_options valid', () => {
  const gladys = createFakeGladys({ config: {} });
  const all = new Set([...ROOM_ROLES, ...TUNE_ROLES]);
  const devices = [
    buildRoomDevice(gladys, { tuneId: 't', roomId: 'r' }, { roles: all, language: 'en' }),
    buildTuneDevice(gladys, { tuneId: 't' }, { roles: all, language: 'fr' }),
  ];
  const features = devices.flatMap((d) => d.features);
  assert.ok(features.length >= 6);
  for (const f of features) {
    assert.notEqual(f.category, 'switch', f.external_id);
    assert.ok(!(f.type === 'binary' && f.read_only === false), f.external_id);
    for (const option of f.supported_options ?? []) {
      assert.equal(typeof option.label, 'string');
      assert.equal(option.label, option.label.trim());
      assert.ok(option.label !== '');
    }
  }
  const writable = features.filter((f) => !f.read_only).map((f) => f.external_id.split(':').at(-1));
  assert.deepEqual(writable, [FEATURES.TARGET]);
  if (existsSync(corePath)) {
    const core = createRequire(import.meta.url)(corePath);
    const normalize = core.normalizeSupportedOptions ?? core;
    for (const f of features.filter((x) => x.supported_options)) {
      assert.doesNotThrow(() => normalize(f.supported_options, f));
    }
  }
});
