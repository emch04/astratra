# Revue de sécurité z13 : les packs eux-mêmes (`security`, `saas-kit`, `collab`)

Base : `main` (9e0ab62). Branche : `revue-400-z13`. Rien n'est publié ni poussé : la relecture et la publication
reviennent au responsable.

Règle suivie : un constat n'existe que s'il est **prouvé par une attaque réelle** (Express 5, vrai serveur HTTP sur un
port libre, vraies requêtes `fetch`, vraie base SQLite en mémoire `node:sqlite`, ou vrai serveur WebSocket Hocuspocus),
en échec sur `main`, puis en succès après la correction, avec des essais négatifs. Ce qui n'est que lu dans le code va
dans « Pistes non prouvées ».

Les essais d'attaque de `saas-kit` suivent la convention du pack (`node --test`) ; ceux de `security` et `collab`, la
leur (`jest`). Les magasins SQLite des essais (`packages/saas-kit/__tests__/attaque-outils.js`) laissent la main 2 ms
avant chaque requête, comme un vrai pilote de base : sans cela, une base synchrone sérialiserait d'elle-même les
requêtes simultanées et masquerait les courses.

**Preuve avant** : chaque essai a été rejoué le 4 décembre 2026 sur les sources de `main`
(`git checkout main -- packages/security/src packages/saas-kit/src packages/collab/src`, essais de la branche
inchangés, puis sources de la branche remises). **Preuve après** : les mêmes essais sur la branche.

## Versions

| Pack | Avant | Après | Journal |
| --- | --- | --- | --- |
| `@astratra/security` | 1.18.0 | **1.18.1** | `CHANGELOG.md` (racine), section « revue de sécurité z13 » |
| `@astratra/saas-kit` | 3.0.0 | **3.0.1** (dépend de `@astratra/security` ^1.18.1) | idem |
| `@astratra/collab` | 1.1.1 | **1.1.2** | idem |

Ordre de publication : `security`, puis `saas-kit` ; `collab` quand on veut.

## Constats

### 1. Jeton de renouvellement présenté deux fois en même temps : deux sessions (`security` 1.18.1)

- **Attaque.** Le voleur et le client légitime présentent le même jeton de renouvellement au même instant. Les deux
  rotations lisaient la ligne avant que l'une ne la marque consommée : chacune recevait un jeton neuf, et le rejeu
  n'était jamais vu (le voleur gardait une session vivante).
- **Preuve avant** (`main`) :
  ```
  ✖ deux /auth/refresh simultanés avec le même jeton : un seul reçoit un jeton neuf — SQLite (UPDATE … WHERE consumedAt IS NULL)
  ✖ deux /auth/refresh simultanés avec le même jeton : un seul reçoit un jeton neuf — SQLite à l'ancien contrat (markConsumed ne rend rien)
  ✖ deux serveurs sur la même base, le même jeton présenté aux deux en même temps : un seul jeton neuf
    AssertionError [ERR_ASSERTION]: jetons neufs délivrés pour un seul jeton présenté : 3
  ℹ pass 3  ℹ fail 3
  ● rotation simultanée du même jeton › magasin lent : une seule rotation réussit, les autres sont des rejeux, la famille est révoquée
  ● rotation simultanée du même jeton › le magasin en mémoire consomme une seule fois
  ● rotation simultanée du même jeton › deux services sur le même magasin (deux processus) : markConsumed qui rend false vaut rejeu
  ```
- **Correction.** Les rotations d'un même jeton passent l'une après l'autre dans un processus ; entre processus,
  `markConsumed` compare et écrit d'un seul geste (le magasin en mémoire le fait désormais) et un `false` vaut rejeu
  (famille révoquée). Un magasin qui ne rend rien reste accepté (course fermée dans le processus seulement).
- **Preuve après** : `ℹ pass 6 ℹ fail 0` ; jest `refreshTokensCourse.test.js` vert.
- **Fichiers** : `packages/security/src/refreshTokens.js`, `packages/security/src/index.d.ts`.
- **Essais** : `packages/saas-kit/__tests__/attaque-renouvellement-course.test.js`,
  `packages/security/__tests__/refreshTokensCourse.test.js`.
- **Rejouer** : `pnpm --filter @astratra/saas-kit exec node --test __tests__/attaque-renouvellement-course.test.js` et
  `pnpm --filter @astratra/security exec jest __tests__/refreshTokensCourse.test.js`.
- Commit `aee973f`.

### 2. Réinitialisation du mot de passe sans effet sur un compte à identifiant entier (`security` 1.18.1, `saas-kit` 3.0.1)

- **Attaque.** Table SQL ordinaire (`INTEGER PRIMARY KEY`) : le jeton porte `id: 1`, la réinitialisation révoque
  `"1"`. Le magasin de révocation rangeait la personne sous l'identifiant tel quel : après `/auth/reset-password`, le
  jeton du voleur ouvrait toujours le compte.
- **Preuve avant** :
  ```
  ✖ après la réinitialisation du mot de passe, le jeton du voleur (identifiant entier) est refusé
    AssertionError [ERR_ASSERTION]: le jeton émis avant la réinitialisation ouvre encore le compte
  ✖ le magasin de révocation range une personne sous un seul nom, qu'on la donne en texte ou en nombre
  ℹ pass 1  ℹ fail 2
  ```
- **Correction.** L'identifiant est rangé et cherché en texte ; 0 se révoque aussi (magasin et `/auth/logout-all`).
- **Preuve après** : `ℹ pass 3 ℹ fail 0`.
- **Fichiers** : `packages/security/src/revocation.js`, `packages/saas-kit/src/modules/auth.js`.
- **Essai** : `packages/saas-kit/__tests__/attaque-revocation-identifiants.test.js`.
- **Rejouer** : `pnpm --filter @astratra/saas-kit exec node --test __tests__/attaque-revocation-identifiants.test.js`.
- Commit `aafe2bf`.

### 3. Clé d'accès enregistrée sous l'identifiant de celle d'un autre compte (`security` 1.18.1)

- **Attaque.** L'attestation « none » ne prouve rien de l'appareil. Avec un authentificateur logiciel (vraies réponses
  WebAuthn vérifiées par SimpleWebAuthn), Mallory enregistre par `/auth/webauthn/register/verify` une clé fabriquée
  portant l'identifiant de la clé d'Alice et sa propre clé publique : acceptée (200), elle écrasait celle d'Alice dans
  le magasin, dont la clé d'accès répondait ensuite 401.
- **Preuve avant** :
  ```
  ✖ un compte ne peut pas enregistrer une clé portant l'identifiant de la clé d'un autre compte
    AssertionError [ERR_ASSERTION]: enregistrement accepté (200) d'un identifiant déjà pris par un autre compte
  ✖ la même clé enregistrée deux fois par le même compte est refusée aussi ; une autre clé passe
  ℹ pass 1  ℹ fail 2
  ● webauthn: a passkey id is registered once, for one account › an id already registered by another account, or by the same one, is refused and overwrites nothing
  ```
- **Correction.** `verifyRegistration` refuse (400) un identifiant déjà enregistré, pour n'importe quel compte
  (WebAuthn niveau 3, 7.1, étape 26).
- **Preuve après** : `ℹ pass 3 ℹ fail 0` ; jest `webauthn.test.js` vert. Négatifs dans le même fichier : réponse
  rejouée refusée (400), réponse d'un compte présentée pour un autre refusée (401), défi inventé refusé.
- **Fichiers** : `packages/security/src/webauthn.js`.
- **Essais** : `packages/saas-kit/__tests__/attaque-cles-acces.test.js`, `packages/security/__tests__/webauthn.test.js`.
- **Rejouer** : `pnpm --filter @astratra/saas-kit exec node --test __tests__/attaque-cles-acces.test.js`.
- Commits `51d46cd`, puis `45a1fa6` et `73c5b83` (outil d'essai, voir plus bas).

### 4. Admin rétrogradé, droits gardés (`saas-kit` 3.0.1)

- **Attaque.** Le rôle voyage dans le jeton d'accès, et `authorizeAdmin` comme `authorizeRoles` le lisent là. Après
  `PATCH /users/2 { role: 'member' }`, le jeton déjà émis de l'admin ouvrait encore les routes d'admin jusqu'à son
  expiration (une heure par défaut).
- **Preuve avant** :
  ```
  ✖ retirer le rôle admin coupe tout de suite les droits d'admin du jeton déjà émis
    AssertionError [ERR_ASSERTION]: le jeton de l'admin rétrogradé ouvre encore : PATCH /settings/theme, GET /users, POST /notifications/send, GET /api/rapports
  ℹ pass 1  ℹ fail 1
  ```
- **Correction.** Un rôle changé ferme toutes les sessions du compte (jetons d'accès, chaîne de renouvellement,
  sessions côté serveur) ; il se reconnecte avec son nouveau rôle.
- **Preuve après** : `ℹ pass 2 ℹ fail 0` (négatifs : un nom changé ou le même rôle réécrit ne ferment rien).
- **Fichiers** : `packages/saas-kit/src/app.js`, `packages/saas-kit/src/modules/users.js`.
- **Essai** : `packages/saas-kit/__tests__/attaque-retrogradation.test.js`.
- **Rejouer** : `pnpm --filter @astratra/saas-kit exec node --test __tests__/attaque-retrogradation.test.js`.
- Commit `6cbc3da`.

### 5. Téléphone d'un autre compte rattaché à soi (`saas-kit` 3.0.1)

- **Attaque.** `POST /notifications/devices` écrivait par-dessus la fiche de l'identifiant d'installation donné, quel
  qu'en soit le propriétaire : l'identifiant d'installation d'Alice (il se devine) et le jeton de notification de
  Mallory suffisaient à prendre la fiche ; Alice ne recevait plus rien.
- **Preuve avant** :
  ```
  ✖ un compte ne rattache pas à lui le téléphone d'un autre en reprenant son identifiant d'installation
    AssertionError [ERR_ASSERTION]: la fiche du téléphone d'Alice a été rattachée au compte de Mallory
  ℹ pass 1  ℹ fail 1
  ```
- **Correction.** La fiche d'un autre compte ne change de main que sur présentation du jeton de notification qu'elle
  porte (le même appareil, où une autre personne se connecte) ; sinon 404, comme la suppression.
- **Preuve après** : `ℹ pass 2 ℹ fail 0` (négatif : le même téléphone change de compte avec son jeton ; son
  propriétaire le met à jour).
- **Fichiers** : `packages/saas-kit/src/modules/notifications.js`.
- **Essai** : `packages/saas-kit/__tests__/attaque-appareils.test.js`.
- **Rejouer** : `pnpm --filter @astratra/saas-kit exec node --test __tests__/attaque-appareils.test.js`.
- Commit `d129d92`.

### 6. Présence usurpée ou effacée dans un document partagé (`collab` 1.1.2)

- **Attaque.** La présence (curseur, nom affiché) est rangée par identifiant de client Yjs, choisi par le client, et le
  serveur relayait tout état reçu. Trois clients WebSocket sur un vrai serveur Hocuspocus : une connexion **en lecture
  seule** annonce un état au nom de l'identifiant d'Alice ; Carol voit le curseur d'Alice porter le nom choisi par
  l'attaquant, ou Alice disparaître.
- **Preuve avant** :
  ```
  ● une connexion ne peut pas changer le nom affiché sur la présence d'une autre personne
      Expected: "Alice"
      Received: "Mallory se fait passer pour Alice"
  ● une connexion ne peut pas faire disparaître la présence d'une autre personne
      Expected: "Alice"
      Received: undefined
  Tests: 2 failed, 1 passed, 3 total
  ```
- **Correction.** Chaque identifiant appartient à la première connexion encore ouverte qui l'a annoncé, par document
  (crochet `beforeHandleAwareness`) ; un état au nom d'un identifiant tenu par une autre connexion est retiré avant
  d'être appliqué et relayé. La reconnexion du même client reste possible.
- **Preuve après** : `Tests: 3 passed` ; suite collab `41 passed`.
- **Fichiers** : `packages/collab/src/server.js`.
- **Essai** : `packages/collab/__tests__/attaque-presence.test.js`.
- **Rejouer** : `pnpm --filter @astratra/collab exec jest __tests__/attaque-presence.test.js`.
- Commit `80c068a`.

### 7. Toute la révocation ignorée dès qu'une application donne sa `verifySession` (`security` 1.18.1) — nouveau

- **Attaque.** `createAuthMiddleware` ne dérivait la vérification du magasin de révocation que si aucune
  `verifySession` n'était donnée. Une application `saas-kit` qui donne la sienne (cas courant : « le compte
  existe-t-il encore ? ») perdait sans le savoir tout ce que saas-kit écrit dans ce magasin : `/auth/logout`,
  `/auth/logout-all`, `/auth/reset-password` et le changement de rôle répondaient « succès », et le jeton volé ouvrait
  toujours le compte jusqu'à son expiration. L'admin rétrogradé (constat 4) gardait aussi ses droits dans ce cas.
- **Preuve avant** (`main`) :
  ```
  ✖ avec la vérification de session de l'application, se déconnecter ferme quand même le jeton
    AssertionError [ERR_ASSERTION]: le jeton déconnecté ouvre encore le compte   (200 !== 401)
  ✖ avec la vérification de session de l'application, « déconnecter partout » et un rôle retiré ferment les jetons
    AssertionError [ERR_ASSERTION]: « déconnecter partout » laisse le jeton volé ouvert   (200 !== 401)
  ✔ négatifs : la vérification de l'application compte toujours, et un jeton non révoqué passe
  ℹ pass 1  ℹ fail 2
  ```
- **Correction** (la plus petite qui ferme la classe, pour toute application, pas seulement saas-kit) : quand les deux
  sont donnés, le magasin de révocation est lu d'abord, puis la vérification de l'application ; un jeton révoqué est
  refusé quoi qu'elle dise, et elle peut toujours refuser un jeton non révoqué.
- **Changement de contrat, à valider par le responsable.** L'essai unitaire
  `keeps explicit verifySession in control when revocationStore is also provided` exigeait qu'un jeton **révoqué**
  passe quand `verifySession` dit oui. Il est remplacé par deux essais : un jeton révoqué reste refusé avec une
  `verifySession` ; la `verifySession` garde la main sur un jeton non révoqué. README et types mis à jour. Aucun autre
  pack du dépôt ne donne les deux options à la fois.
- **Preuve après** : `ℹ pass 3 ℹ fail 0` ; jest `security` : `Tests: 2 skipped, 610 passed, 612 total`.
- **Fichiers** : `packages/security/src/jwtAuth.js`, `packages/security/src/index.d.ts`, `packages/security/README.md`,
  `packages/security/__tests__/jwtAuth.test.js`.
- **Essai** : `packages/saas-kit/__tests__/attaque-verification-session.test.js`.
- **Rejouer** : `pnpm --filter @astratra/saas-kit exec node --test __tests__/attaque-verification-session.test.js`.
- Commit `67d6218`.

## Défauts des essais et de fonctionnement (pas des failles)

- **Outil d'essai qui tournait sans fin** (commit `73c5b83`). L'authentificateur logiciel des essais retirait une
  paire de clés tant que l'objet d'attestation contenait « -- », mais gardait l'identifiant de clé : quand c'était
  l'identifiant qui donnait « -- », la boucle ne s'arrêtait jamais. Dans la suite complète, `attaque-cles-acces.test.js`
  tournait huit minutes puis échouait (`RangeError: Map maximum size exceeded`). Preuve : l'ancien outil se bloque
  avant 3 000 tirages (`timeout 60` atteint), le nouveau en fait 3 000 en 0,2 s ; la suite saas-kit repasse en 4 s
  (`ℹ tests 109 ℹ pass 109 ℹ fail 0`).
- **Le pare-feu applicatif bloque tout « -- », y compris dans du base64url.** `createWafMiddleware` lit « -- » comme
  un commentaire SQL. Preuve (Express 5, vraie requête) : `{"response":{"id":"abcDEF_x-y"}}` → 200,
  `{"response":{"id":"abc--DEF"}}` → 403. Une réponse WebAuthn (identifiant, attestation, signature en base64url) est
  donc bloquée au hasard (environ une cérémonie sur cinq dans les essais) ; les jetons d'invitation de
  `@astratra/entitlements` (32 octets en base64url) contiennent « -- » environ une fois sur cent : ce lien-là ne passe
  jamais derrière le pare-feu. Défaut de disponibilité, pas de sécurité ; non corrigé ici (le choix entre exempter
  certains champs et coder ces jetons en hexadécimal revient au responsable).

## Pistes non prouvées

- **Temps de réponse de `/auth/forgot-password`.** Pour une adresse connue, la route écrit le lien en base avant de
  répondre ; pour une adresse inconnue, non. L'écart vaut un aller-retour de base (quelques millisecondes) : mesurable
  en théorie, mais la route est derrière le limiteur de connexion (10 essais par 15 minutes et par adresse IP ou bloc
  IPv6 /56). Non mesuré de façon probante.
- **Lien de réinitialisation qui survit à un changement d'adresse.** `PATCH /users/:id { email }` ne retire pas les
  liens de réinitialisation en cours : un lien envoyé à l'ancienne adresse reste bon une heure. Il faut un admin qui
  change l'adresse et une ancienne boîte compromise ; pas d'essai écrit.
- **Origines WebAuthn de développement toujours permises.** `rpConfigForRequest` ajoute toujours
  `http://localhost:5173`, `:5174` et `:3000` aux origines permises, même en production : une cérémonie peut donc se
  faire pour l'identifiant de site `localhost`. Je n'ai pas trouvé d'usage qui donne un accès (une clé `localhost` ne
  se présente que sur le compte qui l'a enregistrée, déjà connecté) ; à restreindre par prudence.
- **Clé du limiteur par compte.** `createAccountLimiter` met l'adresse en minuscules sans retirer les espaces : si une
  application retrouve le compte après `trim()`, « a@b.c » et « a@b.c␠ » ont deux compteurs. saas-kit n'utilise pas
  ce limiteur et refuse ces adresses (`isEmail`) ; non prouvé sur une vraie route.
- **`/auth/reset-password` ne ferme pas les sessions côté serveur** (`serverSessions`). Le magasin de révocation suffit
  à refuser leurs jetons (vérifié par le constat 2) ; une ligne de session reste en base jusqu'à son échéance.

## Vérifié sain

- **Jetons (`security/src/jwt.js`)** : « none » n'existe pas, liste d'algorithmes obligatoire, confusion
  clé publique / secret HMAC refusée, signature retirée refusée, moitié ML-DSA ou ECDSA retirée d'un jeton composite
  refusée, « alg » substitué refusé, kid inconnu ou absent refusé, expiration et `nbf` lus. Preuve : `jwt.test.js` et
  `jwtPq.test.js` (« la signature ML-DSA retirée (seule la partie ECDSA reste) : refusé », « la signature ECDSA
  retirée… : refusé », « « alg » substitué par ES256… : refusé », « un kid inconnu, ou pas de kid du tout, est
  refusé ») verts sous Node 24.16 dans la suite `security` (610 essais passés).
- **Jeton émis dans le futur** échappant à « déconnecter partout » : refusé au-delà d'une minute
  (`jwtAuth.js`, `assertIssuedAt`), essais `jwtAuth.test.js` verts.
- **Clés d'accès** : réponse rejouée refusée (400), réponse d'un compte présentée pour un autre refusée (401), défi
  inventé refusé. Preuve : négatifs de `attaque-cles-acces.test.js` (vrai HTTP), verts.
- **Jeton de renouvellement rejoué après coup** : famille révoquée, 401. Preuve : `attaque-renouvellement-course.test.js`
  et `refreshTokens.test.js`, verts.
- **Lien de réinitialisation à usage unique** : le second usage est refusé (`consume` retire la ligne en la lisant ;
  le contrat demande qu'un vrai magasin le fasse d'un seul geste, comme `DELETE … RETURNING` dans le magasin SQLite des
  essais). Preuve : « a reset token sets the new password and can only be used once » dans `saas-kit.test.js`, vert ; réponse identique pour une adresse inconnue (« AN UNKNOWN ADDRESS GETS
  THE SAME ANSWER »), vert.
- **Limiteur** : compteur du magasin Redis écrit en un seul script Lua (`INCR` + `PEXPIRE`), magasin en mémoire sans
  attente entre lecture et écriture ; une adresse IPv6 compte pour son bloc /56, une IPv4 écrite en IPv6 compte comme
  l'IPv4 ; `trust proxy` désactivé par défaut dans saas-kit (un `X-Forwarded-For` du client n'est pas lu). Preuve :
  `rateLimit.test.js`, `rateLimiters.test.js` verts.
- **`collab`, lecture seule** : Hocuspocus 4.7.1 n'applique ni « sync step 2 » ni « update » d'une connexion en
  lecture seule (lu dans `@hocuspocus/server`, `readSyncMessage`), et `BroadcastStateless` venu d'un client est
  refusé ; essais `server.test.js` verts (`Tests: 41 passed`).
- **Multi-locataire** : `@astratra/entitlements` `createTenantScope` écrase le champ du locataire dans la requête et
  rend une requête qui ne trouve rien quand le locataire manque. saas-kit n'a pas de multi-locataire. Preuve :
  `tenantScope.test.js` vert (lu, non rejoué en HTTP).

## Pas essayé (et pourquoi)

- **Vérification humaine (`humanVerification.js`)** : lue (rejeu borné par un magasin, nom d'hôte, action, âge du
  défi), pas d'essai HTTP : il faut un faux service de vérification, et le temps de cette session a été donné aux
  constats prouvables.
- **Double authentification (TOTP, `trustedDevices.js`, `loginDevices.js`)** : aucune route de saas-kit ne les monte ;
  les attaquer demande d'écrire l'application qui les branche. Lues seulement (`afterStep` contre le rejeu, essais
  bornés par appareil, consommation atomique du secret).
- **Téléversements (`@astratra/core` `createUpload`)** : lus (limites par défaut, noms `__proto__` refusés, nom de
  fichier sans chemin, `detectFileType` d'après les premiers octets), pas d'essai d'attaque écrit.
- **Invitations (`@astratra/entitlements`)** : lues (jeton gardé en empreinte, acceptation atomique), pas d'essai HTTP.
- **`@astratra/testkit` et les autres packs exposés à Internet** : pas couverts, faute de temps.
- **Ancien défaut signalé sous Node 24** (`saas-kit.test.js` en échec sur `main`, fausses requêtes) : **non reproduit**
  dans cette session (Node 24.16.0 : suite saas-kit `109/109`). Rien n'a été changé pour lui.

## Contrôles finaux (branche, Node 24.16.0)

| Contrôle | Résultat |
| --- | --- |
| `pnpm --filter @astratra/security test` | `Tests: 2 skipped, 610 passed, 612 total` |
| `pnpm --filter @astratra/saas-kit test` | `ℹ tests 109 ℹ pass 109 ℹ fail 0` |
| `pnpm --filter @astratra/collab test` | `Tests: 41 passed, 41 total` |
| `pnpm typecheck` | sortie 0 |
| `eslint` sur les fichiers changés de cette session | aucune remarque |

## Résumé

7 constats prouvés et corrigés (6 de la première session, 1 nouveau : la révocation ignorée dès qu'une application
donne sa `verifySession`), plus un défaut des essais corrigé. Commits sur `revue-400-z13` : `aee973f`, `aafe2bf`,
`51d46cd`, `6cbc3da`, `45a1fa6`, `d129d92`, `80c068a`, `67d6218`, `73c5b83`, et celui de ce document. Reste : décider
du blocage « -- » du pare-feu, valider le changement de contrat de `verifySession`, couvrir la vérification humaine,
la double authentification, les téléversements, les invitations et `testkit` par des attaques HTTP ; rien n'est poussé
ni publié.
