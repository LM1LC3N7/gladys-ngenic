// -----------------------------------------------------------------------------
// Runtime texts (English and French): feature names, the status of the
// integration, the answers of the button and the command errors. None of
// them ever carries the token.
// -----------------------------------------------------------------------------

import { FEATURES as F, LIMITS } from './constants.js';

const both = (en, fr) => ({ en, fr });

/** One language of a `{ en, fr }` text. */
export const word = (value, language) => (language === 'en' ? value.en : value.fr);

/** "45 s", "5 min", "2 h", in both languages. */
export function age(ms) {
  const seconds = Math.max(1, Math.round(ms / 1000));
  if (seconds < 90) {
    return both(`${seconds} s`, `${seconds} s`);
  }
  const minutes = Math.round(seconds / 60);
  if (minutes < 90) {
    return both(`${minutes} min`, `${minutes} min`);
  }
  const hours = Math.round(minutes / 60);
  return both(`${hours} h`, `${hours} h`);
}

const join = (...parts) => both(parts.map((p) => p.en).join(' '), parts.map((p) => p.fr).join(' '));

/** A device name of 30 characters at most: the name cut, the suffix kept. */
function fit(name, suffix) {
  const room = LIMITS.deviceName - suffix.length;
  const cut = name.length > room ? `${name.slice(0, room - 1).trimEnd()}…` : name;
  return `${cut}${suffix}`;
}

/** The name of the device of a room. */
export const roomDeviceName = (roomName) => {
  const name = roomName ?? 'Room';
  return both(fit(name, ' (Ngenic)'), fit(roomName ?? 'Pièce', ' (Ngenic)'));
};

/** The name of the device of a Tune system (its controller, outdoors). */
export const tuneDeviceName = (tuneName) =>
  both(fit(tuneName ?? 'Ngenic Tune', ' (outdoor)'), fit(tuneName ?? 'Ngenic Tune', ' (ext.)'));

export const FEATURE_NAMES = {
  [F.TEMPERATURE]: both('Temperature', 'Température'),
  [F.HUMIDITY]: both('Humidity', 'Humidité'),
  [F.TARGET]: both('Setpoint', 'Consigne'),
  [F.BATTERY]: both('Battery', 'Batterie'),
  [F.OUTDOOR]: both('Outdoor temperature', 'Température extérieure'),
  [F.STATUS]: both('Ngenic status', 'État Ngenic'),
};

/** The status feature of a Tune device. */
export const TUNE_STATUS = {
  ok: both('Connected', 'Connecté'),
  gatewayOffline: both(
    'Gateway offline (no news for 20 min)',
    'Passerelle hors ligne (aucune nouvelle depuis 20 min)',
  ),
  unknown: both('Gateway state unknown', 'État de la passerelle inconnu'),
  offline: both('Ngenic not answering', 'Ngenic ne répond pas'),
  gone: both('No longer on the account', 'N’est plus sur le compte'),
};

/** The connection status of the configuration screen. */
export const T = {
  connecting: both('Connecting to Ngenic…', 'Connexion à Ngenic…'),
  problem: (problem) =>
    problem === 'badToken'
      ? both(
          'This is not a personal access token (letters, digits and symbols, no space).',
          'Ce n’est pas un jeton d’accès personnel (lettres, chiffres et symboles, sans espace).',
        )
      : both(
          'Paste your Ngenic personal access token (developer.ngenic.se).',
          'Collez votre jeton d’accès personnel Ngenic (developer.ngenic.se).',
        ),
  refused: both(
    'Ngenic refused this token: nothing is read until a new token is saved or "Test the connection" is clicked.',
    'Ngenic a refusé ce jeton : plus rien n’est lu jusqu’à l’enregistrement d’un nouveau jeton ou un clic sur « Tester la connexion ».',
  ),
  busy: (wait) =>
    join(
      both(
        'Ngenic asks to slow down (rate limit): next read in',
        'Ngenic demande de ralentir (limite de requêtes) : prochaine lecture dans',
      ),
      wait,
    ),
  unreachable: (reason, wait) =>
    both(
      `Ngenic not reachable (${reason}): next try in ${wait.en}.`,
      `Ngenic injoignable (${reason}) : nouvel essai dans ${wait.fr}.`,
    ),
  storage: (code) =>
    both(
      `The state in /data cannot be read (${code}): reading it again every 10 s; "Test the connection" reads Ngenic anyway.`,
      `L’état dans /data est illisible (${code}) : relu toutes les 10 s ; « Tester la connexion » lit Ngenic quand même.`,
    ),
  noTune: both(
    'Connected, but no Ngenic Tune on this account.',
    'Connecté, mais aucun Ngenic Tune sur ce compte.',
  ),
  connected: (tunes, rooms, partial) =>
    both(
      `Connected: ${tunes} Tune system(s), ${rooms} room(s).${partial ? ` Not read this time: ${partial}.` : ''}`,
      `Connecté : ${tunes} système(s) Tune, ${rooms} pièce(s).${partial ? ` Non lu cette fois : ${partial}.` : ''}`,
    ),
  configUnreadable: (wait) =>
    both(
      `The configuration could not be read from Gladys: again in ${wait.en}.`,
      `La configuration n’a pas pu être lue depuis Gladys : nouvel essai dans ${wait.fr}.`,
    ),
  floorGivenUp: both(
    'A frost floor setpoint was not seen applied after 3 re-sends: check the Ngenic app.',
    'Une consigne plancher (hors gel) n’a pas été vue appliquée après 3 renvois : vérifiez l’application Ngenic.',
  ),
  test: {
    cooldown: both('Tested less than 10 s ago.', 'Testé il y a moins de 10 s.'),
  },
  join: (a, b) => join(a, b),
};

/** The command errors (shown by Gladys under the control). */
export const ERRORS = {
  readOnly: both('This value is read only.', 'Cette valeur est en lecture seule.'),
  setpointsDisabled: both(
    'Setpoint changes are off: tick "Allow setpoint changes" in the configuration. Nothing sent.',
    'Les changements de consigne sont désactivés : cochez « Autoriser les changements de consigne » dans la configuration. Rien envoyé.',
  ),
  badNumber: both('Not a temperature. Nothing sent.', 'Ce n’est pas une température. Rien envoyé.'),
  badStep: both('One decimal at most. Nothing sent.', 'Une décimale au plus. Rien envoyé.'),
  outOfRange: (low, high) =>
    both(
      `Setpoint outside ${low}–${high} °C (the ceiling of the configuration). Nothing sent.`,
      `Consigne hors de ${low}–${high} °C (le plafond de la configuration). Rien envoyé.`,
    ),
  noToken: both('No usable token. Nothing sent.', 'Aucun jeton utilisable. Rien envoyé.'),
  paused: both(
    'Ngenic asked to slow down: try again later. Nothing sent.',
    'Ngenic a demandé de ralentir : réessayez plus tard. Rien envoyé.',
  ),
  stillRunning: both(
    'A command of this room is still running: try again in a few seconds. Nothing sent.',
    'Une commande de cette pièce est en cours : réessayez dans quelques secondes. Rien envoyé.',
  ),
  unknownDevice: both(
    'This room is not (or no longer) on the Ngenic account. Nothing sent.',
    'Cette pièce n’est pas (ou plus) sur le compte Ngenic. Rien envoyé.',
  ),
  missingValue: both(
    'Ngenic did not give the current setpoint of this room. Nothing sent.',
    'Ngenic n’a pas donné la consigne actuelle de cette pièce. Rien envoyé.',
  ),
  floorFirst: both(
    'A frost floor setpoint of this room was asked meanwhile: this command is dropped. Nothing sent.',
    'Une consigne plancher (hors gel) de cette pièce a été demandée entre-temps : cette commande est abandonnée. Rien envoyé.',
  ),
  tooSlow: both(
    'Ngenic answered too slowly to send in time. Nothing sent.',
    'Ngenic a répondu trop lentement pour envoyer à temps. Rien envoyé.',
  ),
  unknownState: (reason) =>
    both(
      `The current state could not be read (${reason}). Nothing sent.`,
      `L’état actuel n’a pas pu être lu (${reason}). Rien envoyé.`,
    ),
  notSent: (reason) => both(`Not sent (${reason}).`, `Non envoyé (${reason}).`),
  refused: (reason) =>
    both(
      `Ngenic refused the setpoint (${reason}): not applied.`,
      `Ngenic a refusé la consigne (${reason}) : non appliquée.`,
    ),
  sentUnconfirmed: (reason) =>
    both(
      `Sent, without confirmation (${reason}): Ngenic is read again in 5 and 20 s.`,
      `Envoyée, sans confirmation (${reason}) : Ngenic est relu dans 5 et 20 s.`,
    ),
  notYetApplied: both(
    'Sent, not yet applied: Ngenic still shows the previous setpoint; read again in 5 and 20 s.',
    'Envoyée, pas encore appliquée : Ngenic montre encore la consigne précédente ; relue dans 5 et 20 s.',
  ),
  otherValue: (value) =>
    both(
      `Sent, but Ngenic now shows ${value} °C: read again in 5 and 20 s.`,
      `Envoyée, mais Ngenic montre maintenant ${value} °C : relue dans 5 et 20 s.`,
    ),
  floorPending: both(
    'Frost floor sent without confirmation: kept and sent again by the next reads (3 times at most).',
    'Consigne plancher (hors gel) envoyée sans confirmation : gardée et renvoyée par les lectures suivantes (3 fois au plus).',
  ),
  floorNotSent: (reason) =>
    both(
      `Frost floor not sent (${reason}): kept, sent by the next reads (3 times at most).`,
      `Consigne plancher (hors gel) non envoyée (${reason}) : gardée, envoyée par les lectures suivantes (3 fois au plus).`,
    ),
};
