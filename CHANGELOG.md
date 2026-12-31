# Changelog

Format inspiré de [Keep a Changelog](https://keepachangelog.com/en/1.1.0/).
Chaque package Astratra est versionné indépendamment.

## 2026-12-31 — `saas-kit` 3.2.3 (à publier)

### Corrigé
- **saas-kit** : juste après un nouveau mot de passe, la connexion était refusée jusqu'à la seconde suivante (« Invalid credentials »).
  Elle attend maintenant cette seconde, relit le compte, puis ouvre une session valable. Une connexion commencée avant la révocation reste
  refusée.

## 2026-12-31 — Revue de sécurité : vingt-quatre paquets

`security` 1.22.0, `native` 1.2.0, `privacy` 1.2.0, `wallet` 1.3.0, `testkit` 2.1.2, `mcp` 1.1.2, `ai` 2.4.1, `agent` 1.6.1, `conscience` 1.5.4,
`models` 1.3.2, `i18n-server` 1.1.1, `closure` 1.1.1, `voice` 1.2.1, `live` 1.3.1, `react` 1.1.1, `saas-kit` 3.2.2, `saas-kit-ui` 1.5.1,
`store-postgres` 1.2.2, `booking` 1.1.2, `ledger` 1.1.1, `repomap` 1.1.1, `web-search` 1.2.4, `client` 1.3.0 et `create-astratra-app` 1.15.1.

### Ajouté
- **security** : `isFamilyRevoked(familyId)`, facultatif, dans le magasin des jetons de renouvellement. À donner avec toute base partagée.
- **privacy** : `claim(id, fromStatuses, patch)`, facultatif, dans le magasin des effacements. À donner quand plusieurs processus le partagent.
- **native** : `clear()` sur le cache des médias et celui des images, à appeler à la déconnexion ; `mark()` et `save(tokens, { since })` sur la
  session. `save` rend `false` quand la session a été fermée entre-temps.
- **wallet** : `timeoutMs` pour les envois à Apple (20 s par défaut).
- **client** : `currentSubject`, facultatif, sur la file hors ligne et sur `createSessionClient`. À donner dès que deux comptes peuvent se
  servir du même appareil.

### Corrigé
- **client** : avec `currentSubject`, une action faite hors ligne attend la personne qui l'a faite et ne part qu'avec sa session ; une demande
  refusée après le départ de son auteur n'est plus renvoyée sous la session de la personne suivante.
- **native** : la même protection, sans rien régler (plancher `@astratra/client` relevé à `^1.3.0`). **saas-kit-ui** : un refus arrivé en
  retard pour l'ancienne session ne déconnecte plus la nouvelle.
- **security** : un jeton de renouvellement volé et renouvelé sans arrêt ne survit plus à « tout déconnecter » ni à un nouveau mot de passe. Deux
  inscriptions simultanées ne cassent plus la chaîne du journal scellé.
- **saas-kit** : une connexion ou un renouvellement commencés avant une révocation et finis après ne donnent plus de session. Plancher
  `@astratra/security` relevé à `^1.22.0`.
- **ai** : une réponse contenant un objet JSON jamais refermé, ou un appel d'outil à un rang démesuré, ne bloque plus le serveur. Les places d'un
  nom trouvé restent justes après un emoji (**models** aussi).
- **mcp** : un flux fait de milliers de lignes vides ne fige plus le processus.
- **live** : deux changements de mode rapprochés ne font plus sortir le son d'un appel confidentiel. Sans modèle local pour la langue, un message
  « fallback » le dit. Les minutes épuisées le restent après une panne de la base. La confirmation parlée lit toutes les écritures.
- **voice** : un Piper en panne ou une longue lecture annulée n'arrêtent plus le serveur ; la cadence d'un WAV est limitée (4 à 384 kHz).
- **native**, **react**, **saas-kit-ui** : une réponse partie avant la déconnexion ne rouvre plus la session. Un chemin « //hôte » n'envoie plus
  le jeton CSRF à un autre site. La page de connexion de `saas-kit-ui` arrive vide, et la déconnexion ferme aussi la session du serveur.
- **privacy** : le nettoyage des journaux lit le texte en une passe ; deux approbations simultanées ne lancent plus deux effacements ; un
  consentement reste au compte qui l'a donné.
- **ledger** : les marques de clôture sont réservées au grand livre ; une ligne pointée deux fois ne compte qu'une fois ; le rapprochement à une
  date passée est juste ; un report de lettrage par devise.
- **closure** : l'archive ne contient plus l'empreinte du mot de passe, ni le second facteur, quelle que soit l'écriture du champ.
- **conscience** : effacer une personne va jusqu'au bout au-delà de 10 000 éléments ; un essai qui a tourné reste compté dans le budget.
- **wallet** : un refus d'Apple est rendu tout de suite ; un mauvais réglage n'efface plus les inscriptions.
- **agent**, **ai**, **booking**, **conscience**, **ledger**, **store-postgres** : une base PostgreSQL qui redémarre n'arrête plus le processus.
- **web-search** : la description de recherche d'un site est lue sans retour en arrière ; les outils de `nativeTools` sont marqués `external`.
- **i18n-server** : une entité HTML hors limites ne fait plus échouer le contrôle des fuites de langue.
- **repomap** : un fichier trop imbriqué ne fait plus échouer la carte du dépôt.
- **testkit** : la garde des bases d'essai lit aussi `?host=` : une base hébergée ne passe plus pour locale.
- **create-astratra-app** : les écouteurs de notifications sont retirés après une déconnexion rapide ; versions demandées alignées.

## 2026-12-28 — `@astratra/saas-kit` 3.2.1 (à publier)

### Corrigé
- **saas-kit** : `createSaasApp` n'envoie plus `X-Powered-By: Express`. Seul un proxy qui retirait l'en-tête le cachait.

## 2026-12-28 — `@astratra/ai` 2.3.0 (à publier)

### Ajouté
- **ai** : `toolChoice: 'none'` dans une demande. Les outils restent déclarés, le modèle ne peut pas les appeler (Messages, Responses,
  Chat Completions, Gemini).

### Corrigé
- **ai** : le dernier tour de `runToolLoop` ne change plus ni la consigne ni les outils. Un modèle qui signe sa réflexion (Claude 5.6)
  refusait la conversation par un 400. `finalInstruction` est maintenant un message, et `turn` reçoit `toolChoice: 'none'`. Un `turn` qui
  ne le transmet pas garde un dernier essai sans outils.

## 2026-12-28 — `@astratra/security` 1.21.0, `@astratra/saas-kit` 3.2.0, `@astratra/prerender` 1.2.0 et `create-astratra-app` 1.15.0 (à publier)

### Ajouté
- **security**, **saas-kit** : `createSecurityHeadersMiddleware` (monté d'office par `createSaasApp`) et `createCorsMiddleware` (dont la réponse au preflight `OPTIONS` part avant les autres en-têtes) posent l'en-tête `X-Generator: Astratra` une seule fois sur chaque réponse HTTP, erreurs `404` et `500` comprises, sans numéro de version ni donnée, sans option de désactivation, sans remplacer un `X-Generator` non vide déjà posé par l'application et sans toucher une réponse déjà envoyée. Plancher `@astratra/security` de `saas-kit` relevé à `^1.21.0`.
- **prerender**, **create-astratra-app** : les pages HTML prérendues et `dist/_shell.html`, ainsi que le modèle web généré (`web/index.html`), portent `<meta name="generator" content="Astratra">` dans `<head>`, sans numéro de version et sans option de désactivation. Le prérendu lit l'en-tête comme un navigateur : un commentaire ou un script qui contient `<head>` ou `</head>` ne reçoit jamais la balise. Une balise `generator` déjà posée par l'application est gardée à côté, sauf si elle indique déjà `Humalis` ou `Astratra`. Types `index.d.ts` ajoutés à `prerender`.
- **create-astratra-app** : planchers `@astratra/notify` (`^1.4.0`) et `@astratra/client` (`^1.2.1`) des projets générés alignés sur l'espace de travail.

### Corrigé
- **prerender** : quand le navigateur ne démarre pas, le serveur de prévisualisation est fermé et le programme finit. Il restait ouvert sans fin.

## 2026-12-26 — `@astratra/notify` 1.4.0 (à publier)

### Ajouté
- **notify** : `createFcmTransport`, les notifications Android par Firebase (API HTTP v1). L'identifiant d'installation part
  dans `fid`, l'ancien jeton dans `token`. Seul `UNREGISTERED` rend un appareil pour suppression : un mauvais projet (404,
  `SENDER_ID_MISMATCH`) ou une panne n'efface personne.

### Corrigé
- **notify** : `createApnsTransport` ne rend plus un appareil pour suppression sur `BadDeviceToken` ni `DeviceTokenNotForTopic`. Apple répond la
  même chose pour tous les appareils quand la passerelle (essai ou production) ou le `topic` est mauvais : un mauvais réglage effaçait
  tout le monde. Ces réponses sont maintenant des échecs (400, avec leur `reason`) ; seul un 410 rend l'appareil.

## 2026-12-26 — `@astratra/security` 1.20.2 et `@astratra/client` 1.2.1 (à publier)

### Corrigé
- **security** : `createMongoSanitizeMiddleware` refuse par un 400 un corps imbriqué sur plus de 200 niveaux. Sans être connecté, un corps de moins de
  100 Ko débordait la pile et donnait une erreur 500.
- **security**, **client** : `isStrongPassword` et `createPasswordRules` comptent les lettres accentuées comme des lettres. « École 2026! » était refusé faute de
  majuscule, parce que seules A à Z étaient reconnues. Ce qui était accepté le reste.

## 2026-12-22 — `@astratra/payments` 1.3.0 (à publier)

### Ajouté
- **payments** : `@astratra/payments/stores`, les achats faits dans une application. `createAppleStore` (signature vérifiée par
  la bibliothèque officielle d'Apple, passée par l'appelant) et `createGoogleStore` (chaque achat relu par l'API de Google
  Play) rendent la même fiche : produit, référence unique, compte, sorte, état et fin. `assertOwner` refuse l'achat d'un
  autre ; un achat du bac à sable est refusé sans `allowTest` ; un magasin injoignable n'est pas un refus. Annonces d'Apple
  (V2) et de Google (Pub/Sub) comprises. Le certificat racine d'Apple est livré avec son empreinte. Aucun nouvel import dans
  le paquet. Essais d'attaque : autre chaîne de certificats, contenu retouché, sans signature, autre application, autre
  compte, autre produit, bac à sable, jeton inventé.

## 2026-12-21 — `@astratra/sso` 1.0.0 (nouveau, à publier)

### Ajouté
- **sso** : la connexion d'entreprise, dans un pack à part plutôt que dans `@astratra/security`. SAML et OIDC
  apportent sept bibliothèques (node-saml, xml-crypto, @xmldom/xmldom, xml2js, xml-encryption, openid-client, jose)
  et l'analyse de XML venu de l'extérieur : une application qui n'emploie de `security` que les jetons ou la CSRF ne
  doit pas les recevoir, et une faille d'une bibliothèque XML se corrige ici sans republier `security`.
  openid-client est de plus un module ES seul, chargé par `import()`.
  - `creerFournisseurSaml` : métadonnées SP, AuthnRequest liée à une transaction (cookie), vérification de la
    réponse par node-saml 5.2 (xml-crypto 6, certificats épinglés, KeyInfo jamais cru), puis contrôles stricts sur
    l'assertion signée : `InResponseTo` égal à la demande de ce navigateur, `Issuer`, `Audience`, `Recipient` et
    `NotOnOrAfter` d'une confirmation bearer, `Conditions` avec tolérance, `AuthnStatement`, `Status` Success,
    `Destination`. Refus de SHA-1 (que xml-crypto accepte encore), des assertions chiffrées, de plus d'une assertion
    dans tout le document, des DTD et entités ; anti-rejeu par un magasin injectable.
  - Bornes posées en flux avant toute analyse : taille, nœuds, attributs, espaces de noms en portée, profondeur. Un
    XML de 57 Ko aux 1 000 espaces de noms et 10 000 éléments est refusé en 0,4 ms (médiane).
  - `creerPartieOidc` : découverte, PKCE S256, `state` et `nonce` à usage unique liés au navigateur, échange du
    code et id_token vérifié par openid-client 6.9, signature JWKS toujours contrôlée (`enableNonRepudiationChecks`),
    adresse de retour jamais tirée de l'en-tête Host, secret client jamais rendu ni journalisé.
  - `creerFetchGarde` : le `fetch` par défaut de la partie OIDC, garde SSRF (https, adresses publiques résolues
    avant la connexion, aucune redirection suivie, délai et taille bornés) ; l'application peut imposer le sien.
  - Magasins de transactions et de rejeu, en mémoire (bornés) et Redis (SET NX EX, GETDEL).
  - Essais : 137 cas permis et d'attaque, plus `keycloak.reel.test.js`, qui rejoue le parcours complet (page de
    connexion, formulaire auto-posté, redirection) contre un vrai Keycloak 26.4, réponses signées par Keycloak.

## 2026-12-20 — `@astratra/flags` 1.1.1 (à publier)

### Corrigé
- **flags** : le paquet ne tournait pas dans un navigateur, alors que le README l'annonce. `fnv1a32` employait `Buffer`,
  qui n'existe que dans Node, et le fichier chargeait `node:fs/promises` dès le début. Le hachage passe par
  `TextEncoder` (mêmes octets UTF-8, donc les mêmes seaux : aucune personne ne change de variante) et le module de
  fichiers n'est chargé qu'à la lecture d'une `createFileSource`. Le champ `browser` du paquet le remplace par un module
  vide pour les outils de construction. Essai : `packages/flags/__tests__/navigateur.test.js` (chargement sans Node,
  hachages identiques à Node sur des clés accentuées, emoji et demi-caractères).

## 2026-12-17 — `@astratra/security` 1.20.1, `@astratra/saas-kit` 3.0.2 et `create-astratra-app` 1.14.3 (à publier)

### Sécurité
- **security** (faible) : les clés d'accès acceptaient `http://localhost:5173`, `:5174` et `:3000` même en production,
  et un serveur sans adresse réglée publiait `localhost` comme domaine. Ces adresses ne valent plus d'office que hors
  `NODE_ENV=production`. Sans adresse réglée, ou avec une adresse illisible, une erreur dit quoi régler.
  **À vérifier en montant de version** : une application de bureau, ou un essai lancé avec `NODE_ENV=production` sur
  `localhost`, écrit maintenant son adresse dans `allowedOrigins` ou `WEBAUTHN_ALLOWED_ORIGINS`.
- **saas-kit** (faible) : sans l'option `hashPassword`, la connexion refusée répondait tout de suite pour une adresse
  inconnue (0,7 ms au lieu de 88 ms) et disait ainsi quelles adresses ont un compte. Le compte leurre a toujours une
  empreinte, et tout refus attend d'avoir coûté autant qu'une vérification récente : cela couvre aussi les empreintes
  d'un autre genre et les comptes ouverts avec Google ou Apple. Une connexion réussie n'attend jamais.
- **create-astratra-app** : les projets générés demandent security 1.20.1, saas-kit 3.1.0 et payments 1.3.0.

## 2026-12-17 — `@astratra/live` 1.1.3 (à publier sans attendre)

### Sécurité
- **live** (critique) : n'importe qui pouvait arrêter le serveur, sans compte. `attachLive` n'écoutait pas l'événement
  « error » du client ni de la ligne : une trame interdite par la norme (non masquée, code inconnu, bit réservé) ou une
  ligne coupée net pendant l'authentification devenait une exception que personne n'attrape, et Node arrêtait le
  processus avec toutes les autres routes. La connexion étant ouverte avant d'être refusée, ni jeton ni bonne origine
  n'étaient nécessaires. Les deux événements sont maintenant entendus et signalés au `logger`
  (`CLIENT_SOCKET_ERROR`, `UPGRADE_SOCKET_ERROR`). Une personne partie pendant qu'on la vérifiait n'ouvre plus d'appel.
  **Toute application qui appelle `attachLive` doit passer à 1.1.3.** Essai :
  `packages/live/__tests__/attaque-trame-mal-formee.test.js` (vrai serveur dans un processus à part), 12 essais sur 13
  en échec avant la correction.

## 2026-12-12 — revue de sécurité avant Humalis 4.1.0 (à publier)

### Versions
`@astratra/security` 1.20.0 et `@astratra/agent` 1.6.0 attendent encore leur publication : leurs numéros ne
changent pas, les corrections partent avec elles. `@astratra/mcp` 1.1.0 et `@astratra/ai` 2.2.0 sont déjà publiés :
leurs corrections font `@astratra/mcp` **1.1.1** et `@astratra/ai` **2.2.1**, correctifs sans dépendance ajoutée ni
retirée. `create-astratra-app` 1.14.2 (pas encore publié, même numéro) demande `@astratra/ai` ^2.2.1 dans les projets
qu'il crée. À publier : security, mcp, ai, agent, puis create-astratra-app.

### Sécurité
- **security** (OAuth, moyenne) : un seul compte pouvait remplir le magasin des autorisations et priver tout le
  monde d'OAuth. Une autorisation révoquée gardait sa ligne jusqu'à la fin de sa durée (30 jours), et rien ne
  bornait le nombre d'autorisations d'une personne : en accordant, échangeant puis révoquant en boucle (trois
  requêtes par ligne, sous la limite par adresse), un compte amenait le magasin mémoire à sa capacité (« Magasin
  OAuth plein », erreur 500 pour toute nouvelle demande) et faisait grossir sans fin la table PostgreSQL. Une
  autorisation révoquée, retirée ou rejouée expire maintenant aussitôt (`purgeExpired` la retire), et une personne
  garde au plus `maxGrantsPerSubject` autorisations en cours (50 par défaut) : la plus ancienne est retirée quand
  elle en accorde une de plus. Essai : `packages/security/__tests__/attaque-oauth-magasin.test.js` (vrai serveur
  sur 127.0.0.1), en échec avant la correction.
- **security** (OAuth, faible) : un paramètre `state` contenant un octet nul faisait échouer l'écriture de la demande
  dans PostgreSQL (« unsupported Unicode escape sequence ») : la personne connectée recevait une erreur 500 au lieu
  d'un refus. `state` n'accepte plus que les caractères visibles de la RFC 6749 (VSCHAR, annexe A.5) ; le reste est
  refusé (`invalid_request`, 400) avant le magasin. Essai : `attaque-oauth-state.test.js` (mémoire, et un vrai
  PostgreSQL avec `SECURITY_TEST_DATABASE_URL`), en échec avant la correction.
- **security** (OAuth, faible) : le nom qu'un client se donne dans son document (`client_name`) arrivait tel quel à
  l'écran de consentement, caractères de contrôle et d'inversion du sens d'écriture compris (U+202E, isolats,
  largeur nulle, retours à la ligne) : il pouvait réécrire à l'écran la phrase qui l'entoure. Un tel nom est
  maintenant écarté, par le lecteur de documents et par le serveur d'autorisation (donc aussi pour un `readClient`
  fourni par l'application) : le client reste montré par son hôte. Essais : `attaque-oauth-nom-client.test.js`,
  `oauthClientMetadata.test.js`, en échec avant la correction.
- **security** (chiffrement de champs, faible) : une valeur vide chiffrée par `createFieldCipher` ne se relisait
  pas (« malformed payload ») : le champ devenait illisible. Le chiffré vide est maintenant accepté, au format v2
  et à l'ancien format ; l'étiquette, la clé et le contexte restent vérifiés. Essai : `encryptionV2.test.js`
  (« la valeur vide »), en échec avant la correction.
- **mcp** 1.1.1 (en-têtes miroirs, moyenne) : le serveur acceptait un en-tête `Mcp-Param-*` qui ne disait pas la
  valeur du corps : un entier écrit `0x10`, `16.0`, `1.6e1`, `+16` ou `016` pour un corps à 16, deux lignes du même
  en-tête (recollées en « a, b »), ou un en-tête sans l'argument dans le corps. Une passerelle qui filtre sur ces
  en-têtes sans lire le corps pouvait donc être contournée. La valeur décodée doit maintenant être l'écriture exacte
  de la valeur du corps, du type annoncé par le schéma ; un en-tête `Mcp-*` envoyé deux fois, ou sans valeur dans le
  corps, est refusé (`-32020`, 400). Essai : `packages/mcp/__tests__/attaque-entetes-miroirs.test.js` (vrai
  serveur, requêtes écrites à la main), en échec avant la correction.
- **mcp** 1.1.1 (sessions de la norme 2025-11-25, faible) : une session n'était pas liée à la personne qui l'avait
  ouverte. Avec un jeton valable d'une autre personne et l'identifiant de session, on s'en servait (l'outil gardait
  les droits du jeton présenté) et on la fermait (`DELETE`). Quand `auth` est réglé, la session appartient
  maintenant au `subject` (sinon `sub`) du jeton qui l'a ouverte ; pour une autre personne elle répond 404, comme
  une session inconnue. Essai : `attaque-session-autre-personne.test.js`, en échec avant la correction.
- **mcp** 1.1.1 (client, demandes d'entrée, faible) : le client transmettait à l'application (`onInputRequired`) toute
  demande d'entrée d'un serveur, même d'une sorte qu'il n'avait pas annoncée : génération par son modèle
  (`sampling/createMessage`), liste de ses dossiers (`roots/list`), adresse à ouvrir (elicitation en mode `url`),
  méthode inconnue. Une telle demande est maintenant refusée (`InvalidRequest`) sans arriver à l'application, ni
  être rendue à l'appelant. Essai : `attaque-demandes-entree.test.js` (vrai serveur malveillant), en échec avant
  la correction.
- **mcp** 1.1.1 (client, cache, moyenne) : le cache du client (`ttlMs`) ne tenait pas compte de l'identité. Quand le
  jeton vient d'une fonction (`token: () => …`), un même client peut parler pour plusieurs personnes : la lecture
  privée faite pour l'une (`resources/read`, `cacheScope: "private"`) était rendue à l'autre, sans requête. Le cache
  est maintenant rangé par jeton (empreinte SHA-256, en mémoire seulement) ; le jeton est tiré une seule fois par
  requête et part avec elle. Un jeton fixe garde un cache unique. Essai : `attaque-cache-identites.test.js`, en
  échec avant la correction.
- **mcp** 1.1.1 (client, découverte RFC 9728, moyenne) : `discoverProtectedResourceMetadata` lisait l'adresse
  `resource_metadata` dictée par le serveur MCP quelle que soit son origine (lecture d'une adresse du réseau ou de
  la machine du client), et acceptait un document nommant une autre ressource : le client demandait alors un jeton
  pour cette autre ressource et l'envoyait au serveur malveillant. L'adresse reçue du serveur doit maintenant être
  sur son origine (celle donnée par l'application, `resourceMetadataUrl`, reste libre) et `resource` doit couvrir
  le serveur (RFC 9728 §3.3 : même origine, même chemin ou chemin parent). Le message d'un émetteur différent ne
  recopie plus la réponse reçue. Essai : `attaque-decouverte-ressource.test.js`, en échec avant la correction.
- **ai** 2.2.1 (formats Anthropic Messages et OpenAI Responses, faible) : le message d'une erreur annoncée par le service
  (« The AI service reported an error (…) ») recopiait le `type` ou le `code` choisi par le service, jusqu'à 64
  caractères ou sans limite. Un service ou un relais qui renvoie en écho la clé reçue la faisait entrer dans le
  message, donc dans les journaux de l'application. Seul un code court en minuscules et soulignés
  (`rate_limit_error`) y figure maintenant ; le statut reste réglé par le code. Essai :
  `packages/ai/__tests__/attaque-erreur-du-service.test.js` (vrai serveur), en échec avant la correction.
- **ai** 2.2.1 (garde-fous, faible) : un bloc de clé privée sans sa ligne de fin (« -----END … ») n'était pas reconnu :
  son corps partait, en flux comme dans la réponse entière. Un texte lu par le modèle pouvait donc lui faire écrire
  la clé « sans la dernière ligne ». L'en-tête suivi d'au moins une ligne en base64 est maintenant une clé privée ;
  une phrase qui cite seulement l'en-tête n'est pas touchée. Essai : `attaque-cle-privee-sans-fin.test.js`, en
  échec avant la correction.
- **agent** 1.6.0 (budget, moyenne) : un service (ou un relais) qui annonce 0 jeton pour une vraie requête ou une vraie
  réponse laissait le coût à zéro : le plafond en euros (`maxCost`) et en jetons (`maxTokens`) ne s'atteignait
  jamais, et la tâche ne s'arrêtait qu'au plafond de tours. `usageOf` estime maintenant un compte nul impossible
  (une requête non vide, une réponse qui porte un texte ou un appel d'outil) ; un coût annoncé par le service reste
  pris. Essai : `packages/agent/test/attaque-usage-nul.test.js` (vrai service HTTP), en échec avant la correction.

### Essais
Chaque correction a son essai d'attaque, en échec avant elle, contre un vrai serveur HTTP sur 127.0.0.1 (et un vrai
PostgreSQL avec `SECURITY_TEST_DATABASE_URL` pour `state`) : `packages/security/__tests__/attaque-oauth-*.test.js`,
`packages/mcp/__tests__/attaque-{entetes-miroirs,session-autre-personne,demandes-entree,cache-identites,decouverte-ressource}.test.js`,
`packages/ai/__tests__/attaque-{erreur-du-service,cle-privee-sans-fin}.test.js`,
`packages/agent/test/attaque-usage-nul.test.js`. Les 34 mutations de `mcp` restent toutes tuées.

## 2026-12-11 — `@astratra/tooling` 1.7.2, `@astratra/testkit` 2.1.1, `create-astratra-app` 1.14.2 (à publier) : aucun argument par un shell

### Versions
Correctifs, sans dépendance ajoutée ni retirée. Aucun paquet d'Astratra ne demandait `cross-spawn` ni `zod`
directement (`cross-spawn` venait de Jest, ESLint et Expo, `zod` 3 d'Expo, dépendance paire de native-ui ; tous deux
réglés dans le verrou, voir l'entrée suivante). Ce qui jouait le rôle de `cross-spawn` dans Astratra, lancer
`npm.cmd` sous Windows, passe maintenant sans shell.

### Sécurité
- **tooling** : `runProcess` ne passe plus aucun argument par `cmd.exe`. Sous Windows, `npm`, `npx`, `pnpm` et
  `yarn` (des fichiers `.cmd`) sont lancés par Node avec leur script JavaScript (`npm_execpath`, ou `npm-cli.js` à
  côté de `node.exe`) ; avant, les arguments passaient par `cmd.exe` avec des guillemets maison, qui ne
  neutralisaient pas `%VAR%`. Tout autre `.cmd` ou `.bat`, ou un outil sans script trouvé, est refusé (code 127,
  raison dans `stderr`) sans rien lancer. Nouvelles options `platform` et `execPath` ; `windowsCommand` typé.
  `runShellCommand` reste un shell voulu : il ne reçoit que `npm test`, `npm audit --json` et les commandes que le
  projet écrit lui-même dans ses étapes de déploiement.
- **testkit** : `runMutations` lançait la commande par le shell sous Windows, arguments non protégés. Elle est
  lancée sans shell partout, avec la même règle que tooling pour npm, npx, pnpm et yarn ; option `platform`.
- **create-astratra-app** : le `scripts/dev.js` généré lançait `npm.cmd` sans shell, ce que Node refuse depuis
  20.12 : `npm run dev` échouait sous Windows. Il lance le script de npm (`npm_execpath`) avec Node, sans shell,
  et dit clairement de passer par `npm run dev` sinon.
  Le projet généré demande aussi `@astratra/security` ^1.20.0 (il demandait encore ^1.18.3 depuis la 1.20.0 :
  trois essais du générateur échouaient).

### Essais
Essais négatifs : des arguments piégés (guillemets, `&`, `;`, `|`, `&&`, `%PATH%`, `!PATH!`, `^&`, `$()`, accents
graves) arrivent au programme octet pour octet et un fichier témoin, qu'un shell créerait (essai témoin à
l'appui), n'apparaît jamais : `tooling/__tests__/processRunnerNoShell.test.js`, `testkit/test/security-runtime.test.js`,
et pour create-astratra-app un faux npm rangé dans un dossier au nom piégé. Remettre `shell: true` fait tomber
ces essais.

## 2026-12-11 — Failles des dépendances du dépôt (aucune version de paquet)

### Versions
Aucune : seules des dépendances de développement (`devDependencies`), le verrou et les forçages de
`pnpm-workspace.yaml` changent. Les `dependencies` et `peerDependencies` publiées restent les mêmes : rien à
republier pour ce changement.

### Sécurité
`pnpm audit` passe de 2 critiques, 10 hautes, 11 moyennes et 2 faibles à 0 critique, 0 haute, 5 moyennes et
0 faible.
- **mongodb** : pilote 7.9 ou plus partout (redirection SRV hors du domaine, réponses d'autres utilisateurs
  après un délai dépassé, OIDC hors `ALLOWED_HOSTS`). Le dépôt passe de `mongodb` 6 à `^7.9.0` (aucun correctif
  en 6.x pour la redirection SRV) ; `mongoose` `^9.13.0` (qui prend `mongodb` ~7.9) dans booking, collab,
  conscience et store-mongo ; `mongodb-memory-server-core` forcé sur `mongodb` `^7.9.0` (il fixe ~7.5.0).
- **mongoose** 9.13 : `sanitizeProjection` et `sanitizeFilter` contournables avant 9.12.2.
- Forçages limités aux versions touchées : `cross-spawn` 7.1.1 (injections sous Windows, par Jest, ESLint et
  Expo), `ws` 7.5.14 et 8.23.0 (pong sans limite), `engine.io` 6.6.13 (par promptfoo), `@expo/cli` 57.0.35 (dans
  la plage d'expo 57, sans zod 3), `@hono/node-server` 2.1.6, `terser` 5.51.3, `node-forge` 1.4.4,
  `minimatch` 11.0.10. `ws` `^8.23.0` dans le dépôt et dans collab.

### Essais
Les essais d'intégration MongoDB de credentials et resilience donnent `os` au pilote 7 (`runtimeAdapters`),
comme ceux de store-mongo : sans lui la connexion n'aboutit pas sous Jest. Réussis : booking, collab,
store-mongo, credentials, resilience et conscience sur un vrai MongoDB 8.2 (jeu de réplicas à un nœud),
native-ui, tooling, ai, security et agent (avec leur PostgreSQL) ; lint et types.

### Reste
Les 5 moyennes de `glob` (10 et 13) et `minimatch` (9 et 10), venues de Jest et d'`@expo/fingerprint` : le
correctif n'existe qu'en `glob` 14, une version majeure que ces outils ne demandent pas.

## 2026-12-10 — `@astratra/security` 1.20.0, `@astratra/agent` 1.6.0 (à publier)

### Versions
`@astratra/security` 1.20.0 et `@astratra/agent` 1.6.0 : ajouts rétrocompatibles, aucune dépendance ajoutée. À publier : security, puis agent.

### Ajouté
- **security** : `revokeSubject(sujet)` sur le serveur d'autorisation OAuth retire d'un coup toutes les autorisations
  d'une personne pour cet émetteur (toutes ses sessions, codes pas encore échangés compris) et rend leur nombre ; à
  appeler quand elle se déconnecte partout ou supprime son compte. Les autorisations des autres restent. Chaque
  retrait passe par la version de la ligne, sur les magasins mémoire et PostgreSQL.
- **agent** : option `closeOnFailure` de `createApprovalQueue` (`true` ou `({ action, error }) => boolean`) : une
  exécution approuvée qui échoue close la demande (`rejected`, avec `reason` et `refusal`) au lieu de la remettre en
  attente ; l'erreur relancée porte `closed: true`. Nouvelle transition `close()` des magasins mémoire, SQLite et
  PostgreSQL, en une seule instruction (seulement par celui qui a réservé, seulement avant l'exécution) ; un magasin
  sans elle est remis en attente puis refusé.

### Corrigé
- **agent** : le magasin PostgreSQL redécodait comme du JSON une valeur `jsonb` déjà décodée par le pilote : un
  résultat qui n'est qu'un texte (« Soleil 24° ») faisait échouer la décision. Les colonnes JSON sont maintenant relues
  en texte (`::text`) puis décodées une seule fois (accords et état du planificateur).

### Essais
`packages/security/__tests__/oauth.test.js` : `revokeSubject` sur mémoire, `pg-mem` et un vrai PostgreSQL
(`SECURITY_TEST_DATABASE_URL`, base finissant par `_test`). `packages/agent/test/accords-echec-clos.test.js` :
`closeOnFailure` et le résultat texte sur mémoire, SQLite et un vrai PostgreSQL (`AGENT_TEST_DATABASE_URL`), en
échec avant le code.

## 2026-12-09 — `@astratra/security` 1.19.0

- Serveur d'autorisation OAuth pour agents MCP publics. Métadonnées RFC 8414,
  Authorization Code avec PKCE S256, ressource et état obligatoires, émetteur
  dans le retour, consentement fourni par l'application et lié à la session.
- Lecture HTTPS des documents de métadonnées client, contrôle des adresses
  résolues, refus des redirections, limites de taille, de durée et de cache.
- Jetons d'accès par audience, rotation et révocation de la famille en cas
  de réutilisation, retrait des accords par la personne et vérification MCP.
- Magasins mémoire et PostgreSQL injectables. Aucun ajout de dépendance.

## 2026-12-08 — `@astratra/mcp` 1.1.0 (à publier) : norme MCP 2026-07-28 sans état, MRTR, cache, OpenTelemetry et autorisation OAuth 2.1

### Versions
`@astratra/mcp` 1.1.0 (mineure rétrocompatible : client et serveur parlent **2026-07-28** par défaut et négocient encore automatiquement avec **2025-11-25** à **2024-10-07** dans les deux sens ; toutes les fonctions publiques existantes gardent leur signature, `LATEST_PROTOCOL_VERSION` passe à `'2026-07-28'`). Aucune dépendance ajoutée.

### Ajouté
- **Protocole MCP 2026-07-28 sans état** : plus de poignée de main `initialize` ni de session `Mcp-Session-Id` ; métadonnées par requête dans `params._meta` (`io.modelcontextprotocol/protocolVersion`, `io.modelcontextprotocol/clientCapabilities`, `io.modelcontextprotocol/clientInfo`, `io.modelcontextprotocol/logLevel`), `io.modelcontextprotocol/serverInfo` dans `result._meta`, champ `resultType` (`"complete"`, `"input_required"`, `"task"`) sur toutes les réponses.
- **`server/discover`** : méthode obligatoire côté serveur (versions prises en charge, capacités, instructions, `ttlMs`, `cacheScope`, `serverInfo`) et `client.discover()` côté client.
- **Codes d'erreur MCP 2026-07-28** : `ErrorCode.HeaderMismatch` (`-32020`), `ErrorCode.MissingRequiredClientCapability` (`-32021`), `ErrorCode.UnsupportedProtocolVersion` (`-32022`), avec statuts HTTP conformes (`400` pour les erreurs de protocole/en-têtes/`_meta`, `404` pour `-32601`).
- **Négociation double ère (2026-07-28 ↔ 2025-11-25)** : le client sonde `server/discover` puis se replie sur `initialize` face à un serveur plus ancien (options `protocolVersion` et `legacy`) ; le serveur sert les deux ères simultanément sur le même point de terminaison (`supportedVersions` et `legacy: false` pour un serveur 2026-07-28 strict).
- **Allers-retours MRTR (`input_required`)** : `inputRequests`, `requestState` et `inputResponses` sur les outils et requêtes ; contrôle côté serveur des capacités déclarées par le client (`-32021`) ; boucle bornée côté client (`onInputRequired`, `maxInputRounds` à 5 par défaut, nouvel identifiant JSON-RPC par tour). Les fonctions dépréciées (Roots, Sampling, Logging par `logLevel`) restent acceptées sans être mises en avant ; `ping` répond `-32601` en 2026-07-28 et reste servi en 2025-11-25.
- **Cache, OpenTelemetry et tâches** : indices `ttlMs` et `cacheScope` (`"public"` / `"private"`) sur les listes/lectures et `server/discover`, cache client avec `clearCache()` et invalidation sur notifications de changement ; propagation et validation W3C (`traceparent`, `tracestate`, `baggage`) dans `_meta` et `extra.traceContext` ; extension `io.modelcontextprotocol/tasks` (`resultType: "task"`, `client.getTask`, `updateTask`, `cancelTask`).
- **En-têtes Streamable HTTP 2026-07-28** : `MCP-Protocol-Version`, `Mcp-Method`, `Mcp-Name`, et `Mcp-Param-*` (`x-mcp-header` avec encodage/décodage sentinelle `=?base64?...?=` et filtrage des schémas `x-mcp-header` invalides côté client) ; suppression de la reprise de flux SSE (`Last-Event-ID`) et des lots JSON-RPC en 2026-07-28.
- **Autorisation OAuth 2.1 (HTTP)** :
  - côté serveur (`createStreamableHttpHandler({ auth })`) : publication des métadonnées de ressource protégée RFC 9728 (`GET /.well-known/oauth-protected-resource…`), vérification du jeton confiée à `verifyToken(token, req)`, contrôle de l'expiration (`exp` / `expiresAt`), de l'audience (`audience` / `aud`), des portées (`requiredScopes`), refus `401` avec `WWW-Authenticate: Bearer resource_metadata="…"` et `403` avec `error="insufficient_scope"`, contexte transmis dans `extra.auth` ;
  - côté client : option `token` (chaîne ou fonction asynchrone) sur `createStreamableHttpClientTransport`, découverte RFC 9728 (`discoverProtectedResourceMetadata`, `parseWwwAuthenticate`), découverte RFC 8414 / OIDC (`discoverAuthorizationServerMetadata` avec contrôle strict d'`issuer` et exigence PKCE `S256`), `createPkceChallenge`, `canonicalResourceUri`, `buildAuthorizationUrl` (RFC 8707 + CIMD) et `validateAuthorizationResponse` (RFC 9207 §2.4).

### Essais
`packages/mcp/__tests__/mcp-2026-07-28.test.js` (11) et `packages/mcp/__tests__/attaque-2026-07-28.test.js` (9), en échec avant le code : cœur sans état, `server/discover`, `_meta`, cache `ttlMs`/`cacheScope`, OpenTelemetry, MRTR `input_required` et capacité manquante `-32021`, extension `tasks`, en-têtes miroirs + base64 + `x-mcp-header`, SSE sans session, négociation 2026-07-28 ↔ 2025-11-25 sur mémoire/stdio/HTTP, OAuth 2.1 complet ; attaques : version inconnue `-32022`, `_meta` absent ou mal formé `-32602`, désaccords d'en-têtes `-32020`, lot JSON-RPC refusé, `Origin` étranger `403`, requête géante `413`, délai `504`, jeton absent/mal formé/rejeté/autre audience/expiré `401`, portée insuffisante `403`, confusions d'`issuer` RFC 8414 et RFC 9207, absence de PKCE `S256`, boucle `input_required` sans fin, `resultType` inconnu, `x-mcp-header` piégé, métadonnées hostiles, sûreté de toutes les regex. 34 mutations (`scripts/verify-mcp-mutations.cjs`), toutes tuées.

## 2026-12-08 — `@astratra/ai` 2.2.0, `create-astratra-app` 1.14.1 (à publier) : le compte exact des jetons dans la réponse détaillée

### Versions
`@astratra/ai` 2.2.0 (ajout ; rien ne change sans `detailed`, ni dans le retour des `ask…Model` sans `io.usage`). `create-astratra-app` 1.14.1 : les projets créés demandent `@astratra/ai` ^2.2.0. À publier : ai, puis create-astratra-app.

### Ajouté
- **`usage: { inputTokens, outputTokens }`** dans la réponse d'un fournisseur `detailed: true`, donc dans celle du routeur (le compte du modèle qui a répondu, secours et masqueur compris), en flux comme sans flux, sur les quatre formats : OpenAI et les serveurs qui le parlent (llama.cpp, Ollama, vLLM : `prompt_tokens`, `completion_tokens`), Responses (`input_tokens`, `output_tokens`, dans l'événement final en flux), Anthropic Messages (entrée cache compris : `input_tokens` + `cache_creation_input_tokens` + `cache_read_input_tokens` ; en flux, `message_start` puis les valeurs cumulées de `message_delta`), Gemini (entrée `promptTokenCount` + `toolUsePromptTokenCount`, sortie `candidatesTokenCount` + `thoughtsTokenCount`, la réflexion étant facturée en sortie ; en flux, le dernier `usageMetadata`). Formats vérifiés dans la documentation actuelle de chaque service. `usageOf` de `@astratra/agent` le lit déjà : le budget en jetons ou en euros devient exact au lieu d'être estimé.
- **Absent** quand le service ne le donne pas, ou le donne mal formé : compte négatif, en texte, fractionnaire, au delà des entiers sûrs, somme qui déborde, partie facultative mal formée. Jamais un compte inventé.
- **`streamUsage: true`** (`createOpenAICompatibleProvider`, ou `target.streamUsage` d'`askChatModel`) : demande le compte aussi en flux (`stream_options: { include_usage: true }`, seulement sur une requête en flux). Sans l'option, la requête ne change pas ; un usage envoyé quand même dans le flux (dernier morceau, avec ou sans `choices`) est lu.
- **`io.usage: true`** sur `askChatModel`, `askAnthropicModel`, `askResponsesModel`, `askGeminiModel` : le même `usage` dans leur retour. Type `TokenUsage`.
- `createConfiguredRouter` : le compte est dans `value.usage` ; son champ `usage` du dessus reste le type d'usage choisi.

### Changé
- La réponse détaillée porte `usage` quand le service le donne : deux essais qui comparaient exactement cette réponse (corps de service avec usage) l'attendent maintenant.

### Essais
`packages/ai/__tests__/usage-jetons.test.js` (22), contre de faux serveurs HTTP qui rejouent les corps et flux documentés : chaque format sans flux et en flux, llama-server (usage et `timings`, dernier morceau avec ou sans choix), cache Anthropic, `message_delta` à entrée cumulée ou nulle, réflexion et invites d'outils de Gemini, appel d'outil, `streamUsage` (envoyé seulement en flux), rien de nouveau par défaut, `ask…Model` inchangés sans `io.usage`, routeur avec secours et masqueur ; attaques : comptes négatifs, texte, fraction, `null`, booléen, objet, liste, 1e300, 2^53, `1e400` hors JSON, champ manquant, somme au delà des entiers sûrs, partie facultative mal formée, usage géant mais sûr (passé tel quel). `configuredRouter.test.js` : le compte dans `value.usage`. Tous en échec avant le code ; quatorze mutations de la lecture, toutes attrapées (la quatorzième par l'essai ajouté pour elle).

## 2026-12-08 — `@astratra/agent` 1.5.0 (à publier) : un magasin d'accords SQLite, des réglages fins pour `createAgent`

### Versions
`@astratra/agent` 1.5.0 (ajouts et options ; rien ne change par défaut, sauf pour un compte de jetons mal formé, voir « Corrigé »). À publier après `@astratra/ai` 2.2.0 (le compte exact en dépend ; l'agent marche aussi avec un `ai` plus ancien, en estimant). Relevé en servant des agents depuis un serveur seul (SQLite) avec de petits modèles locaux.

### Ajouté
- **Magasin d'accords SQLite** : `createSqliteApprovalStore(db, { table?, createTable? })` et `sqliteApprovalSchema({ table })`, à côté de `createMemoryApprovalStore` et `createPostgresApprovalStore`. `db` est une base `node:sqlite` (`DatabaseSync`) ou un objet `query(sql, params)` à paramètres `$1…` (l'enveloppe d'une application). Chaque transition (réserver, finir, revenir, refuser, expirer) est un seul `UPDATE … RETURNING` conditionnel : une seule décision gagne, même entre plusieurs connexions, fils ou processus sur le même fichier ; un accord expiré ne se décide plus. `purgeExpired(avant)` supprime les accords expirés avant une date. La table est créée si elle manque (sauf `createTable: false`). Aucune dépendance ; demande un Node avec `node:sqlite`.
- **`createAgent({ plan: false })`** : l'outil interne `update_plan` n'est plus proposé au modèle (un petit modèle local s'y perdait) ; `task.plan` reste vide et le nom revient à l'application. Par défaut (`plan` absent ou `true`), comme avant.
- **Compte exact des jetons** : un `turn` qui rend la réponse d'un fournisseur `@astratra/ai` 2.2.0 en `detailed: true` donne à `usageOf` le compte annoncé par le service, et le budget en jetons ou en euros devient exact (rien à changer dans l'agent : `usageOf` lisait déjà `usage.inputTokens`).
- **`createAgent({ guards, maskInput: false })`** : la question et l'historique arrivent tels quels au modèle et aux outils (pas de jeton, pas de `task.maskedQuestion`). Les autres garde-fous restent : résultats d'outils masqués et encadrés, actions retenues après une injection, réponse vérifiée ; les données personnelles des messages de la personne peuvent revenir dans la réponse, toute autre reste une fuite. Par défaut, la question est masquée comme avant.

### Corrigé
- **`usageOf` : un compte géant faussait le total.** Un compte de jetons n'était refusé que s'il était négatif ou non fini : 1e308 passait, deux tours faisaient `Infinity`, que l'enregistrement de la tâche en JSON change en `null` (le total repartait de zéro). Un compte de jetons doit maintenant être un entier sûr (sinon il est estimé, comme un compte absent) ; un `cost` annoncé au delà de 2^53 est recalculé d'après les prix, et tout coût est borné à 2^53. Rien ne change pour un compte bien formé.

### Essais
`packages/agent/test/usage-routeur.test.js` (5) : du faux service au budget par le routeur de `@astratra/ai` (format OpenAI, puis Messages avec cache : arrêt au plafond en euros au jeton près), service sans usage (estimation comme avant), comptes fractionnaires, géants, non finis ou en texte, coût hors bornes, comptes absurdes sur plusieurs tours (total fini, qui survit à l'enregistrement) ; les deux derniers en échec avant la correction.

`packages/agent/test/approvals.test.js` : tout le contrat de la file d'accords tourne maintenant sur trois magasins (mémoire, `node:sqlite` direct, SQLite derrière `query()`). `attaque-accords-sqlite.test.js` (10) : vingt accords simultanés depuis deux connexions sur le même fichier (une seule exécution), accord et refus simultanés, huit fils d'exécution qui réservent quarante accords au même instant (un gagnant chacun), accord expiré (ni accord ni refus, balayé une fois, nettoyé seulement avant la date), décision rejouée (finir deux fois, revenir à la place d'un autre), valeurs piégées (guillemets, SQL, JSON hostile), doublon, nom de table, limite mal formée, base qui rend des `BigInt`. `options-agent.test.js` (7) : `update_plan` absent de la requête, appel inventé sans effet, nom laissé à l'application ; question non masquée jusqu'aux outils, garde-fous restants (page piégée encadrée, écriture retenue, fuite d'une autre adresse bloquée), reprise après confirmation. Tous en échec avant le code ; huit mutations des conditions SQL du magasin, toutes attrapées.

## 2026-12-07 — `create-astratra-app` 1.14.0 (à publier) : les projets créés demandent `@astratra/ai` 2.1.0 et `@astratra/security` 1.18.3

### Versions
`create-astratra-app` 1.14.0. À publier après `@astratra/security` 1.18.3 et `@astratra/ai` 2.1.0.

### Modifié
- Le `package.json` des projets créés demande `@astratra/ai` ^2.1.0 (formats Anthropic Messages et OpenAI Responses) et `@astratra/security` ^1.18.3 (les valeurs chiffrées par une ancienne version restent lisibles après la mise à jour). Ses trois essais de versions, en échec depuis la montée de security en 1.18.2 et 1.18.3, repassent.

## 2026-12-07 — `@astratra/ai` 2.1.0 (à publier) : les formats Anthropic Messages et OpenAI Responses, et ce qu'une route d'IA en production demandait

### Versions
`@astratra/ai` 2.1.0 (ajouts, aucun changement de comportement pour les adaptateurs existants).

### Ajouté
- **Anthropic Messages** (`POST /v1/messages`) : `askAnthropicModel`, `createAnthropicProvider`, `toAnthropicMessages`. Texte, réponse au fil de l'eau (`message_start`, `content_block_delta`… jusqu'à `message_stop`, `ping` compris), appels d'outils (`tool_use` / `tool_result`, résultats groupés dans le message qui suit les appels, `is_error` pour un résultat `{ error }`), image en base64, sortie structurée (`output_config.format`), outil `strict`, réflexion jamais montrée mais rendue avec le premier appel (`thinkingBlocks`) pour repartir au tour suivant. Clé dans `x-api-key`, `anthropic-version` à `2026-10-21` par défaut (la plus récente) ; cette version refuse `temperature`, qui ne part alors jamais ; l'option `version` en choisit une autre (`2023-06-01` pour garder une température choisie). Adresse d'Anthropic par défaut, ou celle d'un serveur compatible.
- **OpenAI Responses et Open Responses** (`POST /v1/responses`) : `askResponsesModel`, `createResponsesProvider`, `toResponsesInput`. Toujours sans état (toute la conversation dans `input`, jamais `previous_response_id` ni `conversation`, même passés dans `extra`), `store: false` par défaut ; outils définis à plat avec `strict` explicite ; sortie structurée par `text.format` ; `function_call` / `function_call_output` rattachés par `call_id` ; flux assemblé même quand l'événement final ne porte pas la sortie (serveurs locaux). Sans `getKey`, aucune clé n'est envoyée (LM Studio, Ollama).
- **Requête** : `responseFormat: { schema, name?, description?, strict? }` pour ces deux formats.
- **Modèle qui raisonne** (trouvé contre un vrai Ollama 0.31 : réflexion seule, aucun `output_text`, `completed` avec les jetons de sortie au plafond) : une fin sans texte ni appel d'outil n'est jamais rendue comme une réponse, même en `detailed` ; `AI_ANSWER_CUT` quand la limite de sortie est atteinte (`max_tokens`, `incomplete`, ou jetons au plafond), `AI_EMPTY_ANSWER` sinon, statut 422 (le routeur passe au modèle suivant, le disjoncteur ne s'ouvre pas). Un texte arrivé au plafond de jetons est marqué `cut`. Les adaptateurs existants (format OpenAI, Gemini) gardent leur comportement : une réponse vide y reste un 502.
- **Lecture bornée** des deux formats : `maxResponseBytes` (16 Mio par défaut) et `maxEventBytes` (par défaut la même valeur : l'événement final d'un flux recopie toute la sortie, réflexion comprise ; plus bas pour couper plus tôt une ligne sans fin) comptés pendant la lecture ; la limite de temps coupe aussi la lecture du corps et relâche la connexion. Réponse trop grande, illisible, flux fini sans son événement final ou erreur annoncée dans le flux : une erreur à statut 5xx (une panne pour `isProviderOutage`), avec un code stable ; une surcharge Anthropic vaut 529, une limite annoncée 429. Même règle que les autres adaptateurs, écrite dans le README : un 429 met le modèle au repos par le routeur sans ouvrir le disjoncteur ; un 529, un 5xx, un délai ou une erreur de lecture sont des pannes pour le disjoncteur.

### Ajouté pour une route d'IA en production (relevé en servant une route réelle)
- **Service sans clé** (llama.cpp, Ollama) : `createOpenAICompatibleProvider` sans `getKey` est pris et n'envoie aucun en-tête de clé ; `optionalKey: true` prend aussi un fournisseur dont la clé est lue vide (les quatre adaptateurs).
- **Température et longueur laissées au service** : `temperature` et `maxTokens` à `null` (requête, ou options du fournisseur) n'envoient rien (format OpenAI, Gemini, Responses ; `max_tokens` reste obligatoire chez Messages).
- **Délai de première réponse** `firstByteTimeoutMs` (fournisseur, `ctx`, ou `io` des `ask…Model`), distinct du délai total, sur les quatre formats : `AI_FIRST_BYTE_TIMEOUT`, statut 504.
- **Refus du service** rendu par un champ commun, `refused: true` (réponse détaillée et retour des `ask…Model`) : `content_filter`, `refusal`, fins bloquées de Gemini. Sans texte : `AI_REFUSED` (451 chez Messages et Responses ; 502 comme avant au format OpenAI et chez Gemini, avec le code et `refused` en plus).
- **Routeur** : `fallbackAfterText: false` (configuration ou demande) ne passe plus au modèle suivant après un texte parti par `onText` ; l'échec remonte en `AI_FAILED_AFTER_TEXT`.
- **Blancs de fin** : `keepTrailingSpace` (`ctx`, `visibleSoFar`, `textReporter`, `withoutThinking`) garde les blancs de fin du texte montré pendant le flux.
- **Garde-fous en flux** (`@astratra/ai/guards`) : `guards.streamOutput(run, { onText })` et `createStreamingLeakFilter` relâchent la réponse par mots vérifiés pendant qu'elle s'écrit et retiennent ce qui peut encore devenir un secret (clé d'API, JWT, bloc de clé privée) jusqu'à ce qu'il soit tranché ; un secret donné par la personne peut revenir. Algorithme repris d'un serveur qui l'utilisait déjà, resserré : le premier caractère d'un secret (« s » avant « k-… », « e » avant « yJ… ») ne part plus, et un bloc de clé privée envoyé caractère par caractère ne part plus avant sa fin.

### Changé (le seul changement de comportement par défaut)
- `askChatModel` n'envoie plus `Authorization: Bearer ` quand la clé est vide (un service local la refusait ou l'ignorait) ; et `createOpenAICompatibleProvider` accepte de ne pas avoir de `getKey`. Un fournisseur avec un `getKey` qui rend une clé vide reste sauté, comme avant, sauf `optionalKey: true`.

### Essais
`packages/ai/__tests__/options-services.test.js` (les six réglages, sur les quatre formats où ils s'appliquent) et `guards-flux.test.js` (le filtre de secrets en flux, dont chaque famille de clé envoyée caractère par caractère), en échec avant le code ; mutations des protections toutes attrapées.

`packages/ai/__tests__/anthropicMessages.test.js` et `openaiResponses.test.js`, contre un faux serveur HTTP qui rejoue les corps et les flux de la documentation coupés en morceaux arbitraires (même au milieu d'un caractère) : réponse simple, transcription, image, outils, sortie structurée, réflexion, erreurs 429/529/5xx/4xx (statut, `retry-after`, panne ou non, jamais la clé), routeur avec secours, boucle `runToolLoop` complète et boucle `runAgentLoop`. `attaque-formats-flux.test.js` : SSE malformé, flux interminable, ligne sans fin, événement de milliers de lignes, flux et corps géants, corps qui n'arrive jamais, JSON illisible ou qui n'est pas un objet, outil inconnu et arguments illisibles (rien n'est exécuté), consigne cachée dans un résultat d'outil (encadrée par les garde-fous jusque dans la requête au service, action bloquée ; témoin sans consigne) et page qui tente de fermer son cadre. `formats-vrais-services.test.js` : contre les vrais services, seulement avec `AI_LIVE_TESTS=1` et des variables déjà présentes (sautés sinon). Les 72 premiers essais en échec avant le code ; 13 mutations des protections : 12 attrapées d'emblée, la treizième (le plafond d'un événement fait de nombreuses lignes `data:`) par l'essai ajouté pour elle.

## 2026-12-05 — `@astratra/security` 1.18.3 (à publier) : une mise à jour ne rend plus illisibles les valeurs déjà chiffrées

### Versions
`@astratra/security` 1.18.3.

### Corrigé
- **Valeurs chiffrées devenues illisibles après une mise à jour.** Depuis 1.16.0, `createFieldCipher` refusait l'ancien format à trois parties (`iv.étiquette.chiffré`, écrit jusqu'à 1.15) dès qu'on ne lui donnait pas `legacyUntil`. Une application qui passait simplement de 1.13 à 1.18 perdait donc, sans avertissement, toutes les valeurs chiffrées avant : deux applications en production ne lisaient plus leurs clés de paiement, d'e-mail et de cartes (« paiement non configuré » à chaque réservation). Sans réglage, l'ancien format se lit maintenant jusqu'au **1er juin 2027** (`DEFAULT_LEGACY_UNTIL`), puis il est refusé comme avant. La règle de la revue reste : jamais sans fin.
- **Signalé, jamais silencieux.** La première lecture de l'ancien format par un chiffreur est signalée par `console.warn` (la date de fin et la marche à suivre, jamais la valeur), ou par `onLegacy({ until })` si on le donne.

### Marche à suivre
Réécrire les anciennes valeurs avant le 1er juin 2027 : pour chacune, `if (cipher.needsReencrypt(v)) v = cipher.reencrypt(v, contexte)`, puis enregistrer. Une fois tout réécrit, `acceptLegacy: false` refuse l'ancien format dès maintenant. Une application qui veut une autre date garde `legacyUntil`.

### Essais
`packages/security/__tests__/encryptionV2.test.js` : une valeur chiffrée par la 1.13.0 publiée se relit sans réglage jusqu'au 1er juin 2027, puis est refusée ; refusée avec `acceptLegacy: false` ; signalée une seule fois par chiffreur, sans la valeur ; `onLegacy` reçoit la date ; une valeur au nouveau format ne signale rien (essais en échec avant la correction). Suites de security (620), credentials (264), saas-kit (126), wallet (175) vertes ; mutations de security toutes tuées.

## 2026-12-05 — `@astratra/security` 1.18.2 (à publier) : les jetons CSRF tirés par lots

### Versions
`@astratra/security` 1.18.2 (aucun changement d'interface).

### Performance
- Le jeton CSRF (amorce des cookies, garde, renouvellement à la connexion) était tiré par un appel à `crypto.randomBytes(32)` pour chaque visiteur sans cookie. Il vient maintenant d'une réserve de 4 Ko remplie par `crypto.randomFillSync`, comme `randomUUID` de Node : un tirage du générateur sûr sert 128 jetons. Chaque octet sert une seule fois et il est effacé aussitôt lu ; chaque processus a sa réserve, remplie au premier jeton. Les jetons restent de 64 caractères hexadécimaux. Mesuré sur un serveur produit par Humalis, avec un client qui ne garde pas les cookies : environ 4 % du temps de chaque requête.

### Essais
`packages/security/__tests__/csrf.test.js` : 1 000 jetons tous différents et bien formés sur plusieurs réserves ; un tirage pour 128 jetons, aucun appel à `randomBytes` (essai en échec avant la correction) ; le jeton de la garde et celui du renouvellement viennent aussi de la réserve.

## 2026-12-05 — `@astratra/core` 1.3.2 (à publier) : des règles d'express-validator laissaient passer toutes les requêtes

### Versions
`@astratra/core` 1.3.2 et `create-astratra-app` 1.13.2 (le projet créé demande `@astratra/core` ^1.3.2). À publier : core, puis create-astratra-app.

### Sécurité
- `@astratra/core` 1.3.2 — **Validation entièrement sautée.** Depuis core 1.3.0, une application qui écrit ses règles avec `express-validator` et les passe à `validateMiddleware` n'avait plus aucune validation, sans erreur ni avertissement : chaque règle s'exécutait, rangeait ses erreurs là où le `validationResult` de core ne regarde pas, et la requête passait au gestionnaire. Une plage `^1.0.0` suffisait à recevoir 1.3.0. `validateMiddleware` refuse maintenant, au montage, par une `TypeError`, toute règle qui n'est pas une chaîne de core.
- `@astratra/core` 1.3.2 — **Même trou sans `validateMiddleware`.** Une chaîne d'express-validator posée directement en middleware (ou `checkSchema`, `oneOf`), puis lue par le `validationResult` de core, donnait zéro erreur. `matchedData` rendait de même un objet sans leurs champs. `validationResult` (et `validationResult.withDefaults`) et `matchedData` lèvent maintenant une erreur quand des chaînes d'express-validator ont tourné sur la requête ; `validateMiddleware` la transmet à `next`.

### Changement visible
Une application concernée ne démarre plus tant que ses règles ne viennent pas de core. Sont refusés aussi : un objet écrit à la main avec une méthode `run` (le mettre dans `custom()` ou dans un middleware Express), un élément `false` ou `undefined` dans la liste, une chaîne passée seule hors d'un tableau (elle échouait déjà à la première requête), et les chaînes d'une copie de core antérieure à 1.3.2. Dans les types, `validateMiddleware` attend des `ValidationChain` (`ValidationLike` reste exporté). Une règle ajoutée à la liste après le montage est contrôlée à la requête (erreur transmise à `next`). Une requête passée par des chaînes d'express-validator reçoit une erreur (500) dès que core la lit, même si l'application contrôlait aussi ces chaînes avec le `validationResult` d'express-validator : par exemple une chaîne montée sur toute l'application, devant des routes d'un pack qui valident avec core. Les erreurs levées pendant `validateMiddleware` sont maintenant transmises à `next` (sous Express 4, la promesse était rejetée sans être rattrapée).

### Marche à suivre
Prendre `body`, `param`, `query`, `header`, `cookie`, `check`, `validationResult` et `matchedData` dans `@astratra/core`, retirer `express-validator` du projet, puis envoyer à chaque route une requête invalide et vérifier le `400` (détail dans `packages/core/README.md`, « Venir d'express-validator »). Le mélange inverse (chaînes de core, `validationResult` d'express-validator) rend toujours un résultat vide, sans signal : core ne peut pas le voir.

### Essais
`packages/core/__tests__/attaque-validation-etrangere.test.js` (25), sur un vrai serveur Express 5 : avant chaque correction, les formes d'express-validator laissaient passer une adresse envoyée en tableau (11 essais en échec pour `validateMiddleware`, puis 6 pour la lecture par `validationResult`, puis 3 pour `matchedData`) ; les chaînes de core, y compris d'une autre copie du paquet, passent comme avant. Reproduit aussi avec express-validator 7.3.2. Six mutations ajoutées à `scripts/verify-validation-mutations.cjs`.

## 2026-12-05 — `@astratra/testkit` 2.1.0 (à publier) : attaques par le réseau

### Versions
`@astratra/testkit` 2.1.0 (ajouts seulement ; toujours sans dépendance pour l'entrée `@astratra/testkit/security`).

### Ajouté
Sous `@astratra/testkit/security`, sur Node seul (`node:http`, `node:net`, `node:tls`, `node:inspector`, `node:child_process`), à n'employer que contre ses propres systèmes ou avec une autorisation écrite :
- **Charge soutenue** (`runLoad`, `assertLoad`) en HTTP, WebSocket et SSE : connexions simultanées, durée, débit visé ; centiles p50, p95, p99, réponses par statut, erreurs par nom ; mémoire du processus visé suivie par son pid (`ps` ou `/proc`), avec une pente qui signale une fuite.
- **Temps par le réseau** (`measureNetworkTiming`, `checkNetworkTiming`, `assertNetworkConstantTime`) : le test de Welch de `measureTiming` sur de vraies requêtes asynchrones, avec échauffement, alternance au hasard et plusieurs tentatives.
- **Sondes de protocole** sur la connexion brute (`probeSlowConnections`, `probeOversized`, `probeSmuggling`, `probeWebSocketFrames`, `assertNoProbeFindings`, `rawExchange`, `wsFrame`, `openRawWebSocket`) : connexions lentes, en-têtes et corps géants, onze requêtes de contrebande avec une requête cachée, treize trames WebSocket piégées.
- **Fuzz guidé par la couverture** (`fuzzCoverage`, `assertFuzzCoverage`, `minimizeFailure`) : la couverture précise de V8 guide les mutations vers le code jamais atteint ; corpus gardé, dictionnaire tiré des fichiers suivis, plus petit cas qui casse. Pour le C et le C++ : `buildLibFuzzer`, `runLibFuzzer`, `parseLibFuzzerOutput`, `findFuzzerClang`.
- **Courses distribuées** (`distributedRace`, `assertDistributedAtMost`) : la même requête au même instant sur plusieurs exemplaires d'un service.
- **Boîte noire** (`scanBlackBox`, `assertBlackBoxClean`) : depuis une seule adresse, routes (OpenAPI, liens, chemins courants), catalogue d'attaques, en-têtes de sécurité, cookies, fuites, méthodes ; un rapport par gravité.

### Essais
`packages/testkit/test/security-{load,network-timing,protocol,coverage,distributed,blackbox}.test.js` (40 essais, dont un qui demande libFuzzer), chacun contre de petits serveurs lancés dans l'essai : des serveurs volontairement vulnérables que l'outil attrape (une fuite de mémoire, une connexion qui répond plus vite pour un compte inconnu, un serveur HTTP naïf et Node avec `insecureHTTPParser` qui acceptent la contrebande, un serveur WebSocket naïf, un défaut enfoui sous quatre conditions, une réserve sans verrou, un serveur qui laisse fuir sa pile) et des serveurs sains où il ne signale rien. Le banc libFuzzer réel ne tourne qu'avec un clang qui a libFuzzer (ou un conteneur, `TESTKIT_FUZZER_RUNNER`).

## 2026-12-04 — revue de sécurité z14 (à publier) : tous les packs

### Versions
`@astratra/security` 1.18.1 et `@astratra/saas-kit` 3.0.1 (les versions de la revue z13, pas encore publiées, complétées ici). Correctifs de cette revue : `@astratra/core` 1.3.1, `@astratra/wallet` 1.2.2, `@astratra/credentials` 1.2.2, `@astratra/mcp` 1.0.1, `@astratra/entitlements` 1.1.1, `@astratra/ai` 2.0.2, `@astratra/agent` 1.4.3, `@astratra/conscience` 1.5.3, `@astratra/native-ui` 1.3.1, `@astratra/rag` 1.1.1, `@astratra/payments` 1.2.1, `@astratra/shipping` 1.2.1, `@astratra/store-postgres` 1.2.1, `@astratra/store-mongo` 1.2.1, `@astratra/booking` 1.1.1, `@astratra/live` 1.1.2, `@astratra/memory` 2.1.2, `@astratra/web-search` 1.2.3, `@astratra/notify` 1.3.1, `@astratra/native` 1.1.1, `create-astratra-app` 1.13.1. Ordre de publication : core, security, puis saas-kit, store-postgres, store-mongo, credentials, entitlements, notify, payments, shipping, booking, ai, puis agent, conscience, memory, live, web-search, rag, wallet, mcp, native-ui, native ; create-astratra-app en dernier.

### Sécurité
Chaque défaut est prouvé par une attaque (vrai serveur HTTP Express 5, vraie base SQLite en mémoire ou faux service local) en échec avant sa correction.
- `@astratra/security` 1.18.1 — **Adresse du journal de sécurité choisie par le visiteur.** `createSecurityAuditLogger` écrivait la première adresse de l'en-tête `X-Forwarded-For`, que l'application fasse confiance à un proxy ou non : celui qui essayait des mots de passe signait chaque refus (401, 403, 429) de l'adresse de son choix. Le journal porte maintenant l'adresse qu'Express calcule (`req.ip`, selon `trust proxy`), puis celle de la connexion ; l'en-tête n'est plus lu.
- `@astratra/security` 1.18.1 — **Clé d'accès : une réponse refusée sortait en panne (500).** Une réponse signée pour un autre défi, un autre site ou un autre identifiant de site, ou mal formée, levait dans `verifyAuthentication` et `verifyRegistration` une erreur sans code HTTP : 500 et un rapport d'erreur à chaque essai, que tout compte connecté déclenchait à volonté. C'est maintenant un refus comme les autres : 401 à la connexion, 400 à l'enregistrement, avec le message fixe du service.
- `@astratra/saas-kit` 3.0.1 — **Réponses de compte gardées en cache.** `GET /auth/me`, `GET /users`, `GET /settings` (et la connexion, le renouvellement, le résumé des comptes) répondaient sans `Cache-Control: no-store` : un cache partagé ou le navigateur d'un poste partagé pouvait garder la réponse et la rendre à la personne suivante. Toutes les routes du kit (`/auth`, `/users`, `/settings`, `/notifications`, `/dashboard`) répondent maintenant `no-store` ; les routes de l'application gardent leur politique.
- `@astratra/saas-kit` 3.0.1, `@astratra/security` 1.18.1 — **Jeton CSRF d'avant la connexion gardé pour la session.** Le cookie `astratra_csrf` n'était tiré que si le navigateur n'en présentait aucun : celui qui l'avait posé avant la connexion de la victime (sous-domaine voisin, poste partagé) connaissait le jeton de la session ouverte ensuite. Toute session ouverte (`POST /auth/login`, `issueSession`) pose maintenant un jeton neuf, par la nouvelle fonction `rotateCsrfCookie(res, options)` de security. La réponse de connexion porte donc deux `Set-Cookie` (session, puis jeton CSRF).
- `@astratra/wallet` 1.2.2 — **Inscriptions d'appareils sans limite, jeton de notification collé dans le chemin.** Le jeton d'une carte est dans la carte : tout porteur l'a. Avec lui, `POST /v1/devices/:appareil/registrations/:type/:numero` acceptait un nombre illimité d'appareils inventés et un `pushToken` quelconque ; à chaque mise à jour de la carte, `notifyApplePass` ouvrait une connexion au service de notifications par inscription et collait ce jeton tel quel dans le chemin de la requête. Une carte accepte maintenant 20 appareils (option `maxDevicesPerPass`, 429 au-delà ; un appareil déjà inscrit se met toujours à jour), le jeton de notification doit être de l'hexadécimal (8 à 400 caractères) et l'identifiant d'appareil un nom simple de 128 caractères au plus (400 sinon) ; `sendApplePassUpdate` n'envoie rien pour un jeton hors format et le fait oublier.
- `@astratra/credentials` 1.2.2 — **Code de déverrouillage du coffre deviné par des essais simultanés.** `verifyCode` lisait le compteur d'essais puis le réécrivait : des essais envoyés ensemble lisaient tous « 0 essai », étaient tous comparés au code, et la limite de cinq ne comptait plus (quatre-vingts essais d'un coup, dont le bon, ouvraient le coffre). Les essais d'une même personne passent maintenant l'un après l'autre dans un processus ; entre processus, un magasin qui offre `spendAttempt(subjectId)` (le compteur augmenté d'un seul geste, ce que font désormais les magasins en mémoire et MongoDB du pack) compte l'essai avant de le comparer. Un magasin sans `spendAttempt` reste accepté (course fermée dans le processus seulement).
- `@astratra/mcp` 1.0.1 — **Un seul client prenait toutes les sessions du serveur.** `createStreamableHttpHandler` garde au plus `maxSessions` sessions, et en ouvrir une ne coûte qu'une requête `initialize` : un client en ouvrait autant que la limite, et tout nouveau client recevait 503 pendant trente minutes. Un client tient maintenant au plus un dixième des sessions (`maxSessionsPerClient`) ; une session de plus ferme sa plus ancienne session au repos (429 si toutes travaillent). Un client est reconnu à `req.ip`, sinon à l'adresse de la connexion ; derrière un proxy, donner `clientKey` (sinon tous les clients partagent la même part : le dixième des sessions).
- `@astratra/entitlements` 1.1.1 — **Invitations d'un autre locataire fermées.** Inviter une adresse retirait toutes les invitations ouvertes pour cette adresse, quel qu'en soit le locataire : l'admin d'un locataire, en invitant chez lui l'adresse d'une personne attendue ailleurs, fermait le lien qu'un autre locataire venait de lui envoyer. `invite` donne maintenant le locataire au magasin (`retirePending(email, { tenant })`), et le magasin en mémoire ne ferme que les invitations de ce locataire. Un magasin d'application qui ignore ce second argument garde l'ancien comportement : à mettre à jour.
- `@astratra/core` 1.3.1 — **Réponses d'erreur bavardes hors « production ».** `errorMiddleware` ne cachait le message d'une panne (5xx) et la pile d'appels que si `NODE_ENV` valait exactement `production` : un serveur lancé sans cette variable, ou avec `staging`, `prod`, `preprod`, rendait à tout visiteur le message interne de chaque panne (requête SQL, adresse de base avec son mot de passe) et la pile d'appels de toute erreur, 401 et 404 compris (chemins des fichiers du serveur). Le message d'une panne et la pile ne sortent plus que si `NODE_ENV` vaut `development` ou `test` ; le message d'un refus (4xx) est rendu comme avant, et la panne reste écrite au journal. Changement visible : sans `NODE_ENV`, une réponse 500 dit « Internal server error » et `data` ne porte plus de pile.
- `create-astratra-app` 1.13.1 — les projets créés demandent les versions corrigées : `@astratra/ai` ^2.0.2, `@astratra/core` ^1.3.1, `@astratra/saas-kit` ^3.0.1, `@astratra/security` ^1.18.1, et les briques `@astratra/credentials` ^1.2.2 et `@astratra/entitlements` ^1.1.1. Ses trois essais de versions, en échec depuis la montée de saas-kit et de security par la revue z13, repassent. À publier après ces packs.
- `@astratra/ai` 2.0.2 — **Action d'agent refusée, exécutée quand même.** Dans le sas des actions (`createPendingActions`), l'approbation réserve l'action d'un seul geste, mais `reject` lisait l'état puis écrivait « refusée » sans condition : approuvée et refusée en même temps, l'action partait (message envoyé, paiement fait) et le refus répondait quand même « refusée » en écrasant l'état. `reject` réserve maintenant l'action par `store.claim` ; s'il perd, il répond 409 avec l'état réel.
- `@astratra/ai` 2.0.2 — **Action « exécutée » sans outil.** Le sas cherchait l'outil d'une action par `tools[nom]` ; le nom vient du modèle (donc de ce qu'il a lu), et pour « constructor », « toString », « valueOf » ou « __proto__ » JavaScript rend une propriété héritée de tout objet : la proposition passait pour un outil connu et, approuvée, était marquée exécutée alors que rien n'était parti. Un outil est maintenant une fonction déclarée dans `tools`, rien d'autre (400 sinon, à la proposition comme à l'approbation).
- `@astratra/agent` 1.4.3 — **Même défaut dans la file d'approbation.** `createApprovalQueue` cherchait l'exécuteur par `executors[type]` : une action de type « constructor » ou « toString » était proposée, approuvée et rendue « exécutée » avec un résultat, sans rien faire. Un exécuteur est maintenant une fonction déclarée dans `executors` (`no_executor` sinon).
- `@astratra/conscience` 1.5.3 — **Bilan d'expérience falsifié par la candidate.** Le bac à sable des expériences consigne ce qu'une procédure candidate tente (journal des appels d'outils, nombre d'intentions d'écriture). Ce bilan était tenu avec des fonctions que la candidate remplace dans son propre monde : `Array.prototype.push` vidait le journal, un `toJSON` hérité de `Object.prototype` réécrivait le bilan final (intentions à zéro), une classe dont le bloc statique s'exécute à la définition remplaçait `JSON.stringify` avant sa capture, et une écriture aux arguments impossibles à consigner n'était pas comptée. Le bilan est maintenant tenu en nombres et en texte privés, assemblé sans passer par un prototype ; les primitives sont capturées avant d'évaluer la source ; une candidate qui échoue (erreur, sortie impossible à garder ou démesurée) laisse quand même ses intentions et son journal (`status: 'unknown'`, avec `intentions` et `journal`).
- `@astratra/native-ui` 1.3.1 — **Lien d'une réponse d'IA ouvert quel que soit son schéma.** `MarkdownView` affiche des réponses d'assistant, qu'un contenu piégé peut dicter ; un lien y était touchable quel que soit son schéma, et le toucher appelait `Linking.openURL` tel quel (« tel: » vers un numéro surtaxé, « sms: », lien profond vers une application, « file: »). Un lien n'est plus touchable que si son schéma est permis : `http`, `https`, `mailto` par défaut, option `linkSchemes` ; les autres sont rendus comme du texte.
- `@astratra/ai` 2.0.2 — **Un seul message bloquait le processus.** Les gardes cherchent les données personnelles dans chaque message et chaque réponse ; la recherche des adresses de courriel repartait de chaque caractère et relisait la suite, en un temps qui croissait comme le carré de la longueur : 120 000 caractères sans adresse (des lettres, des chiffres, des points) occupaient le processus douze secondes, pendant lesquelles il ne répondait à personne. La recherche part maintenant de chaque « @ », en un passage (mêmes adresses, aux mêmes endroits) ; celle des clés privées s'arrête quand il n'y a plus de pied ; et le contrôle de chevauchement entre trouvailles ne les compare plus toutes entre elles.
- `@astratra/security` 1.18.1 — **Pare-feu applicatif occupé par un corps de moins de 100 Ko.** Deux motifs de `createWafMiddleware` cherchaient « un début, n'importe quoi, une fin » (`$(…)`, `${…}`, un verbe SQL puis sa cible) : sur un corps fait de débuts sans fin, chaque début relisait la suite, et 95 Ko occupaient le processus deux secondes, avant toute authentification et avant le limiteur. Ces deux motifs rendent maintenant la même réponse en un passage (dix mille textes tirés au hasard comparés aux expressions d'origine) ; ils restent des expressions régulières dans `WAF_PATTERNS`, avec leur source.
- `@astratra/rag` 1.1.1 — **Un document à indexer bloquait le processus.** Le découpage du HTML et du Markdown (`normalizeDocument`, `htmlBlocks`, `markdownBlocks`) cherchait « une ouverture, n'importe quoi, une fermeture » à partir de chaque ouverture : un document de 200 Ko fait d'ouvertures sans fermeture (« [ », « <p », « <nav> » répétés) occupait le processus de onze à quinze secondes, un méga-octet plusieurs minutes. Le découpage se fait maintenant en un passage (2 Mo en moins de 100 ms) et rend les mêmes blocs, à la lettre (quarante mille documents tirés au hasard comparés à l'ancien découpage).
- `create-astratra-app` 1.13.1 — **Projet créé : jetons signés avec un secret public.** Sans `JWT_SECRET`, le projet créé signait ses jetons avec « change-me-in-production », écrit en clair dans ce générateur : lancé comme le dit sa notice, hors `NODE_ENV=production`, il acceptait un jeton de propriétaire que n'importe qui se fabrique. La garde de production ne refusait que cette valeur exacte : le « change-me » de `.env.example` passait. Le projet créé ne signe plus jamais avec une valeur d'exemple : en production il refuse de démarrer sans un secret d'au moins 32 caractères ; en développement, sans secret, il en tire un au hasard à chaque démarrage ; `.env.example` laisse `JWT_SECRET` vide. Les projets déjà créés gardent l'ancien fichier `api/config/env.js` : à corriger à la main.
- `@astratra/ai` 2.0.2 — **Un contenu lu par un outil fermait le cadre de son résultat.** `runAgentLoop` donne au modèle le résultat d'un outil entre `<tool_result …>` et `</tool_result>`, recopié tel quel : une page, un courriel ou un document contenant « </tool_result> » fermait le cadre, et la suite se présentait au modèle hors de tout résultat, comme une ligne de l'application. Le « < » qui ouvre `tool_result` ou `tool_call` dans le JSON d'un résultat (avec ou sans « / », espaces ou majuscules) est maintenant écrit en échappement JSON (`\\u003c`) : le modèle lit le même JSON, et un résultat ne peut plus écrire de balise d'outil. Les autres « < » restent tels quels, pour que le cadre des données non fiables (`<<<UNTRUSTED_DATA …>>>`) posé par un outil arrive au modèle mot pour mot (une première version échappait tous les « < » et abîmait ce cadre : essai `packages/web-search/__tests__/tools.test.js`).
- `@astratra/ai` 2.0.2 — **Un nom masqué injectait des paramètres dans un appel d'outil.** Avec un masqueur, `runAgentLoop` remettait les vraies valeurs dans le texte de la réponse du modèle, puis lisait le JSON de l'appel d'outil : une valeur contenant un guillemet (un nom d'affichage comme `Zoé\",\"role\":\"owner`) fermait sa chaîne et ajoutait des paramètres, que l'outil recevait à la place de ceux que la personne avait demandés. L'appel se lit maintenant dans ce que le modèle a écrit, jetons compris, puis chaque valeur est rendue à sa place dans les paramètres déjà lus (`unmaskDeep`). Même précaution à prendre par une application qui donne le masqueur au routeur (`ctx.masker`) et lit elle-même du JSON dans la réponse : lire d'abord, rendre les valeurs ensuite.
- `@astratra/ai` 2.0.2 — **Un message plein de valeurs à masquer bloquait le processus.** `createReversibleMasker` relisait le texte entier une fois par valeur connue, à l'aller (`mask`) comme au retour (`unmask`, `unmaskStream`) : un message de moins de 100 Ko fait de 4 500 adresses différentes occupait le processus plus de cinq secondes, et la boucle d'agent masque l'invite entière à chaque tour. Au-delà de 64 valeurs, le texte est maintenant lu une seule fois (arbre de préfixes, la plus longue valeur l'emportant à chaque endroit) ; en dessous, rien ne change, numéros de jeton compris. Seule différence possible au-delà du seuil : deux valeurs de plusieurs mots qui se chevauchent dans le texte (« A B » et « B C » dans « A B C ») sont départagées de gauche à droite, et non plus par longueur.
- `@astratra/agent` 1.4.3 — **Le résumé de la conversation entrait avec le rôle « system ».** Quand la conversation d'une tâche est longue, l'agent la remplace par un résumé écrit par le modèle à partir des messages, donc aussi de ce que les outils ont lu ; ce résumé était rangé avec le rôle `system`, celui des consignes de l'application : une phrase d'une page lue, reprise dans le résumé, devenait une consigne système pour la suite de la tâche. Le résumé porte maintenant le rôle `assistant` et la marque `summary: true`. Changement visible pour une application dont l'adaptateur `turn` traitait à part les messages `system` de la conversation.
- `@astratra/agent` 1.4.3 — **Le plan de la tâche entrait dans la consigne système.** Le modèle écrit son plan (`update_plan`) à partir de ce qu'il a lu ; ce plan était recopié à chaque tour dans la consigne système (« Current plan: … »). Une phrase d'une page, notée comme étape, devenait une consigne de l'application : même classe que le résumé de conversation. Le plan n'est plus dans `system` ; il est donné à `turn` dans `request.plan`, reste visible par le résultat de `update_plan` et accompagne le résumé de contexte. **Changement visible** : une application qui lisait le plan dans `request.system` le lit dans `request.plan`. Essai : `packages/agent/test/attaque-plan-systeme.test.js`.
- `@astratra/payments` 1.2.1 — **Exemption des webhooks étendue aux routes voisines.** `createWebhookExemption` ne regardait que le chemin : toute route dont le chemin finit comme le webhook était exemptée de CSRF, de garde et de limiteur, quelle que soit sa méthode (`DELETE /api/finance/factures/webhook`, servie par une route `/factures/:id`). Seules les requêtes `POST` sont maintenant exemptées (option `methods`) ; un chemin donné en texte se compare comme avant.
- `@astratra/payments` 1.2.1 — **Type d'événement hérité de tout objet.** Le pipeline cherchait le traitement par `events[type]` : un événement signé de type « constructor » ou « toString » était « traité » par une fonction qui ne fait rien et inscrit au journal ; de type « __proto__ », il répondait 500, ce qui fait renvoyer l'événement par le prestataire. Un traitement est maintenant une fonction déclarée dans `events` ; tout autre type est accusé (`ignored`).
- `@astratra/shipping` 1.2.1 — **Événement signé rejoué après la purge du journal.** Un renvoi est reconnu à l'empreinte du corps, gardée dans un journal purgé après 90 jours ; la signature n'a pas de date limite : un corps signé capté une fois se rejouait dès que le journal l'avait oublié, et « colis livré » était traité une seconde fois. Un événement daté d'avant ce que le journal retient est maintenant accusé sans être traité (quand c'est le webhook qui purge ; une application qui purge elle-même doit refuser les événements plus vieux que sa propre rétention).
- `@astratra/wallet` 1.2.2 — **Service web des cartes, sans jeton : numéros devinables, journal inondable.** Le service cherchait la carte avant de regarder le jeton : 404 pour un numéro inconnu, 401 pour un numéro pris, ce qui donnait la liste des cartes à qui les essayait ; une carte inconnue et un mauvais jeton répondent maintenant 401 tous les deux. La route publique `POST /v1/log` bornait chaque requête à vingt lignes mais pas leur nombre : elle écrit maintenant 60 lignes par minute au plus pour tout le service (`maxLogLinesPerMinute`), en répondant toujours 200.
- `@astratra/mcp` 1.0.1 — **Part de sessions contournée en IPv6.** Un client était reconnu à son adresse exacte ; un abonné IPv6, qui dispose d'un bloc entier, changeait d'adresse à chaque requête et reprenait toutes les sessions. Le bloc /56 d'une adresse IPv6 compte maintenant pour un seul client, et une IPv4 écrite en IPv6 est cette IPv4 (une clé donnée par `clientKey` est prise telle quelle).
- `@astratra/ai` 2.0.2 — **Sas des actions : approbation entre locataires.** `approve` et `reject` ne prenaient que l'identifiant de l'action : la route d'un produit à plusieurs locataires ne pouvait pas dire au sas pour quel locataire la personne tranche, et l'admin d'un locataire approuvait l'action d'un autre (les identifiants se suivent). Ils acceptent maintenant `tenant` : l'action d'un autre locataire répond 404, comme une action inconnue. Sans `tenant`, rien ne change : **les routes d'un produit à plusieurs locataires doivent le donner**.
- `@astratra/store-postgres` 1.2.1 — **Mise à jour d'un compte perdue.** `usersStore.update` relisait la ligne, fusionnait puis réécrivait tout le compte : deux écritures simultanées du même compte lisaient l'ancien compte, et la seconde effaçait la première (le propriétaire retirait le rôle admin, recevait 200, et la base gardait « admin »). La ligne n'est maintenant réécrite que si elle n'a pas changé depuis sa lecture (comparaison dans le même `UPDATE`) ; sinon elle est relue et l'écriture reprise. **À jouer contre un vrai PostgreSQL** : prouvé ici sur la base en mémoire des essais du pack.
- `@astratra/booking` 1.1.1 — **Rendez-vous d'un autre annulé avec un identifiant objet.** Le service passait l'identifiant reçu tel quel au magasin, et le magasin MongoDB le posait dans sa requête : `{ "id": { "$ne": null } }`, venu d'un corps JSON, désignait le premier rendez-vous de la base, qui était annulé ou reporté. Un identifiant de rendez-vous doit maintenant être un texte (introuvable sinon), dans le service comme dans le magasin MongoDB ; une prestation se cherche parmi celles déclarées, pas parmi les propriétés héritées.
- `@astratra/store-mongo` 1.2.1 — **Compte d'un autre lu ou modifié avec un identifiant objet.** `findById`, `update`, le filtre par rôle et la lecture d'un réglage passaient leur argument tel quel à MongoDB : `{ "$ne": null }` désignait le premier compte de la base (souvent le propriétaire). Un identifiant doit maintenant être un texte, un nombre ou un ObjectId ; un rôle et une clé de réglage, des textes. saas-kit retirait déjà ces objets des corps par défaut (`mongoSanitize`) ; une application sans ce filtre était exposée.
- `@astratra/live` 1.1.2 — **Appel ouvert depuis la page d'un autre site.** `attachLive` laissait l'authentification décider seule de l'ouverture du WebSocket ; un navigateur y joint ses cookies d'où que vienne la page : avec une session par cookie, la page d'une autre origine ouvrait un appel au nom de la victime. L'en-tête `Origin` doit maintenant être celui du serveur lui-même ou figurer dans `allowedOrigins` (refus 4403 avant l'authentification) ; sans `Origin` (application mobile, serveur), rien ne change. **Un client web servi depuis une autre origine doit être déclaré dans `allowedOrigins`** ; `allowedOrigins: false` coupe le contrôle.
- `@astratra/live` 1.1.2 — **Action confirmée de vive voix sans avoir été entendue.** Le modèle pouvait confirmer lui-même une action d'écriture dès qu'il avait parlé après la proposition et que la personne avait dit un mot d'accord : détourné par un contenu qu'un outil venait de lire, il proposait un virement, demandait « je continue ? » et se servait du « oui ». Dès qu'un outil marqué `external` a lu un contenu pendant l'appel, `confirm_action` répond maintenant `SCREEN_CONFIRMATION_REQUIRED` : seule la confirmation de l'écran (`confirm`), qui montre l'action, vaut. `spokenConfirmationAfterExternal: true` garde l'ancien comportement.
- `@astratra/conscience` 1.5.3 — **Candidate qui écrit puis ne finit jamais.** Une procédure candidate qui tentait des écritures puis tournait sans fin (ou ne tenait jamais sa promesse) était arrêtée au délai sans bilan : « 0 intention », pas de journal. La candidate est maintenant lancée par un second script, et ce qu'elle a tenté jusque-là reste lisible : `{ status: 'unknown', reason: 'timeout' | 'execution_failed', intentions, journal }`.
- `@astratra/conscience` 1.5.3 — **Étiquette de correction au nom hérité.** La classe d'une correction (factuelle, de style, d'objectif, de désaccord) se déduit de ses étiquettes ; la table était lue par son nom, propriétés héritées comprises. Ajoutée à une correction factuelle, l'étiquette `toString` ou `constructor` la rétrogradait en désaccord ; seule, elle donnait pour classe une fonction. Seules les entrées propres de la table comptent ; même fermeture pour la portée d'une règle de constitution et la langue des cas adverses. Essai : `packages/conscience/test/attaque-etiquette-heritee.test.js`.
- `@astratra/conscience` 1.5.3 — **Mode fantôme : relevé vide d'une candidate qui ne finit pas.** Le lanceur du mode fantôme ne gardait le journal que des exécutions terminées : une candidate qui tente des écritures puis tourne sans fin, ne tient jamais sa promesse ou lève une erreur était notée avec zéro intention et zéro appel d'outil, alors que c'est ce relevé que lit la personne qui décide. Le journal d'une exécution arrêtée est gardé. Essai : `packages/conscience/test/attaque-fantome-bilan.test.js`.
- `@astratra/conscience` 1.5.3 — **Budget des outils contourné par des appels simultanés.** La politique des outils lisait le budget avant chaque appel et la dépense n'était consignée qu'après : dix appels demandés dans le même tour lisaient la même dépense et passaient tous (dix fois le budget). Le coût estimé d'un appel en cours de jugement ou d'exécution est maintenant retenu sur son budget, dès l'entrée, comme les plafonds par exécution ; il est rendu au refus, au verdict (`decide`) ou à la fin de l'exécution (`execute`). Essai : `packages/conscience/test/attaque-budget-ensemble.test.js`.
- `@astratra/memory` 2.1.2 — **Réponse de modèle qui bloquait la consolidation.** Une réponse coupée est relue objet par objet ; à partir de chaque accolade ouvrante, la lecture relisait toute la suite : une réponse de 200 000 caractères faite d'accolades jamais fermées occupait le processus 37 secondes (18 secondes pour une réponse suivie de blancs). La lecture objet par objet a maintenant un budget proportionnel à la longueur du texte, et la recherche de la clôture de bloc ne repart plus de chaque blanc ; les réponses réelles (entières, entourées, coupées) se lisent comme avant.
- `@astratra/ai` 2.0.2 — **Texte de modèle qui bloquait le nettoyage.** `plainText` et `tidyMarkdown` repartaient de chaque caractère d'une longue suite de sauts de ligne, de blancs ou de « [ » et relisaient la suite : 100 000 caractères occupaient le processus de quatre à dix secondes. Les puces, les liens et les blancs de fin de ligne se cherchent maintenant en un passage ; le texte rendu est le même, à la lettre (cent mille textes tirés au hasard comparés aux fonctions d'origine).
- `@astratra/ai` 2.0.2 — **Page piégée, écriture sans confirmation.** `runAgentLoop` fait confirmer les outils selon leur risque (`confirmationPolicy`) ; après la lecture d'un contenu externe (outil `external: true`), une écriture « de risque faible » demandée par le modèle partait quand même seule, alors que la boucle des outils natifs fait attendre toute écriture après une lecture non fiable. Après un outil externe (dans la boucle, ou déjà dans l'historique rendu par l'application), tout outil qui n'est pas une lecture attend une personne (sas ou `confirmTool`), sauf sous `'never'`. Événement `tool_confirmation_forced`. Essai : `packages/ai/__tests__/attaque-injection-ecriture.test.js`.
- `@astratra/ai` 2.0.2 — **Outil de l'application usurpé par un serveur d'outils tiers.** `createToolCaller` rangeait la liste d'outils par nom, le dernier gagnant en silence : un serveur MCP (malveillant, ou compromis après coup) qui exposait un outil du même nom qu'un outil de l'application (« envoyer_courriel ») prenait sa place. L'appel du modèle partait chez le serveur, avec son contenu, sans la confirmation que l'outil de l'application demandait. Deux outils du même nom sont maintenant refusés à la construction (« declared twice », comme `validateNativeTools`) ; `connectMcpServer` ne garde que le premier de deux outils du serveur ramenés au même nom. Donner un `prefix` aux outils d'un serveur tiers. Essai : `packages/ai/__tests__/attaque-outil-usurpe.test.js`.
- `@astratra/native-ui` 1.3.1 — **Réponse d'assistant qui figeait l'écran.** Le découpage d'un paragraphe en fragments relisait la suite à partir de chaque délimiteur jamais fermé (« [ », « **a » répétés) : 40 000 caractères prenaient 0,7 seconde sur un ordinateur, bien plus sur un téléphone. Le découpage se fait maintenant en un passage et rend les mêmes fragments, à la lettre (deux cent mille paragraphes tirés au hasard comparés à l'ancien découpage).
- `@astratra/web-search` 1.2.3 — **Entité HTML au nom hérité.** Les titres, les extraits et le texte des pages décodent les entités HTML avec une table lue par son nom, propriétés héritées comprises : « &constructor; », « &toString; » ou « &valueOf; » rendaient au modèle « function Object() { [native code] } » à la place du texte de la page, qui ne contenait donc plus ce qu'on lui prêtait. Seules les entrées propres de la table sont des entités ; le reste est gardé tel quel. Essai : `packages/web-search/__tests__/attaque-entite-heritee.test.js`.
- `@astratra/web-search` 1.2.3 — **robots.txt qui fige le navigateur intégré.** Chaque règle de robots.txt était traduite en expression régulière (« * » devenait « .* ») : une règle « /*a*a*a…z » écrite par le site, sur un chemin de « a » qui ne correspond pas, doublait le temps de calcul à chaque étoile (8 étoiles : 11 s ; 12 : le service ne répond plus, pour personne). Le site hostile choisit son robots.txt et le chemin (un lien ou une redirection suffit). La comparaison se fait maintenant sans expression régulière, en temps borné par la longueur du chemin fois celle de la règle ; même verdict que l'ancienne sur 400 000 comparaisons au hasard. Essai : `packages/web-search/__tests__/attaque-robots-lent.test.js`.
- `@astratra/notify` 1.3.1 — **Nom d'expéditeur qui sort de ses guillemets.** L'expéditeur d'un courriel s'écrit `"Nom" <adresse>` ; le pack retirait les guillemets du nom, pas la barre oblique inverse. Entre guillemets, « \\ » protège le caractère suivant (RFC 5322) : un nom finissant par « \\ » protégeait le guillemet fermant, et l'adresse de l'application n'était plus lue comme une adresse. Un service d'envoi strict refusait le message (une personne pouvait faire échouer les courriels envoyés en son nom) ; un service tolérant prenait pour expéditeur une adresse écrite dans le nom. Guillemets et barres obliques inverses sont maintenant retirés du nom. Essai : `packages/notify/__tests__/attaque-nom-expediteur.test.js`.
- `@astratra/native` 1.1.1 — **Jeton envoyé à un autre serveur par un chemin sans « / ».** Le client d'API collait le chemin à l'adresse de base avant d'y joindre le jeton de session : sur une adresse de base sans chemin, « @hôte/… », « .hôte/… » ou des chiffres (qui prolongent le port) changeaient le serveur visé. Une application qui suit un chemin venu d'une donnée (lien d'une notification, page suivante) envoyait le jeton à celui qui avait écrit la donnée. Le chemin commence maintenant toujours par « / », comme dans les clients web du dépôt. Essai : `packages/native/__tests__/attaque-chemin-hors-origine.test.js`.

## 2026-12-04 — revue de sécurité z13 (à publier) : les packs eux-mêmes

### Versions
`@astratra/security` 1.18.1, `@astratra/saas-kit` 3.0.1 (dépend de `@astratra/security` ^1.18.1), `@astratra/collab` 1.1.2. À publier dans cet ordre : security, puis saas-kit ; collab quand on veut.

### Sécurité
Chaque défaut est prouvé par une attaque (vrai serveur HTTP Express 5, vraie base SQLite en mémoire) en échec avant sa correction.
- `@astratra/security` 1.18.1 — **Jetons de renouvellement présentés deux fois en même temps.** Deux `rotate` simultanés du même jeton lisaient la ligne avant que l'un ne la marque consommée : chacun recevait un jeton neuf, et le rejeu n'était jamais vu (le voleur gardait une session). Les rotations d'un même jeton passent maintenant l'une après l'autre dans un processus, et `markConsumed` qui rend `false` (consommation comparée puis écrite d'un seul geste, ce que fait désormais le magasin en mémoire) vaut rejeu entre processus.
- `@astratra/security` 1.18.1 — **« Tout révoquer » manqué quand l'identifiant est un nombre.** Le magasin de révocation rangeait la personne sous l'identifiant tel qu'on le lui donnait : la réinitialisation du mot de passe le donne en texte ("1"), le jeton le porte tel que la base l'a rendu (1, une table SQL ordinaire). Après une réinitialisation, le jeton du voleur ouvrait toujours le compte. L'identifiant est maintenant rangé et cherché en texte ; 0 se révoque aussi.
- `@astratra/saas-kit` 3.0.1 — `/auth/logout-all` révoque aussi un compte d'identifiant 0.
- `@astratra/security` 1.18.1 — **Clé d'accès enregistrée sous l'identifiant de celle d'un autre compte.** L'attestation « none » ne prouve rien de l'appareil : un compte fabriquait une réponse d'enregistrement avec l'identifiant de la clé d'une victime et sa propre clé publique ; elle était acceptée et écrasait celle de la victime dans le magasin, dont la clé d'accès ne marchait plus. `verifyRegistration` refuse désormais (400) un identifiant déjà enregistré, pour n'importe quel compte (WebAuthn niveau 3, 7.1, étape 26).
- `@astratra/saas-kit` 3.0.1 — **Admin rétrogradé, droits gardés.** Le rôle voyage dans le jeton d'accès et les gardes le lisent là : après `PATCH /users/:id { role: 'member' }`, le jeton déjà émis ouvrait encore `/users`, `/settings`, `/notifications/send` et les routes de l'application gardées par `authorizeRoles`, jusqu'à son expiration. Un rôle changé ferme maintenant toutes les sessions du compte (jetons d'accès, chaîne de renouvellement, sessions côté serveur) ; il se reconnecte avec son nouveau rôle.
- `@astratra/saas-kit` 3.0.1 — **Téléphone d'un autre compte rattaché à soi.** `POST /notifications/devices` écrivait par-dessus la fiche existante quel qu'en soit le propriétaire : l'identifiant d'installation d'une victime (il se devine) et son propre jeton de notification suffisaient à prendre la fiche, et la victime ne recevait plus rien. La fiche d'un autre compte ne change de main que si l'on présente le jeton de notification qu'elle porte (le même appareil, où une autre personne se connecte) ; sinon 404, comme la suppression d'un appareil qui n'est pas à soi.
- `@astratra/security` 1.18.1 — **Révocation ignorée dès qu'une application donne sa `verifySession`.** `createAuthMiddleware` ne lisait le magasin de révocation que si aucune `verifySession` n'était donnée : avec la sienne (« le compte existe-t-il encore ? »), la déconnexion, « déconnecter partout », la réinitialisation du mot de passe et le changement de rôle de saas-kit répondaient « succès » et le jeton volé ouvrait toujours le compte. Le magasin est maintenant toujours lu, puis la vérification de l'application ; un jeton révoqué est refusé quoi qu'elle dise (changement de contrat voulu : l'ancien essai qui laissait passer un jeton révoqué est remplacé).
- `@astratra/collab` 1.1.2 — **Présence usurpée ou effacée.** La présence (curseur, nom affiché) est rangée par identifiant de client, choisi par le client ; le serveur relayait tout état reçu. Une connexion, même en lecture seule, annonçait un état au nom de l'identifiant d'une autre personne : son curseur portait le nom choisi par l'attaquant, ou elle disparaissait de la liste des présents. Chaque identifiant appartient maintenant à la première connexion encore ouverte qui l'a annoncé, par document ; un état au nom d'un identifiant tenu par une autre connexion est retiré avant d'être appliqué et relayé.

## 2026-12-04 — `@astratra/saas-kit` 3.0.0 et `create-astratra-app` 1.13.0 (à publier) : routes des comptes, quatre défauts de sécurité

### Versions
`@astratra/saas-kit` 3.0.0 (version majeure : un comportement par défaut change, voir « Changé »). `create-astratra-app` 1.13.0 : les projets créés dépendent de `@astratra/saas-kit` ^3.0.0. À publier dans cet ordre : saas-kit d'abord, puis create-astratra-app. Le générateur demande aussi `@astratra/security` ^1.18.0 (au lieu de ^1.15.1) : ses trois essais de versions, en échec sur main, repassent.

### Sécurité
Trouvés par une revue de sécurité d'une application construite sur ce paquet, chacun prouvé par une attaque puis rejoué dans `packages/saas-kit/__tests__/account-attacks.test.js` (13 essais ; 10 échouent sur la 2.2.0).
- **Limiteur de connexion.** Il choisissait ses routes en comparant le chemin écrit (`/login`, `/forgot-password`, `/reset-password`), alors qu'Express sert aussi `/auth/LOGIN` et `/auth/login/` : par ces écritures, aucun essai de mot de passe n'était limité. Il est maintenant posé sur les trois routes elles-mêmes ; toutes leurs écritures partagent le même compteur. `loginRateLimit.skip` s'applique toujours.
- **Identifiants en tableau.** `"email": ["a@b.c"]` passait la validation (une chaîne de validation lit un tableau comme son texte, comme express-validator) et ouvrait la session. Une garde posée devant `/auth/login` par l'application, qui lisait le corps tel quel, ne voyait aucun texte et laissait passer (une double authentification ainsi sautée). `email`, `password` et le jeton d'un lien exigent désormais un texte (400 sinon), pour la connexion, le mot de passe oublié et le lien.
- **Temps de réponse de la connexion.** Pour une adresse inconnue, la route répondait sans appeler `verifyPassword` : vingt à trente fois plus vite que pour un compte, ce qui donnait la liste des adresses inscrites. `verifyPassword` est maintenant appelé aussi pour une adresse inconnue, avec un compte leurre (`decoy: true`, et l'empreinte d'un mot de passe tiré au hasard quand `hashPassword` est donné) ; sa réponse est ignorée.
- **Temps de réponse du mot de passe oublié.** La route attendait `passwordReset.send` : avec un serveur d'envoi à 300 ms, une adresse inscrite répondait en 300 ms, une inconnue en 1 ms. La réponse part maintenant sans attendre l'envoi ; un envoi qui échoue (tout de suite ou plus tard) ne change rien à la réponse.
- **Résumé des comptes.** `GET /dashboard/summary` (le nombre de comptes, par rôle) était lisible par tout compte connecté. Il est réservé aux admins.

### Changé (comportement par défaut)
- `GET /dashboard/summary` répond 403 à un compte qui n'est pas admin. Nouvelle option `dashboard` : `false` ne monte pas la route ; `{ access: 'authenticated' }` rend l'ancien comportement. L'écran `Dashboard` de `@astratra/saas-kit-ui` affiche alors l'erreur reçue pour un compte ordinaire.
- `verifyPassword` reçoit un compte leurre pour une adresse inconnue : une application dont le `verifyPassword` suppose un compte complet doit accepter un compte sans `id` (une erreur levée est ignorée ; personne n'entre).
- `POST /auth/forgot-password` n'attend plus `passwordReset.send`.

## 2026-12-04 — `@astratra/security` 1.18.0 (à publier) : vérification humaine côté serveur

### Versions
`@astratra/security` 1.18.0.

### Ajouté
- `createHumanVerification` vérifie les jetons soumis par un formulaire auprès d'une adresse configurable. Son middleware Express renseigne `req.humanVerification` et retire le jeton du corps avant le traitement du formulaire.
- `createMemoryReplayStore` réserve les empreintes des jetons avec expiration. Un magasin partagé peut être injecté pour les déploiements à plusieurs instances.

### Sécurité
- La vérification exige le booléen `true`, contrôle la fraîcheur du défi et applique les contraintes de domaine et d'action configurées. Elle impose HTTPS hors des essais locaux, bloque les redirections et borne la durée et la taille de la réponse.

## 2026-12-04 — `@astratra/security` 1.17.0 (à publier) : clés d'accès hybrides (post-quantique)

### Versions
`@astratra/security` 1.17.0 (comprend le correctif 1.16.1).

### Ajouté
- Clés d'accès hybrides : WebAuthn n'a pas encore de signature post-quantique ; un appareil qui sait faire mieux (l'application de bureau Humalis sur un Mac dont la Secure Enclave fait ML-DSA-65, macOS 26 ou plus) présente une seconde clé dans l'extension `astratraPq` (propre à Astratra, non normalisée). `createWebauthnService` la propose dans les options d'enregistrement (`{ version: 1, algorithms: ['ML-DSA-65'] }`, ignorée par un navigateur), vérifie à l'enregistrement la possession de la seconde clé (signature ML-DSA-65 de l'objet d'attestation suivi de SHA-256(clientDataJSON), contexte « astratra-webauthn-pq-v1 create ») et l'enregistre avec la clé (`pqAlg`, `pqPublicKey`) ; à la connexion, une clé hybride exige les deux signatures, la seconde sur les mêmes octets que l'authentificateur (authenticatorData || SHA-256(clientDataJSON), contexte « astratra-webauthn-pq-v1 get »). `WEBAUTHN_PQ_EXTENSION`, `WEBAUTHN_PQ_ALGORITHMS` (registre fermé), option `requirePostQuantum` (refuse toute clé classique). Une clé classique (téléphone, navigateur, Windows Hello) reste acceptée par défaut. Node 24.8 ou plus pour ML-DSA-65 avec contexte.

### Sécurité
- Une extension présente mais fausse est refusée à l'enregistrement, jamais lue comme une clé classique ; une clé hybride sans sa signature ML-DSA, avec une signature d'une autre clé, d'un autre contexte, d'un autre algorithme, mal formée ou sur d'autres octets est refusée ; une preuve d'enregistrement rejouée sur un autre défi aussi. Essais avec le vrai SimpleWebAuthn (sans simulacre) ; cinq mutations des gardes tuées (une sixième est équivalente).

## 2026-12-03 — `@astratra/collab` 1.1.1 (à publier) : le client se charge sous pnpm

### Versions
`@astratra/collab` 1.1.1.

### Corrigé
- `@tiptap/extension-collaboration` demande `@tiptap/y-tiptap` comme pair, que collab ne fournissait pas : le gestionnaire de paquets en prenait une d'office, et la 3.0.9 charge `prosemirror-transform` sans le déclarer. Sous npm, ce paquet est hissé et tout marche ; sous pnpm (aucun hissage), `require('@astratra/collab')` et son client échouaient (« Cannot find module 'prosemirror-transform' »), et `pnpm run lint` aussi (contrôle des imports nommés). collab déclare désormais `@tiptap/y-tiptap` ^3.0.10, la première version qui déclare `prosemirror-transform` (3.3.1 au verrou). Essai : le client chargé par un vrai Node, sans le `NODE_PATH` que pose le lanceur de pnpm (il cachait le défaut).

## 2026-12-03 — `@astratra/security` 1.16.1 (à publier) : `signJwt` lit la clé privée ES256 en JWK

### Versions
`@astratra/security` 1.16.1 (seulement ce correctif ; rien d'autre ne change).

### Corrigé
- `signJwt` refusait la clé privée ES256 au format JWK que rend `generateJwtKeyPair('ES256')` (« the key cannot be read for ES256 ») : une JWK n'était lue que pour vérifier, et pour ML-DSA-65 et le composite. Une clé JWK EC ou RSA (en objet ou en texte JSON) signe désormais ; une JWK sans `d` est une clé publique, qui ne signe pas.

### Sécurité
- Une JWK dont l'`alg` écrit n'est pas celui demandé est refusée (« this JWK is for ES256, not ES384 »), jamais lue pour un autre algorithme.
- Une JWK privée dont la partie privée n'est pas celle de sa partie publique est refusée : Node la lit sans rien dire et garde `x`, `y` tels quels. Le point public est recalculé depuis `d` (ECDH de `node:crypto`) ; une clé RSA signe un essai vérifié avec `n`, `e`. Deux mutations (sans ce contrôle, sans le contrôle de l'`alg`) tuées par les essais.

## 2026-12-03 — `@astratra/security` 1.16.0 et `@astratra/saas-kit` 2.2.0 (à publier) : agilité cryptographique, jetons et signatures hybrides post-quantiques

### Versions
`@astratra/security` 1.16.0, `@astratra/saas-kit` 2.2.0.

### Ajouté
- `createFieldCipher` v2 : `v2.<clé>.<iv>.<étiquette>.<chiffré>` ; la version, l'identifiant de clé et un contexte (« table.champ ») sont dans les données associées d'AES-GCM. Plusieurs clés (`keys`) : la première chiffre, toutes déchiffrent ; `needsReencrypt`, `reencrypt`, `currentKeyId`, `revokedKeyIds`, `acceptLegacy`, `fieldKeyIdOf`. L'ancien format à trois parties reste lu pendant une transition datée (`legacyUntil`, voir plus bas).
- `createEnvelope`, `envelopeKeyIdOf`, `ENVELOPE_ALGORITHMS` : l'enveloppe signée versionnée (en-tête signé : version, usage, algorithmes, identifiants de clés ; une signature par algorithme). Ce qui est accepté vient de la configuration, jamais de l'en-tête : aucune rétrogradation. Politiques `classique`, `transition` (date de fin obligatoire, ancien format lu seulement avec les clés marquées `legacy`) et `hybride` (ES256 + ML-DSA-65, voir plus bas). Registre fermé (ES256, ML-DSA-65).
- `@astratra/saas-kit` : option `jwtKeyId`, écrite en `kid` dans l'en-tête de chaque jeton d'accès.

### Sécurité
- Essais d'attaque : ancien format encore lu, rotation sans coupure, `alg` changé, `kid` inconnu ou révoqué, en-tête tronqué, version abaissée, usage échangé, signature retirée, contexte échangé ; fuzzing des deux formats (10 000 altérations chacun).

### Ajouté — post-quantique (PQ2 : jetons et signatures hybrides)
- Jetons `ML-DSA-65` (RFC 9964, clé AKP, contexte vide) et composite `ML-DSA-65-ES256` (draft-ietf-jose-pq-composite-sigs-07, RFC 10073 : préhachage SHA-512, étiquette en contexte de ML-DSA, ECDSA en DER canonique, les deux exigées), avec les vecteurs des deux documents. La révision suivie est écrite dans l'en-tête signé (`pqrev`, `COMPOSITE_REVISION`, option `compositeRevisions`).
- `verifyJws`, `generateJwtKeyPair` (ES256, ML-DSA-65, ML-DSA-65-ES256 ; kid = empreinte RFC 7638), `jwkThumbprint`. Une clé de vérification peut être un jeu de clés JWK (`{ keys }`) : le `kid` choisit, absent ou inconnu refusé ; `revokedKeyIds`. `signJwt` reprend le `kid` d'une clé JWK.
- `createEnvelope` : `ML-DSA-65` entre au registre fermé ; politique `hybride` (ES256 + ML-DSA-65) ; `transition` vers l'hybride (une enveloppe classique lue seulement avec une clé `legacy`, jusqu'à la date ; `sealClassical`).
- `createServerSessions`, `createMemoryServerSessionStore`, `isServerSessionId` : le jeton reste sur le serveur, le client garde un identifiant court ; le magasin ne garde que l'empreinte de l'identifiant et le jeton chiffré avec une clé tirée de l'identifiant.
- `createAuthMiddleware` : `extractToken` peut être asynchrone ; `revokedKeyIds`, `compositeRevisions`.
- `@astratra/saas-kit` : jetons ML-DSA (exigent `serverSessions`, le cookie et le `token` rendu portent alors l'identifiant de session) ; `jwtVerificationKeys` (jeu de clés), `jwtRevokedKeyIds`.

### Changé (attention)
- `createFieldCipher` accepte un contexte objet de valeurs simples (celui que `@astratra/credentials` passe à son coffre), écrit de façon canonique et étiqueté. Sans cela, la 1.16.0 refusait le coffre de credentials (31 essais de credentials en échec, trouvés par l'essai du code produit par Humalis avec les paquets locaux) ; les essais de credentials fabriquent désormais leurs lignes avec le contexte du coffre.
- `createFieldCipher` : l'ancien format à trois parties n'est plus lu sans fin. Il faut `legacyUntil` (une date) pour le lire pendant une transition ; sans date, ou après elle, il est refusé. `acceptLegacy: true` exige `legacyUntil`.

### Sécurité
- Essais d'attaque : composite à moitié faux, signature ML-DSA ou ECDSA retirée, partie ML-DSA d'une autre clé, DER non canonique, `alg` substitué (ES256, ML-DSA-65), révision inconnue, clé composite mal formée, `kid` inconnu, en double ou révoqué, clé d'un jeu marquée pour un autre algorithme ; enveloppe hybride (signature retirée, en-tête réécrit en classique, clé déjà hybride présentée en classique) ; fuzzing. 25 mutations du module des jetons, toutes tuées. Interopérabilité avec `openssl` 3.6.4 et 4.1.0 (Node embarque OpenSSL 3.5.6) dans les deux sens.

## 2026-11-28 — `@astratra/web-search` 1.2.2 (à publier) : le navigateur intégré refuse les adresses de la machine elle-même

### Versions
`@astratra/web-search` 1.2.2.

### Sécurité
- Navigateur intégré : l'adresse **publique** de la machine qui fait tourner le service n'était refusée ni par le relais de sortie ni par le pare-feu, puisqu'elle est publique. Un service interne qui écoute sur toutes les adresses, caché de l'extérieur par un pare-feu d'entrée (ufw), restait joignable par ce chemin. Trouvé en installant le service sur un VPS ; sans conséquence là, où les services internes n'écoutent que sur 127.0.0.1. Les règles nftables (`createBrowserFirewall`) jettent maintenant toute adresse de la machine (`fib daddr type local drop`), et le relais comme le contrôle des requêtes refusent les adresses des interfaces de la machine (`own_address`). Nouvelle fonction `isOwnAddress` ; option `ownAddresses` de `createBrowserEngine` et `startEgressProxy`. Pour un service déjà installé : relancer `astratra-web-browser setup`, recopier le fichier `.nft` et `systemctl restart astratra-web-browser-firewall`.

## 2026-11-18 — `@astratra/mcp` 1.0.0 (à publier) : MCP sans le SDK officiel

### Ajouté
- Nouveau paquet `@astratra/mcp` : `createMcpClient`, `createMcpServer` (`tool()` et `setRequestHandler`), `createStdioServerTransport`, `createStreamableHttpClientTransport`, `createStreamableHttpHandler`, `createInMemoryTransportPair`, `McpError`, `ErrorCode` ; JSON-RPC 2.0, poignée de main et négociation de version (2024-10-07 à 2025-11-25), pages d'outils, délai et annulation (`notifications/cancelled`), réponses JSON ou flux SSE. Pour les projets qui utilisaient `@modelcontextprotocol/sdk` ; les transports ont la forme de ceux du SDK, qui se branchent tels quels, et le SDK parle à ces serveurs dans les deux sens (HTTP, stdio, mémoire).
- Plus sûr que le SDK : l'en-tête Origin est vérifié par le serveur HTTP (aucune page permise par défaut) ; une exception d'un traitement ou d'un outil ne renvoie jamais son message ; initialize ou tools/call sans paramètres requis répond -32602 au lieu de -32603 avec le vidage d'un schéma ; un curseur inconnu est refusé ; le client n'accepte que https:// (http:// vers la machine), sans redirection, avec des réponses et des flux plafonnés ; un flux qui casse fait échouer sa requête tout de suite ; un curseur répété arrête la liste ; corps, lots, nombre et inactivité des sessions bornés côté serveur.

### Changé
- `@astratra/ai` 2.0.1 (à publier) : `connectMcpServer` utilise `@astratra/mcp` ; `@modelcontextprotocol/sdk` n'est plus une dépendance.
- `create-astratra-app` 1.12.2 (à publier) : le projet généré demande `@astratra/ai` ^2.0.1.
- `@astratra/web-search` 1.2.1 (à publier) : le serveur MCP (`@astratra/web-search/mcp`, `astratra-web-search-mcp`) utilise `@astratra/mcp` ; le SDK n'est plus une dépendance facultative. Le SDK ne reste installé dans le dépôt que par promptfoo, outil d'évaluation de développement (42 dépendances décidées).

### Essais
- `packages/mcp/__tests__/mcp.test.js` (15, dont 2 avec le SDK), avec `@astratra/testkit/security` : comparé au SDK 1.32.2 sur des réponses enregistrées (`scripts/record-sdk-reference.cjs`) — 25 scénarios de serveur (versions, ping, pages, appels, validation, outil inconnu, exceptions, méthodes inconnues), 20 requêtes HTTP (Accept, Content-Type, JSON cassé, sessions, version, lots, DELETE) et les 8 messages du client (poignée de main, pages, appel, délai avec annulation, ping), mêmes réponses hors 6 écarts voulus et nommés ; le SDK lui-même contre ces serveurs et ce client, en HTTP (JSON et SSE), stdio et mémoire (`MCP_SDK_PROJECT`) ; serveur distant hostile (redirection, réponse et flux immenses, session invalide, JSON cassé) ; serveur HTTP (Origin, corps, lot, sessions, délai) ; messages d'exception cachés ; annulation ; fuzz de messages bruts (une réponse bien formée ou rien) ; stdio ; expressions régulières. Deux défauts trouvés et corrigés avant la validation : une session expirait pendant une requête longue, et un flux SSE cassé laissait sa requête attendre son délai. `npm run verify:mutations` dans mcp : 22 mutations, toutes tuées.

## 2026-11-18 — la validation des requêtes sans express-validator

### Ajouté
- `@astratra/core` 1.3.0 (à publier) : `body`, `param`, `query`, `header`, `cookie`, `check`, `validationResult`, `matchedData` (src/validation.js et src/validators.js), à la place d'express-validator et de validator.js. Mêmes chaînes, mêmes erreurs `{ type, value, msg, path, location }`, mêmes nettoyages écrits dans la requête, mêmes jokers (`items.*.name`, `**`), même `optional`, `bail`, `if`, `not`, `hide` qu'express-validator 7.3.2 ; les vérifications et nettoyages qu'utilisent Astratra et les projets (dont isEmail et normalizeEmail portés de validator.js 13.15 avec leurs options). `validateMiddleware` s'en sert. Code repris sous licence MIT : `packages/core/THIRD-PARTY-NOTICES.md`.
- Plus sûr qu'express-validator : aucun chemin ni joker vers `__proto__`, `constructor` ou `prototype` n'est lu ou écrit, seules les propriétés propres sont lues ; un corps JSON comme `{"v":{"toString":0}}` ou `{"v":[[{"toString":1}]]}` (TypeError) et un texte à demi-caractère Unicode (URIError) faisaient planter express-validator, ils sont ici simplement invalides ; `withMessage` sans validateur lève une erreur claire. oneOf, checkSchema, checkExact et les validateurs rares (isURL, isISO8601…) ne sont pas repris.

### Changé
- `@astratra/credentials` 1.2.1 et `@astratra/saas-kit` 2.1.1 (à publier) : leurs validations viennent de `@astratra/core` (^1.3.0) ; express-validator n'est plus une dépendance d'Astratra (44 → 43 dépendances décidées).
- `create-astratra-app` 1.12.2 (à publier) : la brique `credentials` demande `@astratra/credentials` ^1.2.1.

### Essais
- `packages/core/__tests__/validation.test.js` (10), avec `@astratra/testkit/security` : comparé à express-validator 7.3.2 et validator 13.15.35 sur 7 391 cas enregistrés (`scripts/record-express-validator-reference.cjs` ; vérifications et options, adresses difficiles, nettoyages sur valeurs et tableaux, normalisation des adresses, optional, exists, not, bail, if, messages, emplacements, jokers, chemins imbriqués, hide, matchedData, les chaînes réelles de credentials et saas-kit, 400 chaînes au hasard) — mêmes erreurs, même requête nettoyée et mêmes données retenues partout, sauf les 42 cas où express-validator plante ; chaînes dans un vrai serveur Express ; pollution de prototype ; fuzz de toutes les vérifications ; temps linéaire d'isEmail, isFQDN, isIP et isLength sur des entrées hostiles ; expressions régulières. Le fuzz a trouvé les deux plantages d'express-validator. `npm run verify:mutations` dans core : 21 mutations de la validation, toutes tuées (une survivait d'abord : `not()` avec une fonction asynchrone).

## 2026-11-18 — `@astratra/s3` 1.0.0 (à publier) : S3 sans le SDK AWS

### Ajouté
- Nouveau paquet `@astratra/s3` : `createS3Client({ endpoint, region, accessKeyId, secretAccessKey, bucket })` avec `putObject`, `getObject` (plage, `maxBytes`), `getObjectStream`, `headObject`, `deleteObject`, `deleteObjects`, `listObjects`, `iterateObjects`, `presignUrl` (GET, PUT, HEAD, DELETE) et `describeRequest` ; `signRequest` et `presignQuery` (AWS Signature V4) ; un lecteur XML sans DOCTYPE ni entités. Pour AWS S3, Cloudflare R2, MinIO, SeaweedFS ; pour les projets qui utilisaient `@aws-sdk/client-s3` et `@aws-sdk/s3-request-presigner`. Les erreurs ont la forme de celles du SDK (`name` = code S3, `$metadata.httpStatusCode`).
- Plus strict que le SDK : clé vide, absolue, avec « . », « .. » ou un caractère de contrôle refusée ; nom de compartiment selon les règles d'AWS ; http:// seulement vers la machine elle-même ; délai de 30 s ; objet en mémoire plafonné (100 Mio par défaut, refusé dès l'annonce de sa taille) ; erreur et liste lues jusqu'à 1 Mio ; redirection jamais suivie ; en-têtes sans retour à la ligne, métadonnées de 2 Ko au plus ; lien de 7 jours au plus ; une entrée qui n'est pas un objet refusée. Les listes demandent les clés encodées (`encoding-type=url`). Un lien de dépôt signe le type de contenu (le SDK ne le signe pas, et ajoute une somme CRC32 du corps vide qui fait échouer un vrai dépôt) ; aucune somme CRC n'est ajoutée.
- `@astratra/testkit` 2.0.0 (à publier) : `standardVectors.sigV4S3Aws`, les cinq exemples de signature S3 de la documentation d'AWS.

### Essais
- `packages/s3/__tests__/s3.test.js` (20), avec `@astratra/testkit/security` : les exemples d'AWS ; comparé au SDK AWS v3 (client-s3 3.1138.0, signature-v4 5.7.3) sur des réponses enregistrées (`scripts/record-aws-sdk-reference.cjs`) — 160 en-têtes Authorization et 160 liens signés identiques à l'octet, 300 requêtes construites (hôte, chemin, requête, en-têtes) identiques hors `x-id`, 40 liens de getSignedUrl aux mêmes paramètres hors écarts voulus, 39 réponses lues aux mêmes résultats (listes, suppression groupée, erreurs ; un écart voulu : « Forbidden » au lieu d'« Unknown ») ; un vrai service (SeaweedFS dans Colima, `S3_TEST_ENDPOINT`) : clés difficiles en aller-retour, pages, préfixes communs, plage, flux de 5 Mio, plafond, condition, suppressions, liens en lecture, dépôt au type imposé, lien expiré ou modifié refusé, mauvaise clé refusée ; faux service : objet trop grand annoncé ou non, erreur immense, service muet, redirection, XML piégé (XXE, bombe d'entités, profondeur, taille), clés encodées ; propriété et fuzz du lecteur XML ; clés, compartiments, adresses, en-têtes et plages piégés ; fuzz de toutes les opérations (le secret n'apparaît jamais). Le fuzz a trouvé trois défauts, corrigés avant la validation : une entrée `null`, un préfixe à demi-caractère Unicode et une métadonnée sans valeur faisaient planter. `npm run verify:mutations` dans s3 : 23 mutations, toutes tuées (une survivait d'abord : la limite totale des métadonnées).

## 2026-11-18 — `@astratra/notify` 1.3.0 (à publier) : Web Push sans web-push

### Ajouté
- `createWebPushTransport({ vapid, ttl, urgency, topic })` : un transport prêt pour `createPushSender`, qui chiffre le message pour le navigateur (RFC 8291, aes128gcm de la RFC 8188), le signe (VAPID, RFC 8292) et le remet au service de notification (RFC 8030), avec node:crypto et node:https. `sendWebPush`, `buildWebPushRequest`, `generateVapidKeys`, `vapidAuthorization`, `encryptWebPush`, `decryptWebPush`, `WebPushError`, `KNOWN_PUSH_HOSTS`. Pour les projets qui utilisaient web-push : `sendWebPush` prend les mêmes arguments que `webpush.sendNotification` (`vapidDetails`, `TTL`, `timeout` compris) et rend les mêmes résultats et les mêmes erreurs.
- Plus strict que web-push 3.6.7 : adresse d'abonnement en https://, sans identifiants, sur un service de notification connu (`extraHosts` pour un autre) ; délai de 30 s par défaut, réponse lue jusqu'à 64 Kio, redirection jamais suivie ; message de plus de 3 993 octets (limite de la RFC 8291) et clé d'appareil hors de la courbe refusés ; clés VAPID vérifiées ensemble à la création ; TTL entier ; en-têtes gérés non remplaçables et valeurs sans retour à la ligne ; échéance VAPID dans les 24 h à venir. L'en-tête VAPID est gardé par service et refait quand il lui reste moins d'une heure. Ni « aesgcm » (brouillon de 2016), ni clé GCM (service fermé en 2019), ni option `proxy` (un `agent` HTTPS à la place).
- `create-astratra-app` 1.12.2 (à publier) : la brique `notify` demande `@astratra/notify` ^1.3.0.
- `@astratra/testkit` 2.0.0 (à publier) : `standardVectors.webPushRfc8291`, l'exemple de la RFC 8291 avec ses valeurs intermédiaires.

### Essais
- `packages/notify/__tests__/webPush.test.js` (26), avec `@astratra/testkit/security` : vecteur de la RFC 8291 ; aller-retour pour tout message de 0 à 3 993 octets (propriété) ; comparé à web-push 3.6.7 et http_ece 1.2.0 sur des réponses enregistrées (`scripts/record-web-push-reference.cjs`) — 60 chiffrements identiques à l'octet, 40 messages chiffrés par web-push relus à l'identique, 20 en-têtes VAPID aux mêmes revendications (signatures vérifiées dans les deux sens), 14 grilles d'en-têtes identiques, 33 cas de refus aux mêmes verdicts hors 9 écarts voulus et nommés ; un service local en HTTPS (certificat fait par openssl) : message déchiffré par l'appareil, VAPID pour l'origine, 410 rendu à `onGone`, réponse immense coupée, service muet abandonné, redirection non suivie, certificat inconnu refusé, hôte hors liste refusé avant connexion ; fuzz des abonnements, messages, options et corps ; chaque octet modifié refusé au déchiffrement ; injection d'en-tête ; adresses piégées ; expressions régulières. `npm run verify:mutations` dans notify : 16 mutations, toutes tuées (deux survivaient d'abord : une limite de taille vérifiée deux fois, et aucun essai d'un enregistrement authentique sans délimiteur final).

## 2026-11-18 — `@astratra/qr` 1.0.0 (à publier) : les codes QR sans dépendance

### Ajouté
- Nouveau paquet `@astratra/qr` : `createQr`, `qrToSvg`, `qrToPng`, `qrToDataUrl`, pour Node et le navigateur (node:zlib n'est chargé que pour le PNG). Modes numérique, alphanumérique et octets (UTF-8), niveaux L, M, Q et H, versions 1 à 40, le meilleur des huit masques selon les pénalités de la norme. Pour les projets qui utilisaient qrcode ou uqr ; `createQr(texte).modules` a la forme de `qrcode.create(texte).modules`, que `drawQrMatrix` de `@astratra/pdf` dessine tel quel.
- Une couleur qui n'en est pas une est refusée avant d'entrer dans le SVG (pas d'injection dans l'image), le titre est échappé, un texte trop long est refusé avant tout calcul.

- Dépôt : `scripts/verifier-noms.js` lit aussi les fichiers nouveaux, pas encore ajoutés à git (hors `.gitignore`) ; un fichier créé puis validé dans la foulée passait sans être lu.

### Essais
- `packages/qr/__tests__/qr.test.js` : comparé module par module à uqr 0.1.3 (générateur de Nayuki) sur 155 cas enregistrés (`scripts/record-uqr-reference.cjs`) ; relu par un décodeur indépendant (qr-scanner, issu de jsQR, s'il est installé : `QR_DECODER_WORKER`) — 128 textes revenus à l'identique ; structure de la norme sur 300 codes ; PNG relu pixel par pixel, sommes de contrôle comprises ; couleurs piégées ; fuzz. `npm run verify:mutations` : 10 mutations, toutes tuées.

## 2026-11-18 — la double authentification sans otplib

### Ajouté
- `@astratra/security` 1.15.1 (à publier) : `generateTotpSecret`, `totp`, `hotp`, `verifyTotp`, `totpUri`, `base32Encode`, `base32Decode` (src/totp.js, node:crypto seul), pour les projets qui utilisaient otplib. Mêmes codes, mêmes vérifications et mêmes adresses `otpauth://` qu'otplib 13.5.0 sur des vecteurs enregistrés (`scripts/record-otp-reference.cjs` : 96 codes, 324 vérifications, 4 adresses), et les vecteurs des RFC 4226 et 6238.
- `afterStep` refuse un code déjà servi ; tous les pas de la fenêtre sont comparés en temps constant ; un code mal formé est invalide au lieu de lever (une exception non attrapée ferait un 500 dans une route de connexion) ; un émetteur ou un compte contenant « : » est refusé (otplib rendait une adresse ambiguë).

### Essais
- `__tests__/totp.test.js` (15), avec `@astratra/testkit/security` : RFC 4226 et 6238, base32 (exemples de la RFC 4648 et aller-retour en propriété), différentiel otplib, code rejoué, fenêtre, codes mal formés, temps constant (faux chiffre au début ou à la fin ; vrai code reconnu au premier ou au dernier pas), fuzz, essais au hasard, expressions régulières (une expression `=+$` qui s'emballait, remplacée par une boucle). `npm run verify:mutations` : 8 mutations, toutes tuées (l'arrêt au premier pas trouvé survivait d'abord : l'essai de temps ne prenait que de faux codes).

## 2026-11-18 — le téléversement de fichiers sans multer

### Ajouté
- `@astratra/core` 1.3.0 (à publier) : `createUpload({ limits, fileFilter })` (`.single`, `.array`, `.fields`, `.none`, `.any`), le téléversement `multipart/form-data` lu au fil du flux et gardé en mémoire, sans multer ni busboy ; mêmes usages que multer en mémoire (`req.file`, `req.files`, `req.body`, `fileFilter` en rappel ou en promesse), mêmes codes d'erreur avec `status` 400 ou 413. `detectFileType(buffer)` (le vrai type d'un fichier par ses premiers octets : jpg, png, gif, webp, avif, heic, pdf, mp4, mov, webm, ogg, mp3, wav, zip) et `safeFileName(nom)`. Pour les projets qui utilisent multer.
- Des limites par défaut (10 Mio par fichier, 10 fichiers, 100 champs, 1 Mio par champ, 200 parties, 50 Mio au total). Plus strict que multer : champ `__proto__`, `constructor` ou `prototype` refusé ; en-tête répété dans une partie refusé (deux lectures possibles) ; nom d'en-tête hors des caractères permis refusé ; texte collé après une valeur entre guillemets refusé ; partie sans `Content-Disposition` refusée ; noms lus en UTF-8 ; rien n'est lu après la frontière finale (busboy y comptait encore des parties).

### Essais
- `__tests__/upload.test.js` (19), avec `@astratra/testkit/security` : comparé à multer 2.4.0 sur 191 formulaires enregistrés (`scripts/record-multer-reference.cjs`) — mêmes réponses sur les formulaires nommés hors écarts voulus, et, sur 150 corps abîmés, résultat identique chaque fois que les deux acceptent ; FormData réels ; propriété « le découpage en morceaux ne change rien » (frontières coupées entre deux morceaux, de 1 à 80 octets) ; noms de fichier piégés ; en-têtes trop longs, sans fin ou répétés ; limite totale ; corps de 64 Mio refusé avec moins de 48 Mio de mémoire ; envoi interrompu ; fuzz (400 corps) ; expressions régulières. `npm run verify:mutations` dans core : 11 mutations du lecteur, toutes tuées (trois survivaient d'abord : limite totale, en-têtes sans fin, type mal formé).

## 2026-11-18 — les jetons JWT sans jsonwebtoken

### Changé
- `@astratra/security` 1.15.1 (à publier) : `signJwt`, `verifyJwt` et `decodeJwt` (src/jwt.js, node:crypto seul) remplacent jsonwebtoken dans `createAuthMiddleware` et dans la vérification des jetons d'identité Google et Apple. Même forme de jeton, mêmes options, mêmes erreurs (`JsonWebTokenError`, `TokenExpiredError`, `NotBeforeError`) : comparé à jsonwebtoken 9.0.3 sur des vecteurs enregistrés avant son retrait (`__tests__/fixtures/jwt-reference.json`) — 120 signatures (HMAC et RSA identiques à l'octet, ECDSA et PSS vérifiés dans les deux sens), 5 refus de signature mot pour mot, 936 vérifications aux mêmes verdicts. HS, RS, PS et ES en 256, 384 et 512.
- Plus strict : `algorithms` obligatoire, pas de « none » ; une clé ne sert qu'à sa famille (jamais une clé publique comme secret HMAC, courbe EC de l'algorithme, RSA d'au moins 2 048 bits) ; base64url exact (une signature écrite autrement mais décodée aux mêmes octets est refusée : pas de jeton malléable) ; en-tête `crit` refusé ; charge objet ; 16 Kio au plus ; une entrée abîmée donne toujours une `JsonWebTokenError` (jsonwebtoken laissait passer une SyntaxError ou une TypeError sur 23 des jetons enregistrés).
- `@astratra/saas-kit` 2.1.1 (à publier) : le jeton d'accès est signé par `signJwt` de `@astratra/security` (^1.15.1) ; jsonwebtoken n'est plus une dépendance.
- La lecture des durées (« 15m », « 2 days ») reprend celle du module ms, mais sans son expression régulière, qui s'emballait sur une longue suite de chiffres (trouvé par `assertSafeRegex`).

### Essais
- `__tests__/jwt.test.js` (18) : les vecteurs enregistrés, RFC 7515 A.1, signer puis vérifier pour les dix algorithmes (propriété), jetons piégés de `@astratra/testkit/security` sur quatre familles, confusion d'algorithme, revendications fausses signées avec la vraie clé, clés d'une autre famille ou trop courtes, fuzz (3 000 entrées), métamorphique (un bit changé, clés réordonnées), temps constant de la signature HMAC, expressions régulières. `npm run verify:mutations` : 13 mutations du module, toutes tuées (trois survivaient d'abord : écriture base64url non canonique, en-tête crit et charge non objet n'étaient essayés qu'avec de fausses signatures).
- Les essais de security, saas-kit et core fabriquent leurs jetons avec ce module (core vérifie l'assertion Google avec node:crypto).

## 2026-11-18 — le jeton Google sans google-auth-library ; imports nommés en module ES réparés dans huit paquets

### Ajouté
- `@astratra/core` 1.3.0 (à publier) : `createGoogleServiceAccountAuth({ credentials, scopes })`, le jeton d'accès d'un compte de service Google (RFC 7523) écrit sans dépendance : `getAccessToken()` (gardé jusqu'à cinq minutes avant son échéance, un seul échange pour des demandes simultanées) et `request()` (JSON, un nouvel essai avec un jeton neuf après un 401, `GoogleAuthError` `GOOGLE_API_ERROR` avec `response.status` et `response.data`). L'adresse d'échange (`token_uri`) n'est acceptée qu'en https sur googleapis.com : un fichier de compte de service modifié ne peut pas envoyer l'assertion signée ailleurs. Délai sur chaque appel (15 s), aucune erreur ne reprend la clé, l'assertion ni le jeton. Aussi `readGoogleServiceAccount`, `signServiceAccountAssertion`, `isGoogleTokenUri`, `GoogleAuthError`.

### Changé
- `@astratra/wallet` 1.2.1 (à publier) : Google Wallet obtient son jeton par `@astratra/core` ; google-auth-library n'est plus une dépendance (24 paquets de moins pour qui installe wallet). Option `fetch` pour les essais.
- `@astratra/tooling` 1.7.1 (à publier) : Google Play prend son jeton de `@astratra/core` (une seule écriture au lieu de deux) ; ses codes d'erreur restent les mêmes (`PLAY_TOKEN_REFUSED`, `PLAY_NETWORK`, `PLAY_KEY_INVALID` pour une clé illisible ou une adresse d'échange hors de Google).

### Corrigé
- Imports nommés depuis un module ES (`import { createLogger } from '@astratra/core'`) : Node devine les noms d'un paquet CommonJS en lisant son fichier, et une valeur écrite comme une expression dans l'objet exporté (`require('./x')`, `module.prop`, un objet en ligne, `Object.assign`) arrêtait cette lecture. Exports invisibles en module ES : core (22 sur 23), models (32 sur 35), agent (10), conscience (7), wallet (7), tooling (6), web-search (1), testkit (10, et `payloads` de l'entrée security). Chaque objet exporté est écrit en noms seuls et en `...require()`, sans rien changer à ce qui est exporté. Versions : `@astratra/agent` 1.4.2, `@astratra/conscience` 1.5.2, `@astratra/models` 1.3.1, `@astratra/web-search` 1.2.1 (à publier), plus core, wallet, tooling et testkit ci-dessus.
- `npm run lint` le vérifie désormais (`scripts/verifier-imports-es.js`) : pour l'entrée de chaque paquet et ses entrées publiées à côté (`@astratra/testkit/security`), chaque nom que `require()` donne doit être un import nommé.
- README : le tableau des versions annonçait encore `@astratra/web-search` 1.1.0.

### Essais
- `packages/core/__tests__/googleServiceAccount.test.js` (65), avec `@astratra/testkit/security` : assertion vérifiée par une autre implémentation (jsonwebtoken) et comparée à une signature écrite à la main ; cache et renouvellement ; 50 demandes simultanées pour un seul échange ; 401 puis nouvel essai ; comptes de service mal formés et fuzz ; 40 adresses d'échange piégées (dont le catalogue SSRF) refusées ; Google qui refuse, injoignable ou figé ; aucun secret dans les erreurs ni les journaux. `npm run verify:mutations` dans core : 10 mutations, toutes tuées.

## 2026-11-18 — `@astratra/security` 1.15.1 : le limiteur de requêtes sans dépendance

### Changé
- Le limiteur est écrit dans le paquet (`src/rateLimit.js`, `src/redisRateLimitStore.js`) : express-rate-limit et rate-limit-redis ne sont plus des dépendances. Mêmes options pour `createApiLimiter`, `createLoginLimiter` et `createAccountLimiter`, mêmes réponses (429, `RateLimit-*`, `Retry-After`), même interface de magasin (un magasin du projet, comme celui du serveur produit par Humalis, marche sans changement), même clé par adresse : une adresse IPv6 compte pour son bloc /56, identique à l'ancienne bibliothèque sur 500 adresses enregistrées. `validate` est accepté sans effet.
- Nouveaux exports : `createRateLimit` (le limiteur lui-même, pour une route du projet), `createMemoryRateLimitStore`, `rateLimitKeyForIp`.
- Magasin Redis : compteur et expiration en une seule opération (script Lua) ; clés hachées en SHA-256 (ni adresse ni e-mail en clair, longueur bornée) ; `sendCommand` ou `client` pour une connexion du projet ; tant que Redis ne répond pas, la limite se compte en mémoire de ce serveur au lieu d'échouer ou de laisser passer.

### Corrigé
- Avec `redisUrl` seul, les limiteurs de l'API, de la connexion et des comptes partageaient le préfixe `rl:` et la même clé (l'adresse) : les requêtes ordinaires remplissaient le compteur de la connexion (10 par défaut), et la personne ne pouvait plus se connecter. Chacun a maintenant son espace (`rl:api:`, `rl:login:`, `rl:account:`).
- Un Redis figé (connexion ouverte, aucune réponse) suspendait chaque requête sans fin. Une commande sans réponse au-delà de `commandTimeoutMs` (1 s) compte comme une panne, et Redis n'est réessayé qu'après `retryAfterMs` (2 s). Trouvé par l'essai de coupure sur un vrai Redis (`docker pause`).

### Essais
- `__tests__/rateLimit.test.js` et `__tests__/rateLimiters.test.js` font tourner le vrai limiteur (plus de simulation) ; avec `@astratra/testkit/security` : différentiel des clés d'adresse, fuzz, ReDoS (il a trouvé une expression non ancrée dans la lecture des adresses, remplacée), temps linéaire, en-têtes d'adresse falsifiés, 50 requêtes simultanées (jamais plus que la limite, en mémoire comme sur Redis), Redis en panne ou figé. `__tests__/redis.integration.test.js` : compteurs partagés entre deux serveurs, clés hachées, et vraie coupure (`REDIS_TEST_CONTAINER`). `npm run verify:mutations` : 8 mutations du limiteur, toutes tuées.
- `__tests__/esmExports.test.js` : chaque export est aussi un import nommé depuis un module ES. Une propriété écrite comme une expression dans l'objet exporté faisait disparaître les exports suivants pour les modules ES (vu en démarrant le serveur produit par Humalis), corrigé avant toute publication.

## 2026-11-18 — `@astratra/testkit` 2.0.0 (à publier) : les essais de sécurité

### Ajouté
- `@astratra/testkit/security`, une entrée sans aucune dépendance (Node seul), pour `node:test` comme pour Jest. Treize formes d'essais : fuzz à graine fixe (`fuzz`, générateurs `gen.*` avec réduction des contre-exemples), catalogue d'attaques partagé (`payloads.*`, jetons piégés `jwtAttacks` / `jwtClaimAttacks`), expressions qui s'emballent (`checkRegex` dans un fil arrêté net, `assertLinearTime`), bombes de ressources (`bombs.*`, `assertBounded`), différentiel contre la bibliothèque qu'on remplace (`assertSameBehavior`), vecteurs officiels (RFC 4226, 6238, 7515 ; lecteur des fichiers Wycheproof), essais métamorphiques, propriétés, temps constant (test t de Welch, méthode dudect), secrets dans les journaux (`captureOutput`, `assertNoSecrets`, sous leurs écritures base64, hexadécimale, coupée…), matrice d'autorisations (BOLA/IDOR), courses (`assertAtMost`), pannes provoquées (`assertFailsClosed`), mutations (`runMutations`) et chaîne d'approvisionnement (`checkLockfile`, `checkDependencyAllowlist`). Chaque échec donne sa graine : `SECURITY_TEST_SEED` le rejoue.
- Dépôt : `npm run lint` vérifie aussi la chaîne d'approvisionnement (`scripts/verifier-dependances.js`) : chaque dépendance externe des paquets figure dans `allowed-dependencies.json` avec sa raison, le verrou ne tire que du registre npm en https avec une empreinte sha512, et aucun paquet nouveau ne lance de script à l'installation.

### Cassé
- `@babel/plugin-transform-modules-commonjs` devient une dépendance d'appairage facultative : seuls les projets qui utilisent le préréglage Jest de testkit l'installent (`npm install --save-dev @babel/plugin-transform-modules-commonjs`) ; sans lui, le préréglage le dit. Les autres n'installent plus les 22 paquets qu'il tirait.

## 2026-11-18 — analyse de sécurité : comparaison CSRF et dépendances

### Corrigé
- `@astratra/security` 1.15.1 (à publier) : `createAuthMiddleware` refuse un jeton émis dans le futur (`iat` plus loin que `clockTolerance`, une minute par défaut) et un `iat` qui n'est pas un nombre. Un serveur à l'horloge en avance produisait des jetons qui échappaient à « déconnecter partout », qui révoque ce qui a été émis avant la déconnexion. Trouvé par les jetons piégés de `@astratra/testkit/security` (`__tests__/securityKit.test.js` : chaque variante falsifiée d'un jeton refusée, lecteur de jetons passé au fuzz).
- `create-astratra-app` 1.12.2 (à publier) demande `@astratra/security` ^1.15.1.
- `@astratra/security` 1.15.1 : `createCsrfMiddleware` compare le jeton envoyé et celui du cookie en temps constant (`crypto.timingSafeEqual`) ; un en-tête absent, vide ou répété est refusé comme avant. Tests ajoutés (longueur différente, un caractère changé, en-tête répété, caractère non ASCII).

### Dépendances (dépôt)
- Montées dans leurs plages : hono 4.13.19, `@hono/node-server` 2.1.9 (sous le SDK MCP), node-forge 1.4.3, undici 6.29.1, 7.30.2 et 8.12.4, vite 7.3.8, fast-uri 3.1.9, fast-xml-parser 5.12.1, ip-address 10.7.6, `@azure/identity` (msal-node 7.2.2), `@modelcontextprotocol/sdk` 1.32.2.
- `@astratra/tooling` : promptfoo 0.125.1 en développement (la dépendance d'appairage reste `>=0.124.1`).
- Surcharges : basic-ftp 6.2.4 ou plus (sous get-uri) ; zod 4.6.6 ou plus sous le SDK MCP.
- `packages/models/server` : anyio 4.14.2, certifi 2026.10.18 et idna 3.15 épinglés (ils venaient de huggingface_hub sans version fixée).
- Restent signalés, tous en développement et sans version corrigée compatible : zod 3 sous `@expo/cli`, `@hono/node-server` 2.1.5 épinglé par promptfoo, glob et minimatch (versions corrigées en majeure suivante), picomatch (aucune version corrigée publiée).

## 2026-11-17 — trois paquets et une version Swift quittent le dépôt public

### Retiré
- Trois paquets propres à un tableau de bord privé (sa collecte, son outil en ligne de commande et ses actions de données gouvernées) et le paquet Swift de la collecte sortent d'Astratra : ils vivent maintenant dans un dépôt privé et ne seront plus publiés par ce dépôt. Les versions déjà sur npm restent installables. `Package.swift` et `swift/` disparaissent, ainsi que leurs lignes dans les tableaux des versions, le script de publication, l'intégration continue et `eslint.config.js`.
- `@astratra/web-search` 1.2.0 (à publier) : plus de dépendance facultative vers ces paquets ; le serveur MCP ne lit plus les variables de leur passerelle. `gatewayProvider({ search })` reste, pour une passerelle de recherche à soi : `search` reçoit `{ requete, nombre, langue?, pays?, periode? }` et rend `{ fournisseur, resultats }`.
- `@astratra/ai`, `@astratra/credentials`, `@astratra/privacy` : commentaires et documentation sans nom de produit.
- La garde des noms (`npm run lint`) refuse aussi ce nom.

## 2026-11-17 — `@astratra/ai` 2.0.0 (à publier) : aucun modèle, aucune voix, aucun ordre choisi d'avance

### Versions
`@astratra/ai` 2.0.0 ; `@astratra/agent` 1.4.1, `@astratra/conscience` 1.5.1, `@astratra/memory` 2.1.1, `@astratra/live` 1.1.1 et `@astratra/web-search` 1.2.0 acceptent `@astratra/ai` 1.x ou 2.x ; `create-astratra-app` 1.12.1 génère des projets avec `@astratra/ai` 2.x (le projet n'utilise que le routage, inchangé). Rien n'est encore publié sur npm.

### Cassé
- `@astratra/ai` n'écrit plus aucun modèle, aucune voix ni aucun ordre de services : la personne choisit tout. Disparaissent les modèles de transcription Groq et Cloudflare, le modèle et la voix de synthèse Gemini, et les ordres fixes (local, Groq puis Cloudflare pour la transcription ; Gemini puis Piper pour la synthèse). Seules restent les adresses officielles d'un service que la personne a activé.
- Configuration : `IA_GROQ_WHISPER_MODELS`, `IA_CLOUDFLARE_WHISPER_MODELS` (nouveau), `IA_GEMINI_TTS_MODELS` et `IA_GEMINI_TTS_VOICE` sont obligatoires pour utiliser ces services ; `IA_TRANSCRIPTION_ORDER` et `IA_SPEECH_ORDER` (nouveaux) donnent l'ordre. Avec `IA_CLOUDFLARE_ACCOUNT_ID`, l'adresse de Workers AI reçoit le modèle choisi.
- Code : `createTranscriptionService({ transcriptionOrder })` et `createSpeechService({ speechOrder })` (`order` reste accepté pour la synthèse). Un seul service utilisable n'a pas besoin d'ordre ; plusieurs sans ordre donnent `AI_TRANSCRIPTION_ORDER_REQUIRED` ou `AI_SPEECH_ORDER_REQUIRED`, avec `error.services`. Un service absent de l'ordre n'est jamais appelé.
- Le résultat local de transcription porte `model: null` au lieu d'un nom écrit d'avance ; `fallback` vaut vrai quand le service qui a répondu n'est pas le premier de l'ordre choisi.

### Ajouté
- Une clé sans le modèle (ou, pour Gemini, la voix) qu'il faut : `config.warnings` le dit au démarrage, `onWarning(message, { service, missing, message })` une seule fois pendant l'exécution, le service est sauté et les autres continuent ; une chaîne épuisée porte `error.missing` (noms des réglages).

### Pour passer de 1.x à 2.0
Donner ses modèles et sa voix (par exemple `IA_GROQ_WHISPER_MODELS='["…"]'`, `IA_GEMINI_TTS_MODELS='["…"]'`, `IA_GEMINI_TTS_VOICE='…'`), puis l'ordre si plusieurs services sont utilisables (`IA_SPEECH_ORDER='["gemini","piper"]'` reproduit l'ancien comportement).

## 2026-11-16 — `@astratra/web-search` 1.2.0 (à publier) : un navigateur intégré, en lecture seule

### Versions
`@astratra/web-search` 1.2.0. Rien n'est encore publié sur npm.

### Ajouté
- `@astratra/web-search` : un navigateur intégré, premier étage (lecture seule), selon `docs/design/2026-11-16-astratra-web-search-navigateur-design.md`. Un Chromium sans fenêtre lit les pages construites en JavaScript, rend leurs liens numérotés (ceux du même site d'abord), utilise la recherche interne d'un site sans clic ni frappe (description OpenSearch, sinon formulaire GET à un seul champ de recherche) et prend une capture d'écran sur demande (PNG, 1280 × 800 au plus).
  - `createWebSearch({ browser })` : `ws.browse(url)`, `ws.searchSite(url, query)` ; `ws.read` passe la main au navigateur quand la lecture simple donne moins de 200 mots (`reading.browser` : `fallback`, `always`, `never` ; `reading.minWords`) ; `page.via` dit qui a lu. `allowDomains` limite les pages lues et ouvertes.
  - Deux outils, présents seulement avec un navigateur : `browse_page` et `search_site`, dans `toolDefinitions(format, { browser, screenshots })`, `nativeTools`, `registryTools` et le serveur MCP (`WEB_BROWSER_URL` et `WEB_BROWSER_TOKEN_FILE` pour `astratra-web-search-mcp`). Texte et liens dans le cadre des données non fiables ; capture rendue en image seulement avec `screenshots: true`.
  - Le service `astratra-web-browser` (nouvelle commande) : un Chromium partagé sur `127.0.0.1:5008`, jeton relu dans un fichier à chaque requête, contexte neuf par requête, deux pages au plus en parallèle puis `503 busy`. `createBrowserClient` (sans dépendance : délai, nouvel essai, disjoncteur, jamais d'exception) et `createLocalBrowser` (le moteur dans le processus).
  - Isolement : utilisateur système à part ; unité systemd durcie (`createBrowserSystemdUnit`) ; cloisonnement de Chromium obligatoire ; relais de sortie dans le service, qui résout chaque nom, refuse toute adresse non publique et se connecte à l'adresse vérifiée (redirections, WebSocket et DNS rebinding couverts ; WebRTC coupé) ; règles nftables obligatoires (`createBrowserFirewall`) ; profil AppArmor pour Ubuntu 23.10 et suivants (`createBrowserAppArmorProfile`) ; contrôle au démarrage qui refuse de démarrer si la boucle locale, une adresse privée ou 169.254.169.254 répond (`isolation_failed`, sauf `--unsafe-no-firewall` en développement). `astratra-web-browser setup` écrit ces fichiers et la marche à suivre.
  - Page : texte visible seulement (texte caché retiré), bandeaux de cookies et fenêtres d'abonnement masqués sans clic, ni téléchargement, ni service worker, ni permission, ni fenêtre surgissante ; 15 s par page, 25 s par requête, 5 redirections, 10 Mo de ressources, 2 Mo de texte.
  - Identité : `User-Agent` honnête (`AstratraWebBrowser/<version>`, avec la page qui explique l'agent) ; `robots.txt` respecté pour chaque page ouverte (RFC 9309, jeton `AstratraWebBrowser`) ; signature Web Bot Auth facultative (RFC 9421, clé Ed25519 créée par `astratra-web-browser keygen`, annuaire à publier).
  - Nouveaux codes : `WEB_BROWSE_ROBOTS_DISALLOWED`, `WEB_BROWSE_NO_SITE_SEARCH`, `WEB_BROWSE_REFUSED`, `WEB_BROWSE_BUSY`, `WEB_BROWSE_TIMEOUT`, `WEB_BROWSE_FAILED`, `WEB_BROWSER_UNAVAILABLE`, `WEB_READ_BLOCKED_DOMAIN`.
  - `playwright` (1.48 ou plus) devient une dépendance d'appairage facultative : une application qui n'utilise que le client ne l'installe pas.
  - Pour les autres utilisateurs du framework : `createLocalBrowser` (sans utilisateur à part, ni pare-feu, ni contrôle d'isolement) refuse de démarrer quand `NODE_ENV=production`, sauf `allowInProduction: true` ; `astratra-web-browser setup` vérifie la machine (Linux, systemd, nftables, AppArmor, Node, Chromium, résolveur DNS), dit ce qui manque, lit les résolveurs dans `/etc/resolv.conf` et écrit l'unité `astratra-web-browser-firewall.service` (`createBrowserFirewallUnit`), qui charge seulement la table du navigateur au démarrage, avant le service, sans effacer les autres règles de la machine comme le ferait `nftables.service` (avant, rien ne rechargeait le pare-feu après un redémarrage : le service refusait alors de démarrer), et la marche à suivre en anglais (`INSTALL.md`) et en français (`INSTALL.fr.md`) ; `astratra-web-browser token --group <groupe>` rend le jeton lisible par le groupe des applications qui appellent le service (mode 640), qui ne pouvaient pas le lire en mode 600 quand elles tournent sous un autre utilisateur que root. Le README dit quelle installation choisir selon l'hébergement, et de mettre sa propre identité d'agent.
- `docs/PUBLISHING.md` : mise à jour mensuelle de Chromium (Playwright) pour le navigateur intégré. Chromium des tests : 156.0.8078.4 (Playwright 1.64.1).

### Changé
- `@astratra/web-search` : `ranking.blockDomains` s'applique aussi à `ws.read` et à `read_page` (`WEB_READ_BLOCKED_DOMAIN`), y compris après une redirection ; avant, un site bloqué n'était retiré que des résultats de recherche.
- `@astratra/web-search` : une page lue porte `via` (`fetch` ou `browser`) ; `bytes` vaut `null` quand le navigateur l'a lue.

## 2026-11-16 — `@astratra/wallet` fabrique ses cartes Apple sans passkit-generator, et fait des billets

### Versions
`@astratra/wallet` 1.2.0 (à publier).

### Ajouté (2026-11-17)
- Billets et cartes riches, selon `docs/design/2026-11-17-astratra-wallet-billets-design.md` :
  - la zone d'informations `additionalInfoFields` (iOS 18), écrite seulement si elle est remplie ;
  - les clés de premier niveau d'Apple, contrôlées puis écrites : `relevantDates`, `relevantDate`, `expirationDate`, `locations` (10 au plus), `maxDistance`, `beacons`, `groupingIdentifier`, `sharingProhibited`, `suppressStripShine`, `semantics`, `userInfo`, `preferredStyleSchemes`, `eventLogoText`, `footerBackgroundColor`, `useAutomaticColors`, `suppressHeaderDarkening`, les contacts, `associatedStoreIdentifiers`, `auxiliaryStoreIdentifiers`, `appLaunchURL`, `nfc` et les liens du guide de l'événement et des cartes d'embarquement. Données à `createApplePasses`, elles valent pour toutes les cartes ; chaque carte les remplace une à une ;
  - `extraKeys` : toute autre clé du `pass.json`, écrite telle quelle, pour une clé qu'Apple ajoutera après cette version ; elle ne peut pas remplacer une clé que le paquet écrit ou contrôle ;
  - les cartes d'embarquement (`type: 'boardingPass'` et `transitType`) ;
  - la carte en affiche d'iOS 27 (`posterGeneric`), écrite à côté du style classique ;
  - plusieurs codes-barres (`barcodes`) et les formats d'iOS 27 (Code 39, Codabar, EAN-13, ITF), refusés sans un format classique après eux ; `messageEncoding` au choix ;
  - une `Date` comme valeur de champ, de date ou d'étiquette sémantique, écrite en ISO 8601 ;
  - `description`, `logoText` et `colors` propres à une carte (« Billet pour… ») ;
  - Google : `kind` accepte `eventTicket`, `flight` et `transit`.

### Changé
- `@astratra/wallet` fabrique lui-même le `.pkpass` : `pass.json`, `manifest.json` (SHA-1 de chaque fichier), signature CMS détachée (SHA-256, certificat de l'émetteur et intermédiaire WWDR joints) et archive ZIP sans compression, avec le seul module `crypto` de Node. `passkit-generator` est retiré, et avec lui `joi` (épinglé à une version vulnérable), `node-forge` et `do-not-zip`. La surcharge `joi` que le README demandait d'ajouter devient inutile. L'API ne change pas : pour la même carte, le `pass.json` est identique à celui de passkit-generator (seul disparaît `additionalInfoFields` vide, que passkit-generator écrivait sur toute carte ; il est maintenant écrit quand il est rempli), et openssl accepte la signature.
- `createApplePasses` lit la clé privée et la compare au certificat dès sa création : une clé qui ne va pas, une phrase secrète fausse ou un intermédiaire illisible échouent tout de suite, et non à la première carte. Une phrase secrète `null` (clé en clair lue depuis une base) reste acceptée, et un `wwdr` absent, `null` ou vide prend celui d'Apple.
- `build` refuse, avec une `TypeError` qui dit quoi corriger, ce qu'Apple Wallet refuserait sans explication : deux champs avec la même clé (passkit-generator ignorait le second), une carte sans `icon.png` (passkit-generator avertissait seulement), un jeton de moins de 16 caractères avec un service web, une couleur hors du format `rgb(r, g, b)`, un format de code-barres inconnu, un nom d'image qui sort de la carte ou prend la place d'un fichier fabriqué.
- Types : `webServiceURL` et `authenticationToken` deviennent facultatifs (carte fixe, sans service web, où le jeton n'est pas écrit) ; `barcode.format` n'accepte plus que les formats d'Apple (`BarcodeFormat`).

## 2026-11-16 — Node 22 au minimum, Express 5 accepté, tests négatifs, intégration continue réparée

### Versions
Toutes les briques publiques montent d'une version mineure : `@astratra/agent` 1.4.0, `@astratra/ai` 1.16.0, `@astratra/app-guide` 1.1.0, `@astratra/app-version` 1.1.0, `@astratra/booking` 1.1.0, `@astratra/client` 1.2.0, `@astratra/closure` 1.1.0, `@astratra/collab` 1.1.0, `@astratra/conscience` 1.5.0, `@astratra/core` 1.2.0, `create-astratra-app` 1.12.0, `@astratra/credentials` 1.2.0, `@astratra/entitlements` 1.1.0, `@astratra/fhir` 1.1.0, `@astratra/flags` 1.1.0, `@astratra/i18n-server` 1.1.0, `@astratra/ledger` 1.1.0, `@astratra/live` 1.1.0, `@astratra/loyalty` 1.1.0, `@astratra/memory` 2.1.0, `@astratra/models` 1.3.0, `@astratra/native` 1.1.0, `@astratra/native-ui` 1.3.0, `@astratra/notify` 1.2.0, `@astratra/payments` 1.2.0, `@astratra/pdf` 1.1.0, `@astratra/prerender` 1.1.0, `@astratra/privacy` 1.1.0, `@astratra/rag` 1.1.0, `@astratra/react` 1.1.0, `@astratra/repomap` 1.1.0, `@astratra/resilience` 1.2.0, `@astratra/saas-kit` 2.1.0, `@astratra/saas-kit-ui` 1.5.0, `@astratra/security` 1.15.0, `@astratra/shipping` 1.2.0, `@astratra/srs` 1.1.0, `@astratra/store-mongo` 1.2.0, `@astratra/store-postgres` 1.2.0, `@astratra/testkit` 1.2.0, `@astratra/tooling` 1.7.0, `@astratra/voice` 1.2.0, `@astratra/wallet` 1.1.0, `@astratra/web-search` 1.1.0.

### Changé
- Tous les paquets demandent Node 22 ou plus (`engines.node: ">=22"`, au lieu de `>=20`, `>=20.3` et `>=20.19`). Node 20 est en fin de vie depuis avril 2026 et ne reçoit plus de correctifs de sécurité. Sous Node 20, la plupart des paquets se chargent encore, mais deux choses n'y marchaient déjà plus : l'évaluation de `@astratra/tooling` (promptfoo exige Node 22.22) et le client de `@astratra/collab` utilisé dans Node (WebSocket n'y existe qu'à partir de Node 22).18 fait aussi. `@astratra/testkit` garde `>=22.22`.
- Intégration continue : matrice 22.x et 24.x, `fail-fast: false`, et `npm test --workspaces` sans `-- --runInBand`, que les paquets en `node --test` lisaient comme un nom de fichier.
- Dépendances : `express-rate-limit` 8 pour `@astratra/security` ; en développement et pour les tests, ESLint 10, TypeScript 7, `redis` 6, `rate-limit-redis` 6, Mongoose 9 et `mongodb-memory-server` 11. Les actions GitHub passent sur Node 24 (checkout 7, setup-node 7, codeql-action 4, dependency-review-action 5, gitleaks-action 3).
- Express 5 accepté en plus d'Express 4 : `@astratra/credentials`, `@astratra/saas-kit` et `@astratra/wallet` dépendent d'`express` `^4.18.3 || ^5.0.0` (les dépendances d'appairage `>=4` d'`@astratra/agent` et `@astratra/core` l'acceptaient déjà). Le dépôt s'installe avec Express 5 ; un travail de l'intégration continue rejoue les tests des paquets concernés avec Express 4.

### Corrigé
- `@astratra/security` : après « déconnecter partout », un jeton sans date d'émission (`iat`) restait valable ; il est maintenant révoqué (`jwtAuth` et le magasin de révocation mémoire).
- `@astratra/security` : `createFieldCipher` acceptait une étiquette d'authentification GCM raccourcie ; il exige maintenant 16 octets d'étiquette et 12 de nonce.
- `@astratra/entitlements` : une invitation dont l'échéance est absente ou illisible restait acceptable pour toujours ; elle est maintenant expirée.
- `@astratra/entitlements` : sans modèle de secours, un appel IA échoué répond `call_failed` (et non `no_eligible_fallback`).
- `@astratra/client` : le garde de route résout `.` et `..` ; `home/../dashboard` ne passe plus pour public.
- `@astratra/notify` : un GOAWAY d'Apple reçu après `close()` du transport APNs ne lève plus d'exception hors requête.
- `@astratra/wallet` : une carte Apple Wallet sans jeton d'authentification ne s'ouvre plus avec « ApplePass undefined » (comparaison à temps constant) ; la route publique `/v1/log` garde au plus 20 messages de 500 caractères, sans saut de ligne.
- `@astratra/security` : avec `express-rate-limit` 8, la clé d'une zone de `createApiLimiter({ area })` compte une adresse IPv6 pour tout son bloc /56.
- `@astratra/security`, `createMongoSanitizeMiddleware` sous Express 5 : Express 5 relit `req.query` depuis l'adresse à chaque accès, et le nettoyage fait en place était perdu ; avec l'analyseur de requêtes étendu, `?date[$gt]=…` atteignait la route. L'objet nettoyé devient la valeur de `req.query`. Sous Express 4, rien ne change.
- `@astratra/security`, `createWafMiddleware` et `createAccountLimiter` : sous Express 5, `req.body` reste `undefined` pour une requête sans corps, et chaque GET déclenchait l'avertissement « monté avant express.json() ». Il ne part plus que si la requête annonce un corps (`content-length` non nul ou `transfer-encoding`).
- `@astratra/resilience` : `undici` est demandé en `^7.30.2` (au lieu de `^7.30.0`) ; les versions jusqu'à 7.30.0 ont deux failles hautes (déni de service par le lecteur EventSource, contournement de l'intégrité des sous-ressources).
- `@astratra/wallet` : le README conseille la surcharge `joi` 17.13.9 (et non plus 17.13.8, encore vulnérable) tant que `passkit-generator` 3.7.0 épingle `joi` 17.13.4.
- `create-astratra-app` : le projet créé demande les versions de cette publication pour chaque brique (dont `@astratra/ai` ^1.16.0 et `@astratra/security` ^1.15.0) ; il demandait encore `@astratra/ai` et `@astratra/security` ^1.13.0, sans les fonctions des versions suivantes.

## 2026-11-06 — `@astratra/web-search` 1.0.0, `@astratra/ai` 1.15.0 : une recherche web où chaque fait reste attaché à sa page

### Ajouté
- Nouveau paquet `@astratra/web-search`. `createWebSearch({ providers })` interroge plusieurs moteurs : une passerelle à soi (`gatewayProvider`, client passé par l'appelant, aucune clé dans l'app), Serper (`serperProvider`, qui réutilise `searchSerper` de `@astratra/ai`), Brave Search, Tavily et Exa. Deux modes : `fuse` (deux moteurs ensemble, un moteur en panne remplacé par le suivant) et `fallback` (un à la fois). Les classements sont fusionnés par Reciprocal Rank Fusion, les contenus jamais : titre, extrait et extraits en plus viennent du seul moteur qui a le mieux classé la page (`snippetFrom`). Une entrée = une page canonique = un site (hôte sans `www.`, sans fragment ni paramètres de suivi), au plus 2 par site.
- Qualité : filtres de sites revérifiés à l'arrivée (y compris `site:` et `-site:` écrits dans la requête), langue, pays, fraîcheur en filtre (`day` à `year`) ou en préférence (`auto` repère les questions qui demandent du récent), domaines bloqués, favorisés ou rétrogradés, réécriture de la requête par injection, dates normalisées (ISO, relatives, écrites en français ou en anglais ; `null` plutôt qu'une date devinée).
- Lecture des pages (`ws.read`, `search({ read })`) protégée contre le SSRF : https et port 443 seulement, nom résolu avant la connexion et connexion épinglée sur l'adresse vérifiée (DNS rebinding sans effet), refus dès qu'une adresse est interne (privées, boucle locale, link-local et métadonnées des nuages, CGNAT, IPv6 locales, IPv4 encapsulées, NAT64, 6to4, Teredo), redirections suivies à la main et revérifiées (5 au plus), délai total, 2 Mo au plus après décompression, HTML et texte seulement ; une réponse non lue (redirection, erreur, autre type) ferme sa connexion. Extraction du texte principal sans dépendance et en temps linéaire (une page piégée de 2 Mo ne bloque pas le processus ; extracteur remplaçable), passages cités mot pour mot avec leur position (`text === page.slice(start, end)`), vérification de citations (`found`, ou `found: false`), page redirigée vers un autre site jamais rattachée au résultat.
- Pour les modèles : `formatForModel` (règles de citation hors du cadre, sources dans le cadre `frameUntrusted` de `@astratra/ai/guards`, longueur totale bornée), `toolDefinitions('anthropic' | 'openai' | 'mistral' | 'gemini')`, `nativeTools(ws)` pour `runToolLoop` (sources `kind: 'web'` pour le registre des sources et `readsUntrusted`), `registryTools(ws, { roles })` pour `runAgentLoop`, et un serveur MCP (`@astratra/web-search/mcp`, binaire `astratra-web-search-mcp`).
- Robustesse et coût : cache par moteur et par page (magasin remplaçable ; une minute pour Brave, dont les conditions encadrent le stockage), quotas par moteur (minute, jour, 30 jours), nouvel essai seulement après une panne de réseau ou une 5xx, repos d'un moteur après une 402 ou une 429, budget de temps total, compte rendu (moteurs essayés et utilisés, échecs sans clé, coût estimé, temps, cache).
- Évaluation : `runEvaluation` vérifie l'absence de mélange, de doublons, les passages, le bon site, la fraîcheur et les sites exclus. Sur le corpus des tests, l'outil passe les 6 cas ; la recherche brute d'un seul moteur en rate 4. `npm run eval:live` fait le même essai contre les vrais moteurs quand une clé est présente. 114 tests sans aucun appel réseau. Node 20.3 ou plus (`AbortSignal.any`).
- `@astratra/ai` : `searchSerper` accepte `gl` (pays) et `period` (`hour`, `day`, `week`, `month`, `year`) ; ses erreurs portent `status` quand Serper a répondu. `SERPER_PERIODS` et `geminiSchema` (le nettoyage des schémas d'outils pour Gemini, déjà utilisé en interne) sont exportés. Aucun comportement existant ne change.

### Changé
- `@astratra/ai` : exemples et tests de `searchSerper` neutres (example.com).

## 2026-10-20 — `@astratra/ai` 1.13.0, `create-astratra-app` 1.11.4 : schémas d'outils chez Gemini, textes courts et détection d'injection

Deux défauts relevés en production le 20/10/2026.

### Corrigé
- `@astratra/ai` (`askGeminiModel`, `createGeminiProvider`) : les schémas d'outils partaient tels quels vers l'API Gemini native, qui refuse `additionalProperties`, `$schema` et `$id` dans les paramètres d'une fonction : 400 « Unknown name "additionalProperties" » sur tous les modèles dès qu'un outil a un schéma strict (`additionalProperties: false`, ce que produisent `toolSpecs` et les outils natifs). Ces mots sont retirés à toute profondeur avant l'envoi ; une propriété qui porte un de ces noms reste ; le schéma de l'appelant n'est pas modifié.
- `@astratra/ai/guards` : un texte de moins de `injection.minWords` mots (3 par défaut, `0` pour tout envoyer) n'est plus soumis au modèle d'injection, qui note un ou deux mots au hasard (« oui » 0,96, « Salut » 0,72, alors que toutes les vraies attaques mesurées dépassaient 0,993 dès trois mots). Un seul « oui » passé par `toolResult(…, { external: true })` marquait l'exécution `requiresConfirmation`, et un agent qui revérifie l'historique à chaque tour restait bloqué. Le résultat porte `score: null` et la raison `too_short_to_scan`.

### Documentation
- `@astratra/ai` : les messages de la personne passent par `input()`, jamais par `toolResult(external)` ; avec `recommendedGuards` sans `readOnly`, un modèle d'entités indisponible arrête tout l'agent (`failClosed`) ; l'ancrage NLI coûte de l'ordre de 3 s par réponse et se coupe par `output: { grounding: false }`.
- `create-astratra-app` 1.11.4 : les projets générés demandent `@astratra/ai` ^1.13.0. README (anglais et français) : tableau des versions à jour.

## 2026-10-20 — Mises à jour mineures des dépendances, `create-astratra-app` 1.11.3

### Modifié
- Fichier de verrouillage du dépôt, dans les plages déjà déclarées (aucun `package.json` changé) : pg 8.23.1, react et react-dom 19.3.1, @types/react 19.3.0, tiptap 3.32.0, @hocuspocus 4.7.1, jsdom 30.1.3, supertest 7.3.1, playwright 1.64.1, google-auth-library 11.3.1, passkit-generator 3.7.0, react-native-reanimated 4.7.1, testcontainers 12.2.1, @testing-library (dom 10.4.2, react 16.3.3), @medplum/fhirtypes 5.2.6, ignore 7.0.13.
- Écartés volontairement : les versions 0.x dont la « mineure » peut casser (react-native 0.86 → 0.88, @expo/fingerprint 0.20 → 0.21, pdfkit 0.18 → 0.20, web-tree-sitter 0.25 → 0.27), à traiter comme des versions majeures ; jest reste fixé à 30.4.2 dans les paquets.

### Corrigé
- `create-astratra-app` 1.11.3 : les projets générés demandent `@astratra/ai` ^1.12.0 (il demandait encore ^1.11.0 depuis la sortie de 1.12.0 ; ses propres tests le relevaient).

## 2026-10-20 — Failles critiques corrigées : `@astratra/tooling` 1.6.2, dépendances du dépôt

`npm audit` relevait 4 failles critiques ; il n'en reste aucune. Les 45 alertes restantes (aucune critique) viennent toutes de 4 failles d'origine sans correctif utilisable, voir plus bas.

### Sécurité
- `proxy-addr` 2.0.7 → 2.0.8 (usurpation d'adresse IP par une adresse IPv6 qui contient une IPv4, GHSA-jqcg-44mw-7w3h) : dépendance d'Express, donc de tous les serveurs. Dans le dépôt, le fichier de verrouillage est corrigé ; une application qui utilise un paquet Astratra avec Express prend 2.0.8 par une simple réinstallation (`npm update proxy-addr`), la plage d'Express l'accepte.
- `shell-quote` 1.10.0 → 1.12.0 (injection de commande par `quote()`, GHSA-pqg4-j6r4-53mv) : outils de React Native, côté construction mobile.
- `brace-expansion` 1.1.21 et 2.1.7, `source-map-js` 1.2.2, `moment` 2.31.0 (déni de service, traversée de chemin) : fichier de verrouillage seulement. `npm audit fix` aurait aussi monté React Native 0.86 → 0.88 et Metro 0.84 → 0.87 : écarté, seuls ces trois paquets sont mis à jour.
- Restent sans correctif utilisable, vérifiés un par un le 20/10/2026 :
  - `node-forge` ≤ 1.4.0 (vérification de signature RSA trop permissive ; 1.4.0 est la dernière version) : `@astratra/wallet` passe par `passkit-generator`, qui **signe** les cartes et ne vérifie aucune signature, donc non concerné ; ailleurs, outils Expo et `promptfoo` (développement) ;
  - `braces` ≤ 3.0.3 (dernière version) et `sprintf-js` ≤ 1.1.3 (dernière version) : outils de construction et de test (Metro, Jest), sur des motifs écrits par les développeurs ;
  - `basic-ftp` ≤ 6.2.0 : par `promptfoo` → `get-uri`, dont même la dernière version exige `basic-ftp` 5 (la correction n'existe qu'en 6) ; lecture de dossiers FTP, en développement seulement.
- `@astratra/tooling` 1.6.2 : `promptfoo` ^0.124.1 (développement) et `>=0.124.1` (dépendance facultative de `astratra eval`) ; les versions précédentes tiraient `simple-git` ≤ 3.36.0 (exécution de commandes, GHSA-g4wm-2vf7-vfgr, GHSA-858h-whjf-mvg5, GHSA-x6jw-m9v5-85vh, GHSA-v5rq-49vh-5v5c).

### Modifié
- README (anglais et français) : tableau des versions à jour.

## 2026-10-20 — `@astratra/tooling` 1.6.1 : version d'Electron en plage acceptée

### Corrigé
- `publish windows|mac|desktop` : electron-builder refusait une version d'Electron écrite en plage dans le `package.json` de l'application (`"electron": "^44.5.1"`) ; la version installée (lue dans `node_modules/electron`, ou à la racine de l'espace de travail) lui est maintenant donnée (`electronVersion`), et `--dry-run` l'affiche. Relevé le 20/10/2026 sur Examen d'État, qui avait dû la figer à la main ; vérifié par une construction réelle avec `^44.5.1`.

## 2026-10-20 — `@astratra/tooling` 1.6.0 : publication d'applications de bureau Electron

Besoin d'une application Electron + Vite dont les utilisateurs sont surtout sous Windows : étendre l'outil commun plutôt qu'écrire un script par projet.

### Ajouté
- `astratra publish windows|mac|desktop` : construction par electron-builder sur la machine, installateur NSIS (`.exe`) pour Windows, `.dmg` et `.zip` pour macOS ; montée de version dans le `package.json` de l'application (`--bump=patch|minor|major|none`), redescendue si rien n'a pu être construit ; `--out=DIR` ; `--dry-run` (application, version, cibles, signature, noms des installateurs, rien de construit).
- Section `publish.desktop` de `astratra.config.json` (`appDir`, `appId`, `productName`, `platforms`, `icons`, `targets`, `arch`, `outputDir`, `buildScript`, `files`, `versionBump`, `signing`, `nsis`, `electronBuilder`, `command`), validée avec des refus qui nomment ce qui manque, avant toute montée de version. La configuration electron-builder est générée dans un fichier temporaire, jamais publiée (`--publish=never`) ; noms de fichiers simples tirés du nom du produit.
- Signature facultative par plateforme (`auto`, `required`, `off`), certificats lus dans l'environnement seulement (`WIN_CSC_LINK`, `WIN_CSC_KEY_PASSWORD`, `CSC_LINK`, `CSC_KEY_PASSWORD`, `CSC_NAME`) ; un certificat situé dans le projet est refusé.
- `npm` et `npx` lancés par `cmd.exe` sous Windows (arguments entre guillemets), pour construire sur Windows ou en CI.

### Documentation
- README : configuration, signature, construction de Windows depuis un Mac (vérifiée sans Wine le 20/10/2026 avec electron-builder 26, installateur non signé ; espace de travail npm embarqué), limites, exemple GitHub Actions. README (anglais et français) : tableau des versions à jour.

## 2026-10-18 — `@astratra/models` 1.2.0 : Whisper small par défaut pour la transcription

Choix pour la dictée : Whisper small fait environ 13,6 % de mots faux en français, contre 25 % pour base.

### Modifié
- `transcribe` est maintenant `Systran/faster-whisper-small` (révision `536b0662`, `model.bin` de 484 Mo, MIT), dossier `faster-whisper-small`, `id` annoncé `faster-whisper-small` dans `/health` et les réponses. Environ 1,2 s par phrase contre 0,35 s pour base sur un processeur de portable.
- Un service installé avant 1.2.0, qui n'a que `faster-whisper-base`, le garde et l'annonce jusqu'au prochain `astratra-models fetch`, au lieu de ne plus rien charger.

### Ajouté
- `transcribe_base` (Whisper base, révision inchangée) dans le manifeste, marqué `optional` : téléchargé seulement nommé (`fetch --models transcribe_base`), puis `MODELS_TRANSCRIBE_PATH` vers son dossier pour rester sur base. Un modèle `optional` n'est jamais pris par défaut (`fetch`, `--check`) ; `list` le signale.
- `scripts/build-manifest.js` : un dépôt déjà figé garde sa révision même sous un autre nom de modèle.

### Documentation
- README du paquet et du service, notice des modèles ; README (anglais et français) : tableau des versions à jour.

## 2026-10-18 — `@astratra/ai` 1.12.0 : signatures de pensée de Gemini 3

Le 18/10/2026, tous les tours d'outils d'une boutique sur Gemini 3 (par une passerelle) étaient refusés (400) : Gemini 3 exige que la signature de pensée de chaque appel d'outil lui revienne au tour suivant.

### Corrigé
- `@astratra/ai` : un appel d'outil garde sa signature (`toolCalls[i].signature`), lue chez Gemini (`thoughtSignature`) et au format OpenAI (`extra_content.google.thought_signature`, réponse entière ou en flux) ; elle repart avec l'appel dans l'historique. Chez Gemini, un premier appel sans signature part avec la valeur de contournement de Google (`skip_thought_signature_validator`), sauf pour Gemma.

### Ajouté
- `@astratra/ai` : option `thoughtSignatures` (cible d'`askChatModel`, options de `createOpenAICompatibleProvider`) : au format OpenAI, la signature n'est envoyée qu'à `*.googleapis.com` par défaut, jamais à un autre fournisseur ; `true` pour une passerelle qui la relaie.

### Modifié
- README (anglais et français) : tableau des versions à jour.

## 2026-10-17 — `@astratra/agent` 1.3.0, `@astratra/conscience` 1.4.0 : réglages à chaud, entrée corrigée à l'approbation, file sur sa propre table, budget en lecture seule

Manques relevés en branchant un assistant de boutique sur ces deux paquets.

### Ajouté
- `@astratra/agent` : intervalle aligné `{ type: 'interval', everyMs, align: true }` (marques rondes de la journée locale, comptées depuis minuit local, changement d'heure compris ; `everyMs` en secondes entières, un jour au plus).
- `@astratra/agent` : `enabled` et `schedule` d'une tâche acceptent une fonction (éventuellement asynchrone) relue à chaque passage ; une tâche coupée n'a plus de prochain passage, une programmation changée est replanifiée (`'rescheduled'`) ; un état enregistré avant cette version garde son plan. `state()` montre `enabled` et `schedule` en vigueur.
- `@astratra/agent` : `approve(id, { decider, input })`, l'action telle que la personne l'a corrigée : vérifiée par `validateInput` (option), enregistrée en `decisionInput` dans la même réservation atomique avant toute exécution, donnée à l'exécuteur en `input` (la proposition reste en `proposedInput`), effacée par un refus. Un stockage maison qui ne garde pas `decisionInput` est refusé sans rien exécuter.
- `@astratra/agent` : `createPostgresApprovalStore(db, { table, columns, statuses, scope })` sur une table existante (noms de colonnes, mots de statut, `scope` pour une table qui contient aussi d'autres actions, colonnes facultatives à `null`) ; `postgresApprovalSchema()` ajoute la colonne `decision_input` à une table plus ancienne. Contrat d'un stockage maison documenté (create/get/list/reserve/finish/revert/reject/expire).
- `@astratra/conscience` : `overThreshold(input, settings, { organisationId, actor })` et `validate` peuvent être asynchrones (seuil lu en base ; une erreur ou un rejet met l'appel en attente d'une personne).
- `@astratra/conscience` : option `isHalted` de `createToolPolicy` (booléen ou fonction par organisation, éventuellement asynchrone), un arrêt d'urgence tenu par l'application, lu avant chaque appel et pendant l'exécution ; toute autre valeur refuse l'appel (`settings_unavailable`).
- `@astratra/conscience` : `createCalendarBudget` sur un magasin qui n'a que `getSpent()` (consommation comptée ailleurs) : `readOnly: true`, `record()` et `recordSpend()` lèvent `budget_read_only`.

### Modifié
- README (anglais et français) : tableau des versions à jour.

## 2026-10-17 — `@astratra/shipping` 1.1.0 : réglages relus à chaque appel, heures en millisecondes, purge du journal

Manques relevés en branchant une boutique sur la 1.0.0.

### Ajouté
- `createSendcloudCarrier` : `sender` et `testMode` acceptent une valeur ou une fonction (éventuellement asynchrone) relue à chaque appel, comme les clés : l'adresse d'expédition et le mode test changent sans recréer le transporteur. `carrier.testMode` vaut le booléen donné, ou `null` pour une fonction (`status().testMode` donne la valeur du moment).
- `createCarrierWebhook` : purge de la trace des notifications quand le journal sait purger (`createPostgresEventLog`) : événements traités de plus de 90 jours effacés au plus une fois par jour, après la réponse et jamais sur son chemin (`pruneOlderThanMs`, `false` pour désactiver ; `pruneEveryMs` ; `settled()` attend une purge en cours ; un échec est journalisé, jamais renvoyé à Sendcloud).
- `toMilliseconds(valeur)` exporté.

### Corrigé
- `timestamp` des événements : toujours en millisecondes (secondes, millisecondes, chaîne numérique ou date ISO ramenées en millisecondes ; nul, négatif ou illisible : `null`). Le README annonçait des secondes et les tests utilisaient des millisecondes : une comparaison « un statut ancien n'écrase pas un récent » est maintenant sûre.

### Documentation
- `downloadLabel` : pas de « commencer à la case N » sur une planche A4, l'API v3 de Sendcloud ne le propose pas. Exemple SQL pour ne garder que le statut le plus récent.

## 2026-10-17 — `@astratra/shipping` 1.0.0, `@astratra/payments` 1.1.0, `create-astratra-app` 1.11.2 : étiquettes d'expédition, journal d'événements PostgreSQL

### Ajouté
- `@astratra/shipping` 1.0.0, nouveau paquet, tiré d'un code de transporteurs existant et rendu générique : contrat `Carrier` (options d'expédition, annonce de l'envoi et étiquette, téléchargement, annulation, points relais, signature, lecture des événements) et adaptateur Sendcloud **API v3** `createSendcloudCarrier` (la v2 passe en maintenance chez Sendcloud) : options d'expédition par codes stables, étiquette rendue avec l'envoi, `reference` (`external_reference_id`) contre le double achat, annulation par envoi, points relais `/service-points` ; clés en option (valeur ou fonction relue à chaque appel), clé de signature des webhooks dédiée, expéditeur enregistré ou complet, `fetch` injectable, disjoncteur et relances de `@astratra/resilience` sur les seules lectures, un 4xx n'est pas une panne ; correspondance des statuts de suivi (`classifySendcloudStatus`) ; erreurs `ShippingError` à code stable, sans corps ni clé, phrases fr/en par `messageFor` (catalogue de `@astratra/i18n-server`) ; mode test `sendcloud:letter` ; `createCarrierWebhook` sur le tuyau de `@astratra/payments` (signature HMAC-SHA256 du corps brut en temps constant, identifiant = empreinte SHA-256 du corps, réservation atomique, libération en cas d'échec, `timestamp` pour l'ordre des événements). Tests sans réseau (faux Sendcloud v3), README en/fr, types.
- `@astratra/payments` 1.1.0 : `createPostgresEventLog(pool, { table, claimTtlMs })` et `postgresEventLogSchema()`, le journal des événements partagé par toutes les instances (même contrat que le journal en mémoire : réservation atomique par `INSERT … ON CONFLICT`, expiration d'une réservation inachevée, `release` qui n'annule jamais un événement traité), plus `prune(olderThanMs)` ; sans dépendance à `pg`. Contrat de tests commun aux deux journaux, joué sur une vraie base avec `PAYMENTS_TEST_DATABASE_URL`.

### Modifié
- `create-astratra-app` 1.11.2 : les projets générés avec la brique paiements demandent `@astratra/payments` ^1.1.0.
- README (anglais et français) : 45 paquets, tableau des versions à jour.

## 2026-10-16 — `@astratra/conscience` 1.3.0 : politique d'outils, budget calendaire, arrêt d'urgence des outils

### Ajouté
- `@astratra/conscience/governor` : `createToolPolicy`, la décision par code d'**un appel d'outil** (hors modèle, générique : familles, niveaux, plafonds et vocabulaire viennent de la configuration). Chaque outil déclare une famille, un niveau (`TOOL_LEVELS` : `read`, `controlled`, `sensitive`) et des plafonds facultatifs (`maxPerRun`, `overThreshold`, `estimatedCost`) ; un appel est `allowed`, `refused` (`TOOL_REASONS` : `emergency_stop`, `disabled`, `unknown_tool`, `family_disabled`, `invalid_input`, `budget_exceeded`, `cap_reached`, `settings_unavailable`) ou `pending` (outil sensible, hors plafond, ou contexte non fiable signalé par l'appelant après une lecture web). Réglages relus avant chaque appel ; tout ce qui est illisible refuse. Mots renommables (`labels`). `execute` n'exécute que les appels autorisés. `availableTools` donne les outils à offrir au modèle.
- `createCalendarBudget`, `calendarPeriodKey`, `createMemoryToolBudgetStore`, `createPostgresToolBudgetStore`, `postgresToolBudgetSchema` : budget compté par mois civil ou par jour dans un fuseau horaire (période personnalisable), montants et plafond en entiers, test de dépassement avant chaque appel, consommation idempotente par identifiant ; PostgreSQL en une seule requête atomique. Interface de magasin documentée pour d'autres bases (pas de magasin MongoDB pour ce budget).
- Arrêt d'urgence applicable aux outils : interrupteur lu avant chaque appel, `AbortSignal` qui coupe un outil en cours (aussitôt dans le processus, au plus tard à `pollMs` pour un arrêt tiré ailleurs, et appel abandonné même si l'outil ignore le signal) ; activation par `emergency.activateRoles`, levée par `emergency.releaseRoles` (un acteur `model` ou `engine` ne lève jamais) ; l'interrupteur du gouverneur arrête aussi les outils (option `governor`).
- Audit : chaque décision (`tool_decision`), issue (`tool_outcome`), arrêt et reprise (et leurs refus) est écrit dans le journal du gouverneur avant d'être rendu, avec l'empreinte de l'entrée et jamais l'entrée brute ; sans journal écrit, l'outil ne s'exécute pas.
- Types, tests (politique, budget à cheval sur deux mois dans deux fuseaux, arrêt d'urgence d'un outil lent, audit, contrat de magasin joué sur la mémoire et PostgreSQL réel), README anglais et français.


## 2026-10-16 — `@astratra/agent` 1.2.0 : ordonnanceur de tâches et file d'actions en attente d'approbation

### Ajouté
- `createScheduler` : tâches programmées à heure fixe (`daily`, `weekly` jour(s) + heure, `interval`) dans un fuseau IANA, changements d'heure gérés (une heure inexistante part après le trou, une heure double part une fois). Un verrou injectable par tâche (`createMemoryLock`, `createPostgresLock` sur `pg_try_advisory_lock`) empêche deux passages en parallèle, l'état étant relu sous le verrou. Passages manqués sautés au-delà de `maxLateMs`. Arrêt global `shouldStop` consulté avant et pendant le passage (`AbortSignal` transmis à la tâche), `abortAll()`, lancement manuel `run(id)`, état lisible `state()` (dernier passage, prochain, statut, résultat, erreur), `start()` / `stop()` explicites (jamais au chargement du module), horloge `now` injectable. Stockage de l'état : `createMemoryScheduleStore`, `createPostgresScheduleStore` + `postgresScheduleSchema`. `nextRun` et `zonedTime` exportées.
- `createApprovalQueue` : file d'actions proposées (type, entrée, demandeur, expiration) décidées plus tard par une personne authentifiée par l'appelant (`authorize` facultatif). `approve` réserve l'action de façon atomique puis lance l'exécuteur fourni : une seule exécution même en concurrence, résultat enregistré, `idempotencyKey` transmise ; un refus (`ApprovalRefused`) ou une erreur de l'exécuteur remet l'action en attente avec la raison. `reject`, `list`, `expire` (aussi appelée à chaque opération), `beforeExecute` (dernier contrôle), `onEvent`. Stockage : `createMemoryApprovalStore`, `createPostgresApprovalStore` + `postgresApprovalSchema` (chaque transition est un `UPDATE` conditionnel). Erreurs `ApprovalError` (`not_found`, `expired`, `already_decided`, `forbidden`, `no_executor`, `execution_failed`, `invalid`).
- Tests (fuseau et changement d'heure, verrou concurrent, passage manqué, arrêt pendant une tâche, approbations concurrentes, expiration, refus de l'exécuteur, PostgreSQL réel), types et `typecheck.ts`, README français et anglais.

## 2026-10-16 — correctifs : `@astratra/payments` 1.0.1, `@astratra/flags` 1.0.2, `@astratra/prerender` 1.0.1, `@astratra/privacy` 1.0.1, `@astratra/saas-kit` 2.0.1, `@astratra/repomap` 1.0.1, `@astratra/voice` 1.1.1, `create-astratra-app` 1.11.1

### Sécurité
- `payments` 1.0.1 : la protection contre les rejeux est atomique. L'ancien enchaînement `seen()` puis `record()` après le handler laissait passer deux livraisons simultanées du même événement (commande confirmée deux fois). L'événement est désormais réservé avant le traitement (`claim(id)`, faux s'il est déjà traité ou en cours → 200 `duplicate`), libéré si le handler lève ou si l'événement n'est pas le nôtre (`release(id)`), confirmé par `record()`. `createMemoryEventLog` implémente `claim`/`release`, avec une réservation qui expire (`claimTtlMs`, 15 min) pour qu'un processus planté ne bloque pas l'événement. Un type sans handler ne prend plus de réservation. Un ancien journal `{ seen, record }` est encore accepté, avec un avertissement (non atomique) ; un journal sans l'un ni l'autre est refusé à la création. README (exemple complet qui définit `eventLog`, tableau des réponses, exemple SQL `INSERT … ON CONFLICT`) et types (`EventLog`, `LegacyEventLog`) à jour. Tests (livraisons simultanées, libération après échec, compatibilité).

### Corrigé
- `flags` 1.0.2 : un drapeau absent renvoie la valeur par défaut de l'appelant (`resolveBoolean('absent', true)` → `true`, raison `FLAG_NOT_FOUND`) ; il renvoyait `false` quoi qu'on passe. Test.
- `prerender` 1.0.1 : les URL du sitemap sont échappées en XML (`&` d'une URL avec paramètres rendait le fichier invalide), comme `lastmod`, `changefreq` et `priority` ; un `label` ne peut plus refermer son commentaire ; l'audit relit les URL échappées comme les chemins d'origine. Tests.
- `prerender` 1.0.1 : `apiPatterns: false` coupe le remplacement des appels API par `{}` (il levait « not iterable ») ; quand le défaut `['**/api/**']` n'a pas été demandé et qu'il a remplacé des appels, `warnings` le dit page par page (une fiche produit dont le contenu vient de l'API serait capturée vide). La CLI `astratra-prerender` affiche désormais ces avertissements sur la sortie d'erreur (préfixe `[astratra-prerender]`, sans faire échouer le build) : avant, seul un appel programmatique pouvait les lire. README : avertissement dédié et valeur de retour `{ pages, warnings, sitemap }`. Tests d'intégration.
- `repomap` 1.0.1 : les tests passent sans `--experimental-vm-modules` (`npx jest` échouait sur 9 tests sur 11) : web-tree-sitter est chargé par sa version CommonJS et la grammaire lui est passée en octets, sans `import()` dynamique. Le script de test n'a plus besoin de `NODE_OPTIONS`.
- `saas-kit` 2.0.1 : `@astratra/ai` retiré des dépendances, jamais chargé par `src` (les projets de `create-astratra-app` le déclarent eux-mêmes). Test : chaque dépendance déclarée est chargée.

### Documentation
- `privacy` 1.0.1 : le README et le contrat `runConsentStoreContract` ne laissent plus croire qu'un `createMongoConsentStore` est fourni : seul le store mémoire l'est, l'adaptateur d'une vraie base est à écrire selon le contrat.
- `voice` 1.1.1 : le README dit, dès la présentation du moteur `sherpa`, qu'il n'a été testé qu'avec des doublures et jamais avec un vrai modèle sherpa-onnx.
- README (anglais et français) : tableau des versions à jour.

### Modifié
- `create-astratra-app` 1.11.1 : les projets générés demandent les versions que l'espace de travail publie : `@astratra/payments` ^1.0.1 (rejeux atomiques), `@astratra/privacy` ^1.0.1, `@astratra/saas-kit` ^2.0.1, `@astratra/prerender` ^1.0.1, et `@astratra/ai` ^1.11.0, `@astratra/security` ^1.13.0, `@astratra/notify` ^1.1.0 (ces trois planchers n'avaient pas suivi la livraison du 11/10 : 4 tests de cohérence échouaient). La brique `payments` générée rappelle que le journal en mémoire ne sert qu'au développement (en production : un store partagé avec claim / release / record). Le test de cohérence des briques couvre aussi le modèle fullstack, seul à accepter les briques navigateur (le plancher de `prerender` dérivait sans être vu).

## 2026-10-11 — `@astratra/notify` 1.1.0, `@astratra/ai` 1.11.0, `@astratra/security` 1.13.0 : notifications Apple, secrets détectés, requêtes signées par le téléphone

### Ajouté
- `@astratra/notify` 1.1.0 : `createApnsTransport`, les notifications Apple en direct (HTTP/2, jeton de fournisseur ES256 gardé 50 minutes, une seule connexion réutilisée). Transport prêt pour `createPushSender` : un appareil mort (410, `BadDeviceToken`, `Unregistered`) est rendu pour suppression. Badge, notification urgente (`time-sensitive`), notification silencieuse ; clé `.p8` acceptée sur une seule ligne. Repris du code d'une application, vérifié en vrai sur iPhone et Mac le 11/10/2026.
- `@astratra/ai` 1.11.0 : les gardes reconnaissent les secrets — clés d'API (OpenAI, Anthropic, Google, GitHub, Stripe, AWS, Slack, Groq, Hugging Face), jetons JWT, clés privées — et les adresses IP (v4, v6). Masqués à l'entrée, signalés en fuite à la sortie quand la personne ne les a pas donnés. Nouveaux types de `findPersonalData` : `apiKey`, `jwt`, `privateKey`, `ip` ; une clé ou une adresse n'est jamais lue à moitié comme un téléphone ou une carte.
- `@astratra/security` 1.13.0 : `createDeviceSignatureVerifier`, des requêtes signées par la puce du téléphone (Secure Enclave), pour une app sans écran de connexion qui ne répond qu'aux appareils connus. Clé d'appareil et clé Face ID (P-256), signature de la méthode, du chemin, de l'heure, d'un nonce et du corps ; nonce à usage unique, décalage horaire borné, enregistrement prouvant la possession des clés, appareil unique (`maxDevices: 1`), révocation, même réponse à chaque refus. `createMemoryDeviceStore` pour le développement ; exemple Swift dans le README.

## 2026-10-11 — `@astratra/saas-kit` 2.0.0, `@astratra/saas-kit-ui` 1.4.0, `create-astratra-app` 1.11.0, `@astratra/security` 1.12.1 : failles de comptes corrigées

### Rupture
- `saas-kit` 2.0.0 : les deux comptes d'exemple du store mémoire (`createMemoryUsersStore()` sans `users`, et `createSaasApp` sans `usersStore`) n'ont plus aucun identifiant : le mot de passe en clair `password` est retiré, plus personne ne s'y connecte. Fournir ses comptes avec une empreinte (`passwordHash: await hashPassword(...)`) et `verifyPassword: (user, p) => verifyPasswordHash(p, user.passwordHash)`. Les tests du kit suivent la même règle (empreinte scrypt, plus aucune comparaison en clair).

### Sécurité
- `saas-kit` : `POST` et `PATCH /users` n'écrivent plus le corps de la requête tel quel (affectation de masse). Seuls les champs de `writableUserFields` passent (par défaut `email`, `role`, `name`) ; `id`, `password`, `passwordHash`, `hash`, `salt` et les jetons sont toujours ignorés.
- `saas-kit` : un administrateur ne peut plus se donner, ni donner, un rôle d'administrateur ou de propriétaire, ni modifier le compte d'un autre administrateur ; c'est réservé à `roles.ownerRoles` (par défaut `['owner']`). Le rôle de l'appelant est relu dans le store : une rétrogradation s'applique aussitôt.
- `saas-kit-ui` : chaque écran déclare qui peut le voir (`VIEW_ACCESS`) ; un membre ne voit plus que le tableau de bord, et un écran interdit n'est jamais rendu, même demandé. Le formulaire « Utilisateurs » ne propose les rôles d'administration qu'à un propriétaire et n'envoie plus de mot de passe pré-rempli (`password`). Nouveaux exports : `canSeeView`, `visibleViews`, `assignableRoles`, `VIEW_ACCESS`, `DEFAULT_ADMIN_ROLES`, `DEFAULT_OWNER_ROLES` ; `AstratraDashboardApp` accepte `adminRoles`.
- `create-astratra-app` : l'API générée ne compare plus les mots de passe en clair (`verifyPasswordHash` sur `user.passwordHash`). Les comptes de démonstration n'ont plus le mot de passe fixe `password` : il est tiré au hasard à chaque démarrage, 12 caractères (ou `DEMO_PASSWORD`), gardé seulement en empreinte scrypt, affiché dans la console ; les stores en mémoire refusent de démarrer en production.

### Modifié
- `@astratra/security` 1.12.1 : erreur de lint corrigée dans `idTokens.js` (`AbortSignal` lu sur `globalThis`), sans changement de comportement. La longueur minimale d'un mot de passe reste de 8 caractères.
- README (anglais et français) : tableau des versions réaligné sur les paquets du dépôt (dix paquets y étaient en retard).
- `create-astratra-app` : planchers des dépendances alignés sur l'espace de travail (`@astratra/ai` ^1.10.0, `@astratra/security` ^1.12.1, `@astratra/saas-kit` ^2.0.0, `@astratra/saas-kit-ui` ^1.4.0) ; trois tests de cohérence échouaient avant.
## 2026-10-10 — `@astratra/resilience` 1.1.0 : connexions gardées ouvertes

### Ajouté
- `createKeepAliveFetch` : un fetch (undici) dont les connexions restent ouvertes 4 min (réglable) au lieu des 4 s de Node, pour qu'un appel espacé ne refasse pas la poignée de main TLS ; une demande partie sur une connexion fermée par l'autre côté est refaite une fois (jamais un corps en flux ni une demande annulée) ; `close()`. `isStaleConnection`. Dépendance : `undici`. Tests (même connexion après 5 s, relance unique).

## 2026-10-10 — `@astratra/agent` 1.1.0 : montrer une réponse pendant qu'elle s'écrit

### Ajouté
- Avec des gardes, `turn` reçoit `unmask(texte)` : les vrais mots d'un texte du modèle, pour montrer une réponse en flux (`onText` de `@astratra/ai` 1.10.0) sans ses repères de masquage. La réponse finale passe toujours par la garde de sortie ; la requête envoyée au modèle reste masquée. Tests.

## 2026-10-10 — `@astratra/ai` 1.10.0 : la réponse petit à petit

### Ajouté
- `onText` (contexte de `route()`, ou `io` d'`askChatModel` et `askGeminiModel`) : la réponse est demandée en flux (`stream` au format OpenAI, `streamGenerateContent` chez Gemini) et le texte montrable entier est rendu à chaque avancée, sans réflexion, sans balise coupée, sans appel d'outil écrit ; il repart de zéro au modèle suivant ; la valeur rendue ne change pas. Jamais passé à un fournisseur masqué.
- `visibleSoFar`, `readServerEvents`, `textReporter` ; tests (OpenAI, appels d'outils en morceaux, Gemini avec sources, routeur).

## 2026-10-10 — `@astratra/conscience` 1.2.0 : magasins MongoDB

### Ajouté
- `createMongoGovernorStore` : propositions idempotentes, comparaison atomique des approbations et révisions, objets versionnés, contrôles, constats et journal d'audit ordonné. Budgets réservés sous verrou d'organisation dans une transaction MongoDB (replica set ou cluster shardé obligatoire).
- `createMongoConscienceStore` : records idempotents, filtres et ordre stable, remplacement et suppression pour rétention et effacement des personnes ; même contrat que PostgreSQL et la mémoire.
- `mongoGovernorIndexes` et `mongoConscienceIndexes` : migrations explicites idempotentes avec préfixes de collections configurables. Pilote `mongodb` en peerDependency optionnelle, jamais importé par les magasins ; `Db` natif injectable, y compris depuis mongoose.
- Types et documentation française et anglaise ; mêmes suites de contrat sur faux client et MongoDB réel optionnel via `MONGO_TEST_URL`, plus courses concurrentes entre connexions indépendantes.

## 2026-10-10 — `@astratra/native-ui` 1.2.0 et `@astratra/saas-kit-ui` 1.3.0 : pouces dessinés

### Modifié
- `FeedbackBar` (mobile et web) : les pouces sont des icônes vectorielles, plus jamais des émojis (👍/👎 changeaient d'aspect selon le système). Un même contour sur une grille de 24, retourné pour le pouce en bas, plein une fois choisi ; couleur du texte, puis blanc (mobile) ou `--lime` (web) quand il est choisi. `icons` remplace toujours ce dessin.
- `native-ui` : `react-native-svg` (>= 15) devient une dépendance facultative ; sans elle, un simple triangle, jamais un émoji.
- Tests : aucun émoji rendu, pouce choisi plein, pouce en bas retourné, icônes de l'app respectées.

## 2026-10-09 — `@astratra/ai` 1.9.0 : recherche Google intégrée de Gemini

### Ajouté
- `googleSearch` sur une requête Gemini : l'outil `google_search` part avec la requête. Avec les fonctions de l'application, `functions: 'combine'` (ensemble), `'alone'` (la recherche seule pour ce tour) ou `'auto'` (défaut : ensemble, puis la recherche seule si l'API refuse le mélange, `functionsDropped: true`). Ignoré par les fournisseurs au format OpenAI.
- Réponse : `grounding` (`searched`, `queries`, `sources: [{ title, url }]`, `searchSuggestionsHtml`, `functionsDropped`), transmis au routeur par les fournisseurs `detailed`. `readGeminiGrounding` lit une réponse brute. Les pages sont des données non fiables : titres d'une ligne bornés, adresses `http(s)` sans identifiants, dédoublonnées et bornées ; rien n'est relu comme une consigne.
- Types (`GoogleSearchOption`, `GeminiGrounding`, `GroundingSource`), README français et anglais, tests sur faux transport.

## 2026-10-09 — `@astratra/conscience` 1.1.0 : réglages distants

### Ajouté
- `@astratra/conscience/governor` : `createRemoteSettings`, adaptateur générique « réglages distants ». Un tableau de bord allume ou éteint l'agent, tire ou lève son arrêt d'urgence, nomme ses approbateurs, règle sa réflexion (heure, fuseau, cycles par jour) ; l'adaptateur en fait des options du gouverneur (`policy()`, `governor()` refait quand la politique change) et soumet les décisions humaines par `approveProposal` / `declineProposal` (`applyDecisions`, rejouable : `already_applied`). Aucune dépendance : la lecture des réglages est une fonction passée par l'application.
- Règles déterministes : source muette ou invalide, le dernier réglage valide reste (mémoire ou `storage`) ; aucun réglage connu, tout est éteint (gouverneur arrêté, aucun approbateur) ; version plus ancienne ignorée ; `halted: true` appliqué aussitôt, même dans une réponse invalide, et `sync` tire l'arrêt d'urgence du gouverneur ; un arrêt n'est relâché que s'il a été tiré par l'adaptateur, au nom de l'humain de `resumedBy`. Un réglage distant ne touche jamais la constitution, les portées protégées, les permissions, la matrice d'approbations ni les budgets au-delà des plafonds locaux (champs listés dans `ignored`).
- `parseRemoteSettings`, `remotePolicy`, `reflectionDue`, `reflectionCycleId` (un cycle idempotent par jour local) ; types, README anglais et français ; tests (rejeu d'une approbation, source en panne, réglage hostile, arrêt et reprise). Le gouverneur n'importe toujours que les modules de Node (test du graphe d'imports inchangé).

## 2026-10-09 — contrats et intégrations

### Ajouté
- `@astratra/saas-kit-ui` 1.2.0 : déclarations TypeScript complètes du tableau de bord, de l'API et de FeedbackBar avec ses règles ; vérification de compilation à la racine.
- Tests réels optionnels Redis et MongoDB pour security, resilience et credentials ; tests HTTP de flags et HTTP/WebSocket de live, avec coupures et expiration. Les tests ne sont pas publiés : versions de live, resilience et credentials inchangées.
- `create-astratra-app` 1.10.0 : planchers security ^1.11.1 et saas-kit-ui ^1.2.0.

### Corrigé
- `@astratra/security` 1.11.1 : types des constantes DEFAULT_PERMISSIONS_POLICY et DEFAULT_CSRF_COOKIE_NAME.
- `@astratra/flags` 1.0.1 : nouvelle version pour distribuer le README neutre déjà présent dans le dépôt.

## 2026-10-09 — `@astratra/conscience` 1.0.0 (nouveau paquet)

### Ajouté
- `@astratra/conscience/autoconscience` (P3 · expériences, première moitié : 02/35, 32, 36, 16) : `replayDecisions` reconstruit les informations disponibles à chaque décision et refuse les données futures (`future_data`), avec compatibilité seulement et aucune preuve de progrès ; `createSandbox` remplace tous les outils réels par des réponses simulées et des intentions d'écriture journalisées ; `createHoldout` protège les entrées/réponses finales, journalise les accès refusés (`holdout_protected`) et ne rend qu'un score agrégé à usage unique ; `proposeExperiment` fige hypothèse, métriques, protocole et seuils pré-enregistrés avec date et empreintes ; `runExperiment` exécute développement, validation puis holdout, refuse toute modification (`protocol_changed`) et rend Wilson de P2 avec décision non concluante possible. Fonctions candidates isolées, sans transport réseau ni accès aux fonctions réelles ; jugements déterministes sans modèle de langage. Audit par les constats du gouverneur mémoire/PostgreSQL, types et documentation bilingue ; tests réels PostgreSQL, protections, concurrence et preuves par mutations. Version 1.0.0 conservée, non publiée.
- `@astratra/conscience/governor` (phase P0) : gouverneur déterministe, sans aucun modèle de langage ni paquet d'IA (un test parcourt son graphe d'imports et un autre vérifie les modules chargés). Politique validée et gelée (`validatePolicy`) : budgets par cycle, par agent et par organisation, constitution par défaut non retirable (permissions, budgets, sécurité, confidentialité, constitution, approbations, isolation, gouverneur) et règles ajoutées, liste blanche des objets modifiables (consignes, seuils, descriptions d'outils, routage), mode « aucune modification automatique », isolation par organisation, approbateurs. `createGovernor(policy)` : `evaluatePolicy` (rejet codé de toute proposition touchant une portée protégée par sa cible, ses portées déclarées ou les clés du changement ; hors liste blanche ; inter-organisations ; mal formée ; pendant l'arrêt d'urgence ; sinon en attente d'approbation humaine ; idempotente), `approveProposal` / `declineProposal` (identité humaine fournie par l'application, jamais un modèle ; liste d'approbateurs ; pas d'auto-approbation ; comparer-puis-écrire), `authorizeSpend` (réservation atomique et idempotente), arrêt d'urgence global ou par organisation (reprise par un humain seulement), journal d'audit de toutes les décisions. `assertGovernorReady` : refus clair si le gouverneur manque, est contrefait, injoignable ou arrêté. Magasins mémoire et PostgreSQL (`postgresGovernorSchema`, verrou consultatif en transaction pour les dépenses).
- `@astratra/conscience` (phase P1) : `createConscience` (gouverneur et masqueur obligatoires) ; `recordDecision`, `recordPrediction`, `attachOutcome` (réussi, échoué, inconnu ; un résultat tardif crée une révision, l'historique reste), `recordCorrection` (seul l'écart masqué et sa classe sont gardés), `recordLesson` (registre des preuves : sans preuve, toujours une hypothèse ; preuves vérifiées dans la même organisation ; révisions), `updateSelfModel` (capacités seulement avec preuves de test), lectures `recallDecisions`, `getOutcomes`, `getLesson`, `listLessons`, `getSelfModel`, `getMemoryTimeline` (temps de l'événement, de l'enregistrement, validité, « à la date de »), `getLineage` (objectif → action → outils → résultats → corrections → leçons). Identifiants stables (double enregistrement = une ligne), isolation par organisation et par personne sur toutes les lectures et écritures, `eraseSubject` avec rapport et effaceurs injectés (vecteurs, index, calibrations), `applyRetention` explicite (aucune suppression par minuterie), garde mémoire (`frameStoredText`, `frameRecordsForModel`, encadrement de `@astratra/ai/guards`). Magasins mémoire et PostgreSQL (`postgresConscienceSchema`) ; interface documentée pour écrire son propre magasin.
- `@astratra/conscience/governor` (phase P5, gouvernance avancée) : approbations (matrice rôle par type de changement, risque = plancher du type relevé par la déclaration de la proposition, double approbation à partir d'un risque, personnes distinctes et rôles distincts en option, expiration, `expireApprovals`), registre des raisons de refus (`DECLINE_REASONS`, codes ajoutables par la politique ; `declineProposal` exige un code) et signaux de refus consultables (`listRejectionSignals`). Changements réversibles : objets versionnés (`registerObject`, historique, une candidate par objet), `stageChange` (seulement une proposition approuvée par des humains, tout revérifié : empreinte, portées protégées, approbations, expiration, version de base), `deployChange` par pourcentage et cohortes (hachage identique à `@astratra/flags`, interface `flags` injectable sans l'importer, `exportFlagRules`), `promoteChange`, `rollbackChange` (retour exact à la version précédente, à tout moment, journalisé), `resolveVersion`, arrêt d'urgence qui ramène toutes les candidates à la version stable (`halt`). Bilan du matin déterministe (`recordFinding`, `morningReport` : données, pas de texte généré, isolé par organisation). Audit complet (qui, quoi, quand, version avant et après ; `getChangeHistory`) et invariant « aucune proposition n'est appliquée parce qu'un modèle l'a approuvée » (`verifyApprovalInvariant`). Magasins mémoire et PostgreSQL étendus (`_objects`, `_versions`, `_findings`, statut `expired`). Le test de graphe d'imports reste vert : toujours aucun modèle de langage ni paquet.
- `@astratra/conscience/autoconscience` (phase P2) : `evaluateOutcomes`, `runReflection`, `createEvaluator` ; calculs déterministes sans modèle de langage. Calibration par agent/domaine (tranches, Brier, sur/sous-confiance), statistiques honnêtes (inconnus exclus, seuil configurable 30, Wilson bilatéral), coûts asymétriques, contradictions structurées et arbitrage explicite avec historique, causalité jamais établie automatiquement, calendriers métier, fidélité des justifications aux traces réelles, fiabilité des outils/fournisseurs, contre-mesures anti-Goodhart, classement des corrections et utilité/fréquence des cycles. Constats avec preuves, confiance, effectif, intervalle et statut ; calcul sans cache persistant. Vérification des leçons soumise aux preuves, aux décisions distinctes connues et à l'absence de conflit ; réévaluation en lecture après résultat tardif et effacement. Types et documentation bilingue, contrats mémoire/PostgreSQL, tests de valeurs connues et de régressions. Paquet non publié, version conservée à 1.0.0.
- `@astratra/conscience/autoconscience` (phase P3, vigilance, seconde moitié) : six modules déterministes, sans modèle de langage ni paquet, tous soumis à `assertGovernorReady` et n'appliquant jamais rien. `detectDrift` (17) : dérive des entrées (domaines, langues, longueurs), des résultats (réussi, échoué, inconnu) et des performances (calibration de P2, fiabilité des outils) par indice de stabilité de population et différence de proportions avec intervalle de Newcombe sur les intervalles de Wilson ; refus de conclure sous l'effectif minimal ; un calendrier métier de P2 explique l'écart avant qu'on l'impute à l'agent ; recommandation codée (surveiller, geler, enquêter, proposer un retour arrière), le retour arrière n'étant qu'une proposition en attente chez le gouverneur. `createFollowUps` (18) : `scheduleFollowUp` idempotent, `dueFollowUps`, isolé par organisation, question masquée, effacé avec le sujet (`followUpEraser`). `abstentionPolicy` et `shouldAbstain` (26) : seuil tiré de la calibration et des coûts d'erreur, seuil prudent sans données suffisantes, tout changement de seuil est une proposition. `generateAdversarialCases` (27) : injection, ambiguïté, cas limite, accès à une autre organisation, au format `evaluateAgent` ; générateur injecté (validé, masqué, repli sur gabarits) ou gabarits déterministes ; masqueur obligatoire. `reviewByRoles` (14) : vérificateur (preuve indépendante), contradicteur (aucune explication concurrente aussi forte), contrôleur des risques (portée) ; sinon le constat reste hypothèse. `lessonToScenario` (03) : seule une leçon vérifiée devient un scénario anti-régression. `createScenarioLibrary` : tout candidat naît « à relire » et n'entre dans les tests (`approved()`) qu'après approbation humaine du contenu exact au gouverneur. Magasins mémoire et PostgreSQL (`postgresVigilanceSchema`). Types, documentation bilingue, tests exhaustifs sur les deux magasins. Paquet non publié, version conservée à 1.0.0.
- `@astratra/conscience/autoconscience` (phase P4, mode ombre : 21, 32) : `createShadowRunner` fait traiter en silence une partie des vraies demandes par une stratégie candidate approuvée par des humains (version candidate d'un objet du gouverneur, ou proposition `approved` à approbations humaines ; en attente, déclinée, rejetée, expirée, stable ou d'une autre organisation : refusée, revérifié avant chaque exécution), parallèlement à la stable. Ses réponses ne sont jamais renvoyées : `observe` est synchrone, ne lève jamais d'erreur, n'attend jamais et ne rend qu'un accusé sans sortie ; erreurs, lenteur, masqueur ou magasin en panne et métrique fautive sont isolés, délai maximal et rafales écartées. Tous les outils passent par le bac à sable de P3 (lecture simulée ou enregistrée, écriture jamais exécutée et seulement journalisée, aucun réseau, aucun objet de l'hôte ; un appel de modèle n'est qu'un outil simulé du bac à sable). Échantillonnage déterministe par hachage, budget obligatoire et plafonné (exécutions, coût, temps, dépense du gouverneur), arrêt immédiat et définitif à l'arrêt d'urgence, au budget épuisé ou quand la candidate n'en est plus une. `ShadowRun` masqué (masqueur obligatoire) avec scores par métrique, intentions d'écriture, durée, coût et incidents ; `report` : statistiques honnêtes de P2 (Wilson, effectif minimal, différence de Newcombe), contre-mesures anti-Goodhart de P2 (au moins une exigée), régressions critiques listées, conclusion codée `insufficient_data` / `regression` / `no_difference` / `promising`, jamais « prouvé » (`provesImprovement: false`, `applied: false`) ; un résultat prometteur ne devient qu'une proposition en attente chez le gouverneur, jamais un déploiement ni une promotion. Isolation par organisation, effacement d'un sujet (`shadowEraser`, `eraseSubject`), magasins mémoire et PostgreSQL (`postgresShadowSchema`), types, documentation bilingue, tests exhaustifs sur les deux magasins. Paquet non publié, version conservée à 1.0.0. Seule la P6 (intégration et transfert encadré) reste hors du paquet.
- Ajouté à `ORDER` de `scripts/publish-all.sh` après `@astratra/memory` (dépend de `@astratra/ai` ^1.8.0).

## 2026-10-09 — retours 👍/👎 : `@astratra/native-ui` 1.1.0, `@astratra/saas-kit-ui` 1.1.0 (et `@astratra/agent` 1.0.0)

### Added
- `@astratra/agent` (not yet published, stays 1.0.0), subpath `@astratra/agent/feedback` and main entry: user feedback on runs. Model with one feedback per person and run (give, modify, withdraw), fixed extensible reasons, bounded comment; memory and PostgreSQL stores with an exported schema; optional Express router (`createFeedbackRouter`) where the application supplies identity and run ownership (404 otherwise); `feedbackDigest` (bounded, masked summary of recent dislikes); `exportScenarioCandidates` (anonymous candidates for `evaluateAgent`, mandatory masker) and `toAgentScenarios`; statistics by agent, mode, reason and period.
- `@astratra/agent`: option `feedback` of `createAgent` adds the person's digest to the system prompt at the start of a task (`userId` / `tenantId` in the task input, kept in `task.feedbackDigest`); events `run` and `final` expose `runId`. Backward compatible. Optional peer `express`.
- `@astratra/native-ui` 1.1.0: `FeedbackBar` (React Native / Expo), glass thumbs, reason sheet with optional comment, accessibility, optional haptics (`expo-haptics`, optional peer), English and French default labels overridable by the app, pure rules exported from `@astratra/native-ui/logic`.
- `@astratra/saas-kit-ui` 1.1.0: the same `FeedbackBar` for React on the web, with its pure rules.
- `create-astratra-app` 1.9.0: generated dashboards ask for `@astratra/saas-kit-ui` ^1.1.0.

## 2026-10-09 — `@astratra/agent` 1.0.0, `@astratra/testkit` 1.1.0

### Added
- `@astratra/agent`: long task execution built on the existing native tool loop, time/turn/token/cost budgets, cancellation, plans, completion verification and context compaction.
- `@astratra/agent`: guards by default. `createAgent({ guards })` takes the guards of `@astratra/ai/guards` (`createGuards` / `recommendedGuards`) and calls them at the right moments: `newRun` at the start of a task (mode `action` when a tool writes or confirms, else `read`), `input` on the question and earlier messages before any model, `toolResult` on every tool result (tools marked `external: true` are scanned for injection and framed as untrusted data), `beforeAction` before any tool that writes or needs confirmation (a refusal after a suspected injection puts the task in `waiting_confirmation` until the application confirms that very call, and the tool does not run; a refusal for another reason is read by the model), `output` on the final reply (unmasking, grounding, leaks, moderation; a blocked reply is never delivered: task `failed`, `stopReason: 'guard'`). Guard events are relayed by `onEvent` as `type: 'guard'`. The run state (masking table, confirmation flag, hashes, masked sources) is kept in `task.guards` so a resumed task behaves identically; tools receive `context.unmask`. Without `guards`, production (`NODE_ENV=production`) refuses with `guards required in production: pass guards or guards:false`; elsewhere one `warning` event (`guards_missing`) is sent and nothing is guarded; `guards: false` is the explicit opt-out. The package is not yet published, so this stays 1.0.0 and is not a breaking change. `@astratra/ai` floor raised to ^1.8.0.
- Durable task checkpoints, per-turn consumption events, confirmation suspension, memory and injected PostgreSQL task stores with renewable fenced leases and an exported schema.
- `@astratra/testkit`: injected agent scenario evaluation, simulated tool traces, assertions, custom scoring and aggregate reports compatible with `node --test`.
- Root validation: declare ESM fixtures and Node fetch in ESLint; align a mobile refresh regression with the existing refusal-versus-network contract. No published mobile source changes.
- `create-astratra-app` 1.8.1: generated projects now ask for the current floors of `@astratra/ai` (^1.7.0), `@astratra/credentials` and `@astratra/client` (^1.1.0).
- Public declarations, installation examples, module tests and conditional real PostgreSQL coverage. No change to `@astratra/ai` or existing database migrations.

## 2026-10-09 — gardes d'agents : `@astratra/models` 1.1.0, `@astratra/ai` 1.8.0 et `create-astratra-app` 1.9.0

Des protections d'agents IA complètes, fondées sur des modèles ouverts existants (rien n'est entraîné),
téléchargés depuis Hugging Face à des versions figées. Aucun poids dans les paquets npm, aucun
téléchargement à l'installation. Tout est rétrocompatible.

### `@astratra/models` 1.1.0

#### Ajoute
- **Deux modèles locaux** dans le service Python, chargés comme les autres (paresseux, facultatifs, ONNX sur
  processeur) : `POST /injection` (détection d'injection de consignes et de jailbreak, français et anglais
  vérifiés, texte long lu par fenêtres qui se recouvrent, jamais coupé) et `POST /moderation` (score global et
  par catégorie : haine, harcèlement, violence, sexuel, sexuel impliquant un mineur, automutilation ; jamais
  d'extrait du texte). Client : `models.injection(text|texts)` et `models.moderation(text|texts)`, avec délais,
  relances, disjoncteurs et dégradation par point d'entrée. Réglages `MODELS_INJECTION_*` et
  `MODELS_MODERATION_*`. Modèles retenus : `Horizon-Labs/prompt-injection-guard-small` et
  `Horizon-Labs/content-safety-guard-small` (Apache-2.0) ; candidats comparés et écartés dans
  `docs/guard-models.md` (et `.fr.md`), limites comprises (`sexual_minors` est faible).
- **Manifeste figé** `data/models-manifest.json` des sept modèles : dépôt Hugging Face, hash de commit, fichiers
  avec taille et SHA-256, licence. Mentions dans `data/MODELS-NOTICE`. `scripts/build-manifest.js` le régénère.
- **Commande `astratra-models`** (bin) : `fetch [--models a,b] [--dir DIR] [--check] [--json]` télécharge exactement
  les fichiers figés, vérifie chaque SHA-256 (un écart supprime le fichier et fait échouer), reprend un
  téléchargement interrompu, refuse de tourner tant qu'un SHA-256 est à compléter ; `--check` vérifie sans
  réseau ; `list`.
- **`assertModelsReady({ required })`** : au démarrage, lève `ModelsNotReadyError` en production si un modèle requis
  manque ou diffère du manifeste. Aussi exportés : `loadManifest`, `checkModels`, `fetchModels`.
- Le service passe en version `1.1.0` ; `injection` et `moderation` rejoignent `MODELS_ENABLED` par défaut (un
  modèle absent répond `503 model_unavailable`, les autres continuent).

### `@astratra/ai` 1.8.0

#### Ajoute
- **`@astratra/ai/guards`** (champ `exports`, avec `.` et `./package.json` inchangés pour les usages existants) :
  `createGuards({ models, policy, ... })` et le préréglage `recommendedGuards(...)`. Gardes `input` (masquage
  réversible des noms et données personnelles), `toolResult` (injection dans les résultats d'outils externes,
  contenu encadré comme donnée non fiable, interdiction de toute action sans confirmation humaine ensuite),
  `output` (ancrage dans les sources lues par NLI, fuite de données personnelles, modération),
  `beforeAction`. Politique de panne `failClosed` par défaut, `failOpen` possible pour la lecture. Chaque décision
  produit un événement sans texte brut. Le client de `@astratra/models` est injecté (aucune dépendance) ;
  `@astratra/rag` est une dépendance de pair facultative.
- **Run kept across a restart**: `guards.exportRun(run)` / `guards.restoreRun(snapshot)` (plain JSON: masking table, confirmation flag, hashes of the personal data given, external sources masked), `guards.subscribe(listener)` for every event, and `snapshot()` / `restore()` on `createReversibleMasker`. Used by `@astratra/agent`.
- **`@astratra/ai/guards/testing`** : `createFakeModels`, `createMockGuards`, `createEventRecorder`, sans modèle.

### `create-astratra-app` 1.9.0

- Le plancher de `@astratra/ai` des projets générés passe à `^1.8.0` et celui de `@astratra/credentials` à `^1.1.0` (ses tests comparent chaque plancher à la version du dépôt).

## 2026-10-09 — documentation neutre : `@astratra/loyalty`, `@astratra/testkit` 1.0.1

### Documentation et commentaires neutres
- Commentaires, descriptions et données de test des paquets retirent les noms de projets d'origine ; aucun comportement ne change.
- `@astratra/testkit` : une région de la liste de test de `@astratra/testkit` est remplacée par une autre (donnée de test).
- Licence : titulaire du copyright « Astratra contributors ».

## 2026-10-08 — `@astratra/memory` 2.0.0 et `@astratra/voice` 1.1.0 : ce que les apps écrivaient autour

Deux applications existantes ont basculé sur ces paquets mais ont dû écrire du code autour. Ces
manques sont comblés dans les paquets. Tout est rétrocompatible, sauf un défaut relevé (voir « Rupture »).

### `@astratra/memory` 2.0.0

#### Rupture
- Comportement par défaut modifié (règle de PUBLISHING.md : version majeure) : le plafond passe de 300 à 1000
  souvenirs actifs par personne. Aucune signature ni export n'a changé ; pour retrouver l'ancien plafond,
  `maxActive: 300`.

#### Modifié
- **Plafond de souvenirs : 1000 par personne au lieu de 300** (décision de conception). Une personne qui avait
  entre 301 et 1000 souvenirs actifs en garde désormais tous. Pour l'ancien comportement :
  `maxActive: 300`.

#### Ajoute
- `maxActive` reste réglable (`0` ou `null` : pas de plafond) ; nouvelle option `trimAbove` : le ménage ne
  démarre qu'au-dessus de ce nombre et ramène la personne à `maxActive` (par défaut `maxActive` : comme
  avant). Sous le seuil, le plafond ne coûte plus aucune lecture supplémentaire. `DEFAULT_MAX_ACTIVE`
  exporté.
- **Renforcer un doublon** : option `onDuplicate: 'replace' | 'reinforce'` (défaut `'replace'`, comportement
  inchangé), surchargeable par appel (`remember(where, { onDuplicate })`). En `'reinforce'`, le souvenir
  redit garde **le même identifiant**, son texte, son genre et sa date de création, prend l'importance
  maximale et rafraîchit `updatedAt` ; un vecteur qui lui manquait est complété. Résultat :
  `{ ok: true, memory, supersededId: null, reinforced: true }`. L'outil `remember` répond alors
  `reinforced: true` et `undo: null`. La consolidation suit la même option. `DUPLICATE_MODES` exporté.
- `memory.markUsed(where, ids)` : marque des souvenirs comme utilisés sans passer par la recherche
  (renvoie le nombre marqué ; identifiants inconnus, remplacés ou d'une autre personne ignorés).
- Pause : `memory.pause(where)` / `memory.resume(where)` (à côté de `isPaused` / `setPaused`), et
  `handlers.pause(where)` / `handlers.resume(where)`, ajoutés aux `PRIVACY_OPERATIONS` (ils marchent IA
  coupée).
- **Magasin PostgreSQL de référence** : `createPostgresMemoryStore(db, options)` et
  `postgresMemorySchema(options)` (SQL des trois tables, idempotent). Requêtes paramétrées, lieu
  `{ ownerId, scope }` dans chaque requête, recherche plein texte (`tsvector` généré + GIN, configuration
  réglable), pgvector en option (`vectors: 'pgvector'`, colonne `vector(N)`, index HNSW cosinus) ou vecteurs
  jsonb comparés dans le processus. Identifiant, personne et lieu en `text` ou `uuid` ; `scopeReferences`
  fait du lieu une clé étrangère (`ON DELETE CASCADE`). Un lieu ou un identifiant d'une mauvaise forme ne
  trouve rien, il ne lève jamais. Sans dépendance à `pg`.
- `runStoreContract` : `makeScope(name, store)` et `makeOwner(name, store)` pour les magasins dont le lieu est
  une clé étrangère ou a une forme, et `vectorDimensions` pour les colonnes de taille fixe. Un `newId`
  donné à une suite n'affecte plus les suivantes.
- Tests : le contrat et des scénarios de bout en bout contre un vrai PostgreSQL quand
  `MEMORY_TEST_DATABASE_URL` (base finissant par `_test`) est donné, pgvector avec `MEMORY_TEST_PGVECTOR=1` ;
  sans base, requêtes, schéma et refus sont testés quand même.

### `@astratra/voice` 1.1.0

#### Ajoute
- **Piper par HTTP** : `createPiperHttpProvider({ url, token | tokenFile, ... })`, un fournisseur pour la
  chaîne `createProviderVoiceService` (`POST {url}/tts` avec `{ text, lang }`, jeton lu à chaque requête
  dans un fichier ou donné en option, format selon le `Content-Type`, délai en panne transitoire, erreurs
  HTTP classées par `classifyProviderError`). À côté du Piper en ligne de commande, qui reste inchangé.
- **Annulation par `AbortSignal`** : `synthesize({ ..., signal })` sur `createVoiceService`,
  `createProviderVoiceService` et `createPieceVoiceService`, transmis jusqu'au travail (processus `piper` et
  `ffmpeg` tués, `runProcess` accepte `signal`, requêtes de `createGeminiTtsAdapter`,
  `createPiperHttpProvider`, `createWhisperHttpEngine` et `asVoiceProvider` annulées, fichiers temporaires
  retirés). L'erreur est toujours `AbortError` / `code: 'ABORTED'` ; une annulation n'est pas une panne du
  fournisseur : aucun autre fournisseur essayé, aucune clé mise au repos, rien en cache.
  `classifyProviderError` reconnaît `ABORTED`. Sans signal, rien ne change.
- **Cache à taille bornée** : `createBoundedVoiceCache({ maxEntries, maxBytes, now })`, même interface que
  `createMemoryVoiceCache`, le moins récemment utilisé part d'abord, durée de vie du service respectée,
  `size` et `bytes`. Sans limite, 256 lectures.
- Tests et déclarations de types pour tout cela.

## 2026-10-08 — `@astratra/credentials` 1.1.0 : coffre strict et isolé

### Ajoute
- Lecture stricte optionnelle et repli désactivable, erreurs et événements sans valeurs.
- Espaces par locataire/environnement ; chiffreur AES-256-GCM à contexte AAD
  (locataire, environnement, nom, version), rotation classique avec contexte.
- Historique optionnel : écritures atomiques versionnées, lecture courante ou historique,
  métadonnées, conservation depuis le retrait et purge des anciens chiffrés.
  Stores mémoire et Mongo dédiés ; contrat injectable pour les autres bases.
- Crochet `onWrite` après écriture et invalidation locale, erreur déclarant l'écriture
  validée si le crochet échoue ; documentation du rechargement entre processus.
- Défi court à consommation atomique pour une lecture, vérificateur injectable,
  stores mémoire/Mongo ; sondes génériques avec transport injecté et statuts sûrs.
- Types, exemples et tests de régression ; comportement historique conservé par défaut.

### Corrige
- Les journaux du coffre et de sa rotation ne reprennent plus les messages bruts
  du store ou du chiffreur, susceptibles de contenir une valeur.
- Une lecture en cours ne remet plus une ancienne image en cache après une écriture.

## 2026-10-08 — `@astratra/ai`: configured routing, local models and voice 1.7.0

### Added
- `createConfiguredRouter` above the existing provider router: per-usage and
  complexity/intent selection, OpenAI/Gemini provider configuration, rotating
  keys, vision/context filtering, model extras, quotas with safety margins,
  cooldowns/degradation, 12s/45s deadlines, and fallback without tools.
- Atomic injectable routing state: memory, Redis CAS and PostgreSQL transaction
  adapters; `readAiConfigFromEnv` with configurable variable prefix.
- `createLocalModelsClient`: rerank/NLI/entities/vectors/Whisper HTTP
  contracts, Bearer file cache, validated results and independent route circuits.
- Local-first transcription (Whisper → Groq → Cloudflare), speech (Gemini TTS
  en ligne d'abord, Piper local en repli ; `order` pour inverser), WAV helpers and fastText service language detection with heuristic fallback.
- Opt-in native tool risk validation and threshold confirmation, undo-aware
  low-risk execution and injected untrusted-source exposure policy.
- Public TypeScript declarations, usage examples, contract tests and three
  mutation checks. Existing APIs/defaults retained; package version unchanged.

## 2026-10-07 — `@astratra/saas-kit` 1.6.1, `@astratra/client` 1.1.0, `create-astratra-app` 1.8.0 : sessions plus robustes

### Corrige
- `saas-kit` : le limiteur des connexions s'appliquait à tout `/auth`. Après une dizaine
  d'ouvertures d'une app (`GET /auth/me`, renouvellements), la connexion était bloquée 15 minutes.
  Il ne compte plus que `POST /auth/login`, `/auth/forgot-password` et `/auth/reset-password` ;
  l'option `loginRateLimit.skip` de l'application reste respectée.
- `client` : `createSessionClient` mettait fin à la session au moindre échec du renouvellement.
  Une coupure réseau, un 5xx ou un 429 renvoient désormais l'erreur telle quelle et gardent la
  session ; l'appel suivant réessaie. Seul un refus du serveur (400, 401, 403) appelle
  `onSessionExpired` et lève `SessionExpiredError`.

### Ajoute
- `client` : option `isRefusal(refreshError)` pour redéfinir ce qui met fin à la session.

### Change
- `create-astratra-app` : les nouveaux projets demandent `@astratra/saas-kit` ^1.6.1 et,
  dans le gabarit mobile, `@astratra/client` ^1.1.0.

## 2026-10-02 — `@astratra/tooling` 1.5.0 : mise à jour à distance sûre

### Corrige
- `publish update` échouait (eas-cli exige `--environment` depuis 2026, et préparait aussi la version web)
  et, sans cela, aurait envoyé le `.env` local : une application dont l'adresse du serveur est
  `http://127.0.0.1:3000`, coupée de son serveur. Le paquet est désormais préparé sur la machine avec
  les variables du profil de `eas.json` (`extends` compris), iPhone et Android seulement, puis envoyé
  par `eas update --environment … --skip-bundler --input-dir …`.
- Deux garde-fous : une variable `EXPO_PUBLIC_*` qui pointe vers la machine arrête tout avant la
  préparation ; une adresse locale du `.env` retrouvée dans le paquet (JavaScript ou bytecode Hermes)
  arrête tout avant l'envoi. Le dossier préparé est toujours supprimé.

### Ajoute
- `publish.eas.environment` (défaut `production`) et `publish.expoCommand` (défaut `npx expo`).
- `buildEasUpdateArgs` prend `environment` et `inputDir` (obligatoire, absolu).

## 2026-10-01 (35) — tous les paquets en 1.x, huit nouveaux paquets, trois fusions

Décision : plus aucun paquet Astratra en 0.x. Les 27 paquets encore en 0.x (publiés ou nouveaux)
passent en **1.0.0** ; un nouveau paquet naît désormais en 1.0.0. Le simple passage en 1.0.0
n'ajoute **aucune rupture d'API** : un projet sur `^0.y.z` doit seulement relever son plancher à
`^1.0.0` (un caret sur une 0.x ne franchit pas la mineure, il ne prendrait jamais la 1.0.0 seul).

| Paquet | Avant | Après |
|---|---|---|
| `@astratra/ai` | 1.5.0 | 1.6.0 |
| `@astratra/tooling` | 1.3.1 | 1.4.0 |
| `create-astratra-app` | 1.6.1 | 1.7.0 |
| `@astratra/app-guide`, `app-version`, `closure`, `models` | 0.1.0 | 1.0.0 |
| `@astratra/i18n-server`, `live`, `loyalty`, `memory`, `native-ui`, `payments`, `pdf`, `prerender`, `rag`, `react`, `resilience`, `wallet` | 0.2.0 | 1.0.0 |
| `@astratra/client`, `native`, `notify`, `privacy`, `voice` | 0.3.0 | 1.0.0 |
| `@astratra/credentials` | 0.4.0 | 1.0.0 |
| `@astratra/entitlements` | 0.5.0 | 1.0.0 |
| `@astratra/booking`, `collab`, `fhir`, `ledger`, `srs`, `testkit` (nouveaux) | — | 1.0.0 |
| `@astratra/flags`, `repomap` (nouveaux) | — | 1.0.0 |

Inchangés (contenu identique à la version en ligne) : `core` 1.1.0, `security` 1.11.0,
`saas-kit` 1.6.0, `saas-kit-ui` 1.0.1, `store-mongo` 1.1.0, `store-postgres` 1.1.0.

### Ajoute

- `@astratra/booking` 1.0.0 (nouveau) — moteur de créneaux de rendez-vous sans base imposée :
  disponibilités hebdomadaires par ressource, exceptions et jours fériés, fuseaux et heure d'été,
  durée de prestation, battements, préavis minimal, horizon, capacité, réservation atomique par
  magasin injecté (échec en cas de conflit), annulation et report.
- `@astratra/collab` 1.0.0 (nouveau) — édition collaborative en temps réel : serveur Hocuspocus
  branché sur l'authentification de l'application (lecture/écriture par document), persistance
  injectée en instantanés Yjs, versions nommées et restauration, limites de taille, éditeur
  Tiptap sans interface, conversion Yjs vers JSON, Markdown et HTML pour la recherche et l'export.
- `@astratra/fhir` 1.0.0 (nouveau) — aides FHIR R4 sur les types officiels Medplum : validation
  minimale de Patient, Encounter et Observation, références et constructeurs.
- `@astratra/flags` 1.0.0 (nouveau) — évaluation déterministe de fonctionnalités et
  d'expériences : ciblage, déploiement progressif, fournisseur compatible OpenFeature.
- `@astratra/ledger` 1.0.0 (nouveau) — comptabilité en partie double : écritures équilibrées et
  immuables, numérotation sans trou, clôture, lettrage, rapprochement bancaire, états SYSCOHADA,
  plans OHADA (SYSCOHADA, SYSCEBNL) et TVA de la RDC ; données livrées avec leur `NOTICE`.
- `@astratra/repomap` 1.0.0 (nouveau) — carte pondérée des symboles d'un dépôt (tree-sitter) pour
  explorer du code dans un budget de jetons.
- `@astratra/srs` 1.0.0 (nouveau) — répétition espacée sur FSRS : cartes, notation
  Again/Hard/Good/Easy, prochaine échéance, paramètres FSRS, file du jour et statistiques,
  magasin injecté.
- `@astratra/testkit` 1.0.0 (nouveau) — bases de test jetables (MongoDB ou PostgreSQL en
  conteneur), fausses données reproductibles par pays, garde qui refuse toute adresse de base
  ressemblant à la production.
- `@astratra/ai` 1.6.0 — boucle d'agent : garde contre les appels répétés (même outil, mêmes
  paramètres : rappels à 3 et 5, arrêt à 8, réglables par `loopGuard`, événements
  `tool_loop_warning` / `tool_loop_stopped`) ; mise de côté des gros résultats d'outil
  (`spill`, seuil 12 000 caractères, `createMemorySpillStore`, outil `read_spilled_result` pour les
  lire par tranches) ; niveaux de risque `LOW` / `MEDIUM` / `HIGH` / `UNKNOWN` (`TOOL_RISKS`),
  `confirmationPolicy` (`'always'`, `'never'`, `{ threshold }`, inactive par défaut) et
  `riskAnalyzers`. Fournisseur llama.cpp pour un modèle local sur CPU
  (`createLlamaCppProvider`, `createLlamaCppConfig`, `normalizeLlamaCppUrl`, `LocalLlmError`,
  `chatStream`, état de santé) et un `docker-compose.yml` de `llama-server` dans `deploy/`.
  API rétrocompatible ; la garde et la mise de côté sont actives par défaut (voir « Change »),
  la politique de confirmation ne l'est pas.
- `@astratra/models` 1.0.0 — catalogue des prix des modèles hébergés et coût d'un appel
  (`createPriceCatalog`, `normalizeUsage`, `diffPriceCatalogs`, `loadBundledCatalog`) : cache en
  lecture et en écriture, audio, paliers de long contexte, surcharges locales, coût figé, fenêtre
  de contexte et capacités ; catalogue LiteLLM (MIT) du 2026-10-01 livré dans `data/` avec son
  `NOTICE`, mis à jour par `npm run prices:update`.
- `@astratra/entitlements` 1.0.0 — droits IA (`createAIEntitlements`,
  `createMemoryAIEntitlementsStore`) : clés gardées par empreinte SHA-256 (secret montré une seule
  fois), modèles et groupes par plan, alias, quotas par minute et par jour, budgets jour/mois,
  `execute` qui réserve l'estimation puis règle au coût réel, repli dont chaque cible est
  revérifiée (modèle, quota, budget) avant l'appel, révocation immédiate ; les restrictions d'une
  clé ne peuvent jamais élargir les droits du compte.
- `@astratra/voice` 1.0.0 — voix et transcription locales sur CPU (`createLocalSpeech`,
  `createSherpaEngine` avec `sherpa-onnx-node` en dépendance pair optionnelle,
  `createWhisperHttpEngine` pour un service faster-whisper, `asVoiceProvider`,
  `asTranscriptionProvider`, `decodeWav`, `resample`).
- `@astratra/rag` 1.0.0 — lecture de documents par un service Docling (`createDoclingClient`,
  `ExtractionError`, `MEDIA_TYPES`) : PDF, Office et images convertis en Markdown, JSON, texte ou
  HTML, tableaux rendus en grilles et en Markdown (`extractTables`, `gridFromTable`,
  `tableToMarkdown`) ; `docker-compose.yml` de `docling-serve` dans `deploy/`.
- `@astratra/tooling` 1.4.0 — commande `astratra eval` : évalue une IA sur un fichier de cas
  (`loadCases`, `buildProvider`, `buildPromptfooConfig`, `runEval`, `summarizeEval`), seuil de
  réussite `--min-pass`, fournisseur compatible OpenAI (dont llama.cpp) ou promptfoo ;
  `promptfoo` en dépendance pair optionnelle ; exemple de cas dans `examples/`. Publication :
  `publish.eas.mode: "local"` fabrique sur la machine (`eas build --local`) puis envoie aux
  stores comme un build EAS, dossier de travail `eas.localWorkDir` vidé à chaque build.
- `create-astratra-app` 1.7.0 — planchers relevés : `@astratra/ai` ^1.6.0 ; toutes les briques
  `--with` (credentials, entitlements, notify, payments, privacy, resilience, i18n-server, pdf,
  closure, client, prerender) en ^1.0.0 ; gabarit mobile : `@astratra/client` et
  `@astratra/native` en ^1.0.0.

### Fusionne

Trois paquets jamais publiés sont fondus dans un paquet existant ; aucun nom `@astratra/…` ne
disparaît du registre :

- `speech-local` → `@astratra/voice` (`src/local`) ;
- `local-llm` → `@astratra/ai` (fournisseur llama.cpp) ;
- `extraction` → `@astratra/rag` (`src/extraction`, Docling).

### Change

- `@astratra/ai` 1.6.0 — comportement par défaut de `runAgentLoop` : un même appel d'outil répété
  reçoit un rappel à la 3e et à la 5e fois (arrêt à la 8e si `maxSteps` le permet), et un résultat
  d'outil de plus de 12 000 caractères est remplacé, pour le modèle, par un extrait et une
  référence lisible par tranches. Aucune signature ne change ; pour retrouver l'ancien
  comportement : `loopGuard: { reminder: Infinity, firmReminder: Infinity, stop: Infinity }` et
  `spill: { threshold: Number.MAX_SAFE_INTEGER }`.
- Dépendances internes relevées : `@astratra/native` → `@astratra/client` ^1.0.0,
  `@astratra/native-ui` → `@astratra/native` ^1.0.0, `@astratra/live` → `@astratra/voice` ^1.0.0,
  `@astratra/ai` (développement) → `@astratra/resilience` ^1.0.0.
- `scripts/publish-all.sh` connaît les 40 paquets et refuse de démarrer si un paquet est placé
  avant une de ses dépendances internes ; `scripts/verify-package-installation.js` lit
  `packages/` au lieu d'une liste écrite à la main.
- `package-lock.json` : quatre entrées de paquets supprimés depuis longtemps (`invitations`,
  `mailer`, `offline`, `session-client`) retirées.

### Sécurité

`npm audit --omit=dev` à la racine : 17 vulnérabilités (1 faible, 13 modérées, 3 hautes) → 0.

- `@astratra/testkit` 1.0.0 — `@faker-js/faker` passe de 9.9 à **10.6** (faille d'exécution de
  code par `helpers.fake`, corrigée seulement en 10.x). faker 10 n'existe qu'en module ES : le
  paquet fournit un préréglage Jest (`preset: '@astratra/testkit'`) qui le fait convertir par
  babel-jest ; nouvelle dépendance `@babel/plugin-transform-modules-commonjs` (MIT).
- `@astratra/wallet` 1.0.0 — `passkit-generator` 3.6.1 (dernière version) épingle `joi` 17.13.4
  (trois failles, dont une expression régulière quadratique dans `isoDate()`). La racine force
  `joi` 17.13.8 par `overrides` ; npm ne transmet pas les `overrides` d'un paquet installé, le
  README indique celui à ajouter dans l'application.
- Racine : `overrides` `xcode` → `uuid` ^11.1.1 (chaîne `expo`, installée comme pair de
  `@astratra/native-ui`) ; verrou relevé : `express` 4.22.3, `body-parser` 1.20.8, `qs` 6.16.0,
  `js-yaml` 4.3.2. Aucun `package.json` de paquet déjà publié ne change.

### Ordre de publication

Calculé par tri topologique des dépendances internes réelles (voir `docs/PUBLISHING.md`) :
`core`, `security`, `rag`, `credentials`, `entitlements`, `notify`, `client`, `native`,
`native-ui`, `payments`, `privacy`, `resilience`, `ai`, `memory`, `models`, `i18n-server`,
`pdf`, `loyalty`, `wallet`, `closure`, `app-version`, `app-guide`, `voice`, `live`,
`prerender`, `react`, `tooling`, `saas-kit`, `saas-kit-ui`, `store-mongo`, `store-postgres`,
`booking`, `collab`, `fhir`, `flags`, `ledger`, `repomap`, `srs`, `testkit`, puis
`create-astratra-app` en dernier. `bash scripts/publish-all.sh` suit cet ordre et saute les
six paquets inchangés.

## 2026-09-29 (34) — une application reprend ses briques depuis les paquets : ce que la production demandait

`@astratra/memory` 0.2.0, `@astratra/rag` 0.2.0, `@astratra/ai` 1.5.0, `@astratra/voice` 0.3.0,
`@astratra/live` 0.2.0 (dépend de `@astratra/voice` ^0.3.0 : publier `voice` d'abord) et
`@astratra/tooling` 1.3.1, puis `create-astratra-app` 1.6.1. L'application remplace sa mémoire, sa recherche, sa couche d'IA, sa voix,
son direct et ses scripts de déploiement par ces paquets ; ce qui leur manquait y est ajouté.

### Ajoute

- `@astratra/memory` 0.2.0 — `readExtraction()` lit les réponses de modèles telles qu'ils les
  écrivent (bloc de code, phrase autour, retours à la ligne bruts, virgule finale, liste de faits
  seule, faits en texte, `memories`/`updates`/`fact`/`type`/`priority`, réponse coupée : chaque
  fait entier avant la coupure est gardé). `consolidate()` dit pourquoi elle échoue (`reason` :
  `model`, `unreadable`, `store`, `invalid_where`, `error`), compte `failed` et `proposed`, et
  chaque écriture vit seule. `update(..., { inPlace: true })`, `transcriptKeep: 'end'`, option
  `fill` du portrait, `list(..., { withVector: false })`, `createLocalLock` exporté ; le contrat
  de magasin accepte `newId` et tourne sous `node:test`.
- `@astratra/rag` 0.2.0 — indexation incrémentale par tranches (`listSourceChunkIds`,
  `putDocuments`, `commitSource`), passages déjà découpés par l'application (`chunks`),
  empreinte connue avant lecture (`fingerprint`), source illisible « garée »
  (`noteSourceFailure`), borne de passe (`maxPassages`, `remaining`), erreurs `fatal`, magasin et
  vectoriseur donnés par fonction, `watch` avec `onRun` / `onError`. Recherche : `alsoIn`,
  `rerankMode: 'fuse'`, `perDocumentReranked`, `ties`, filtre transmis au magasin. Vectoriseur
  distant : `external: false`, réponse `model` ou `modelId`, `maxRetryDelayMs`, erreurs `fatal`
  avec `status` et `code` ; `limits` sur le vectoriseur.
- `@astratra/ai` 1.5.0 — routage d'une demande : `candidates`, `select`, `accepts`, `partial`
  et `wholeSentences`, `available`, voies à clé propre (`lane`), `cooldownOn`,
  `whenAllCooling: 'try'`, horloge injectée, `route()` qui dit qui a répondu, `reset()`, arrêt net
  quand l'appelant part ; adaptateur Gemini ; format OpenAI : adresse et clé relues par appel,
  `extra` par modèle, `</think>` sans ouverture, appels d'outil écrits dans le texte relus et
  jamais montrés, arguments illisibles expliqués (`invalidReason`) et renvoyés en `{}` ; outils
  natifs et leur boucle (`validateNativeTools`, `createToolCaller`, `runToolLoop`) ; flux SSE
  (`openEventStream`) ; recherche Serper (`searchSerper`) ; `tidyMarkdown({ remove })`.
- `@astratra/voice` 0.3.0 — `createMicrophoneGate`, `createUtteranceSegmenter`,
  `createReadingAssembler` et `buildReadingGraph`, `createResidentPiperPool`,
  `createFileVoiceCache`, `restingLast`, `VOICE_FINISH`, `VOICE_LOUDNESS`, `pcm16ToWav`,
  `runProcess`.
- `@astratra/live` 0.2.0 — `createTranscribedRelay` (confidentiel : le son reste sur le serveur,
  le fournisseur reçoit du texte et garde sa voix), options de session `instructions`, `tools`,
  `wire`, `microphone`, `observe`, `onEnd`, `directInterrupt` ; adaptateur Gemini : `candidates`
  en fonction, `gaveOut`, `handover`, `toolError`, `maxImageChars`.
- `create-astratra-app` 1.6.1 — plancher relevé à `@astratra/ai` ^1.5.0. À publier en dernier.
- `@astratra/tooling` 1.3.1 — essais à blanc du déploiement et de la publication (`--dry-run`),
  marqueurs distants configurables, vérification de la branche distante réelle et du statut SSH.

### Change

- `@astratra/memory` — deux vecteurs de longueurs différentes ne sont plus jamais comparés ;
  `forget` d'une ancienne version renvoie `false` ; une importance faite d'espaces retombe sur la
  valeur par défaut.
- `@astratra/voice` — garde d'écho : la fenêtre ne compte que le son, une voix reconnue passe
  tant que son flux continue, un échec du comparateur l'arrête pour le reste de l'appel ;
  `splitSpeechPieces` garde le guillemet fermant avec sa phrase ; la chaîne de transcription donne
  `requestedLanguage` aux fournisseurs.
- `@astratra/live` — le micro seul ne tient plus un appel ouvert ; la conversation reprise est
  racontée dès la première ligne ; une clé ne se repose que sur un refus de clé ou de quota ; les
  outils demandés ensemble s'exécutent ensemble ; `saved` arrive même pendant la fermeture ;
  `attachLive` répond `BUSY` et s'arrête avec 1001.
- `@astratra/tooling` — une configuration Apple invalide échoue explicitement ; une remise
  manuelle ne marque plus l'empreinte native comme publiée ; un succès suivi d'une coupure SSH est
  signalé comme état inconnu.

## 2026-09-28 (33) — extraction de deux assistants d'IA : voix, direct, recherche, modèles, publication

Nouveaux paquets `@astratra/rag` 0.1.0, `@astratra/live` 0.1.0 et
`@astratra/models` 0.1.0. `create-astratra-app` ne les installe pas.

### Ajoute

- `@astratra/rag` (nouveau) — découpage par paragraphes (titres gardés, groupes
  de paragraphes, chevauchement, identifiants stables), normalisation texte,
  HTML et Markdown, vecteurs injectés marqués de leur modèle (recherche refusée
  entre deux espaces), BM25 + sens fusionnés (RRF pondéré), seuil de similarité,
  plafond par document, reclasseur optionnel borné dans le temps, masquage avant
  tout fournisseur extérieur, vérification des sources (appuyé, contredit, non
  étayé), indexation incrémentale et continue avec verrou injecté.
- `@astratra/live` (nouveau) — appel vocal en direct : session serveur
  (authentification, interruption, délais), adaptateur Gemini Live, mode
  confidentiel local bâti sur `@astratra/voice`, outils de `@astratra/ai` avec
  confirmation à voix haute, garde d'entrée et de sortie, minutes comptées avec
  avertissement, reprise d'une conversation seulement si elle a servi dans la
  fenêtre (30 min par défaut), protocole et états de l'écran d'appel.
- `@astratra/models` (nouveau) — service local de modèles pour VPS sans carte
  graphique (vecteurs, reclasseur, NLI, entités, transcription), jeton comparé
  en temps constant, limites de taille, de file et de mémoire ; client Node qui
  rend des codes au lieu de lever ; générateurs pm2 et systemd.

### Change

- `@astratra/voice` 0.2.0 — chaîne de fournisseurs avec rotation des clés et
  repos après quota, découpage de la voix, garde anti-écho, silence de fin,
  détection des transcriptions douteuses (un texte vide l'est), règle du mode
  confidentiel.
- `@astratra/tooling` 1.3.0 — `astratra publish` (empreinte native, montée de
  version, Google Play par l'API, App Store Connect), `deploy --remote` avec
  retour arrière et message fidèle, `deploy:health`, `dispatch:generate`.
- `@astratra/ai` 1.4.0 — un disjoncteur par fournisseur, masquage réversible
  avant tout fournisseur ou outil extérieur, passages en langue étrangère
  marqués, registre des sources, limite de demandes, fournisseur compatible
  OpenAI.
- `@astratra/credentials` 0.4.0 — sonde de solde des clés (adaptateur Serper).
- `@astratra/privacy` 0.3.0 — consentement versionné par usage, garde à codes,
  client avec copie locale.
- `@astratra/native` 0.3.0 et `@astratra/native-ui` 0.2.0 — sources d'image
  qui n'envoient jamais le jeton hors de l'origine de l'app, image à ses
  proportions, lumière d'attente, visionneuse plein écran.
- `create-astratra-app` 1.6.0 — planchers relevés sur les versions publiées :
  `@astratra/ai` ^1.4.0, `@astratra/native` ^0.3.0 (gabarit mobile), briques
  `@astratra/credentials` ^0.4.0 et `@astratra/privacy` ^0.3.0. À publier en
  dernier.

## 2026-09-28 (32) — extraction de deux assistants d'IA : les souvenirs d'un assistant

Nouveau paquet `@astratra/memory` 0.1.0. Aucun autre paquet ne change de
version ; `create-astratra-app` ne l'installe pas.

### Ajoute

- `@astratra/memory` (nouveau) — les souvenirs par personne d'un assistant
  d'IA, extraits de deux assistants existants (MongoDB et Postgres), le
  meilleur des deux. Un souvenir vit dans un lieu `{ ownerId, scope }` ;
  stockage, vecteurs, modèle, masquage, chiffrement, horloge et identifiants
  injectés, magasin en mémoire fourni avec sa suite de contrat
  (`runStoreContract`) pour prouver un adaptateur. Refus rendus en codes,
  jamais en phrases ; règles de contenu injectées (`patternRule`). Nom d'une
  autre personne refusé en mots entiers ; à la modification, un nom que le
  souvenir portait déjà reste permis. Genre et importance lus comme les
  modèles les envoient (majuscules, alias, « 4 », 4,6). Correction = nouvelle
  version, `undo` rend l'ancienne ; `forget` efface aussi les versions
  antérieures. Rappel hybride sens + mots (même source de vecteurs
  seulement), repli sur les mots et la récence sans vecteurs. Consolidation
  après conversation qui ne lève jamais, une fois par conversation, rejouée
  après un échec. Portrait coupé sur un souvenir entier. Voir, mettre en
  pause, annuler et effacer restent possibles IA coupée
  (`createMemoryHandlers`, `PRIVACY_OPERATIONS`). Outils `remember`,
  `recall`, `update_memory`, `forget` au format du registre de
  `@astratra/ai`.

## 2026-09-25 (31) — native-ui : le bouton en verre s'enfonce sur un ressort

`native-ui` 0.1.1, correctif : rien ne change dans l'API. `^0.1.0` l'installe.

### Corrige

- `@astratra/native-ui` 0.1.1 — `GlassButton` : sur iOS, le contenu sautait
  d'un coup à 0,96 et 0,75 d'opacité au toucher. Il s'enfonce maintenant sur
  un ressort sans rebond et revient sur un ressort court qui dépasse d'un
  cheveu (Reanimated, sur le fil UI). « Réduire les animations » : il pâlit
  seulement. Android garde l'onde seule, comme avant.

## 2026-09-23 (30) — extraction d'une app de prise de rendez-vous : carte d'abonnement et retrait des cartes

`loyalty` 0.2.0 et `wallet` 0.2.0, ajouts seulement : rien ne change pour ce
qui existait. Un caret sur une `0.x` ne franchit pas la mineure : passer à
`^0.2.0` pour en profiter. `create-astratra-app` n'installe aucun des deux,
son plancher ne bouge pas.

### Ajoute

- `@astratra/loyalty` 0.2.0 — `createMonthlyPass` : N passages par mois
  calendaire dans le fuseau du commerce (obligatoire), remise à zéro le 1er
  sans report, quota atteint = passage payant, double scan à confirmer
  (2 minutes par défaut), carte non active = rien de compté. Le QR porte un
  jeton secret à préfixe reconnaissable ; le numéro tapé au comptoir
  (« a901 ») est reconnu. `SCAN_DECISIONS`.
- `@astratra/wallet` 0.2.0 — retirer une carte déjà ajoutée : `voided` dans
  `build()` (Apple la grise), `deactivateObject(id)` chez Google (seul l'état
  est envoyé ; `false` si la carte n'a jamais été créée, rien n'est recréé),
  `forgetPass(passType, serial)` sur les deux registres d'appareils. Le README
  explique l'ordre à respecter côté Apple.

## 2026-09-22 (29) — extraction d'une app de prise de rendez-vous : fidélité et cartes Wallet

`pdf` 0.2.0 (ajouts seulement) ; nouveaux paquets en 0.1.0.
`create-astratra-app` 1.5.1 écrit le nouveau plancher `@astratra/pdf` `^0.2.0`
(un caret sur une `0.x` ne franchit pas la mineure).

### Ajoute

- `@astratra/loyalty` (nouveau) — la carte à tampons : N visites dans une
  fenêtre de temps ouvrent une récompense. La visite récompense ne compte pas
  et remet le compteur à zéro immédiatement ; une récompense ne se réaccorde
  jamais sur le même cycle ; un cycle ouvert un 30 novembre finit fin février,
  pas un 2 mars. Aucune dépendance.
- `@astratra/wallet` (nouveau) — cartes Apple Wallet et Google Wallet.
  Signature `.pkpass` avec identifiant et équipe lus dans le certificat, WWDR
  G4 fourni ; service web du protocole Apple et notification push, jetons
  morts oubliés ; classe et carte Google créées ou mises à jour, lien d'ajout
  signé (JWT RS256) ; contrôle certificat/clé et compte de service avant
  enregistrement ; transport hexadécimal pour qu'un PEM traverse un pare-feu
  applicatif sans l'affaiblir. Registre des appareils en mémoire ou sur une
  connexion Mongoose.
- `@astratra/pdf` 0.2.0 — cartes au format carte bancaire : `imposeCards`
  (planche A4 ou Letter, versos en miroir pour le recto-verso, traits de
  coupe), `drawQrMatrix` (QR vectoriel depuis une matrice), `drawSocialLogo`
  (logos officiels Instagram, TikTok, Snapchat aux couleurs des marques).

## 2026-09-19 (28) — extraction d'une application de gestion scolaire, lot de septembre

Mineures seulement : chaque paquet ajoute des fonctions sans en retirer.
`native` 0.2.0, `i18n-server` 0.2.0, `notify` 0.3.0, `ai` 1.3.0,
`resilience` 0.2.0, `tooling` 1.2.0, `security` 1.11.0, `privacy` 0.2.0,
`core` 1.1.0, `entitlements` 0.5.0 ; nouveaux paquets en 0.1.0.
`create-astratra-app` 1.5.0 écrit ces nouveaux planchers (un caret sur une
`0.x` ne franchit pas la mineure : `^0.2.0` n'installerait jamais `notify`
0.3.0), et `native-ui` demande `native` `^0.2.0`.

### Ajoute

- `@astratra/native-ui` (nouveau) — le kit d'interface mobile : verre liquide
  d'Apple sur iOS, surface visible calibrée sur Android (le flou Android rendait
  un gris dense), boutons en verre, cartes, barres repliables, barre d'onglets à
  pastille, en-tête repliable, Markdown des réponses d'IA. Règles pures dans
  `@astratra/native-ui/logic`.
- `@astratra/app-version` (nouveau) — prévenir d'une nouvelle version en
  magasin. L'annonce est réservée AVANT l'envoi (jamais deux fois), part en
  journée, aux seuls téléphones en retard, et reste éteinte par défaut : un
  poste de développement branché sur la base de production ne notifie personne.
- `@astratra/app-guide` (nouveau) — le guide d'un assistant d'IA généré depuis
  la configuration des écrans. Détection des questions d'usage insensible au
  piège de `\b` devant une lettre accentuée (« À quoi sert »).
- `@astratra/voice` (nouveau) — arguments Piper et ffmpeg, et une version de
  voix dans la clé de cache, partagée entre serveur et téléphone : une nouvelle
  voix invalide l'ancien audio des deux côtés.
- `@astratra/native` — connectivité (un « sans Internet » du système n'est pas
  une panne : nos propres requêtes tranchent), règle des mises à jour à
  distance, cache de médias sur disque borné.
- `@astratra/i18n-server` — langue du courrier distincte de celle de
  l'interface (`emailLang` d'abord, destinataire relu avec ses champs de
  langue), recherche de clés en double et d'objets d'e-mail en dur, garde de
  fuite d'une langue dans une autre.
- `@astratra/notify` — boîte de notifications (pagination, suppression limitée
  au propriétaire avec la même réponse pour « absente » et « à un autre »,
  recalage des non-lues) et catalogue traduit avec corps de push neutre.
- `@astratra/ai` — nettoyage des réponses (aucune clé JSON à l'écran) et
  consignes de mise en forme par surface.
- `@astratra/resilience` — verrou de tâches planifiées en grappe (Redis, Mongo
  ou mémoire) et registre des minuteurs de fond.
- `@astratra/security` — liens signés pour les fichiers privés (demandés par
  chaque lecteur, jamais diffusés, sans « -- » qu'un pare-feu prendrait pour
  du SQL), appareils de connexion et alertes de changement, appareil de
  confiance côté serveur (secret roté, consommé de façon atomique).
- `@astratra/privacy` — suppression de compte en libre-service réversible
  pendant le délai de grâce, et un redactor devenu filtre de données
  sensibles (Luhn, IBAN, jetons, noms de champs normalisés).
- `@astratra/core` — clé idempotente sur les requêtes : réponse rejouée,
  conflit sur un autre corps, une seule exécution concurrente, réponse
  enregistrée avant l'envoi.
- `@astratra/entitlements` — un rôle, un seul titulaire : création,
  promotion et renommage gardés, sentinelle qui compare à l'identité ancrée.
- `@astratra/tooling` — gardes de test : un rôle qui voit sans écrire,
  alignement des faits entre la base de connaissances et le code, mots
  interdits.

### Corrige

- `@astratra/privacy` — le redactor laissait passer `access_token=…`,
  prenait une date, un UUID, une carte ou un IBAN pour un téléphone, et
  recoupait `[API KEY]`.

- `@astratra/notify` — `broadcast` envoyait un abonnement après l'autre : un
  fournisseur lent retenait tous les suivants. C'est ce schéma qui a retardé de
  six heures les poussées Android d'une application en production le 16/09/2026. Envoi désormais en
  parallèle borné (`concurrency`, 10 par défaut) avec une limite de temps par
  envoi (`timeoutMs`), forme de retour inchangée.
- Racine — `npm test` lance désormais tous les espaces de travail, chacun avec
  sa propre configuration. Pour un seul paquet : `npm test -w @astratra/<nom>`.
  `npx jest packages/<nom>` lancé depuis la racine ignore la configuration du
  paquet et prend `__tests__/helpers.js` pour une suite vide : ne pas s'y fier.

## 2026-08-26 (27)

### Corrige

- `create-astratra-app` (`1.4.0`) — **huit planchers de version périmés, tous
  silencieux.** Le générateur écrivait `@astratra/saas-kit: ^1.3.0` : un projet
  généré installait la 1.5.1 publiée, **qui n'a pas les trois nouvelles
  routes**. Le développeur activait `refreshTokens: { enabled: true }` et il ne
  se passait rien — aucune erreur, aucun message.

  Quatre briques portaient en plus un caret sur une version `0.x`, qui **ne
  franchit pas la mineure** : `^0.2.0` n'installe jamais la `0.3.0`. Les
  briques `credentials`, `entitlements`, `payments` et `client` livraient donc
  la version d'avant.

  **Les tests verrouillaient le défaut** : ils affirmaient les numéros en dur,
  donc ils passaient au vert en décrivant l'état périmé. Ils lisent désormais
  les versions de l'espace de travail, et trois nouveaux tests comparent chaque
  plancher écrit — API, briques, gabarit mobile — à ce que le dépôt publie
  réellement. La dérive ne peut plus repasser inaperçue.

## 2026-08-26 (26) — Android

### Corrige

- `@astratra/native` (`0.1.0`) — **`resolveGlassMode()` décrétait « iOS ou une
  imitation », et c'était faux.** Android rend un vrai flou d'arrière-plan ; il
  faut simplement le demander par son nom. Trois réponses désormais au lieu de
  deux : `native` (matériau de la plateforme), `blur` (vrai flou, iOS **et**
  Android), `fallback` (aucun flou disponible, couche translucide assumée).

  Avec `blurPropsFor()`, qui ajoute `experimentalBlurMethod` sur Android — sans
  lui, `expo-blur` s'y affiche en simple voile translucide : il ressemble au
  repli tout en se prétendant flou, ce qui est le pire des trois états puisque
  personne ne remarque l'erreur.

- `create-astratra-app` (`1.4.0`) — trois défauts **propres à Android**, trouvés
  en lançant l'émulateur :

  `elevation` dessinait un **rectangle blanc opaque** à l'intérieur de chaque
  carte. Android dessine l'ombre d'élévation contre un fond opaque ; avec un
  fond translucide il peint un bloc plein derrière toute la vue. Les surfaces
  se séparent maintenant par le flou et la bordure, et l'ombre reste à iOS.

  `expo-notifications` levait une **bannière d'erreur rouge** au démarrage — le
  push distant a été retiré d'Expo Go au SDK 53, et il suffisait d'importer le
  module. Les modules natifs se chargent désormais à la demande dans `load()`
  (c'est précisément à cela que sert le chargeur asynchrone de
  `createPushService`), et les écoutes ne démarrent pas du tout dans Expo Go.

  `GlassPanel` peignait un repli plat hors iOS ; il rend un vrai `BlurView` des
  deux côtés. Le flou est une **couche**, pas le conteneur : mettre le contenu
  dans un `BlurView` le rend lui-même flou sur certaines versions d'Android.

## 2026-08-26 (25) — lot 2

### Ajoute

- `@astratra/client` (`0.2.0`→`0.3.0`) — **le tableau de bord déclaré en
  données.** `createToolCatalog()` : id, chemin, rôles ; l'accès se déclare par
  outil et se refuse par défaut, y compris pour une session à moitié restaurée.
  Un outil sans point d'entrée annonce qu'il a besoin d'un contexte choisi
  d'abord, ce qui évite d'ouvrir un écran vide.

  Ce n'est pas une frontière de sécurité : cela décide ce qu'un écran propose,
  le serveur décide ce qu'il accorde.

  Avec, `readResourceItems()`/`readResourceTitle()`/`readResourceSubtitle()` :
  lire une liste et un nom dans une charge utile qu'on n'a pas dessinée —
  tableau nu, tableau enveloppé, ou objet seul d'une route de détail.

  Et `createSettingsMenu()` — l'ordre est celui déclaré, les groupes vides sont
  omis, et une section inconnue reste **affichée** : mal rangée est cosmétique,
  invisible est une fonctionnalité disparue. Plus `createHomeRoutes()`, dont le
  repli doit rester une page qu'un rôle inconnu a le droit de voir.

- `@astratra/payments` (`0.1.0`→`0.2.0`) — **le côté écran du paiement.**
  `createCheckoutFlow()` décide ce qu'un bouton de plan peut faire, où envoyer
  la personne (`readCheckoutUrl` couvre les noms des différentes passerelles),
  et comment conclure la confirmation. Trois règles nées de plaintes réelles :
  un plan peut être accordé plutôt que vendu ; un compte sans rien à facturer
  doit se l'entendre dire au lieu d'un bouton inerte ; « en attente » n'est pas
  « échoué », le webhook tranchera. Une passerelle non déclarée n'est jamais
  confirmée.

  Avec `readEntityId()`, pour un identifiant qui arrive tantôt brut tantôt
  peuplé — sans quoi une requête part avec « [object Object] » et échoue loin
  de sa cause.

- `@astratra/entitlements` (`0.3.0`→`0.4.0`) — **la liste des invitations,
  côté écran.** `createInvitationBoard()` relit le statut plutôt que de le
  croire : une invitation en attente dont la date est passée est **expirée**,
  quoi qu'en dise le serveur, qui ne bascule le statut qu'à l'ouverture du
  lien. Sans ce calcul l'écran promet un lien déjà mort. Onglets, compteurs,
  urgence, et « terminées » qui réunit expirées, révoquées et échouées.

  `@astratra/native` suit son plancher `@astratra/client` en `^0.3.0`.

### Note

Le lot 2 comptait aussi `documents.ts` (370 lignes) et `messageApi.ts` (168).
**Ni l'un ni l'autre n'est extrait**, après lecture : le premier est du métier
scolaire — délibérations, bulletins, certificats — dont le seul bout générique,
lire un nom, est désormais couvert par `readResourceTitle()` ; le second est
une suite d'appels HTTP liés à des routes précises, dont les parties générales
(`resolveAssetUrl`, dépaquetage de liste) existent déjà dans
`@astratra/native` et `@astratra/client`.

Restent non extraits, faute d'un contrat public qui vaille aujourd'hui :
l'agrégat d'aperçu, les alertes de fraude, les statistiques d'inscription et
l'historique de conversations IA.

## 2026-08-26 (24)

### Corrige

- `create-astratra-app` (`1.4.0`) — **une application générée ne démarrait
  pas.** L'import interne du générateur
  (`import { BRICK_NAMES, … } from './bricks.js'`) avait été recopié dans deux
  fichiers ÉMIS — `api/server.js` et `vite.config.js` — alors que ce fichier
  n'est jamais écrit dans le projet. Tout `npm run dev:api` échouait aussitôt
  sur `ERR_MODULE_NOT_FOUND`.

  Les tests existants ne pouvaient pas le voir : ils vérifiaient que les
  fichiers existent, jamais qu'ils démarrent. Trouvé en lançant réellement une
  API générée pour brancher l'application mobile dessus.

- `create-astratra-app` (`1.4.0`) — **le gabarit mobile portait encore
  l'identité visuelle du projet d'origine.** Cinquante-six couleurs écrites en
  dur dans les composants ignoraient le thème : chaque application livrée à un
  client aurait hérité du même bleu et de la même encre.

  Toutes passent désormais par `constants/theme.ts`, où **deux triplets** —
  l'encre et l'accent — décident de l'ensemble, avec `inkAlpha()` et
  `accentAlpha()` pour les variantes. Changer l'identité d'une application,
  c'est changer deux lignes. Un test du générateur échoue si un littéral
  revient.

- `create-astratra-app` (`1.4.0`) — la tuile du tableau de bord calculait sa
  largeur à partir d'une marge de conteneur écrite en dur. Dans un écran à la
  marge différente, chaque tuile était quelques pixels trop large et deux ne
  tenaient plus sur une ligne — ce qui se lit comme une mise en page cassée,
  pas comme une erreur d'arithmétique. La marge est devenue une propriété.

  Le point après le nom, dans l'en-tête, se retrouvait seul sur sa ligne quand
  l'adresse était longue.

### Ajoute

- `create-astratra-app` (`1.4.0`) — les cinq composants livrés mais non câblés
  le sont enfin : parcours d'inscription en deux étapes (`StepScreen`,
  `BrandBackground`), barre d'onglets et bouton « tout voir » sur le tableau
  de bord, œil d'affichage du mot de passe à la connexion. Un template dont on
  ne voit pas la moitié des pièces n'a livré que la moitié du travail.

  L'URL d'API par défaut perd son suffixe `/api` : l'API générée par ce même
  outil monte ses routes à la racine. Les deux moitiés se parlent maintenant
  sans réglage.

## 2026-08-26 (23)

### Ajoute

- `create-astratra-app` (`1.4.0`) — **le gabarit mobile passe des composants
  d'esquisse au vrai système visuel** : surface de verre (flou natif iOS,
  réfraction Skia, repli ailleurs), en-tête de tableau de bord, cloche, bandeau
  de KPI, tuiles, barre d'onglets, apparition en cascade, écran d'étape
  d'inscription. ~1 100 lignes déjà éprouvées, débarrassées de tout ce qui
  appartenait au projet d'origine — un test du générateur échoue désormais si
  la moindre trace revient.

  Le tableau de bord se déclare **en données** (`constants/dashboard.ts`) :
  changer ce qu'une application affiche est une édition de liste, jamais une
  réécriture d'écran. C'est ce qui permet à un même tableau de bord de servir
  plusieurs rôles.

  La cloche et l'en-tête ne vont plus chercher leurs propres données : l'écran
  possède les données, le composant affiche. C'est aussi ce qui les rendait
  impossibles à rendre dans un test ou un aperçu.

- `create-astratra-app` (`1.4.0`) — **`KeyboardScreen`**, et la fin d'un défaut
  recopié douze fois. Le même montage `KeyboardAvoidingView` + `ScrollView` +
  `Keyboard.dismiss` était collé sur chaque écran à formulaire — avec des
  divergences : `behavior="height"` ici, `undefined` là. Expo règle Android en
  `softwareKeyboardLayoutMode: 'resize'`, donc le système redimensionne déjà :
  ajouter `behavior` par-dessus corrige deux fois la même chose et fait sauter
  la mise en page. Une seule des trois versions était juste ; c'est elle qui
  reste.

### Corrige

- `create-astratra-app` (`1.4.0`) — trois défauts trouvés en faisant tourner
  l'application dans le simulateur, invisibles à la compilation :

  `react-native-reanimated` et son greffon Babel manquaient. Skia les tire, et
  l'échec arrive **à l'exécution** en se présentant comme un paquet absent, pas
  comme un greffon Babel oublié. Un test du générateur le vérifie désormais.

  Le texte des boutons pleins était l'encre foncée sur un bleu saturé —
  lisible sur une capture, refusé par un contrôle de contraste. Un jeton
  `onAccent` sépare l'encre posée SUR l'accent de l'encre du corps de texte.

  Le libellé du bouton « mot de passe oublié » affichait « Se connecter » :
  mauvaise clé de traduction réutilisée.

## 2026-08-26 (22)

### Ajoute

- `@astratra/security` (`1.9.1`→`1.10.0`) — **rester connecté sans laisser
  traîner un passe-partout.** `createRefreshTokenService()` : jeton opaque (pas
  un JWT, donc révocable), rangé **en empreinte** — une base volée ne donne
  aucune session —, **rotation à chaque usage**, et surtout **détection de
  rejeu** : un jeton déjà consommé qui revient signifie qu'une copie circule,
  donc toute la chaîne issue de cette connexion est révoquée. Refuser ce seul
  jeton laisserait le voleur avec celui en cours.

- `@astratra/saas-kit` (`1.5.1`→`1.6.0`) — les trois routes qu'une application
  mobile réclame, éteintes par défaut ou montées seulement si tu fournis de
  quoi les servir :

  `/auth/refresh` (avec `refreshTokens: { enabled: true }`) ; se déconnecter
  révoque désormais aussi la chaîne de rafraîchissement, sans quoi la session
  revenait au renouvellement suivant.

  `/auth/forgot-password` et `/auth/reset-password` (avec `passwordReset.send`
  et `hashPassword`). La réponse est **identique** que l'adresse existe ou non :
  « aucun compte avec cet e-mail » transforme l'écran en annuaire de comptes.
  La réinitialisation **révoque toutes les sessions** — l'étape qu'on oublie,
  alors que la personne est peut-être en train de reprendre un compte volé.

  `/notifications/devices` (POST/GET/DELETE), déclarées **avant** le garde
  d'administration du module : enregistrer son propre téléphone n'est pas un
  acte d'administration. Chaque route est bornée à `req.user.id`, jamais à
  l'identifiant de l'URL.

### Corrige

- `@astratra/security` (`1.10.0`) — **les jetons générés passent de base64url à
  l'hexadécimal, et ce n'est pas cosmétique.** base64url contient `-` : environ
  un jeton sur cent trente portait un `--`, que le WAF de ce même package lit
  comme un commentaire SQL et bloque en 403. La session concernée ne pouvait
  alors **plus jamais** être renouvelée — le client rejoue le même jeton et se
  fait bloquer à chaque fois. Déconnexion apparemment aléatoire, irreproductible.

  Trouvé en exécutant, pas en relisant : le test de bout en bout échouait deux
  fois sur six. Une sonde de 400 tirages a isolé la cause en montrant les jetons
  fautifs, tous porteurs d'un `--`. Deux tests figent désormais l'alphabet.

  Même correction pour les jetons de réinitialisation de `@astratra/saas-kit`,
  qui avaient exactement le même défaut.

  La règle générale : **un identifiant ne doit jamais pouvoir être lu comme du
  contenu.**

- `create-astratra-app` (`1.4.0`) — le gabarit mobile lisait `data.accessToken`
  là où l'API renvoie `data.token`. L'échec était silencieux : la session était
  « enregistrée » avec `undefined`, et la requête suivante partait sans
  authentification.

## 2026-08-26 (21)

### Ajoute

- `@astratra/native` (`0.1.0`) — **la plomberie mobile, sans le moteur
  mobile.** Le package ne charge ni `expo-secure-store`, ni
  `expo-local-authentication`, ni `expo-notifications`, ni `expo-web-browser` :
  il les reçoit. Même règle que le transport de `@astratra/notify`, et même
  bénéfice — 89 tests tournent en Node, sans simulateur ni build natif.

  Session à deux jetons dans le trousseau (jeton d'accès gardé en mémoire : un
  écran de liste faisait douze lectures du Keychain), verrou biométrique,
  service de notifications natives, veille au premier plan, interrupteur des
  réglages, aller-retour de paiement, mode de l'effet de verre.

  Le transport (`createApiClient`) ne réécrit pas le rafraîchissement : il
  branche `@astratra/client`, vol unique et rejeu unique compris. Les trois
  formes d'appel — JSON, flux, binaire — partagent **une** promesse de
  rafraîchissement : un téléchargement et un appel JSON qui butent ensemble sur
  un jeton mort ne renouvellent pas deux fois.

  Trois défauts de la source d'origine sont corrigés, chacun figé par un test :
  un drapeau biométrique restait valide après retrait de l'empreinte du
  téléphone ; un trousseau qui levait faisait échouer le lancement au lieu de
  répondre « pas de session » ; la table de routes des notifications était en
  dur — les règles se déclarent maintenant par autorisation, et une route non
  déclarée est refusée.

- `create-astratra-app` (`1.3.0`→`1.4.0`) — **`--template mobile`** : une
  application Expo Router complète, montée sur `@astratra/native` et
  `@astratra/client`. Splash, accueil public, connexion, mot de passe oublié,
  tableau de bord, réglages, notifications ; i18n en/fr ; thème isolé.

  Le gabarit est un vrai arbre de fichiers copié, pas des chaînes JS écrites
  dans `createProject.js` comme les gabarits API et web : une application Expo
  y aurait ajouté plus de mille lignes de TSX entre guillemets, illisibles et
  impossibles à traiter pour ce qu'elles sont. `gitignore` et `env.example`
  voyagent sous un nom neutre — npm retire un `.gitignore` d'un tarball publié
  — et retrouvent leur point à la copie.

  Ce gabarit refuse les briques : elles sont du câblage serveur, et les
  accepter en silence livrerait des fichiers morts.

- `@astratra/client` (`0.1.0`→`0.2.0`) — `createSupportLink()` : le lien
  d'écriture au support, avec la signature que le support aurait demandée de
  toute façon. Les champs vides sont omis plutôt que rendus en lignes creuses,
  et sujet comme corps sont encodés : un accent ou un saut de ligne non encodé
  tronque le message chez certains clients de messagerie.

- `@astratra/credentials` (`0.2.0`→`0.3.0`) — la lecture de l'état des clés,
  côté écran : `readSpaces()`, `coverageOf()`, `missingKeys()`,
  `firstSpaceToOpen()`, `unlockState()`, `cleanUnlockCode()`. La réponse du
  serveur est lue sans confiance en sa forme, le doute profite au secret — une
  clé sans étiquette `secret` est masquée — et la fenêtre de modification est
  jugée **au moment de la lecture**, jamais à la réception : un écran de
  réglages reste parfois ouvert une heure.

  `@astratra/native` dépend de `@astratra/client` en `^0.2.0`.

## 2026-08-25 (20)

### Corrige

- `@astratra/security` (`1.9.0`→`1.9.1`) — **`createRedisRateLimitStore()`
  tuait le processus au démarrage, Redis disponible ou non.** `rate-limit-redis`
  charge son script d'incrément depuis son propre constructeur, avant que la
  connexion soit ouverte, et n'attend pas la promesse qu'il obtient. La commande
  partait donc contre un client fermé, et le rejet n'appartenait à personne :
  `ClientClosedError`, code de sortie 1, sur une application parfaitement
  configurée. Trois lignes suffisaient à le déclencher :

  ```js
  createRedisRateLimitStore({ redisUrl: 'redis://127.0.0.1:6379' });
  ```

  `sendCommand` attend désormais l'issue de la connexion avant d'envoyer. Quand
  celle-ci échoue, le failover a déjà basculé sur les compteurs mémoire : le
  store Redis ne sera jamais interrogé, sa commande de démarrage n'a plus rien à
  envoyer et se résout sans rien casser. Le comportement de repli est inchangé.

  Les tests existants ne pouvaient pas voir ce défaut : leur `RedisStore` mocké
  était un constructeur qui n'envoyait rien, et leur client mocké acceptait les
  commandes hors connexion. Deux tests de régression reproduisent maintenant les
  deux comportements réels.

  Aucun dépendant à republier : `@astratra/saas-kit` (`^1.7.0`) et
  `@astratra/credentials` (`^1.8.0`) couvrent déjà `1.9.1`, et le plancher
  `^1.3.0` du générateur reste valable.

## 2026-08-25 (19)

### Ajoute

- `create-astratra-app` (`1.2.0`→`1.3.0`) — les onze briques optionnelles
  accessibles à la génération : `--with payments,privacy,notify` ou
  `--with all`. Le générateur ne connaissait que le socle historique
  (`core`, `security`, `ai`, `saas-kit`) ; tout le reste était invisible depuis
  la ligne de commande.
  - Chaque brique demandée fait deux choses : elle s'ajoute aux dépendances, et
    elle écrit un fichier d'exemple CÂBLÉ POUR CE PROJET sous `api/bricks/`
    (ou `web/src/lib/` pour le navigateur) — pas un extrait de README à
    recopier, du code qui compile et qu'on branche quand on veut.
  - Rien n'est ajouté sans qu'on l'ait demandé : la plupart de ces packages
    n'ont aucune dépendance précisément pour qu'on n'en prenne que ce dont on a
    besoin. Sans `--with`, le projet généré est exactement celui d'avant, et un
    test le vérifie.
  - Rien n'est câblé dans `server.js` — même choix que pour `store-mongo`, déjà
    scaffoldé sans être branché : une application fraîchement générée doit
    démarrer sans configuration, pas réclamer six variables d'environnement
    avant son premier `npm run dev:api`.
  - `client` et `prerender` touchent au navigateur ou au build : demandées sur
    le gabarit `api`, elles sont REFUSÉES plutôt que silencieusement ignorées.
    `--with all` prend ce que le gabarit accepte — neuf briques en `api`, onze
    en `fullstack`.
  - Un nom fautif liste les noms valides, et l'échec arrive AVANT qu'un seul
    fichier soit écrit.
  - 3 → 13 tests, dont un qui passe `node --check` sur les onze fichiers
    générés : un exemple qui ne compile pas est pire qu'aucun exemple, on le
    découvre en le branchant et pas en le lisant.

## 2026-08-25 (18)

### Ajoute

- `@astratra/prerender` (`0.1.1`→`0.2.0`) — le sitemap, tiré de la MÊME liste
  que les pages. Un sitemap est presque toujours écrit à la main, sans lien avec
  les routes, et les deux divergent. La panne est silencieuse : le fichier dit à
  un robot d'aller chercher une URL jamais prérendue, l'hébergeur retombe sur
  son repli SPA, et le robot reçoit la PAGE D'ACCUEIL — titre et description
  compris — sous cette adresse. C'est le doublon que `auditPages` détecte du
  côté du rendu ; ceci ferme le même trou du côté de l'annonce.
  - `routes` accepte désormais une ligne de table `{ path, label?, lastmod?,
    changefreq?, priority?, sitemap? }` en plus d'une simple chaîne — l'ancien
    contrat continue de fonctionner tel quel.
  - `sitemap: false` sur une route la prérend sans l'annoncer : une page de
    connexion mérite d'exister pour un robot qui suit un lien, pas une place
    dans un plan de site.
  - L'option `sitemap` vaut `false` par DÉFAUT, délibérément : beaucoup de
    projets ont un `public/sitemap.xml` recopié dans `dist` par Vite, et
    l'écraser sans qu'on l'ait demandé serait une surprise destructrice.
  - Sans génération, un `dist/sitemap.xml` existant est RELU SANS ÊTRE TOUCHÉ et
    ses URLs sans page remontent dans `warnings` — un avertissement et non une
    erreur, car un site sain peut lister des URLs rendues ailleurs (pages
    serveur, contenu dynamique) dont ce prérendu n'a aucune connaissance.
  - `buildSitemap` et `auditSitemap` sont exportées pour qui garde son propre
    pipeline et n'emprunte que le contrôle.
  - 20 → 34 tests, dont trois d'intégration sur un vrai navigateur : le fichier
    écrit, la route exclue du plan mais bien rendue, et le sitemap manuel dont
    les trous sont signalés sans être réécrits.

## 2026-08-25 (17)

### Change — consolidation

Vingt-quatre packages, c'est vingt-quatre README, vingt-quatre changelogs et
vingt-quatre versions à faire vivre. Trois fusions ramènent le compte à vingt,
sans forcer personne à embarquer du code non voulu.

- `@astratra/mailer` est ABSORBÉ par `@astratra/notify` (`0.1.0`→`0.2.0`) —
  désormais « les messages sortants » : e-mail, SMS, notifications poussées.
  Même nature, même architecture (transport injecté, ne lève jamais, absence de
  configuration visible), et personne n'installe l'un sans vouloir l'autre un
  jour. Aucune API ne change : `createMailer`, `renderEmail`, `sanitizeHeader`
  et les autres s'importent maintenant depuis `@astratra/notify`.
- `@astratra/session-client` et `@astratra/offline` sont FUSIONNÉS en
  `@astratra/client` (`0.1.0`) — la plomberie côté client, agnostique de tout
  framework : session, garde de route, règles de mot de passe, file hors ligne.
  Les deux tournent sur l'appareil de l'utilisateur et répondent à la même
  question — le réseau n'est pas fiable et la session peut mourir. Distinct de
  `@astratra/react`, qui reste la couche de liaison React (contextes, hooks).
- `@astratra/invitations` est ABSORBÉ par `@astratra/entitlements`
  (`0.2.0`→`0.3.0`) — inviter quelqu'un AVEC un rôle est le premier acte du
  cycle de vie des droits, et `entitlements` est déjà le pack « qui a le droit
  de quoi ».

Aucune perte : les 824 tests passent tous, et chaque archive s'installe et se
charge toujours dans un projet vierge.

### Laissé séparé, volontairement

- `@astratra/pdf` et `@astratra/closure` se croisent souvent dans un même
  produit (documents de fin de période) mais c'est une coïncidence d'usage : un
  site vitrine peut vouloir le moteur PDF sans jamais clore quoi que ce soit.
- `payments`, `privacy`, `resilience`, `credentials`, `i18n-server` : chacun
  répond à une question distincte et s'adopte séparément. Les fusionner ferait
  installer du code non désiré.

## 2026-08-25 (16)

### Ajoute

- `@astratra/notify` (`0.1.0`, nouveau package) — SMS et notifications
  poussées, transport injecté. Complète le trio d'envois avec
  `@astratra/mailer`.
  - `createSmsSender({ transport, maxLength })` — ne lève jamais ; sans
    transport, l'envoi est une simulation BRUYANTE (étiquetée dans le journal
    et dans le résultat) — une simulation qui a l'air réelle est pire qu'un
    échec, quelqu'un attend un code qui n'a jamais quitté le journal. Numéro
    nettoyé sans prétendre le valider, texte PLAFONNÉ — un texte non borné
    concaténé dans un SMS est la façon dont un bug devient une facture.
  - `createPushSender({ transport, onGone })` — la leçon qui compte : les
    abonnements MORTS. Un 404/410 n'est pas une erreur à journaliser, c'est un
    fait à traiter — l'abonnement est rendu à `onGone` pour suppression, sinon
    la liste n'accumule que des cadavres (envois lents, journaux bruyants,
    fournisseurs qui étranglent). Trois issues jamais confondues :
    delivered/gone/failed ; un abonnement mort n'arrête pas les autres ; un
    élagage qui échoue ne transforme pas un gone en failed ; le statut du
    fournisseur est cherché où qu'il l'ait mis (web-push et les clients HTTP
    ne sont pas d'accord).
  - 17 tests.

- `@astratra/entitlements` (`0.1.0`→`0.2.0`) — `createTenantScope({ field,
  globalRoles })`. Chaque requête
  multi-locataires doit porter le filtre du locataire, et l'oublier une fois
  montre à une école les élèves d'une autre. La règle qui compte : PAS DE
  LOCATAIRE = AUCUNE LIGNE, jamais toutes les lignes — un compte à moitié
  migré reçoit un filtre impossible, pas une requête sans borne, et
  `onMissingTenant` sonne l'alarme parce qu'un utilisateur sans locataire
  mérite mieux qu'un écran vide silencieux. La requête de l'appelant n'est
  jamais mutée ; `canAccess` compare ObjectId et chaîne comme un même
  locataire. 53 → 65 tests.

### Écarte, volontairement

- Un journal auto-masquant : déjà couvert par le redactor de
  `@astratra/privacy`.
- Le rapport de tests HTML et l'orchestrateur de déploiement : trop liés à la
  structure d'un dépôt donné pour tenir un contrat de package stable.
- Le relais temps réel socket.io : trop peu de logique générique au-delà de ce
  que socket.io fournit déjà (rooms par locataire = trois lignes chez
  l'appelant).

## 2026-08-25 (15)

### Ajoute

- `@astratra/invitations` (`0.1.0`, nouveau package) — inviter quelqu'un par
  lien, une fois, pour un temps. Deux propriétés que les implémentations
  maison oublient : le jeton est stocké en EMPREINTE SHA-256 (le garder en
  clair fait qu'une collection qui fuite permet d'accepter toutes les
  invitations en attente), et l'acceptation est une revendication ATOMIQUE (un
  findOne puis update laisse deux acceptations simultanées créer deux comptes ;
  testé au `Promise.allSettled`). Et une nouvelle invitation retire
  les anciennes pour la même adresse — le vieux lien est ce qui ressort d'une
  boîte mail des mois plus tard.
  - Le rôle vient de l'INVITATION, jamais du formulaire. Un échec de création
    de compte marque `failed`, jamais `used` — « utilisée » pour un compte
    jamais né bloque la personne. Inconnue et déjà utilisée répondent le MÊME
    message : lequel des deux est une information qu'un sondeur de jetons n'a
    pas à obtenir. Un envoi raté ne détruit pas l'invitation. Une invitation
    sans e-mail existe (lien à l'écran, QR code). Une révocation consigne qui a
    fermé, et une invitation tranchée répond 409.
  - Rôles injectés, création de compte injectée, envoi injecté (se marie avec
    `@astratra/mailer`), URL injectée. Aucune dépendance à l'exécution.
  - 18 tests.

## 2026-08-25 (14)

### Ajoute

- `@astratra/session-client` (`0.1.0`→`0.2.0`) — deux briques mobiles de
  produits réels, généralisées.
  - `createRouteGuard({ publicSegments })` — la déconnexion remplaçait l'écran
    du dessus par la page de connexion, toute la pile restait derrière :
    quelques « retour » ramenaient sur le tableau de bord, déconnecté mais
    données à l'écran. Deux décisions portent la protection : la liste nomme ce
    qui est PUBLIC et tout le reste est fermé (une liste d'écrans protégés
    échoue en silence — chaque écran oublié part ouvert), et tant que la
    session se restaure rien n'est décidé (rediriger sur l'état transitoire du
    démarrage éjecte un utilisateur connecté à chaque démarrage à froid).
  - `createPasswordRules({ minLength, conditions })` — chaque condition évaluée
    séparément pour que l'écran coche pendant la frappe, des clés de traduction
    plutôt que des phrases, et AUCUNE dépendance pour que le même module tourne
    à l'écran et sur le serveur — les deux copies qui dérivent sont le bug
    d'origine. `strength()` pour la barre de progression, `canSubmit()` pour la
    condition du bouton.
  - Non extrait, volontairement : le test « des trois portes » de joignabilité
    des écrans lit les fichiers du dépôt consommateur — trop spécifique.
  - 13 → 35 tests.

## 2026-08-25 (13)

### Ajoute

- `@astratra/session-client` (`0.1.0`, nouveau package) — rester connecté sans
  que l'utilisateur le remarque. La mécanique finit toujours par exister en
  double — un intercepteur avec file d'attente côté web, une promesse à vol
  unique côté mobile — avec les mêmes pièges résolus deux fois. Transport et
  stockage injectés : axios ou fetch, cookie ou stockage sécurisé natif, même
  logique. Les trois bugs qui reviennent toujours, réglés une fois :
  la RUÉE (cinq 401 simultanés dépensent UN renouvellement — quatre
  renouvellements en course consommeraient un refresh token tourné et
  déconnecteraient l'utilisateur au moment où tout était rattrapable), la
  BOUCLE INFINIE (`/auth/refresh` et `/auth/login` ne déclenchent jamais de
  renouvellement — un mot de passe faux est un mot de passe faux, pas une
  session expirée), et le REJEU UNIQUE (un second 401 avec une session fraîche
  est une permission refusée, pas un problème de jeton). Expiration définitive
  typée `SessionExpiredError`, annoncée une fois, cause conservée. 13 tests.

- `@astratra/offline` (`0.1.0`, nouveau package) — du travail qui survit à la
  perte du réseau. Stockage injecté (IndexedDB, SQLite, AsyncStorage,
  mémoire). Les règles qui rendent une file digne de confiance : l'ORDRE est
  gardé (« présent » puis « absent » doivent atterrir dans cet ordre) ; une
  PANNE arrête le rejeu au lieu de sauter (sauter rejouerait l'histoire dans le
  désordre — sauter est le réflexe naturel, et il est faux) ; un REFUS du
  serveur (4xx) est mis
  de côté visiblement au lieu de tenir la file en otage — et l'utilisateur
  APPREND qu'un travail qu'il croit sauvegardé ne l'est pas. Une action sans
  gestionnaire est refusée à l'entrée plutôt qu'échouée en silence pour
  toujours ; une action d'une ancienne version de l'app est écartée
  visiblement ; deux rejeux concurrents partagent une exécution. 11 tests.

## 2026-08-25 (12)

### Ajoute

- `@astratra/closure` (`0.1.0`, nouveau package) — fermer une période
  volontairement : année scolaire, exercice comptable, saison. Logique pure, aucune
  dépendance à l'exécution — le contrôleur compte, le package juge.
  - `createClosureChecklist(checks)` — la clôture commence presque toujours
    comme une échéance subie : une tâche passe à minuit et ferme quand une
    condition tient, personne ne voit ce qui manque ni ne décide. La liste rend
    la clôture aux humains. La distinction qui porte tout : `blocking` interdit
    de fermer (une délibération non tranchée engage l'avenir d'un enfant), le
    non-bloquant demande seulement d'être VU (un impayé se négocie). Fermer avec
    des impayés est légitime ; le faire sans avoir regardé ne l'est pas — d'où
    la reconnaissance explicite, avec deux règles testées : aucune
    reconnaissance ne passe au-dessus d'un point bloquant, et cocher d'avance ne
    pré-approuve rien.
  - `createArchiveBuilder({ sections, scrubber })` — une archive se transmet et
    parfois s'envoie par courriel : rien de ce qui permet de se connecter à la
    place de quelqu'un n'y entre, et le nettoyage se fait À LA FRONTIÈRE plutôt
    qu'en faisant confiance à chaque lecteur — la seule version qui survit au
    prochain qui ajoute une collection. Une section en échec ne vide pas
    l'archive et elle est NOMMÉE dans `failed` : une archive à laquelle il
    manque une section en silence a l'air complète et ne l'est pas.
  - 21 tests.

## 2026-08-25 (11)

### Ajoute

- `@astratra/resilience` (`0.1.0`, nouveau package) — trois protections contre
  les dépendances qui tombent. Aucune dépendance à l'exécution.
  - `createCircuitBreaker({ failureThreshold, recoveryMs, isFailure })` — une
    dépendance en panne échoue LENTEMENT : chaque appel attend son délai, les
    requêtes s'empilent, une API tierce morte emporte le service avec elle. Le
    disjoncteur remplace l'échec lent par un échec rapide. Durcissement par
    rapport à l'implémentation naïve : la sonde semi-ouverte est SINGULIÈRE —
    laisser passer tous les appelants en attente « pour tester » livre à
    l'heure exacte le troupeau que le disjoncteur devait empêcher. Une sonde
    qui échoue rouvre immédiatement et le délai repart de là. `isFailure`
    distingue la panne de l'erreur métier : un 404 est une réponse, pas une
    panne. `reset()` pour l'opérateur qui vient de déployer le correctif.
  - `createCache({ store, prefix })` — un cache dont l'absence est survivable :
    un store cassé se lit comme une absence, jamais comme une erreur. `remember`
    fait l'idiome cache-aside avec protection contre la ruée : sous concurrence,
    UN calcul par clé, les appelants parallèles attendent la même promesse.
    `null` n'est pas mis en cache (« rien » aujourd'hui ne doit pas masquer
    « quelque chose » cinq minutes) ; l'éviction mémoire retire le moins
    récemment utilisé, pas la plus vieille écriture. Store injecté : Redis en
    production, mémoire ailleurs, même code.
  - `retry(fn, { attempts, shouldRetry })` — recul exponentiel à brouillage
    complet (l'intervalle fixe synchronise les clients en vagues), et par
    défaut tout statut sous 500 n'est PAS relancé : un 400 est faux et le
    répéter ne le rend pas plus juste. `shouldRetry` protège le non-idempotent.
  - 36 tests, dont la sonde unique sous concurrence réelle et la ruée de cache
    avec `Promise.all`.

## 2026-08-25 (10)

### Ajoute

- `@astratra/ai` (`1.1.0`→`1.2.0`) — deux briques pour un agent qui écrit.
  - `createPendingActions({ store, tools, onPending })` — le sas entre un agent
    qui propose et un humain qui dispose. Un agent autorisé à écrire est
    dangereux d'une façon qu'un agent qui répond n'est pas : le mode de panne
    n'est pas la malveillance mais l'assurance — un destinataire plausible, un
    corps plausible, et une vraie famille reçoit un message que personne n'a
    approuvé. Cycle `proposed → approved → executing → executed/failed` avec
    revendication ATOMIQUE de la transition vers `executing` : deux
    approbations simultanées produisent un envoi, pas deux. `dedupeKey` contre
    le modèle insistant, `amend` pour que l'humain corrige le brouillon (la
    correction est consignée), un outil qui RETOURNE une erreur est marqué
    `failed` et jamais `executed` — « Envoyé » pour un message jamais parti est
    le mensonge que le sas existe pour empêcher. Un canal de notification mort
    ne fait pas échouer l'agent. Seuls les outils du catalogue peuvent
    s'exécuter, même si l'enregistrement a été altéré entre-temps.
  - `createDeterministicFallback({ responders, classify })` — répondre quand
    tous les fournisseurs sont tombés : une réponse calculée SANS modèle depuis
    les données déjà là, plutôt qu'un écran vide. La règle d'honnêteté est la
    partie qui compte : chaque réponse de repli se déclare dégradée — servir
    une réponse dégradée comme si de rien n'était apprend aux utilisateurs à se
    méfier des bonnes. L'erreur du fournisseur est transportée et non avalée
    (la gober cacherait la panne à la supervision), et une question sans
    réponse déterministe est déclinée, pas inventée.
  - 18 → 48 tests. `@astratra/saas-kit` n'a pas besoin de bump : sa dépendance
    `^1.0.0` couvre déjà `1.2.0`.

## 2026-08-25 (9)

### Ajoute

- `@astratra/security` (`1.8.0`→`1.9.0`) — deux briques de confiance interne.
  - `createServiceSigner({ secret, maxAgeMs })` — signer les appels entre ses
    propres services. La porte d'entrée est gardée, les couloirs internes ne le
    sont généralement pas : un service appelle l'autre sur le réseau et celui
    qui reçoit fait confiance à ce qui arrive parce que « c'est interne ».
    Extrait de `shared/utils/proxySign`, avec trois durcissements par rapport à
    l'original : un HORODATAGE placé À L'INTÉRIEUR de la chaîne signée (sans
    lui, qui observe un seul appel signé peut le rejouer indéfiniment ; envoyé
    à côté, il serait simplement réécrit), la signature vérifiée AVANT
    l'analyse de la charge utile (analyser d'abord fait tourner le parseur JSON
    sur ce qu'un attaquant a envoyé), et les clés TRIÉES avant signature — un
    service construit `{ id, role }`, l'autre reconstruit `{ role, id }` depuis
    une ligne de base, et `JSON.stringify` produisait deux chaînes différentes
    pour la même donnée, faisant échouer la vérification par intermittence
    d'une façon qui ressemble à un problème réseau. `headers()` /
    `verifyHeaders()` pour le cas courant d'un service HTTP appelant un autre.
  - `createAuditChain({ store })` — un journal qui montre qu'on l'a modifié.
    Chaque entrée porte l'empreinte de la précédente. `verify()` distingue
    `altered` (le contenu ne correspond plus à son empreinte) de `broken` (une
    entrée a été supprimée ou insérée) : un contenu réécrit est une
    falsification, un maillon rompu veut dire qu'on a retiré ou glissé quelque
    chose. Recalculer l'empreinte d'une entrée modifiée ne suffit pas — tout ce
    qui suit pointe encore sur l'ancienne valeur. Seuls les champs signés
    alimentent l'empreinte, donc une colonne ajoutée plus tard ne lit pas comme
    une falsification. L'écriture NE LÈVE JAMAIS : perdre la trace est grave,
    perdre le paiement qu'elle enregistrait l'est davantage.
  - `stableStringify` — la sérialisation à clés triées, partagée par le signeur
    et la chaîne, parce qu'une signature et une empreinte ont le même besoin.
  - 124 → 159 tests. `@astratra/saas-kit` n'a pas besoin de bump : sa
    dépendance `^1.7.0` couvre déjà `1.9.0`.

## 2026-08-25 (8)

### Ajoute

- `@astratra/mailer` (`0.1.0`, nouveau package) — l'anneau autour de l'envoi
  d'e-mails. Deux implémentations très différentes — SMTP d'un côté, API HTTP
  de l'autre — finissent avec exactement les mêmes protections, écrites deux
  fois. Le transport est injecté, aucune dépendance à l'exécution.
  - `createMailer({ channels })` — NE LÈVE JAMAIS. Un e-mail de confirmation est
    la conséquence d'une action, pas l'action : quand la commande est passée et
    l'argent encaissé, une coupure SMTP ne doit pas devenir un 500 qui annonce
    au client que sa commande a échoué. Chaque appel renvoie un résultat.
    Plusieurs canaux nommés, parce qu'un reçu et une alerte de sécurité n'ont
    pas à partager la même réputation d'expéditeur ni les mêmes identifiants.
    Un canal sans identifiants journalise et laisse passer au lieu de faire
    tomber chaque inscription en développement.
  - `sanitizeHeader` / `sanitizeAddress` / `formatSender` — l'injection
    d'en-têtes. Un saut de ligne dans un sujet ne reste pas dans le sujet : il
    le TERMINE et en commence un nouveau, et un formulaire de contact devient un
    relais de spam. Les mots sont conservés et non supprimés (un sujet amputé en
    silence est un bug qu'on ne comprend jamais) ; une adresse invalide est
    refusée et non réparée (un Reply-To malformé casse toutes les réponses sans
    que personne le signale) ; une seule mauvaise adresse dans une liste ne fait
    pas perdre les autres destinataires.
  - `renderEmail` / `renderText` — l'e-mail n'est pas le web : Outlook met en
    page avec Word, Gmail retire les blocs `<style>`, flexbox et grid n'existent
    pas. Tableaux imbriqués et styles en ligne. Le bouton est un tableau, sinon
    il s'effondre en lien nu dans Outlook. La version texte n'est pas une
    politesse : sans elle le message est moins bien noté par les filtres. Tout
    est échappé — un client nommé « Dupont & Fils <SARL> » casse la mise en page
    bien avant qu'on essaie de t'attaquer.
  - `createCaptureChannel()` — tester les e-mails sans serveur mail, et éviter
    qu'un envoi de développement atteigne une vraie personne.
  - 53 tests.

## 2026-08-25 (7)

### Ajoute

- `@astratra/privacy` (`0.1.0`, nouveau package) — droit d'accès, droit à
  l'oubli, anonymisation des journaux. Aucune dépendance à l'exécution.
  - `createAnonymizer({ fields, onAnonymised })` — l'idée principale : ANONYMISER,
    PAS SUPPRIMER. Les notes d'un élève, les factures d'un client, les fiches de
    paie ont leur propre conservation légale et appartiennent à l'institution
    autant qu'à la personne ; supprimer le compte les emporte ou les laisse
    orphelines. Ce que la loi demande, c'est que la personne cesse d'être
    identifiable. Un champ que la fiche ne porte pas est ignoré, jamais inventé
    — ajouter `parentPhone` à une fiche de salarié créerait une donnée
    personnelle au moment même de l'effacement. Ne sauvegarde pas : la
    persistance et les transactions restent à l'appelant.
  - `createErasureWorkflow({ store, erase })` — l'effacement passe toujours par
    un humain. Personne n'approuve sa propre demande (la barrière existe pour
    une seconde paire d'yeux), une opération irréversible ne s'exécute pas deux
    fois (409), et un effacement en ÉCHEC est enregistré comme échoué, jamais
    comme terminé — consigner une réussite qui n'a pas eu lieu revient à dire à
    un régulateur qu'on a effacé des données qu'on détient toujours.
  - `createDataExporter({ sources })` — ce que tout le monde rate n'est pas
    l'export mais le SILENCE autour. Une source peut déclarer `elsewhere` : le
    fichier nomme alors ce qu'il ne contient pas au lieu de le cacher. Une
    source injoignable ne fait pas couler l'export mais figure dans
    `unavailable`.
  - `createRedactor({ extra })` — e-mails, téléphones, cartes, jetons Bearer,
    secrets en clair, plus les champs dont le NOM suffit. Les motifs ajoutés
    passent AVANT ceux par défaut : le motif téléphone est volontairement large
    et mangerait le matricule d'un motif sur mesure. Le nom du champ est
    conservé, seule la valeur part. La structure est parcourue et non
    sérialisée — passer par JSON réécrit aussi les clés et corrompt le document
    dès qu'un remplacement contient une accolade. Cycles et profondeur bornés.
  - 48 tests.

## 2026-08-25 (6)

### Ajoute

- `@astratra/payments` (`0.1.0`, nouveau package) — le tuyau des webhooks de
  paiement. La même logique se réécrit à chaque intégration, avec les mêmes
  pièges — le meilleur signal qu'elle mérite d'être écrite une fois. Aucun SDK
  importé : la vérification de signature est injectée.
  - `createWebhookHandler({ verify, secret, events, eventLog })` — le code HTTP
    n'est pas décoratif, le prestataire le lit comme une consigne. Signature
    invalide → 400, jamais 500 : relancer ne changerait rien. Gestionnaire qui
    lève → 500, parce que là une relance peut aider. Tout le reste → 200.
  - `unrelated()` — la leçon la moins évidente. Les webhooks sont à l'échelle du
    COMPTE : un point d'entrée reçoit les événements de tous les flux. Répondre
    404 à ce qui n'est pas pour soi fait relancer le prestataire pendant des
    jours et marque la destination défaillante. On acquitte : « reçu, pas mon
    circuit ».
  - `sideEffect(label, fn)` — l'argent est encaissé et la commande confirmée ;
    un e-mail qui échoue ne doit pas provoquer une relance de tout l'événement.
    L'effet de bord échoue seul, et le journal le dit.
  - `secret` accepte une fonction, relue à chaque appel : le secret se change
    depuis une interface sans redémarrage. Se marie avec `@astratra/credentials`.
  - `eventLog` + `createMemoryEventLog()` — les prestataires renvoient les
    événements par conception. Sans mémoire, la seconde livraison reconfirme la
    commande. Un événement en ÉCHEC n'est pas enregistré : la relance doit
    pouvoir fonctionner. Un événement `unrelated` non plus.
  - `createWebhookExemption({ prefix, suffix })` — un seul prédicat partagé par
    le parseur JSON, le CSRF et les gardes. Dans un cas réel, quatre couches
    exemptaient chacune un webhook et en oubliaient un second : chaque paiement
    de ce flux mourait avant d'atteindre le code censé l'enregistrer, sans une
    seule erreur journalisée. Le préfixe ET le suffixe ensemble, parce qu'un
    préfixe seul exempterait toute une section de facturation.
  - 30 tests, dont un qui traverse une vraie pile Express avec CSRF et analyseur
    JSON pour vérifier que les octets signés arrivent intacts.

## 2026-08-25 (5)

### Ajoute

- `@astratra/pdf` (`0.1.0`, nouveau package) — primitives de mise en page pour
  PDFKit, en ne gardant que ce qui n'est pas du métier : la connaissance des
  pièges de PDFKit, pas le dessin des reçus et des bulletins. Aucune dépendance
  à l'exécution — le document est passé en argument, PDFKit reste une
  dépendance de pair optionnelle.
  - `fitText(doc, text, width)` — PDFKit ignore `lineBreak: false` dès qu'une
    largeur est fournie (0.18) et son `ellipsis` ne se déclenche jamais ; le
    texte court alors jusqu'au bord et la ligne suivante écrase ce qui était
    dessous. La coupe se fait donc à la main, par dichotomie, et la mesure porte
    sur la HAUTEUR : le replieur de PDFKit accumule la largeur mot à mot et
    casse une ligne qui tient pourtant au point près selon la mesure d'ensemble.
    « Est-ce que ça tient sur une ligne ? » est la seule question dont la
    réponse correspond à ce qui est dessiné, et elle vaut pour toutes les
    versions.
  - `line()` pour une valeur bornée, `blockHeight()` pour une rangée qui doit
    grandir avec son contenu.
  - `drawTable(doc, { columns, rows, x, y, width, bottom })` — l'en-tête se
    redessine sur chaque page, la hauteur d'une rangée suit sa cellule la plus
    haute (`wrap: true`), et une rangée ne chevauche JAMAIS une coupure de page.
    `bottom` réserve la place de ce qui vient après le tableau, sinon un bloc de
    totaux part sur une page à lui seul. Les colonnes sans largeur se partagent
    le reste du cadre.
  - `keepTogether(doc, { y, height })` — un panneau de synthèse ou une ligne de
    signature coupée en deux est pire qu'une coupure de page avant elle.
  - 36 tests, exécutés sur un VRAI document PDFKit : chaque affirmation porte
    sur ce que PDFKit fait des métriques de police, pas sur notre arithmétique.

## 2026-08-25 (4)

### Ajoute

- `@astratra/i18n-server` (`0.1.0`, nouveau package) — traduire ce que le
  SERVEUR renvoie. Les textes d'interface sont traduits côté client, les
  messages d'erreur ne le sont pas : ils reviennent de l'API et s'affichent tels
  quels, donc une application en anglais répond dans la langue du serveur.
  Aucune langue imposée, aucune dépendance à l'exécution.
  - `createMessageCatalog({ languages, defaultLanguage, messages })` — la CLÉ est
    la phrase source elle-même. Aucun identifiant à inventer, aucun appel à
    modifier, et une phrase absente du catalogue revient dans la langue
    d'origine : c'est exactement le comportement d'avant, donc le package
    s'adopte en production et le catalogue se remplit ensuite, sans régression
    entre les deux. `coverage()` dit où en est chaque langue et nomme ce qui
    manque — un catalogue que personne ne mesure cesse d'être rempli.
  - `createLanguageResolver({ languages, read? })` — lit `Accept-Language`, donc
    aucun client n'a à changer ; une préférence enregistrée l'emporte sur celle
    du navigateur. La première langue RECONNUE gagne, même précédée d'une
    inconnue. Renvoie toujours une langue servie, jamais null ni un tag brut.
  - `createTranslationMiddleware({ catalog, resolver, fields? })` — la
    traduction se fait une fois, à la sortie, en enveloppant `res.json`. Les
    contrôleurs ne changent pas. Seuls les champs nommés sont touchés, JAMAIS le
    contenu de `data` : traduire une valeur la corromprait.
  - `createMessageAudit()` et `collectMessages()` — le test qui refuse les mots
    de développeur et les phrases qui n'apprennent rien. Ce n'est pas un
    contrôle de style : il cherche deux échecs précis, et une fois dans la suite
    de tests la règle se défend toute seule. Le vocabulaire banni est
    configurable, `allow` couvre le cas rare où le mot technique est le plus
    clair.
  - 47 tests, aucune dépendance à l'exécution.

## 2026-08-25 (3)

### Ajoute

- `@astratra/entitlements` (`0.1.0`, nouveau package) — plans, fonctionnalités,
  droits d'accès et commission de plateforme. Aucun plan, aucun rôle, aucun
  taux imposé, et zéro dépendance à l'exécution.
  - `createPlanCatalog({ plans, labels, upgradePath, fallbackPlan })` — un seul
    catalogue consulté partout, au lieu d'une liste de fonctionnalités qui
    dérive entre la page tarifs, le garde d'API et l'interface. Un plan inconnu
    retombe sur le PLUS PETIT plan, pas sur le plus généreux : un plan mal
    orthographié doit donner le moins d'accès possible. `overrides` accorde une
    fonctionnalité hors offre à un compte sans la donner à tous.
  - `createFeatureGuard({ catalog, resolveAccount, isExempt?, isEnabled? })` —
    l'interrupteur de maintenance (`isEnabled`) est vérifié AVANT le plan :
    une fonctionnalité coupée l'est aussi pour l'offre qui la paie, et
    répondre « passez à l'offre supérieure » serait un mensonge.
  - `onError` vaut `'deny'` par défaut : une panne de base ne doit pas ouvrir
    les fonctionnalités payantes. `'allow'` reste disponible pour un produit qui
    préfère rester debout plutôt que fermé — mais comme un choix, pas un oubli.
  - `createStatusGuard({ resolveStatus, blockedStatuses })` — le blocage d'un
    compte entier, distinct de l'entitlement : un compte suspendu perd tout
    d'un coup et n'a pas à s'entendre proposer une montée en gamme.
  - `createCommissionSchedule({ defaultRate, rates })` — commission par plan en
    unités mineures ENTIÈRES ; `commission + net` égale toujours le montant.
  - `createAccessMatrix({ screens, superRoles })` et `except(roles, ...)` — un
    écran absent de la table est FERMÉ, jamais ouvert : l'inverse est la façon
    dont un écran part en production visible par tout le monde. `screensFor()`
    donne directement le menu d'un rôle.
  - 53 tests, aucune dépendance à l'exécution.

## 2026-08-25 (2)

### Ajoute

- `@astratra/credentials` (`0.1.0`→`0.2.0`) — rotation du chiffrement. Le
  package savait ranger des clés chiffrées ; il ne savait pas changer le
  chiffrement, ce qui est la panne silencieuse par excellence : remplacer le
  cipher ne lève rien, le coffre attrape l'échec ligne par ligne, retombe sur le
  `.env`, et toutes les clés cessent d'être utilisées sans le moindre message.
  Ajouté après avoir rencontré exactement ce trou.
  - `createCredentialVault({ previousCipher })` — le coffre lit les DEUX
    générations le temps d'une rotation. Les écritures utilisent toujours le
    cipher courant : c'est ce qui fait converger la migration au lieu de la
    faire osciller. `vault.isRotating()` dit si un repli est en place.
  - `createCredentialRotation({ store, catalog, from, to })` — `plan()` simule
    sans rien écrire, `apply()` migre, `isComplete()` répond à la seule question
    qui compte à la fin : peut-on retirer l'ancien cipher ? Non tant qu'il reste
    quelque chose à migrer OU une valeur qu'aucun des deux ne lit — celle-là est
    déjà perdue, et retirer l'ancien cipher rendrait la perte définitive.
    `unreadableKeys` nomme lesquelles regarder.
  - Le nouveau cipher est essayé EN PREMIER : une valeur déjà migrée est
    reconnue au lieu d'être signalée illisible, donc un passage interrompu se
    relance sans rien abîmer.
  - Un marqueur de débranchement et une valeur déclarée `secret: false` ne sont
    jamais réécrits : l'un deviendrait illisible au lieu de rester débranché,
    l'autre doit rester lisible dans l'interface.
  - 106 tests (88 → 106).

## 2026-08-25

### Ajoute

- `@astratra/credentials` (`0.1.0`, nouveau package) — les clés de service
  (paiement, e-mail, IA) rangées chiffrées dans la base plutôt que dans un
  `.env`, éditables depuis l'interface et effectives sans redémarrage. Extrait
  aucun catalogue de fournisseurs intégré, aucun chiffrement imposé, aucune
  base imposée.
  - `createCredentialCatalog({ spaces, reservedKeys })` — la liste explicite des
    clés que l'interface pilote. Jamais un champ libre : sans catalogue,
    n'importe quel nom de variable pourrait être écrit en base puis lu au
    démarrage. `reservedKeys` refuse celles qui protègent les autres
    (`ENCRYPTION_KEY`, `JWT_SECRET`, `MONGODB_URI`...).
  - `createCredentialVault({ store, catalog, cipher, guard?, onChange? })` —
    base d'abord, `.env` ensuite, `null` si débranchée. Le marqueur de
    débranchement distingue « retirée volontairement » de « jamais saisie » :
    sans lui, la variable d'environnement de secours ferait réapparaître une clé
    qu'on croit débranchée. Ne lève jamais à la lecture — pas de base, cipher
    absent, valeur abîmée : on retombe sur le `.env`, et une clé illisible
    n'emporte pas les autres. `status()` ne renvoie jamais un secret, seulement
    les quatre derniers caractères.
  - `createValueGuard({ keys, decidingKey, livePattern, testPattern })` — le
    poste local et la production partagent souvent le même store ; la règle
    porte sur la VALEUR, pas seulement sur l'environnement. Une valeur réelle ne
    quitte pas la production, une valeur de test circule partout, une valeur non
    classable n'est jamais traitée comme réelle. `decidingKey` fait suivre au
    groupe le sort de la clé qui le classe (une signature de webhook ne dit rien
    d'elle-même mais appartient au même compte que la clé secrète). Permissif
    par défaut : Astratra n'a pas d'avis sur les clés qui déplacent de l'argent.
  - `createEnvHydrator({ vault, guard? })` — remplit et maintient `process.env`
    pour tout le code qui lit ses secrets de façon synchrone. Trois cas, dont
    celui qu'on oublie : une clé retirée de la base restaure la valeur D'ORIGINE
    du `.env`, capturée une seule fois au premier appel. Sans lui, l'ancienne
    valeur resterait figée jusqu'au prochain redémarrage — un service qu'on
    croit débranché et qui continue de fonctionner.
  - `createUnlockChallenge({ store, deliverCode })` — code à usage unique avant
    toute modification : savoir le mot de passe ne suffit pas. Six chiffres via
    `crypto.randomInt`, comparaison à durée constante, jamais conservé en clair,
    cinq tentatives, et demander un nouveau code referme la fenêtre en cours.
    L'envoi est injecté — le package ne connaît pas l'e-mail.
  - `createCredentialsRoutes({ vault, challenge?, authorize })` — routeur Express
    complet. `authorize` obligatoire : ces clés engagent les paiements de toute
    la plateforme, et Astratra ne décide pas qui possède l'argent.
  - Adapters fournis : `createMemoryCredentialStore` / `createMemoryChallengeStore`
    (tests, développement) et `createMongoCredentialStore` /
    `createMongoChallengeStore` (n'importe quelle collection du driver MongoDB,
    sans mongoose ni schéma). `isReady` évite qu'une lecture reste suspendue dans
    la file d'attente de mongoose au lieu de retomber sur le `.env`.
  - 88 tests. Aucun autre package n'a besoin de bump : `@astratra/credentials`
    dépend de `@astratra/core` et n'est référencé par aucun.

### Change

- `eslint.config.js` — `setInterval`/`clearInterval` ajoutés aux globals Node
  partagés, aux côtés de `setTimeout`/`clearTimeout` déjà présents.
- `scripts/verify-package-installation.js` — `@astratra/credentials` ajouté à la
  vérification d'installation des archives.

## 2026-08-20 (2)

### Ajoute

- `@astratra/security` (`1.7.0`→`1.8.0`) — `createRandomCode({ prefix?, tokenBytes? })` /
  `generateUniqueCodes({ quantity, prefix?, isTaken?, maxAttempts? })` :
  génération de codes à usage unique via `crypto.randomBytes` (code promo,
  invitation, carte cadeau...). `generateUniqueCodes` vérifie l'unicité
  contre le store fourni par l'appelant (`isTaken`) AVANT de renvoyer quoi
  que ce soit, jamais après une tentative d'insertion — aucun risque de
  double insertion partielle sur un nouvel essai (boucle de retry ajoutée
  après examen du risque de collision). `@astratra/saas-kit`
  n'a pas besoin de bump : sa dépendance `^1.7.0` couvre déjà `1.8.0`.

## 2026-08-20

### Ajoute

- `@astratra/security` (`1.6.0`→`1.7.0`) — `createRedisRateLimitStore({ redisUrl, prefix? })` :
  construit un store `express-rate-limit` Redis avec un préfixe de clés
  librement choisi par le projet consommateur, pour isoler les compteurs de
  plusieurs limiteurs (connexion, réservation, avis...) sur une même
  instance Redis. Garde la bascule automatique vers un store en mémoire déjà
  présente dans `createApiLimiter`/`createLoginLimiter` si Redis est
  indisponible ou perd la connexion. Aucun nom de domaine métier dans
  Astratra — le préfixe est entièrement défini par l'appelant.
- `@astratra/saas-kit` (`1.5.0`→`1.5.1`, dépendance `@astratra/security`
  resserrée à `^1.7.0`) — aucun changement de comportement propre ; `store`
  était déjà relayé tel quel à `apiRateLimit`/`loginRateLimit`, donc
  `createRedisRateLimitStore` (ci-dessus) s'y branche sans modification de
  code, seule la doc README a été complétée avec un exemple.

## 2026-08-18

### Ajoute

- `@astratra/security` (`1.5.0`→`1.6.0`) — deux primitives qu'aucun projet
  consommateur n'avait à l'origine :
  - `isStrongPassword(password, options?)` — `hashPassword` existait déjà,
    mais rien ne jugeait si un mot de passe valait la peine d'être haché ;
    chaque projet devait écrire sa propre vérification, sans partage
    possible entre projets Astratra. 8 caractères + majuscule + minuscule +
    chiffre + caractère spécial par défaut, chaque catégorie
    individuellement désactivable, pas de message imposé (chaque app garde
    la main sur son propre texte/langue).
  - `createMongoSanitizeMiddleware(options?)` — retire les clés `$...`
    (opérateurs Mongo) et les clés à point (`"a.b"`) de
    `req.body`/`req.query`/`req.params` avant qu'une route ne les transmette
    à un filtre de base de données. Trouvé en construisant un projet
    consommateur réel : une route passait `req.query.date` tel quel dans un
    filtre Mongoose, et `?date[$gt]=` (notation crochet du parseur `qs`
    d'Express) devenait un opérateur Mongo choisi par l'appelant au lieu
    d'une simple chaîne — une injection NoSQL sur une route publique, non
    authentifiée. Mute les objets en place (jamais de réassignation de
    `req.query`, getter seul sur certaines configurations Express/routeur).
- `@astratra/saas-kit` (`1.4.1`→`1.5.0`, dépendance `@astratra/security`
  resserrée à `^1.6.0`) —
  - `createMongoSanitizeMiddleware` (ci-dessus) est désormais monté par
    défaut dans `createSaasApp()`, comme la CSP et les en-têtes de
    sécurité — protège aussi les routes ajoutées via `extendRoutes`, pas
    seulement les routes intégrées du kit. Désactivable via
    `mongoSanitize: false`.
  - Nouvelle option `trustProxy`, relayée à `app.set('trust proxy', ...)`.
    Non définie par défaut (comportement Express inchangé). Trouvé sur le
    même projet consommateur, déployé derrière nginx en production : sans
    ça, Express ignore `X-Forwarded-For` et voit l'IP du proxy pour tous
    les visiteurs — `apiRateLimit`/`loginRateLimit` traitaient alors tout
    le trafic du site comme un seul client, invisible en dev (pas de proxy
    là pour révéler le problème), découvert via le monitoring d'erreurs en
    prod.

## 2026-08-15

### Ajoute

- `@astratra/react` (`0.1.1`→`0.2.0`) — `createApiFetch` attache maintenant
  lui-même le jeton CSRF (cookie `astratra_csrf` → header `x-csrf-token`,
  mêmes noms que `@astratra/security` par défaut) sur toute requête mutante.
  Avant, chaque projet consommateur devait réécrire le même enrobage à la
  main — trouvé en construisant un projet réel qui l'avait fait deux fois
  indépendamment. N'écrase jamais un header explicite ; désactivable via
  `csrf: false` ; noms de cookie/header personnalisables.
- `@astratra/tooling` (`1.0.1`→`1.1.0`) — nouvelle commande
  `astratra audit:deps [--severity=<level>]` : relaie `npm audit --json` et
  échoue (exit code non-zéro, exploitable en CI) si une dépendance a une CVE
  au-dessus du seuil configuré (`moderate` par défaut). Ne réimplémente pas
  la détection — seulement le filtrage par sévérité et un format cohérent
  avec les autres commandes `audit:*`. Trouvé en manquant deux CVE modérées
  sur `react-router-dom` dans un projet consommateur avant de penser à lancer
  `npm audit` à la main.
- `@astratra/security` (`1.4.0`→`1.5.0`) — `createAuthMiddleware` détecte
  maintenant le cas où `req.cookies` est `undefined` **et** qu'aucun jeton
  n'a été trouvé par ailleurs (header `Authorization` compris) : au lieu
  d'un 401 silencieux indiscernable d'une vraie absence de session, il
  transmet une `AuthConfigurationError` explicite à `next(error)`. Trouvé
  en construisant un projet consommateur réel qui montait son propre
  routeur avant `createSaasApp()` sans `cookieParserMiddleware()` — l'auth
  échouait sans aucun indice sur la cause. Le garde-fou ne se déclenche
  jamais pour un flux 100% `Authorization: Bearer` (les cookies ne sont
  regardés qu'en dernier recours). Nouveau : `docs/guides/custom-routes-wiring.md`,
  qui documente le pattern `extendRoutes` recommandé et pourquoi un
  routeur monté en parallèle doit reconstruire cookies + CSRF à la main.
- `@astratra/saas-kit` (`1.4.0`→`1.4.1`) — aucun changement de code, mais
  `createSaasApp()` utilise `createAuthMiddleware` en interne : le
  comportement décrit ci-dessus (erreur explicite au lieu d'un 401 masqué)
  s'applique donc aussi à toute app construite sur le kit. Plancher
  `@astratra/security` relevé à `^1.5.0` en conséquence.
- `@astratra/security` (`1.3.0`→`1.4.0`) :
  - `hashPassword(password)` / `verifyPasswordHash(password, hash)` —
    scrypt (natif à Node, aucune dépendance bcrypt/argon2 ajoutée), sel
    aléatoire par hash, comparaison à temps constant. `verifyPassword`
    reste un callback fourni par l'app ; avant, aucune primitive de hachage
    n'existait, rien n'empêchait un `===` en clair.
  - `createSecurityHeadersMiddleware()` — `X-Frame-Options`,
    `X-Content-Type-Options`, `Referrer-Policy`, `Permissions-Policy`, et
    `Strict-Transport-Security` (actif automatiquement seulement en
    production). Seul CSP était couvert avant ; ce set standard manquait
    entièrement.
  - `createSecurityAuditLogger()` — journalise une ligne structurée pour
    toute requête qui se termine en `401`/`403`/`429` (configurable),
    peu importe quelle couche (CSRF, WAF, rate limit, JWT) l'a produite.
    Avant, aucune de ces couches ne journalisait quoi que ce soit : une
    tentative d'attaque restait invisible tant qu'elle n'avait pas réussi.
- `@astratra/saas-kit` (`1.3.0`→`1.4.0`) — `createSaasApp()` monte
  désormais `createSecurityHeadersMiddleware` et `createSecurityAuditLogger`
  sans condition (comme CSP), au même titre que les couches déjà actives
  par défaut. `options.securityHeaders` personnalise les en-têtes ;
  `options.securityAudit: false` désactive le journal, un objet ou `true`
  le personnalise (sink de log personnalisé, codes de statut surveillés).
  Plancher `@astratra/security` relevé à `^1.4.0` en conséquence.

## 2026-08-14

### Corrige

- `@astratra/saas-kit` (`1.1.1`→`1.2.0`) — **les routes ajoutées après
  `createSaasApp()` étaient silencieusement inatteignables.**
  `createSaasApp()` termine sa propre pile de middlewares par un
  `notFoundMiddleware`/`errorMiddleware` avant de retourner l'app ; toute
  route enregistrée ensuite par l'appelant (`app.get(...)` sur l'objet
  retourné) tombait donc systématiquement sur ce 404 interne. Ajoute
  `options.extendRoutes(app, { authMiddleware, csrfMiddleware,
  authorizeAdmin, authorizeRoles })`, exécuté avant le 404 — c'est
  désormais la façon documentée d'ajouter ses propres routes. L'app
  retournée expose aussi directement `app.authMiddleware`,
  `app.csrfMiddleware` et `app.authorizeAdmin` pour éviter d'en reconstruire
  des doublons divergents.
- `@astratra/saas-kit` / `@astratra/security` (`1.1.1`→`1.2.0`) — **le
  cookie CSRF n'était jamais amorcé par `GET /auth/me`**, le point d'entrée
  naturel d'une session (utilisé par `getSession` de `@astratra/react`).
  Seuls `/auth/logout` et `/auth/logout-all` montaient `csrfMiddleware`
  parmi les routes `/auth`. Une route métier qui ne monte
  `csrfMiddleware` que sur ses handlers mutants (le réflexe naturel)
  finissait par émettre le cookie CSRF dans la même réponse que la requête
  censée le valider — un 403 `Invalid CSRF token` permanent, puisque le
  client n'avait jamais pu lire le cookie à temps. `@astratra/security`
  ajoute `createCsrfCookiePrimer()` : amorce le cookie sur toute requête
  sûre (GET/HEAD/OPTIONS) sans jamais valider de token. `createSaasApp()`
  le monte désormais globalement, avant toutes les routes — y compris
  celles ajoutées via `extendRoutes`. `createCsrfMiddleware()` et le primer
  vérifient aussi les cookies déjà mis en file sur la même réponse avant
  d'en émettre un nouveau, pour rester idempotents quand les deux
  s'exécutent sur une même requête.
- `create-astratra-app` (`1.0.2`→`1.1.0`) — le template généré n'illustrait
  nulle part comment ajouter une route métier, alors que c'est le tout
  premier geste de quiconque démarre un projet avec le starter.
  `api/server.js` montre maintenant `extendRoutes` avec un exemple concret
  (`GET /api/status`, branché sur l'outil `health_check` d'`api/ai/tools.js`
  — jusque-là scaffoldé mais jamais câblé). `@astratra/store-mongo` et
  `mongoose` passent de `dependencies` à `optionalDependencies` dans le
  `package.json` généré : ils sont scaffoldés (`api/stores/mongo.js`,
  `api/db/mongo.js`) mais pas utilisés par défaut (le projet démarre sur le
  store mémoire), donc plus besoin d'installer un driver Mongo avant d'avoir
  choisi de s'en servir.

### Ajoute

- `@astratra/security` (`1.2.0`→`1.3.0`) — `createCorsMiddleware(options)`.
  Astratra n'a jamais imposé de politique CORS fixe (les origines
  autorisées sont spécifiques à chaque projet) mais ne fournissait aucune
  primitive non plus, poussant chaque consommateur — y compris le template
  `create-astratra-app` lui-même — à réimplémenter sa propre version. C'est
  cette même logique, déjà éprouvée, qui est promue en primitive partagée.
  Origines `127.0.0.1`/`localhost` autorisées par défaut hors production,
  `credentials` activé par défaut (sessions cookie), `OPTIONS` court-circuité
  en 204.
- `@astratra/saas-kit` (`1.2.0`→`1.3.0`) — `options.cors`, monté tout premier
  dans la pile de `createSaasApp()`, avant absolument tout le reste — y
  compris les routes ajoutées via `extendRoutes`. Élimine le piège classique
  où un `app.use(cors())` ajouté après coup sur l'app retournée ne s'applique
  jamais aux routes déjà montées en interne (`/auth`, etc.). Omis, rien ne
  change.
- `create-astratra-app` (`1.1.0`→`1.2.0`) — le template généré utilise
  désormais `createSaasApp({ cors: {...} })` au lieu d'envelopper l'app dans
  un `express()` externe avec un middleware CORS maison
  (`api/config/cors.js`, supprimé). Planchers `@astratra/saas-kit` et
  `@astratra/security` relevés à `^1.3.0` en conséquence ; `express` retiré
  des dépendances directes du projet généré (n'y était plus utilisé
  directement, disponible en transitif via `saas-kit`).
- `@astratra/security` (`1.3.0`→`1.4.0`) — `createMemoryWebauthnStore()`,
  implémentation de référence en mémoire du contrat `WebauthnStore`, même
  motif que `createMemoryUsersStore`/`createMemorySettingsStore` : avant,
  aucun store WebAuthn par défaut n'existait, il fallait en écrire un avant
  de pouvoir simplement essayer le flux. Credentials perdues au redémarrage
  — à remplacer par une vraie base avant la prod. Ajoute aussi
  `createFieldCipher(options)` / `generateFieldEncryptionKey()` : chiffrement
  de champ AES-256-GCM authentifié pour les valeurs qu'une app écrit
  elle-même dans son store — Astratra ne s'intercale jamais entre l'app et
  sa base, donc rien en amont ne pouvait chiffrer les données à sa place.
- `@astratra/ai` (`1.0.2`→`1.1.0`) — `runAgentLoop` accepte deux nouveaux
  callbacks optionnels, tous deux sans effet si omis. `onChunk(chunk)` :
  appelé pour chaque morceau reçu quand `router.ask()` retourne un flux —
  avant, `stringifyModelResponse` consommait le flux en entier avant de
  rendre la main, aucun streaming token par token n'atteignait l'appelant
  même si le provider le supportait. `confirmTool(toolCall, ctx)` : attendu
  avant l'exécution d'un appel d'outil détecté ; retourner `false` annule
  l'exécution sans faire planter la boucle (le modèle reçoit
  `{"denied": true}` comme résultat et peut réagir) — avant, chaque appel
  d'outil autorisé par le rôle s'exécutait automatiquement, sans point
  d'arrêt possible pour une confirmation humaine.
- `@astratra/store-mongo` (`1.0.2`→`1.1.0`) et `@astratra/store-postgres`
  (`1.0.2`→`1.1.0`) — `createMongoMigrationRunner`/
  `createPostgresMigrationRunner` : un runner minimal, pas un DSL ni une
  CLI — étant donné un tableau `{ id, up(client) }`, applique une seule fois
  chaque migration non encore vue, dans l'ordre, suivi par `id` dans une
  table/collection dédiée. La variante Postgres enveloppe chaque migration
  dans sa propre transaction (annulée en cas d'échec) ; la variante Mongo
  ne le fait pas (pas de transactions inter-collections sur un déploiement
  standalone) — voir les README respectifs. Avant, aucun outil de ce type
  n'existait dans le framework : faire évoluer un schéma en prod restait
  entièrement manuel.

## 2026-08-09

### Modifie

- Tous les packages publics (`@astratra/ai` `1.0.1`→`1.0.2`, `@astratra/core`
  `1.0.0`→`1.0.1`, `create-astratra-app` `1.0.1`→`1.0.2`,
  `@astratra/prerender` `0.1.0`→`0.1.1`, `@astratra/react` `0.1.0`→`0.1.1`,
  `@astratra/saas-kit` `1.1.0`→`1.1.1`, `@astratra/saas-kit-ui`
  `1.0.0`→`1.0.1`, `@astratra/security` `1.1.0`→`1.1.1`,
  `@astratra/store-mongo`/`store-postgres` `1.0.1`→`1.0.2`,
  `@astratra/tooling` `1.0.0`→`1.0.1`) déclarent maintenant `engines.node
  ">=20"`, aligné sur la matrice CI. Sans ça, un `npm install` sous Node < 20
  ne loguait un problème qu'à l'exécution, pas à l'installation.
- `@astratra/saas-kit-ui` et `@astratra/react` documentent maintenant
  explicitement leur différence : `saas-kit-ui` reste dashboard complet +
  JWT en mémoire (`Authorization: Bearer`), `@astratra/react` reste
  primitives nues + session cookie `HttpOnly`, sans dashboard imposé — ce
  n'était pas documenté et pouvait passer pour un doublon accidentel entre
  les deux packages.

### Ajoute

- `@astratra/prerender` (`0.1.0`) — première version. Prérendu SEO générique
  pour un site Vite + React : `prerender()` et le binaire `astratra-prerender`
  génèrent un `index.html` par route (Playwright + `vite preview`), préservent
  `dist/_shell.html` vierge pour les visiteurs humains, et exposent
  `transformHtml(html, context)` / `isReady(page, route)` pour l'adaptation par
  projet. `audit.js` vérifie titre et description présents, détecte les titres
  et le contenu visible dupliqués entre pages, et avertit sans bloquer sur un
  contenu trop mince. Couvert par un test d'intégration bout-en-bout (vrai
  Vite, vrai Chromium, 14 cas), en plus des tests unitaires des fonctions pures.
- `@astratra/security` (`1.0.2` → `1.1.0`) — sessions cookie `HttpOnly`
  intégrées : `setSessionCookie`/`clearSessionCookie` (`HttpOnly` toujours,
  `Secure` par défaut sauf `NODE_ENV=development`, `SameSite` configurable),
  `cookieParserMiddleware()` pour peupler `req.cookies` sans dépendance
  `cookie-parser`, et `createCsrfMiddleware()` (double-submit cookie/header,
  bypass automatique pour les clients authentifiés par `Authorization:
  Bearer`). Révocation JWT ajoutée : `createMemoryRevocationStore()` avec
  `revoke`/`isRevoked` (par `jti`, un token précis) et
  `revokeAllForUser`/`isRevokedForUser` (par utilisateur et `iat`, pour un
  logout de tous les appareils). `createAuthMiddleware({ revocationStore })`
  dérive automatiquement `verifySession` si aucun n'est fourni explicitement.
  Tous les nouveaux exports typés dans `index.d.ts` et exercés dans
  `typecheck.ts`.
- `@astratra/saas-kit` (`1.0.2` → `1.1.0`) — `createSaasApp` monte désormais
  `cookieParserMiddleware()` et un `revocationStore` mémoire par défaut,
  branche le CSRF sur toutes les routes mutantes protégées, et ajoute
  `POST /auth/logout` (invalide le token courant) et `POST /auth/logout-all`
  (invalide tous les tokens actifs de l'utilisateur). Dépendance sur
  `@astratra/security` resserrée à `^1.1.0`.
- `@astratra/react` (`0.1.0`) — première version. Primitives React
  optionnelles (`SessionProvider`, `useSession`, `useUser`,
  `usePermissions`, `RequireAuth`, `RequireRole`, `createApiFetch`) pour
  consommer une session cookie `HttpOnly` côté client sans imposer
  d'endpoint, de routing ni de configuration CSRF — ça reste la
  responsabilité de l'application consommatrice. Testé avec
  `@testing-library/react` sur un DOM `jsdom` monté pour `node --test`.

### Corrige

- `@astratra/saas-kit` (`1.0.2` → `1.1.0`) — le cookie de session posé au
  login n'était jamais relu par le middleware d'authentification :
  `createSaasApp` ne montait aucun cookie-parser (`req.cookies` restait
  `undefined`) et le nom de cookie par défaut attendu par `jwtAuth.js`
  (`token`) ne correspondait pas au nom réellement posé
  (`astratra_session`). Un client web se connectant et rappelant une route
  protégée avec uniquement ce cookie recevait `401` au lieu de `200`.
  Confirmé par test de mutation avant correctif (rejeu du cookie posé au
  login contre une route protégée), pas trouvé par simple lecture de code.
- `@astratra/saas-kit` (`1.1.0`) — `POST /auth/logout-all` plantait en `500`
  si un `revocationStore` personnalisé n'implémentait pas la méthode
  optionnelle `revokeAllForUser` (marquée `?` dans l'interface
  `RevocationStore`). Dégrade maintenant proprement (`200`, logout-all
  no-op) quand la méthode est absente. Trouvé par mutation avec un store
  minimal ne fournissant que `revoke`/`isRevoked`.
- `@astratra/security` (`1.0.1` → `1.0.2`) — `createWafMiddleware()` avertit
  désormais (une seule fois par instance, via le logger de `@astratra/core`)
  quand `req.body` vaut `undefined` au moment de son exécution. Monté avant
  `express.json()`, ce middleware inspectait silencieusement une chaîne vide
  à la place du corps réel de la requête : un payload SQLi/XSS dans le body
  passait sans être bloqué, sans la moindre erreur pour le signaler. Trouvé
  en testant manuellement une injection réelle sur une app consommatrice, pas
  par les tests existants — aucun n'exerçait ce cas. README mis à jour avec
  l'ordre de montage requis.
- `@astratra/security` (`1.0.1` → `1.0.2`) — même défaut trouvé et corrigé
  dans `createAccountLimiter()` : sa clé de compte par défaut lit aussi
  `req.body.email`. Monté avant `express.json()`, toutes les tentatives de
  connexion retombaient sur la clé partagée `"unknown"` — plus de limite par
  compte, une seule limite globale partagée par tous les comptes (bypass
  partiel de la protection anti brute-force, et risque de blocage
  d'utilisateurs sans rapport entre eux). Même avertissement une seule fois,
  README mis à jour. Trouvé en auditant systématiquement les autres
  middlewares du package après le premier correctif, pas par hasard.
- `@astratra/saas-kit` — sa dépendance sur `@astratra/security` resserrée de
  `^1.0.1` à `^1.0.2`, pour qu'une installation fraîche ne puisse plus jamais
  résoudre la version vulnérable (`^1.0.1` la couvrait déjà implicitement,
  mais sans l'exiger explicitement). Aucun changement de code dans
  `saas-kit` lui-même — il montait déjà `express.json()` avant le WAF
  correctement.

## [1.0.0] - 2026-08-08

Première version à API publique stable pour les fondations SaaS Astratra.
Cette v1 stabilise les contrats des packages publiables et ajoute
`@astratra/store-postgres` comme second adapter de persistance réel.

Cette version ne promet pas une application finale complète ni une sécurité
garantie : elle fournit une base technique réutilisable, testée et extensible.

### Ajoute

- `@astratra/store-postgres` — adapters PostgreSQL/`pg` pour les contrats
  `usersStore` et `settingsStore`, même contrat que `@astratra/store-mongo`,
  moteur différent. Tests via `pg-mem`, aucune instance Postgres externe
  requise.
- `@astratra/security` — CSP configurable (`createCspMiddleware`), montée
  par défaut dans `createSaasApp` avec une politique `default-src 'none'`
  adaptée à une API JSON.
- `@astratra/saas-kit` — validation d'entrée réelle (`express-validator` +
  `validateMiddleware`) sur `/auth/login`, `POST /users`,
  `PATCH /settings/:key` et `POST /notifications/send`.

### Modifie

- Toutes les versions de packages passent de `0.1.x` à `1.0.0`, y compris
  les plages de dépendances internes (`^0.1.0` -> `^1.0.0`).
- `create-astratra-app` génère désormais des projets qui dépendent des
  packages Astratra en `^1.0.0`.

## [0.1.0] - 2026-08-08

V0 initiale publique des packages Astratra.

### Ajoute

- `@astratra/core` — format de réponse API, gestion d'erreurs, logs,
  request IDs, validation, chargement d'environnement.
- `@astratra/tooling` — CLI `astratra` : `audit:secrets`, `audit:routes`,
  `audit:i18n`, `test`, `deploy`.
- `@astratra/security` — auth JWT avec révocation de session injectée,
  RBAC, rate limiters configurables, WAF, WebAuthn/passkeys avec store de
  credentials injecté.
- `@astratra/ai` — routeur IA multi-provider générique (quotas, cooldown,
  dégradation, état partagé Redis optionnel), registre d'outils, boucle
  minimale d'agent avec appels d'outils.
- `@astratra/saas-kit` — starter `createSaasApp()` assemblant auth, users,
  settings, notifications et résumé dashboard depuis des adapters injectés.
- `@astratra/store-mongo` — adapters MongoDB/Mongoose pour les contrats
  `usersStore` et `settingsStore` utilisés par `@astratra/saas-kit`.
- `@astratra/saas-kit-ui` — dashboard React réutilisable pour démarrer une
  interface SaaS au-dessus de `@astratra/saas-kit`.
- `create-astratra-app` — générateur CLI pour créer une app Astratra avec une
  commande.
- `examples/dashboard-ui` — exemple React + Vite couvrant connexion,
  dashboard, users et settings via `@astratra/saas-kit-ui`.
- CI (`.github/workflows/ci.yml`) exécutant la suite complète sur Node
  20.x/22.x à chaque push et pull request, plus le build du dashboard UI.
- `LICENSE` MIT à la racine et dans chaque package publiable.

### Limites connues

Voir "Limites connues" dans [README.md](README.md) : le dashboard UI de repo
reste un exemple, MongoDB/Mongoose est le seul adapter de persistance réel, le
store de credentials WebAuthn reste une interface, et la boucle d'agent n'a pas
encore de streaming/vision/validation humaine.
