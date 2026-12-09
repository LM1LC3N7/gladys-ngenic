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
  sans confirmation » et Ngenic est relu 5 et 20 s plus tard. Si Ngenic a
  répondu 429 ou 5xx (une pause), ou ne répond plus, ces deux lectures
  sautent et c’est la première lecture après la pause (ou la lecture
  régulière suivante) qui le dit ; la réponse précise lequel. Une consigne,
  plancher hors gel compris, n’est **jamais renvoyée d’elle-même** ;
- une écriture à laquelle Ngenic répond 401 ou 404 (les refus qu’il
  documente) est « refusée : non appliquée » ; toute autre réponse (400, 429,
  5xx, code que la documentation ne liste pas), un silence ou une connexion
  coupée donne « envoyée, sans confirmation » : elle a pu être appliquée ;
- seule `targetTemperature` est envoyée : la pièce qui pilote le chauffage
  (`activeControl`, choisie dans l’application Ngenic) n’est jamais changée ;
- une commande à la fois par pièce, plancher hors gel compris (les pièces en
  parallèle) ; une deuxième entre-temps est refusée, rien envoyé ;
- Ngenic met des heures à atteindre une nouvelle consigne (chauffage à eau lent).

**Exactement 12 °C est la consigne plancher (hors gel)**, protectrice : un
clic l’envoie même case décochée, pendant une pause de limite de requêtes,
avec `/data` lent ou illisible et sans relire la pièce avant. Seul
`{"targetTemperature": 12}` part, **une fois**, quand il est demandé ; puis la
pièce est relue : réussite seulement si Ngenic montre 12 °C, sinon « pas
encore appliquée » ou « envoyée, sans confirmation », comme toute consigne. Il
n’est jamais gardé dans `/data` ni renvoyé par une lecture, un redémarrage ou
un nouveau jeton : si Ngenic ne le confirme pas, vérifiez la pièce dans
l’application Ngenic ou recliquez. (Une version de travail antérieure le
gardait et le renvoyait ; chaque renvoi pouvait, selon le moment, écraser une
consigne choisie depuis : il a été retiré. Un plancher laissé dans `/data` par
cette version est ignoré.)

Le plancher prend la place de la pièce comme toute commande : une commande de
la même pièce pas encore partie quand il est demandé est abandonnée (rien
envoyé) et le plancher part dès que la requête en cours de cette commande (sa
lecture de la pièce) se termine, au plus tard 2,7 s après le clic ; une
commande déjà partie est attendue (sans sa relecture), dans les mêmes 2,7 s ; au-delà, le plancher est
refusé, rien envoyé (« une commande de cette pièce est en cours » : recliquez).
Une commande demandée pendant le plancher est refusée, rien envoyé. Le
plancher est aussi refusé, rien envoyé : sans jeton dans la configuration, ou
avec le jeton refusé par Ngenic ; si Ngenic lui répond 401 ou 404, il est
« refusé : non appliqué ». Ngenic chauffe d’après la pièce choisie comme
`activeControl` dans son application : un plancher confirmé sur une autre
pièce peut ne rien changer au chauffage.

**Depuis une scène**, régler la consigne d’une pièce à exactement 12 °C
envoie le plancher hors gel de la même façon (même case décochée ou pendant
une pause), une fois. Une scène ne montre pas la réponse d’une commande : un
plancher « envoyé, sans confirmation » ou « rien envoyé » n’y laisse aucune
trace. Vérifiez ensuite la consigne de la pièce publiée dans Gladys : après un
plancher parti, Ngenic est relu 5 et 20 s plus tard (à la première lecture
après une pause, s’il y en a une) ; après un plancher pas parti, la consigne
reste simplement celle d’avant.

## Pannes

- **Jeton refusé** (Ngenic répond 401 sur la liste des systèmes Tune) : plus
  rien n’est lu, même après un redémarrage, jusqu’à l’enregistrement d’un
  nouveau jeton ou un clic sur **Tester la connexion**. Un refus sur une autre
  route n’est jamais pris pour un jeton refusé : cette route est relue après
  10 min, puis jusqu’à toutes les heures.
- **Limite de requêtes** (HTTP 429, ou `X-RateLimit-Remaining` à 0) : une
  pause de 1 min à 6 h selon le `Retry-After` / l’heure de remise à zéro de
  Ngenic, gardée au redémarrage ; seul un clic sur le plancher hors gel passe.
- **Erreurs du serveur** (HTTP 5xx) : seul ce qui a échoué est mis en pause,
  selon son `Retry-After` (sinon l’intervalle de lecture, doublé tant que ça
  dure), gardée au redémarrage : la liste des systèmes Tune met le compte en
  pause (état « Ngenic est en panne ») ; les pièces d’un système Tune mettent
  ce système Tune en pause ; une route secondaire (les nœuds, un type de
  mesure, l’état des nœuds) ne met en pause que cette route de ce système
  Tune : le reste est lu et publié, les appareils restent joignables et les
  consignes partent (une pile n’est publiée que d’après un état de nœud lu
  dans ce tour).
- Une consigne refusée à cause d’une pause en dit la cause : « Ngenic a
  demandé de ralentir » seulement après un 429 ou `X-RateLimit-Remaining` à
  0, « Ngenic est en panne » après un 5xx.
- `/data` illisible, ou sans réponse sous 3 s : rien n’est lu, le fichier est
  relu toutes les 10 s et jamais écrasé entre-temps ; le bouton lit Ngenic
  quand même, et un clic sur le plancher hors gel part quand même.

## Vie privée

Le jeton n’apparaît jamais dans un journal, un état, une erreur ni `/data`
(après un refus, `/data` n’en garde que deux empreintes de 8 bits). Le nom et
l’e-mail du titulaire du compte que renvoie Ngenic ne sont jamais lus.
