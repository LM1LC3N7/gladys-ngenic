# Ngenic Tune pour Gladys

Amène un thermostat connecté [Ngenic Tune](https://ngenic.se/) dans Gladys par
l’**API publique Ngenic Tune** officielle (`app.ngenic.se/api/v3`) et un jeton
d’accès personnel. Intégration non officielle, sans lien avec Ngenic Energi AB,
ni approuvée ni soutenue par elle. **Jamais testé avec un vrai Ngenic Tune ni
un vrai compte** : construite d’après la documentation officielle de l’API
(developer.ngenic.se) et testée sur une fausse API écrite d’après elle.

Ngenic et Ngenic Tune sont des marques de Ngenic Energi AB. Aucun logo n’est
affiché : Ngenic ne publie ni charte de marque ni autorisation de l’utiliser.

## Ce que vous obtenez

- Un appareil par **pièce** (capteur intérieur) : température, humidité (si le
  capteur la mesure), **consigne**, pile.
- Un appareil par **système Tune** : la température extérieure mesurée par le
  régulateur, et un texte d’état (connecté, passerelle hors ligne, Ngenic ne
  répond pas, n’est plus sur le compte).

Les valeurs sont lues toutes les 5 minutes par défaut (300 à 3600 s) : les
capteurs Ngenic remontent toutes les 5 minutes et l’API limite les requêtes
(par minute et par heure). Une mesure de plus de 2 heures (selon l’horloge de
Ngenic) n’est jamais publiée ; une valeur absente reste inconnue, jamais 0.

## Configuration

1. Connectez-vous à [developer.ngenic.se](https://developer.ngenic.se/) avec
   votre compte Ngenic et créez un **jeton d’accès personnel**. Conditions de
   Ngenic : l’API est réservée à un **usage personnel**, aucun usage commercial
   sans son accord écrit, aucun support garanti.
2. Collez le jeton dans **Jeton d’accès personnel** et enregistrez. Il est
   gardé par Gladys dans sa base, jamais réaffiché, envoyé seulement à Ngenic.
3. Ajoutez les appareils depuis l’onglet **Découverte**.

**Tester la connexion** lit Ngenic une fois tout de suite (au plus toutes les 10 s).

## Changer la consigne

Désactivé par défaut. Cochez **Autoriser les changements de consigne** pour
changer la consigne d’une pièce depuis Gladys :

- seulement entre **12 °C** et le **plafond** (22 °C par défaut, de 16 à
  25 °C) ; une décimale au plus ; sinon refus, rien envoyé ;
- la pièce est d’abord relue (jamais une valeur gardée en mémoire), la
  nouvelle consigne part sous 2,7 s ou est refusée sans envoi, puis elle est
  relue : réussite seulement si Ngenic montre la valeur demandée (réponse en
  3,3 s environ). Sinon la réponse dit « pas encore appliquée » ou « envoyée,
  sans confirmation » et Ngenic est relu 5 et 20 s plus tard, sauf pendant une
  pause de limite de requêtes (alors à la fin de la pause) ; une telle
  consigne n’est jamais renvoyée d’elle-même (sauf le plancher hors gel
  ci-dessous) ;
- seule `targetTemperature` est envoyée : la pièce qui pilote le chauffage
  (`activeControl`, choisie dans l’application Ngenic) n’est jamais changée ;
- une commande à la fois par pièce (les pièces en parallèle) ;
- Ngenic met des heures à atteindre une nouvelle consigne (chauffage à eau lent).

**Exactement 12 °C est la consigne plancher (hors gel)**, protectrice : un
clic l’envoie même case décochée, pendant une pause de limite de requêtes,
avec `/data` lent ou illisible et sans relire la pièce avant. Seul
`{"targetTemperature": 12}` part. Si Ngenic ne la confirme pas, elle est gardée
dans `/data` avec la ou les consignes qu’elle remplace (la dernière lue, et
celle d’une commande de la pièce encore en cours), et les lectures suivantes
décident : chacune **relit cette pièce pour elle** (un GET dédié, jamais les
valeurs gardées en mémoire) ; la pièce est aussi relue 5 s et 20 s après le
clic. Pièce à 12 °C : terminé. Rien d’autre n’est décidé moins d’1 min après
son dernier envoi. Pièce qui montre encore une consigne remplacée :
renvoi (3 fois au plus, pendant 24 h au plus, redémarrages compris). Toute
autre valeur lue (changée entre-temps dans l’application Ngenic) n’est pas
écrasée : le plancher est abandonné (seul un changement fait dans l’instant
entre cette lecture et le renvoi pourrait l’être). Si la consigne remplacée est inconnue
(aucune lecture encore, ou pièce déjà à 12 °C), il n’est **jamais renvoyé de
lui-même**. Après un redémarrage ou un nouveau jeton, un plancher gardé ne part
jamais à l’aveugle : la pièce est relue d’abord, mêmes règles.

Ngenic ne date pas les changements. Un plancher appliqué dont la réponse s’est
perdue ressemble à un plancher non appliqué tant qu’aucune lecture ne montre
12 °C : si, dans ce délai, la consigne qu’il remplace est remise dans
l’application Ngenic (retour à 18 °C après un plancher posé sur 18 °C, par
exemple), cette valeur peut être prise pour un plancher non appliqué, et le
plancher renvoyé par-dessus. Les lectures à 5 s et 20 s réduisent ce délai aux
premières secondes après le clic ; au-delà, une consigne remise dans
l’application n’est pas écrasée.
Le plancher est refusé, rien envoyé : sans jeton dans la configuration, avec
le jeton refusé par Ngenic, quand Ngenic lui répond 401 ou 404 (pièce
disparue), ou quand la pièce n’est plus sur le compte. Une commande de la même
pièce pas encore partie quand le plancher est demandé est abandonnée. Une
commande demandée après lui et partie annule ses renvois pour de bon (jusqu’à
un nouveau plancher), même sans réponse, connexion coupée ou 5xx : le plancher
n’est renvoyé que si cette commande n’a sûrement pas été appliquée (Ngenic a
répondu 3xx, 4xx ou 429, ou elle n’est jamais partie). Une commande demandée
avant lui ne les annule jamais. Ngenic chauffe d’après la pièce choisie
comme `activeControl` dans son application : un plancher confirmé sur une
autre pièce peut ne rien changer au chauffage. Non vu appliqué après 3 renvois
(ou consigne remplacée inconnue), l’état le dit.

## Pannes

- **Jeton refusé** (Ngenic répond 401 sur la liste des systèmes Tune) : plus
  rien n’est lu, même après un redémarrage, jusqu’à l’enregistrement d’un
  nouveau jeton ou un clic sur **Tester la connexion**. Un refus sur une autre
  route n’est jamais pris pour un jeton refusé : cette route est relue après
  10 min, puis jusqu’à toutes les heures.
- **Limite de requêtes** (HTTP 429, ou `X-RateLimit-Remaining` à 0) : une
  pause de 1 min à 6 h selon le `Retry-After` / l’heure de remise à zéro de
  Ngenic, gardée au redémarrage ; seul le plancher hors gel passe. Un 5xx ne
  met en pause que le système Tune en échec ; un 5xx de la liste des systèmes
  Tune met le compte en pause (état « Ngenic est en panne »).
- `/data` illisible, ou sans réponse sous 3 s : rien n’est lu, le fichier est
  relu toutes les 10 s et jamais écrasé entre-temps ; le bouton lit Ngenic
  quand même, et un clic sur le plancher hors gel part quand même.

## Vie privée

Le jeton n’apparaît jamais dans un journal, un état, une erreur ni `/data`
(après un refus, `/data` n’en garde que deux empreintes de 8 bits). Le nom et
l’e-mail du titulaire du compte que renvoie Ngenic ne sont jamais lus.
