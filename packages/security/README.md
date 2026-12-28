# @astratra/security

Primitives de sécurité applicative pour l'authentification, l'autorisation,
le CORS, le chiffrement de champ, la force du mot de passe, l'anti-injection
Mongo, le rate limiting, une CSP configurable, un WAF heuristique et
WebAuthn/passkeys — génériques et découplées de toute base de données, ORM
ou liste de rôles fixe. Dépend de `@astratra/core`.

Partout où un vrai projet a besoin de persistance (révocation de session,
stockage de credentials WebAuthn, alerte de brute-force), c'est un
callback/adapter injecté, jamais un appel base de données codé en dur.

## Vérification humaine côté serveur

Le navigateur envoie le jeton obtenu lors du contrôle dans le champ
`humanToken` ou l'en-tête `x-human-token`. Configure l'adresse de vérification
et le secret côté serveur, puis monte le middleware après l'analyse du corps
et avant le traitement du formulaire.

```js
const { createHumanVerification, createMemoryReplayStore } = require('@astratra/security');

const verification = createHumanVerification({
  verifyUrl: process.env.HUMAN_VERIFY_URL,
  secret: process.env.HUMAN_VERIFY_SECRET,
  expectedHostnames: ['formulaire.exemple.test'],
  expectedAction: 'contact',
  replayStore: createMemoryReplayStore()
});

app.post('/contact', express.urlencoded({ extended: false }), verification.middleware(), traiterContact);
```

En cas de succès, `req.humanVerification` contient `hostname`, `action` et
`challengeTs`. Le middleware retire le champ contenant le jeton avant
d'appeler le traitement. Hors d'Express, appelle `verification.verify(token)`.
Avec plusieurs instances, injecte un magasin partagé dont `markUsed` réserve
atomiquement chaque empreinte SHA-256 pour la durée fournie. Le magasin
mémoire conserve jusqu'à 10 000 empreintes par processus.

## Signer les appels entre tes propres services

La porte d'entrée est gardée — sessions, jetons, CORS. Les couloirs entre tes
services, eux, ne le sont généralement pas : l'un appelle l'autre sur le réseau
et celui qui reçoit fait confiance à ce qui arrive, parce que « c'est interne ».
Ça l'est jusqu'au jour où autre chose atteint ce port.

```js
const { createServiceSigner } = require('@astratra/security');

const signer = createServiceSigner({
  secret: process.env.INTERNAL_SERVICE_KEY,
  // Sans durée de validité, une charge utile capturée fonctionne pour
  // toujours : qui observe UN appel interne signé peut le rejouer quand il
  // veut. Mets-la.
  maxAgeMs: 30_000,
});

// Côté appelant
await fetch(url, { headers: { ...signer.headers({ id, role, tenant }) } });

// Côté appelé
const check = signer.verifyHeaders(req.headers);
if (!check.valid) return res.status(401).json({ message: 'Appel interne non signé.' });
```

Trois détails qui comptent :

**L'horodatage est À L'INTÉRIEUR de la chaîne signée.** Envoyé à côté, un
attaquant le réécrirait simplement.

**La signature est vérifiée AVANT que la charge utile soit analysée.** Analyser
d'abord, c'est faire tourner ton analyseur JSON sur ce qu'un attaquant a envoyé.

**Les clés sont triées avant signature.** Un service construit `{ id, role }`,
l'autre reconstruit `{ role, id }` depuis une ligne de base : `JSON.stringify`
produirait deux chaînes différentes pour la même donnée, et la vérification
échouerait par intermittence d'une façon qui ressemble à un problème réseau.

## Un journal qui montre qu'on l'a modifié

Un journal ordinaire est une liste d'affirmations. Qui a accès à la base peut
changer une ligne ou en supprimer une, et rien dans le résultat n'a l'air faux
— précisément au moment où tu as le plus besoin de lui faire confiance.

Le chaînage règle ça : chaque entrée porte l'empreinte de la précédente, donc
elle dépend de tout l'historique derrière elle.

```js
const { createAuditChain } = require('@astratra/security');

const chain = createAuditChain({ store });

await chain.record({ type: 'payment.validated', actor: userId, message: '…' });

const { intact, failure } = await chain.verify();
// failure.reason === 'altered' -> le contenu ne correspond plus à son empreinte
// failure.reason === 'broken'  -> une entrée a été supprimée ou insérée
```

Distinguer les deux compte : un contenu réécrit est une falsification, un
maillon rompu veut dire qu'on a retiré ou glissé quelque chose.

Modifier une entrée **et** recalculer sa propre empreinte ne suffit pas : tout
ce qui suit pointe encore sur l'ancienne valeur. Cacher un changement oblige à
réécrire toute la suite — et si le journal est aussi copié hors machine, même
pas.

Une colonne ajoutée plus tard — un index, un drapeau de réplication — ne
casse pas la chaîne : seuls les champs signés alimentent l'empreinte.

**L'écriture ne lève jamais.** Perdre la trace est grave ; perdre le paiement
qu'elle enregistrait l'est davantage. L'échec est signalé, bruyamment.

`createMemoryAuditStore()` fournit une chaîne en mémoire pour les tests. En
production, le store est le tien — et copier le journal hors machine est ce qui
transforme « visible » en « irréfutable ».

Ce mécanisme rend la falsification **visible**, pas impossible. C'est la
promesse honnête, et c'est celle qui vaut la peine d'être faite.

## Chiffrement de champ (au repos)

Astratra ne s'intercale jamais entre ton app et ta base de données — rien
en amont ne chiffre tes données à ta place. `createFieldCipher` fournit une
primitive AES-256-GCM authentifiée (une donnée altérée ou une mauvaise clé
échoue au déchiffrement plutôt que de retourner du charabia silencieusement)
pour chiffrer un champ sensible avant de l'écrire dans n'importe quel store :

```js
const { createFieldCipher, generateFieldEncryptionKey } = require('@astratra/security');

// Une fois, à la mise en place — garde la clé en secret (variable d'env),
// jamais dans le dépôt.
console.log(generateFieldEncryptionKey());

const cipher = createFieldCipher({ key: process.env.FIELD_ENCRYPTION_KEY });
const stored = cipher.encrypt('4242-4242-4242-4242', 'cartes.numero'); // v2.<clé>.<iv>.<étiquette>.<chiffré>
const plain = cipher.decrypt(stored, 'cartes.numero');
```

Le format v2 nomme sa clé, et la version, la clé et le **contexte** (ici
`cartes.numero`) entrent dans les données associées d'AES-GCM : une valeur
recopiée dans un autre champ, ou qui annonce une autre clé ou une autre
version, ne se déchiffre pas. L'iv (96 bits) est neuf à chaque chiffrement :
au-delà de 2³² valeurs chiffrées avec une même clé, change de clé.

### Changer de clé sans coupure

1. Ajoute la nouvelle clé **en tête** de `keys` ; garde l'ancienne derrière.
   La nouvelle chiffre, les deux déchiffrent.
2. Réécris peu à peu : `if (cipher.needsReencrypt(v)) v = cipher.reencrypt(v, contexte)`.
3. Quand plus rien ne demande à être réécrit, retire l'ancienne clé.

```js
const cipher = createFieldCipher({
  keys: [{ key: process.env.FIELD_KEY_2027 }, { key: process.env.FIELD_KEY_2026 }],
  revokedKeyIds: [],          // une clé compromise : son identifiant ici, elle ne déchiffre plus rien
  legacyUntil: '2027-06-30'   // l'ancien format (iv.étiquette.chiffré) est lu jusqu'à cette date, puis refusé
});
```

L'ancien format à trois parties (versions ≤ 1.15) n'est plus lu sans fin
(depuis la 1.16.0) : seulement jusqu'à `legacyUntil`, comme la politique
`transition` des enveloppes, essayé avec chaque clé. Sans réglage, la
transition va jusqu'au 1er juin 2027 (`DEFAULT_LEGACY_UNTIL`, depuis la
1.18.3) : une mise à jour ne rend jamais illisibles les valeurs déjà écrites.
Après la date, il est refusé : réécris les anciennes valeurs avant
(`needsReencrypt` les reconnaît toujours). La première lecture de l'ancien
format est signalée (`console.warn`, ou `onLegacy({ until })` si tu le
donnes), jamais la valeur. `acceptLegacy: true` exige une date ;
`acceptLegacy: false` le refuse tout de suite, une fois la base réécrite.

## Enveloppe signée, versionnée (agilité cryptographique)

`createEnvelope` signe un corps avec un en-tête qui dit tout : version,
usage, algorithmes, identifiant de chaque clé (`envelopeKeyIdOf` :
empreinte SHA-256 tronquée de la clé publique). Une signature par
algorithme ; toutes doivent tenir.

```js
const { createEnvelope } = require('@astratra/security');

const env = createEnvelope({
  usage: 'service',                 // signé avec chaque enveloppe : une enveloppe d'un usage ne vaut pas pour un autre
  policy: 'classique',              // ou 'transition' (avec transitionUntil), ou 'hybride' (ES256 + ML-DSA-65)
  algorithms: ['ES256'],            // registre fermé : ENVELOPE_ALGORITHMS (ES256, ML-DSA-65)
  signingKeys: { ES256: process.env.SERVICE_PRIVATE_KEY },
  verificationKeys: [{ alg: 'ES256', key: autreServicePublicKey }],
  revokedKeyIds: []
});
const scelle = env.seal(JSON.stringify({ de: 'catalogue' }));
const verdict = env.open(scelle); // { valid: true, body, keyIds } ou { valid: false, reason }
```

**Aucune rétrogradation** : ce qui est accepté (usage, algorithmes, clés,
politique) vient de ces options, jamais de l'en-tête reçu. L'en-tête doit
nommer exactement les algorithmes configurés : une signature retirée, un
`alg` réécrit, une version abaissée, un `kid` inconnu ou révoqué, un
en-tête tronqué sont refusés. En `transition`, `legacyKeys()` donne les
seules clés (marquées `legacy: true`) avec lesquelles ton ancien format peut
encore être vérifié, jusqu'à `transitionUntil` ; après, plus aucune.

Pour changer de clé de signature : publie la nouvelle clé publique aux
vérificateurs (ils gardent l'ancienne), puis signe avec la nouvelle, puis
retire l'ancienne des vérificateurs.

### Hybride : ES256 et ML-DSA-65 (post-quantique)

```js
const env = createEnvelope({
  usage: 'service',
  policy: 'hybride',
  algorithms: ['ES256', 'ML-DSA-65'],   // deux signatures, toutes deux exigées
  signingKeys: { ES256: ecPrivee, 'ML-DSA-65': mldsaPrivee },   // generateKeyPairSync('ml-dsa-65') (Node 24.8 et plus)
  verificationKeys: [{ alg: 'ES256', key: ecPublique }, { alg: 'ML-DSA-65', key: mldsaPublique }]
});
```

ML-DSA-65 (FIPS 204, contexte vide) signe la même entrée étiquetée que ES256 ;
la séparation des domaines est dans l'étiquette signée. Une enveloppe à qui l'on
a retiré la signature ML-DSA est refusée, même si elle ressemble à une enveloppe
classique valide.

Passer un parc de services à l'hybride sans coupure : `policy: 'transition'`
avec les algorithmes hybrides et `transitionUntil`. L'enveloppe écrite est
hybride ; une enveloppe classique (ES256 seul) se lit encore, jusqu'à la date,
**seulement** avec une clé marquée `legacy: true` (un service pas encore à
jour), jamais avec la clé d'un service déjà hybride (`open` rend alors
`classical: true`). `sealClassical(corps)` écrit aussi le format classique
pendant ce temps, pour les services pas encore à jour.

## CORS

```js
const { createCorsMiddleware } = require('@astratra/security');

// À monter EN PREMIER, avant tout autre middleware — les en-têtes CORS,
// y compris sur la réponse de preflight OPTIONS, doivent être posés avant
// qu'un autre handler ne puisse court-circuiter la requête.
app.use(createCorsMiddleware({
  allowedOrigins: (process.env.CORS_ORIGIN || '').split(',').filter(Boolean)
}));
```

Astratra n'impose aucune politique CORS fixe — les origines autorisées sont
spécifiques à chaque projet. `@astratra/saas-kit` expose cette primitive via
`options.cors`, montée automatiquement au bon endroit — voir son README.
La réponse au preflight porte aussi la signature `X-Generator: Astratra`.

Origines `http://127.0.0.1`/`http://localhost` (tout port) autorisées par
défaut hors `NODE_ENV=production`, désactivable via `allowDevOrigins: false`.
`credentials: false` retire `Access-Control-Allow-Credentials` si tu n'as
pas besoin des cookies cross-origin.

## Hachage de mot de passe

`verifyPassword` reste un callback fourni par l'app consommatrice —
Astratra ne décide toujours pas comment tu authentifies un utilisateur.
Mais avant, aucune primitive n'existait pour le hachage lui-même : rien
n'empêchait un `===` en clair ou un MD5 sans sel. `hashPassword`/
`verifyPasswordHash` utilisent scrypt (natif à Node, aucune dépendance
bcrypt/argon2 à ajouter), avec sel aléatoire et comparaison à temps
constant :

```js
const { hashPassword, verifyPasswordHash } = require('@astratra/security');

// à l'inscription
const passwordHash = await hashPassword(rawPassword);
await usersStore.create({ email, passwordHash });

// dans verifyPassword passé à createSaasApp
const app = createSaasApp({
  // ...
  verifyPassword: async (user, password) => verifyPasswordHash(password, user.passwordHash)
});
```

Le sel et le facteur de coût scrypt voyagent avec la chaîne retournée — pas
besoin de colonnes séparées. `verifyPasswordHash` ne lève jamais d'exception
sur une entrée invalide (mot de passe erroné, hash étranger ou corrompu) :
elle retourne toujours `false`, donc un appelant peut traiter le résultat
comme un booléen sans `try/catch`.

### Force du mot de passe

`hashPassword` ne jugeait jamais si un mot de passe valait la peine d'être
haché — n'importe quel projet consommateur pouvait accepter `"aaaaaaaa"` ou
`"12345678"` comme nouveau mot de passe. `isStrongPassword` comble ce trou,
sans imposer de message d'erreur ni de langue (chaque app garde la main sur
son propre texte) :

```js
const { isStrongPassword } = require('@astratra/security');

if (!isStrongPassword(nouveauMotDePasse)) {
  return res.status(400).json({ message: 'Mot de passe trop faible.' });
}
```

8 caractères minimum + majuscule + minuscule + chiffre + caractère spécial,
toutes exigences activées par défaut et individuellement désactivables :

```js
isStrongPassword(candidat, { minLength: 12, requireSpecial: false });
```

## Auth JWT + RBAC

```js
const { createAuthMiddleware, authorizeRoles } = require('@astratra/security');

const authMiddleware = createAuthMiddleware({
  secret: process.env.JWT_SECRET,
  legacySecret: process.env.JWT_SECRET_OLD,       // optionnel, pour la rotation de clé
  algorithms: ['HS256'],                          // allowlist explicite
  issuer: 'mon-app',                              // optionnel, recommande en production
  audience: 'mon-api',                            // optionnel, recommande en production
  verifySession: async (decoded) => sessionStore.isActive(decoded)  // vérification de révocation optionnelle
});

app.use('/api', authMiddleware);
app.delete('/api/projects/:id', authorizeRoles('owner', 'admin'), handler);
```

Par défaut, le middleware limite la vérification à `HS256`. Si ton application
utilise un autre algorithme, configure explicitement `algorithms`. Un jeton émis
plus d'une minute dans le futur (`clockTolerance` pour un autre écart) est refusé :
sinon il échapperait à « déconnecter partout ».

### Les jetons eux-mêmes, sans dépendance

Depuis la 1.15.1, les jetons sont signés et vérifiés par le paquet (`signJwt`,
`verifyJwt`, `decodeJwt`), sans jsonwebtoken : même forme de jeton, mêmes options,
mêmes erreurs (`JsonWebTokenError`, `TokenExpiredError`, `NotBeforeError`),
comparés à jsonwebtoken 9 sur 120 signatures et 936 vérifications enregistrées.
HS256/384/512, RS256/384/512, PS256/384/512, ES256/384/512, et depuis la 1.16.0
ML-DSA-65 et le composite ML-DSA-65-ES256 (post-quantique, voir plus bas).

```js
const { signJwt, verifyJwt } = require('@astratra/security');

const token = signJwt({ id: user.id, role: user.role }, process.env.JWT_SECRET, { expiresIn: '15m', issuer: 'mon-app' });
const claims = verifyJwt(token, process.env.JWT_SECRET, { algorithms: ['HS256'], issuer: 'mon-app' });
```

Plus strict que jsonwebtoken, sans regret : `algorithms` est obligatoire et « none »
n'existe pas ; une clé ne sert qu'à sa famille (une clé publique n'est jamais un
secret HMAC, une clé EC doit être de la courbe de l'algorithme, une clé RSA d'au
moins 2 048 bits) ; chaque morceau doit être du base64url exact ; un en-tête `crit`
est refusé ; la charge doit être un objet ; un jeton de plus de 16 Kio est refusé ;
une entrée abîmée donne toujours une `JsonWebTokenError` (jsonwebtoken laissait
parfois passer une SyntaxError ou une TypeError).

**Session par cookie sans `cookieParserMiddleware()` monté en amont** :
`createAuthMiddleware` a besoin de `req.cookies` pour lire un cookie de
session. Si aucun token n'est trouvé (ni cookie, ni header `Authorization`)
**et** que `req.cookies` est `undefined` — c'est-à-dire que
`cookieParserMiddleware()` (section suivante) n'a jamais tourné — le
middleware ne renvoie pas un 401 silencieux : il transmet une
`AuthConfigurationError` à `next(error)`, pour distinguer une vraie
absence de session d'un pipeline mal monté. Un routeur monté séparément de
`createSaasApp()` (au lieu de passer par `options.extendRoutes`) est le cas
le plus courant où ça arrive — voir
[`docs/guides/custom-routes-wiring.md`](../../docs/guides/custom-routes-wiring.md).

### Jetons post-quantiques : ML-DSA-65 et ML-DSA-65-ES256

- **ML-DSA-65** suit la RFC 9964 : clé JWK de type `AKP` (`pub` = clé publique
  FIPS 204, `priv` = graine de 32 octets), contexte vide, signature de 3 309 octets.
- **ML-DSA-65-ES256** suit `draft-ietf-jose-pq-composite-sigs-07` (qui renvoie à la
  RFC 10073) : `M' = Prefix || Label || 0x00 || SHA-512(entrée)`, puis ML-DSA-65
  sur `M'` avec l'étiquette `COMPSIG-MLDSA65-ECDSA-P256-SHA512` en contexte, et
  ECDSA P-256/SHA-256 sur `M'` en DER ; les deux exigées, le DER canonique exigé.
  La révision suivie est écrite dans l'en-tête signé (`pqrev`) : on pourra suivre
  la version finale sans casser les jetons d'avant (`compositeRevisions`).
  Vérifié sur les vecteurs des deux documents, et avec `openssl` (3.6, 4.1).
- Registre fermé : ni ML-DSA-44, ni ML-DSA-87, ni les autres composites.

```js
const { generateJwtKeyPair, signJwt, verifyJwt } = require('@astratra/security');

const { privateJwk, publicJwk } = generateJwtKeyPair('ML-DSA-65-ES256'); // kid = empreinte RFC 7638
const token = signJwt({ id: user.id }, privateJwk, { algorithm: 'ML-DSA-65-ES256', expiresIn: '15m' }); // kid rempli
// Un jeu de clés : le kid choisit (rotation sans coupure) ; un kid absent ou inconnu est refusé.
const claims = verifyJwt(token, { keys: [publicJwk, ancienneClePublique] }, { algorithms: ['ML-DSA-65-ES256'], revokedKeyIds: [] });
```

Un jeton composite fait environ 5 ko : **il ne tient pas dans un cookie**
(4 096 octets). Garde-le côté serveur (`createServerSessions`, ci-dessous) ;
`@astratra/saas-kit` l'exige avec ces algorithmes.

### Sessions côté serveur (jetons trop gros pour un cookie)

```js
const { createServerSessions, createMemoryServerSessionStore } = require('@astratra/security');
const sessions = createServerSessions({ store: monMagasin }); // { save, find, delete, deleteForUser? }
const id = await sessions.open({ token, userId: user.id, expiresAt: exp * 1000 }); // 64 caractères hexadécimaux
const jeton = await sessions.resolve(id); // null : inconnu, échu, fermé ou altéré
```

Le client ne garde que l'identifiant (cookie, ou Bearer d'une application). Le
magasin ne garde rien d'utilisable seul : l'empreinte de l'identifiant (jamais
l'identifiant) et le jeton chiffré (AES-256-GCM) avec une clé tirée de
l'identifiant (HKDF-SHA-256). Un autre service lit une session avec un `find`
qui appelle le service des comptes : il n'envoie que l'empreinte, ne reçoit que
le contenu chiffré.

## Sessions cookie HttpOnly + CSRF

```js
const {
  cookieParserMiddleware,
  setSessionCookie,
  clearSessionCookie,
  createCsrfMiddleware,
  DEFAULT_SESSION_COOKIE_NAME // 'astratra_session'
} = require('@astratra/security');

app.use(cookieParserMiddleware()); // peuple req.cookies, sans dépendance cookie-parser

// au login :
setSessionCookie(res, token, { sameSite: 'lax' }); // HttpOnly toujours, Secure sauf NODE_ENV=development

// au logout :
clearSessionCookie(res);

// sur les routes mutantes protégées par cookie :
app.use('/api', authMiddleware, createCsrfMiddleware({
  skip: (req) => Boolean(req.headers.authorization?.startsWith('Bearer ')) // les clients Bearer ne sont pas exposés au CSRF
}));
```

`createAuthMiddleware`'s `extractToken` par défaut lit le cookie
`astratra_session` (ou `token`, pour compatibilité) avant de retomber sur
`Authorization: Bearer`. Si tu personnalises le nom du cookie via
`setSessionCookie(res, token, { name: 'autre_nom' })`, passe le même nom à
`extractToken` — sinon le cookie posé au login ne sera jamais relu.

Le CSRF est un middleware double-submit (cookie non-`HttpOnly` +
header `x-csrf-token`) — à monter explicitement là où tu en as besoin, il
n'est jamais actif tout seul dans ce package. `@astratra/saas-kit` le monte
par défaut sur ses routes protégées, avec bypass automatique pour les
clients `Authorization: Bearer`.

**Piège classique** : si tu ne montes `createCsrfMiddleware` que sur tes
routes mutantes (POST/PATCH/DELETE — le réflexe naturel), la toute première
requête mutante d'un client émet elle-même le cookie CSRF *dans sa propre
réponse* — le client ne peut jamais l'avoir lu à temps, donc elle échoue
systématiquement avec `403 Invalid CSRF token`, même avec des identifiants
valides. Le cookie doit exister *avant* la première requête mutante.

`createCsrfCookiePrimer(options)` résout ça : il amorce le cookie sur toute
requête sûre (GET/HEAD/OPTIONS) sans jamais valider de token, à monter une
seule fois, globalement, avant toutes les routes.

```js
app.use(cookieParserMiddleware());
app.use(createCsrfCookiePrimer()); // amorce le cookie sur tout GET, avant les routes

// ensuite, comme avant : createCsrfMiddleware() valide sur tes routes mutantes
app.use('/api', authMiddleware, createCsrfMiddleware({
  skip: (req) => Boolean(req.headers.authorization?.startsWith('Bearer '))
}));
```

Les deux vérifient le cookie déjà mis en file sur la même réponse avant d'en
émettre un nouveau — les monter tous les deux sur la même requête ne pose
jamais deux cookies différents.

`rotateCsrfCookie(res, options)` tire un jeton neuf et le pose même si le
navigateur en présente déjà un. À appeler quand une session s'ouvre (après
une connexion réussie) : un jeton posé avant la connexion, par un sous-domaine
voisin ou sur un poste partagé, ne doit pas devenir celui de la session.

## Révocation de session JWT

```js
const { createAuthMiddleware, createMemoryRevocationStore } = require('@astratra/security');

const revocationStore = createMemoryRevocationStore(); // dev/single-instance ; Redis/DB en prod multi-instance

const authMiddleware = createAuthMiddleware({
  secret: process.env.JWT_SECRET,
  revocationStore // toujours lu ; une verifySession donnée s'ajoute à lui, sans le remplacer (1.18.1)
});

// au logout, pour invalider CE token précis :
await revocationStore.revoke(decodedToken.jti, decodedToken.exp * 1000);

// au "déconnecter tous mes appareils", pour invalider TOUS les tokens de l'utilisateur :
await revocationStore.revokeAllForUser(decodedToken.id, Date.now());
```

Sans `jti` dans le payload du JWT, `revoke()` par token précis ne peut rien
faire — c'est à l'app qui signe le token de générer un `jti` unique par
connexion. `createMemoryRevocationStore()` est un store en mémoire process,
non partagé entre instances : pour une prod multi-instance, fournis ton
propre store (Redis, etc.) qui implémente la même interface
(`revoke`, `isRevoked`, et optionnellement `revokeAllForUser`/
`isRevokedForUser`).

## Rester connecté (jetons de rafraîchissement)

Un jeton d'accès est court par choix : c'est cette brièveté qui limite les
dégâts d'un vol. Le prix, c'est qu'il faut quelque chose pour le renouveler —
et ce quelque chose est un identifiant à longue vie. Mal fait, on a remplacé un
risque d'une heure par un risque d'un mois.

```js
const refreshTokens = createRefreshTokenService({
  store: createMemoryRefreshTokenStore(),
  ttlMs: 30 * 24 * 60 * 60 * 1000
});

const { token, familyId } = await refreshTokens.issue({ userId: user.id });
const next = await refreshTokens.rotate(token);   // l'ancien est mort
await refreshTokens.revokeAllForUser(user.id);    // mot de passe changé
```

**Ce n'est pas un JWT.** Le jeton ne prouve rien par lui-même et ne porte aucune
information : c'est une chaîne aléatoire, qui n'a de sens que comme ligne dans
un magasin. C'est ce qui le rend **révocable** — un jeton signé reste valable
jusqu'à son expiration, quoi qu'on en pense entre-temps.

**Il est rangé en empreinte, jamais en clair.** Une base volée ne donne alors
aucune session. Le jeton a toute l'entropie voulue, donc un SHA-256 suffit : il
n'y a rien à casser par force brute, et un hachage lent à chaque renouvellement
ne serait qu'une surface de déni de service.

**Il tourne à chaque usage.** Le jeton présenté est consommé, un neuf prend sa
place. Un jeton vu deux fois est donc une anomalie, pas un cas normal.

**Un rejeu tue la famille.** Quand un jeton déjà consommé revient, quelqu'un en
a gardé une copie : le client légitime est passé à autre chose depuis. Refuser
ce seul jeton laisserait le voleur avec celui **en cours** — c'est donc toute la
chaîne issue de cette connexion qui est révoquée. La vraie personne se
reconnecte : c'est le prix correct d'une session volée.

### L'alphabet, et le bug qui l'a imposé

Les jetons sont en **hexadécimal**, pas en base64url. Ce dernier contient `-`,
donc environ un jeton sur cent trente portait un `--` quelque part. Le WAF
(section plus bas) lit `--` dans un corps de requête comme un commentaire SQL et
répond 403 : cette session ne pouvait alors **plus jamais** être renouvelée,
puisque le client rejoue le même jeton et se fait bloquer à chaque fois.
L'utilisateur était déconnecté pour des raisons que personne ne savait
reproduire.

Un identifiant ne doit jamais pouvoir être lu comme du contenu.

## Double authentification (codes à six chiffres)

Les codes des applications d'authentification (TOTP, RFC 6238), sans otplib :
mêmes codes, mêmes vérifications et mêmes adresses `otpauth://` qu'otplib 13 sur
des vecteurs enregistrés, et les vecteurs des RFC 4226 et 6238.

```js
const { generateTotpSecret, totpUri, verifyTotp } = require('@astratra/security');

const secret = generateTotpSecret();                         // 32 caractères base32 (160 bits), à garder chiffré
const uri = totpUri({ issuer: 'Mon App', label: user.email, secret }); // à montrer en QR code

const result = verifyTotp({ secret, token: req.body.code, afterStep: user.dernierPas });
if (!result.valid) return refuser();
user.dernierPas = result.timeStep;                           // le même code ne sert pas deux fois
```

- Un pas de décalage admis par défaut (`epochTolerance: 30`) ; `afterStep` refuse
  un code déjà servi ; tous les pas de la fenêtre sont comparés en temps constant.
- Un code mal formé est simplement invalide (otplib levait une exception) ; un
  émetteur ou un compte contenant « : » est refusé (l'adresse serait ambiguë).
- Six chiffres font un million de codes : limitez les essais de la route
  (`createAccountLimiter`), sinon un robot finit par trouver.

## Codes uniques

```js
const { createRandomCode, generateUniqueCodes } = require('@astratra/security');

createRandomCode();                       // "A1B2C3D4E5"
createRandomCode({ prefix: 'ete2026' });  // "ETE2026-A1B2C3D4E5"
```

Génère un token à usage unique via `crypto.randomBytes` (jamais `Math.random`) —
utile pour un code promo, une invitation, une carte cadeau... Le préfixe est
assaini (lettres/chiffres uniquement, tronqué à 12 caractères) avant d'être
collé au token, pour ne jamais casser le format si le préfixe vient d'une
saisie admin.

Pour générer plusieurs codes garantis uniques :

```js
const codes = await generateUniqueCodes({
  quantity: 20,
  prefix: 'PROMO',
  // Optionnel : vérifie l'unicité contre TON store avant de renvoyer quoi
  // que ce soit — jamais après une tentative d'insertion, donc aucun risque
  // de double insertion partielle si un nouvel essai est nécessaire.
  isTaken: async (candidates) => {
    const existing = await MyCodeModel.find({ code: { $in: candidates } }).select('code');
    return new Set(existing.map((doc) => doc.code));
  }
});
```

Une collision entre deux codes générés par `crypto.randomBytes(5)` (défaut,
~1 billion de combinaisons) est déjà astronomiquement improbable ; `isTaken`
ne fait que fermer ce cas rarissime proprement (régénère seulement les codes
rejetés, jusqu'à `maxAttempts`, défaut 5) plutôt que de laisser une erreur de
contrainte unique remonter au milieu d'une insertion.

## Rate limiting

```js
const { createApiLimiter, createLoginLimiter, createAccountLimiter } = require('@astratra/security');

app.use(createApiLimiter());                 // 300 req / 15 min par défaut, ignore localhost
app.use('/auth', createLoginLimiter({
  onBlocked: ({ ip, req }) => alertService.notify(`Brute-force depuis ${ip}`)
}));
app.use('/auth/login', createAccountLimiter({ onBlocked: ({ identifier }) => { /* ... */ } }));
```

Un compteur par zone, pour qu'un dépassement sur une page ne bloque pas les autres. Les noms forment une liste fermée, jamais une valeur tirée librement de l'adresse demandée :

```js
const ZONES = new Set(['notes', 'reunions']);
app.use(createApiLimiter({
  max: 300,
  area: (req) => {
    const premier = req.path.split('/')[1];
    if (req.path.endsWith('/chapitres')) return { name: 'chapitres', max: 2000 };
    return { name: ZONES.has(premier) ? premier : 'autres' };
  }
}));
```

`createAccountLimiter()` identifie le compte via `req.body.email` par défaut : comme
`createWafMiddleware()`, il doit être monté APRÈS `express.json()`/`express.urlencoded()`.
Avant, `req.body` vaut `undefined` et toutes les tentatives retombent sur la clé
partagée `"unknown"` — la limite par compte disparaît au profit d'une limite
globale partagée par tous les comptes. Un avertissement (`console.warn`, une
seule fois par processus) signale ce cas. Il ne part que si la requête annonce
un corps (`content-length` non nul ou `transfer-encoding`) : avec Express 5,
`req.body` reste `undefined` pour une requête sans corps, même bien montée.
Fournir son propre `keyGenerator` contourne complètement ce point.
```

### Le limiteur, sans dépendance

Depuis la 1.15.1, le limiteur est écrit dans ce paquet (`createRateLimit`), sans
express-rate-limit ni rate-limit-redis. Mêmes options, mêmes réponses (429, en-têtes
`RateLimit-*` et `Retry-After`), même clé par adresse (une adresse IPv6 compte pour
tout son bloc /56, comme avant : vérifié sur 500 adresses contre l'ancienne
bibliothèque). Un magasin en panne ne laisse jamais passer sans compter :
`next(erreur)`, sauf `passOnStoreError: true`.

```js
const { createRateLimit, createMemoryRateLimitStore, rateLimitKeyForIp } = require('@astratra/security');

app.post('/codes', createRateLimit({ windowMs: 10 * 60 * 1000, max: 5, keyGenerator: (req) => req.body.telephone }));
```

### Store Redis

`redisUrl` seul suffit : chaque sorte de limiteur a alors son espace de clés
(`rl:api:`, `rl:login:`, `rl:account:`), pour que les requêtes ordinaires ne
remplissent pas le compteur de la connexion. Pour isoler les compteurs par domaine
(connexion, réservation, avis...), construis le store avec un préfixe et passe-le
via `options.store` :

```js
const { createApiLimiter, createLoginLimiter, createRedisRateLimitStore } = require('@astratra/security');

const loginStore = createRedisRateLimitStore({
  redisUrl: process.env.REDIS_URL,
  prefix: 'mon-app:rate:connexion:'
});
app.use('/auth', createLoginLimiter({ store: loginStore }));

// Ou une connexion du projet : sendCommand (node-redis : client.sendCommand ; ioredis : (args) => client.call(...args)).
const bookingStore = createRedisRateLimitStore({ client: redisClient, prefix: 'mon-app:rate:reservation:' });
app.use('/bookings', createApiLimiter({ store: bookingStore }));
```

- Le compteur et son expiration s'écrivent en une seule opération (script Lua) :
  une panne entre les deux ne laisse jamais un compteur sans fin.
- Les clés sont hachées (SHA-256) : ni adresse ni e-mail en clair dans Redis.
- Tant que Redis ne répond pas (au démarrage, coupé, ou figé sans répondre), le
  compte se fait en mémoire de ce serveur : la limite reste appliquée. Une
  commande sans réponse au-delà de `commandTimeoutMs` (1 s) compte comme une
  panne ; Redis est réessayé après `retryAfterMs` (2 s). Au retour de Redis, le
  compte en mémoire et celui de Redis ne s'additionnent pas : une adresse peut
  obtenir jusqu'à deux fois la limite au moment de la bascule, jamais plus.
- `prefix` est entièrement libre et défini par le projet consommateur — Astratra
  ne connaît aucun nom de domaine métier.

## WAF

```js
const { createWafMiddleware } = require('@astratra/security');

// IMPORTANT : à monter APRÈS express.json()/express.urlencoded(). Avant, req.body
// vaut undefined et ce middleware n'a rien à inspecter dans le corps de la requête
// — il continue de fonctionner (bloque toujours sur path/query), mais silencieusement
// sans jamais voir un payload dangereux envoyé dans le body. Un avertissement
// (`console.warn`, une seule fois par instance) signale ce cas s'il se produit :
// seulement pour une requête qui annonce un corps (content-length non nul ou
// transfer-encoding), car Express 5 laisse req.body à undefined sans corps.
app.use(express.json());
app.use(createWafMiddleware({ message: { success: false, message: 'Requête bloquée.' } }));
```

Cette couche détecte des patterns évidents SQLi/XSS/traversée de chemin/RCE
dans `req.path`, `req.query` et `req.body`. Elle ne remplace pas la
validation des entrées, les requêtes paramétrées, une CSP, la sanitation
adaptée au contexte, ni un WAF/reverse proxy réseau.

## Anti-injection Mongo (opérateurs `$`/`.`)

```js
const { createMongoSanitizeMiddleware } = require('@astratra/security');
app.use(createMongoSanitizeMiddleware());
```

Retire de `req.body`/`req.query`/`req.params` toute clé qui commence par
`$` ou contient un `.` — les opérateurs Mongo (`$gt`, `$ne`, `$where`...) et
les chemins imbriqués. Trouvé sur un projet consommateur réel : une route
passait `req.query.date` tel quel dans un filtre Mongoose ; comme le
parseur `qs` d'Express transforme `?date[$gt]=` en objet imbriqué plutôt
qu'en chaîne, ce paramètre non typé devenait un opérateur Mongo choisi par
l'appelant. Aucune requête légitime n'envoie une clé JSON littéralement
préfixée par `$` ou contenant un point — sans risque de faux positif sur un
usage normal.

Fonctionne avec Express 4 et Express 5. Express 5 définit `req.query` par
un lecteur qui relit l'adresse à chaque accès : un nettoyage fait en place
serait perdu au prochain accès. L'objet nettoyé devient donc la valeur de
`req.query` pour la suite de la requête (sous Express 4, où `req.query` est
une simple valeur, rien ne change). Avec l'analyseur de requêtes par défaut
d'Express 5 (`simple`), `?date[$gt]=x` reste une clé plate et inoffensive
(`"date[$gt]": "x"`) ; avec `app.set('query parser', 'extended')`, il devient un
objet, que ce middleware vide comme sous Express 4.

Monté par défaut, sans configuration, par `createSaasApp()` (voir
`@astratra/saas-kit`) — pas besoin d'y penser route par route.

## CSP (Content Security Policy)

```js
const { createCspMiddleware } = require('@astratra/security');
app.use(createCspMiddleware());
```

Sans option, la politique par défaut est `default-src 'none';
frame-ancestors 'none'; base-uri 'none'` — adaptée à une API qui ne sert que
du JSON. Pour une app qui sert aussi du HTML/JS (SPA servie par un serveur
Express, pas juste consommée via fetch), surcharge `directives` :

```js
app.use(createCspMiddleware({
  directives: {
    'default-src': ["'self'"],
    'script-src': ["'self'"],
    'style-src': ["'self'", "'unsafe-inline'"],
    'connect-src': ["'self'", 'https://api.mon-app.test']
  }
}));
```

`reportOnly: true` envoie `Content-Security-Policy-Report-Only` au lieu de
bloquer, utile pour tester une politique avant de l'appliquer réellement.

Pour une SPA React/Vite consommée séparément (comme `@astratra/saas-kit-ui`),
la CSP se pose plutôt sur le HTML statique lui-même (balise `<meta
http-equiv="Content-Security-Policy">` injectée au build, jamais en dev — une
CSP statique en dev casse le websocket HMR de Vite). Voir
`examples/dashboard-ui/vite.config.js` pour un exemple qui n'injecte la
balise que sur `vite build`.

## En-têtes de sécurité (au-delà de CSP)

```js
const { createSecurityHeadersMiddleware } = require('@astratra/security');
app.use(createSecurityHeadersMiddleware());
```

Complète CSP avec le reste du set standard, chacun avec une valeur par
défaut sûre pour n'importe quel projet — contrairement à CORS, rien ici ne
demande une décision spécifique au projet, donc `@astratra/saas-kit` le
monte sans condition, comme CSP :

- `X-Generator: Astratra` — signature du framework (sans numéro de version, toujours active, sans remplacer un `X-Generator` déjà posé par l'application)
- `X-Frame-Options: DENY` — anti clickjacking
- `X-Content-Type-Options: nosniff` — anti détection de type MIME
- `Referrer-Policy: strict-origin-when-cross-origin` — limite la fuite d'URL vers des origines tierces
- `Permissions-Policy` — refuse géoloc/caméra/micro/paiement par défaut
- `Strict-Transport-Security` (HSTS) — actif automatiquement seulement si
  `NODE_ENV=production` (le forcer en dev casse le HTTP local)

Chaque en-tête de sécurité est désactivable/personnalisable individuellement
(`frameOptions: false`, `hsts: { maxAge, includeSubDomains }`, etc.) ; la signature `X-Generator: Astratra` n'est pas désactivable.

## Journal d'événements de sécurité

```js
const { createSecurityAuditLogger } = require('@astratra/security');
app.use(createSecurityAuditLogger());
```

Avant, aucune des autres couches (rejet CSRF, blocage WAF, rate limit, échec
JWT) ne journalisait quoi que ce soit — une tentative d'attaque restait
invisible tant qu'elle n'avait pas réussi. Plutôt que d'accrocher un log à
chaque middleware séparément, celui-ci observe la réponse : toute requête
qui se termine en `401`/`403`/`429` (configurable via `statusCodes`) produit
une ligne structurée, peu importe quelle couche l'a produite.

```js
app.use(createSecurityAuditLogger({
  log: (message, event) => myLogger.warn(message, event), // par défaut : @astratra/core createLogger
  statusCodes: [401, 403, 429]
}));
```

`@astratra/saas-kit` le monte par défaut ; `options.securityAudit: false`
le désactive.

## WebAuthn / passkeys

```js
const { createWebauthnService } = require('@astratra/security');

const webauthn = createWebauthnService(store, {
  rpName: 'Mon App',
  recoveryCodeSecret: process.env.RECOVERY_CODE_SECRET
});
```

Les adresses de l'application se règlent par `allowedOrigins`, par
`WEBAUTHN_ALLOWED_ORIGINS` (séparées par des virgules) ou par `CLIENT_URL`.
`http://localhost:5173`, `:5174` et `:3000` ne sont permises d'office que hors
`NODE_ENV=production` ; une application de bureau qui vit à une adresse locale
l'écrit dans `allowedOrigins`. Sans aucune adresse en production, ou avec une
adresse illisible, une erreur 500 dit quoi régler.

`store` est un adapter fourni par l'application consommatrice :
`getCredentialsForUser`, `saveCredential`, `getCredentialById`,
`updateCredentialCounter`, `saveChallenge`, `consumeChallenge`, et
optionnellement `saveRecoveryCodes`/`consumeRecoveryCode` pour les codes de
récupération. Aucun Mongoose, aucun rôle fixe autorisé à enregistrer une clé
— ce controle d'acces reste a la charge de l'app consommatrice. Avant de
présenter WebAuthn comme un argument de sécurité fort, prévois une revue de
sécurité externe sur l'intégration complète.

Pour développer/tester sans écrire de store tout de suite,
`createMemoryWebauthnStore()` fournit une implémentation en mémoire
conforme au contrat complet — credentials perdues au redémarrage, à
remplacer par une vraie base avant la prod :

```js
const { createWebauthnService, createMemoryWebauthnStore } = require('@astratra/security');

const webauthn = createWebauthnService(createMemoryWebauthnStore(), {
  rpName: 'Mon App',
  recoveryCodeSecret: process.env.RECOVERY_CODE_SECRET
});
```

## Fichiers privés : un lien signé par lecteur

Une balise `<img>` ou un lecteur audio n'envoient aucun en-tête
`Authorization` : un fichier privé ne peut donc pas être protégé par la seule
session, l'adresse elle-même doit porter un laissez-passer. C'est là qu'était le
vrai défaut.

**Le défaut.** Un message avec pièce jointe était diffusé en direct avec son
lien déjà signé — signé pour l'**expéditeur**, puisque c'est sa requête qui
produisait le message. Le destinataire ouvrait le fichier en empruntant
l'identité de l'autre, et le laissez-passer expirait un quart d'heure plus tard
dans une conversation restée ouverte. D'où la règle : **une diffusion ne porte
que le chemin** ; chaque lecteur demande **son** lien au moment d'afficher, et
le serveur revérifie le droit de lire à cette demande.

```js
const {
  createPrivateFileLinks, createPrivateFileHandler,
  serializeForReader, serializeForBroadcast,
  resolveStoredFile, privateFileHeaders
} = require('@astratra/security');

const links = createPrivateFileLinks({
  secret: process.env.FILE_LINK_SECRET,      // dédié, 32 caractères au moins
  basePath: '/api/files',
  // relu à chaque vérification : « déconnecter partout » tue aussi les liens déjà remis
  accountVersion: async (accountId) => (await users.findById(accountId))?.tokenVersion ?? null
});

app.get('/api/files/:kind/:id', createPrivateFileHandler({
  links,
  authenticate: authMiddleware,
  loadFile: (kind, id) => files[kind].findById(id),
  canRead: (reader, kind, file) => policy.canRead(reader, kind, file),   // ta règle d'accès
  loadReader: (accountId) => users.findById(accountId),
  send: (file, req, res) => {
    const local = resolveStoredFile(PRIVATE_ROOT, file.storedName);
    if (!local) return res.status(404).json({ success: false, code: 'FILE_UNAVAILABLE' });
    res.set(privateFileHeaders({ mime: file.mime, fileName: file.name }));
    return res.sendFile(local, { dotfiles: 'deny' });
  }
}));

// Réponse à UNE personne : ses propres liens.
res.json(serializeForReader(messages, { links, reader: req.user, kind: 'messages', clearWhenDeleted: ['fileThumb'] }));
// Socket, push, webhook : le chemin seul.
io.to(room).emit('message', serializeForBroadcast(message, { links, kind: 'messages', clearWhenDeleted: ['fileThumb', 'content'] }));
```

Les trois portes de la route, dans cet ordre :

| Requête | Qui lit | Rend |
|---|---|---|
| `?ticket=…` | le compte nommé dans le laissez-passer | le fichier |
| `?link=1` | la **session** (jamais un laissez-passer) | le lien de l'appelant |
| rien | la session | le fichier |

**Un laissez-passer n'en fabrique jamais un autre.** `?link=1` accompagné d'un
`ticket` passe par la session : sinon un lien fuité se renouvellerait sans fin.

**Le lien est stable pendant un pas.** Signé « maintenant », il changeait à
chaque réponse pour le même fichier : un fil relu toutes les cinq secondes
rendait une adresse neuve à chaque fois, aucun cache ne reconnaissait l'image,
et le lecteur audio repartait de zéro — un vocal ne se terminait jamais (202
requêtes en une minute, 79 Mo servis pour 600 Ko de fichiers). Le laissez-passer
est calé sur un pas de quinze minutes et vit deux pas.

**Hexadécimal de bout en bout.** Un JWT est en base64url, donc contient `-` :
environ un laissez-passer sur cent portait un `--`, que le WAF lit comme un
commentaire SQL dans la chaîne de requête. Ce fichier répondait alors 403 à
cette personne pendant tout le pas, sans que personne sache le reproduire.

**Ce qui est vérifié :** la signature (avant toute lecture du contenu),
l'expiration (un laissez-passer daté du futur est refusé), le fichier exact
(`kind` et `id`), le compte et sa version de session. Un refus d'accès répond le
même 404 qu'un fichier absent ; les corps ne portent qu'un `code`, jamais de
texte — les mots appartiennent à ton catalogue.

**Parcours de dossier.** `resolveStoredFile` n'accepte qu'un nom nu (ni
séparateur, ni NUL) et exige que le chemin résolu soit strictement **dans** la
racine : `.`, `..` et toute forme non prévue sont refusés.

**Un élément supprimé perd son adresse ET son aperçu, à toutes les
profondeurs.** Une citation (`replyTo`) d'un message supprimé porte le même
risque que le message lui-même.

## Appareils de connexion et alertes de changement

```js
const {
  createLoginDeviceTracker, createMemoryLoginDeviceStore,
  createChangeAlerts, createSecurityAlerter
} = require('@astratra/security');

const devices = createLoginDeviceTracker({
  store: createMemoryLoginDeviceStore(),     // upsert ATOMIQUE en prod (index unique)
  secret: process.env.DEVICE_FINGERPRINT_SECRET,
  notify: (account, event) => notifications.create(account.id, { key: 'security.new_login_device' })
});
// APRÈS avoir accordé la session ; ne lève jamais.
devices.record(user, { ip: req.ip, userAgent: req.headers['user-agent'] });

const changes = createChangeAlerts({
  send: ({ to, key, locale, detail }) => mailer.send(to, t(locale, `${key}.subject`), t(locale, `${key}.body`, { detail }))
});
await changes.alert(user, 'password', { to: user.email });
await changes.alert(user, 'email', { previousEmail: before, newEmail: user.email });
await changes.alert(user, 'trusted-device', { to: user.email, detail: 'iPhone (iOS)' });
```

**« Appareil » = agent utilisateur + famille d'adresse** (/16 en IPv4, /48 en
IPv6). Un /24 changeait à chaque bascule d'antenne d'un opérateur mobile : une
alerte par jour pour son propre téléphone, et une alerte quotidienne n'est plus
lue. L'IPv6 est **développée** avant d'être coupée : `2001:db8::5` et
`2001:db8:0:1::5` sont le même /48. Seule une empreinte HMAC est gardée, bornée
par compte. Aucune alerte à la toute première connexion.

**Un changement d'adresse prévient l'ANCIENNE.** La nouvelle est déjà entre les
mains de qui a fait la manœuvre. Une **première** adresse ne prévient personne.

**Un envoi raté ne fait jamais échouer le changement** : le mot de passe est
déjà modifié ; une erreur ferait croire le contraire.

**Aucun texte ici.** Le module décide QUAND prévenir et QUI ; tu reçois une clé
de catalogue (`security.change.password`, `…email`, `…factor-added`,
`…factor-removed`, `…recovery-codes`, `…trusted-device`) et la langue du compte.
Pas de bouton d'action dans une alerte : elle ne doit pas apprendre à cliquer
sur un lien reçu par courriel.

`createSecurityAlerter({ channels })` diffuse une alerte **d'exploitation**
(webhook, boîte dédiée) : un canal en panne ne fait pas taire les autres, et
rien ne remonte à la requête qui l'a levée.

## Appareil de confiance (Face ID, empreinte)

Se reconnecter par le verrou du téléphone plutôt que par le mot de passe, sur
un appareil qui s'est déjà connecté.

**Un secret roté, pas une paire de clés.** Une paire n'apporte quelque chose que
si la clé privée reste dans la puce sécurisée et ne signe qu'après la biométrie
— ce qui demande un module natif. En JavaScript, elle serait rangée dans le même
trousseau que le secret, et volée de la même façon. Le secret roté donne en plus
ce que la paire ne donne pas : **un secret copié puis rejoué se voit**.

```js
const { createTrustedDeviceService, createMemoryTrustedDeviceStore, TrustedDeviceError } = require('@astratra/security');

const trusted = createTrustedDeviceService({
  store: createMemoryTrustedDeviceStore(),   // consume() = compare-and-swap ATOMIQUE en prod
  pepper: process.env.TRUSTED_DEVICE_PEPPER,
  onReplay: async ({ accountId }) => {       // on ne sait pas qui est le vrai : tout tombe
    await refreshTokens.revokeAllForUser(accountId);
    await alerter.send({ level: 'FATAL', type: 'trusted_device.replay', meta: { accountId } });
  }
});

// POST /trusted-devices — session COMPLÈTE exigée
const device = await trusted.enroll({
  accountId: user.id,
  credentialStamp: user.passwordHash,        // mot de passe changé = appareil éteint
  requireSecondFactor: policy.needsMfa(user),
  secondFactorVerified: req.user.mfaVerified,
  deviceName: req.body.deviceName,
  platform: req.body.platform
});
await changes.alert(user, 'trusted-device', { to: user.email, detail: device.deviceName });

// POST /trusted-device/session — sans session
try {
  const next = await trusted.exchange(req.body, { loadAccount: async (id) => {
    const u = await users.findById(id);
    return u && { credentialStamp: u.passwordHash, disabled: u.suspended || u.deletionPending };
  } });
  const session = await issueSession(next.accountId, { mfaVerified: next.secondFactorVerified });
  res.json({ ...session, trustedDevice: { deviceId: next.deviceId, secret: next.secret } });
} catch (error) {
  if (error instanceof TrustedDeviceError) return res.status(error.statusCode).json({ success: false, code: error.code });
  throw error;
}
```

Si ton émission de session refuse (compte suspendu, rôle coupé), appelle
`trusted.revoke(next.id, 'session-refused')`. Branche `trusted.revokeAll(id)` sur
« déconnecter partout », le changement de mot de passe et la suppression de
compte ; la **déconnexion simple garde l'appareil** — c'est tout son intérêt.

Garanties : empreinte HMAC seule en base ; enrôlement depuis une session
complète ; secret consommé une fois, de façon atomique ; rejeu → appareil
révoqué + `onReplay` ; lien au mot de passe en vigueur ; 30 jours sans usage ;
10 essais par appareil et par quart d'heure (monte **aussi**
`createLoginLimiter` par adresse) ; cinq appareils au plus ; même erreur pour
tout échec. Un appareil révoqué est simplement refusé : le traiter en rejeu
déconnecterait son propriétaire partout pour un vieux téléphone.

### Le protocole, côté téléphone (`@astratra/native`)

Les deux paquets parlent le même contrat :

| Étape | Téléphone | Serveur |
|---|---|---|
| Activer | `gate.enable()` (invite biométrique), puis `POST /trusted-devices` avec `{ deviceName, platform }` | `enroll()` → `{ deviceId, secret }` (hex 32 / 64) |
| Ranger | `keystore.setItemAsync('<ns>.trustedDevice', JSON.stringify({ deviceId, secret }))` — le même `Keystore` que `createSecureSession` | rien en clair |
| Se reconnecter | `gate.confirm()` **puis** `POST /trusted-device/session` avec `{ deviceId, secret }` | `exchange()` → session + **nouveau** secret |
| Après | écrire le nouveau secret **avant** d'utiliser la session : l'ancien est mort | l'ancien reste en empreinte pour reconnaître un rejeu |
| Oublier | `POST /trusted-device/forget` avec `{ deviceId, secret }`, puis effacer la clé | `forget()`, réponse identique dans tous les cas |

La biométrie reste **locale** : le serveur ne reçoit jamais de preuve
biométrique, il reçoit le secret que le trousseau ne libère qu'après
`gate.confirm()`. Un secret perdu entre la réponse et l'écriture (application
tuée) ne se rattrape pas : l'appareil repasse par le mot de passe.

**Attention à `createSecureSession().clear()`** : à la déconnexion, il efface le
drapeau biométrique, donc `gate.confirm()` répond `false` ensuite — alors que
l'appareil de confiance existe justement pour se reconnecter **après** une
déconnexion. Garde le secret d'appareil sous sa propre clé (non effacée par
`clear()`), et fonde l'offre « se connecter avec Face ID » sur la présence de ce
secret et sur `gate.read().supported`, pas sur `enabled`.

## Se connecter avec Google ou Apple (jetons d'identité)

L'app obtient un **jeton d'identité** OpenID Connect (Sign in with Apple,
Google Sign-In) et l'envoie au serveur, qui seul décide : il vérifie la
signature avec les clés publiées par le fournisseur (JWKS), l'émetteur,
l'audience (tes identifiants de client) et l'expiration. Aucune dépendance
JOSE : Node lit les JWK, `jsonwebtoken` vérifie.

```js
const { createGoogleIdTokenVerifier, createAppleIdTokenVerifier, hashNonce, IdTokenError } = require('@astratra/security');

const google = createGoogleIdTokenVerifier({ audiences: [IOS_CLIENT_ID, WEB_CLIENT_ID] });
const apple = createAppleIdTokenVerifier({ audiences: ['com.example.app', 'com.example.web'] });

try {
  // Apple : l'app a demandé la connexion avec SHA-256(nonceBrut) ; le jeton porte cette empreinte.
  const profile = await apple(req.body.idToken, { nonce: hashNonce(nonceBrutGardeParLeServeur) });
  // { subject, email, emailVerified, relayEmail, audience, claims }
} catch (error) {
  if (error instanceof IdTokenError) return res.status(error.statusCode).json({ code: error.code });
  throw error;
}
```

Ce qui est garanti, et testé :

- **RS256 seulement** : `none` et HS256 sont refusés avant toute lecture.
- **Rotation bornée** : un `kid` inconnu recharge les clés une fois, jamais
  plus d'une fois par `minRefreshMs` (60 s) ; les vérifications simultanées
  partagent le chargement ; un fournisseur muet donne `keys_unavailable` (503).
- **Nonce** : s'il est donné, il doit être exactement celui du jeton
  (comparaison à temps constant).
- **L'adresse n'est pas une preuve** : `emailVerified` n'est vrai que si le
  fournisseur l'affirme (`email_verified`, booléen ou texte chez Apple), et
  l'adresse relais d'Apple est signalée par `relayEmail`. Lie un compte au
  fournisseur par `subject` (le `sub`), jamais par l'adresse.
- Les codes d'erreur sont stables : `malformed`, `unknown_key`,
  `keys_unavailable`, `expired`, `invalid`, `nonce_mismatch` ; le message ne
  contient jamais le jeton.

`createIdTokenVerifier({ jwksUrl, issuers, audiences })` sert tout autre
fournisseur OpenID Connect ; `fetch` et `now` s'injectent pour les tests (faux
JWKS signé localement, jamais le vrai réseau).

## Requêtes signées par la puce du téléphone (sans connexion)

Une app qui s'ouvre **sans écran de connexion**, mais ne répond qu'aux
téléphones qu'elle connaît. Le téléphone crée une paire de clés P-256 **dans sa
puce de sécurité** (Secure Enclave sur iPhone) : la clé privée n'en sort
jamais. Chaque requête porte une signature de ce qu'elle dit (méthode, chemin,
heure, nonce, empreinte du corps). Le serveur ne garde que la clé publique :
une copie de sa base ne signe rien.

Deux clés par appareil :

- la **clé d'appareil** signe chaque requête, sans rien demander ;
- la **clé Face ID** est créée par l'app avec un contrôle d'accès qui fait
  refuser à la puce toute signature sans Face ID ou empreinte. Une route qui
  l'exige reçoit une signature que la puce n'a produite qu'après la
  vérification. Le serveur vérifie la clé, le téléphone garantit le contrôle.

```js
const { createDeviceSignatureVerifier, createMemoryDeviceStore } = require('@astratra/security');

const appareils = createDeviceSignatureVerifier({
  store: monStoreEnBase,   // getDevice, countDevices, addDevice, revokeDevice, spendNonce (atomique)
  maxDevices: 1            // le premier téléphone devient le seul ; l'enregistrement se ferme
});

app.use(express.raw({ type: '*/*' }));     // la signature porte sur le corps BRUT
app.post('/appareil', async (req, res) => {
  const { id, publicKey, biometricPublicKey, biometricSignature } = JSON.parse(req.body);
  try {
    await appareils.enroll({ method: req.method, path: req.originalUrl, headers: req.headers, body: req.body },
      { id, publicKey, biometricPublicKey, biometricSignature });
    res.status(201).json({ ok: true });
  } catch { res.status(404).end(); }
});
app.get('/conversation', appareils.middleware({ rejectStatus: 404 }), lireConversation);
app.post('/arret-urgence', appareils.middleware({ requireBiometric: true, rejectStatus: 404 }), arreter);
```

Les en-têtes : `x-device-id`, `x-device-time` (millisecondes), `x-device-nonce`
(16 à 128 caractères), `x-device-signature` (base64, DER ou brut 64 octets),
`x-device-key` (`device` ou `biometric`). Le texte signé est
`MÉTHODE\nchemin\nheure\nnonce\nsha256(corps) en base64url` — donné par
`canonicalDeviceRequest`.

Côté iPhone (Swift), les deux clés et une signature :

```swift
import Security
import LocalAuthentication

func cleDansLaPuce(tag: String, faceID: Bool) throws -> SecKey {
    var flags: SecAccessControlCreateFlags = [.privateKeyUsage]
    if faceID { flags.insert(.biometryCurrentSet) }
    let acces = SecAccessControlCreateWithFlags(nil, kSecAttrAccessibleWhenUnlockedThisDeviceOnly, flags, nil)!
    let attributs: [String: Any] = [
        kSecAttrKeyType as String: kSecAttrKeyTypeECSECPrimeRandom,
        kSecAttrKeySizeInBits as String: 256,
        kSecAttrTokenID as String: kSecAttrTokenIDSecureEnclave,
        kSecPrivateKeyAttrs as String: [kSecAttrIsPermanent as String: true,
                                        kSecAttrApplicationTag as String: Data(tag.utf8),
                                        kSecAttrAccessControl as String: acces]
    ]
    var erreur: Unmanaged<CFError>?
    guard let cle = SecKeyCreateRandomKey(attributs as CFDictionary, &erreur) else { throw erreur!.takeRetainedValue() }
    return cle
}

// Clé publique à envoyer à l'enregistrement : les 65 octets bruts, en base64.
let publique = SecKeyCopyExternalRepresentation(SecKeyCopyPublicKey(cle)!, nil)! as Data

// Signature d'une requête (DER, ce que le serveur attend).
let signature = SecKeyCreateSignature(cle, .ecdsaSignatureMessageX962SHA256, Data(texteSigne.utf8) as CFData, nil)! as Data
```

Les règles, chacune vérifiée par les tests : une signature de plus de
`maxSkewMs` (60 s) est refusée ; un nonce ne sert qu'une fois, même une seconde
après ; un octet changé dans le corps casse la signature ; l'enregistrement
prouve qu'on détient les clés ; une fausse signature ne grille pas le nonce du
vrai téléphone ; un appareil révoqué est refusé ; et chaque refus a la **même**
réponse, pour qu'un curieux n'apprenne rien. En production, `spendNonce` doit
être atomique (une insertion qui échoue sur un doublon), sinon deux serveurs
acceptent chacun le même rejeu.

## Tests

```bash
npm test --workspace @astratra/security
```

## Autoriser un agent MCP avec OAuth

Le serveur sert le flux Authorization Code pour les clients publics. Il publie
les métadonnées RFC 8414 et demande PKCE S256, un `state` et une ressource
déclarée. Le client s'identifie par l'URL HTTPS de son document de métadonnées
(CIMD), sans enregistrement dynamique. Les URI de retour sont comparées
octet pour octet, port compris. Pour un client natif en HTTP, le document doit
publier l'URI exacte sur une adresse IP de boucle locale.

```js
const {
  createOAuthAuthorizationServer, createPostgresOAuthStore, postgresOAuthSchema
} = require('@astratra/security');

const issuer = 'https://app.example.test/agents';
const resource = 'https://app.example.test/mcp';

// À lancer dans les migrations de l'application avec le rôle prévu à cet effet.
await pool.query(postgresOAuthSchema());

const oauth = createOAuthAuthorizationServer({
  issuer,
  resources: { [resource]: ['outils:lire'] },
  store: createPostgresOAuthStore(pool),
  secret: Buffer.from(process.env.OAUTH_SECRET_BASE64, 'base64'),
  identify: (req) => req.session?.userId == null ? null : {
    subject: String(req.session.userId),
    sessionId: req.sessionID
  },
  renderConsent: (_req, res, vue) => res.render('consentement-agent', vue)
});

oauth.mount(app, express);
const authMcp = {
  resource, authorizationServers: [issuer],
  scopesSupported: ['outils:lire'],
  requiredScopes: ['outils:lire'],
  verifyToken: oauth.verifyToken(resource)
};
```

Monte l'OAuth après l'authentification de session et avant un analyseur global
du même type de formulaire. Le rendu affiche `clientHostname`, le nom du client
s'il existe, la ressource et les portées. Échappe toutes les valeurs affichées.
Le formulaire POST soumet à `action` les champs `request_id` (`requestId`),
`csrf_token` (`csrfToken`) et `decision` (`allow` ou `deny`). Le paquet
lie la décision à cette session authentifiée. À défaut de session, branche
le parcours de connexion de l'application avant la route d'autorisation.
Pour un émetteur avec un chemin, les métadonnées sont à
`/.well-known/oauth-authorization-server<chemin>`. Pour la découverte
avec le pack MCP, utilise un émetteur canonique sans barre finale.

`POST <chemin>/token` attend `application/x-www-form-urlencoded`. Il vérifie
`resource` à l'échange et au rafraîchissement. Les codes expirent après deux
minutes et les accès après cinq minutes par défaut. Un code rejoué ou un
rafraîchissement valide réutilisé invalide toute la famille. Un jeton pris
en charge peut être révoqué à `POST <chemin>/revoke` avec `client_id` et
`token`. `GET <chemin>/grants` donne les accords de la session connectée.
Pour retirer un accord, soumets `grant_id` et le `csrf_token` de la liste à
`POST <chemin>/grants`. Quand la personne se déconnecte partout ou supprime son
compte, `await oauth.revokeSubject(sujet)` retire d'un coup toutes ses
autorisations pour cet émetteur (toutes ses sessions, codes pas encore échangés
compris) et rend leur nombre ; celles des autres personnes restent. Les demandes
et les accords expirés peuvent être purgés périodiquement avec
`store.purgeExpired(Date.now())` : une autorisation révoquée ou retirée expire
aussitôt, la purge lui reprend donc sa place. Une personne garde au plus
`maxGrantsPerSubject` autorisations en cours (50 par défaut, 1000 au plus) :
quand elle en accorde une de plus, la plus ancienne est retirée. Un seul compte
ne peut donc pas remplir le magasin.

Pour plusieurs instances, partage le magasin PostgreSQL, un secret OAuth
aléatoire d'au moins 32 octets et, le cas échéant, un `rateLimitStore` partagé.
La rotation de ce secret invalide les jetons existants. Pour le développement
à une instance, `createMemoryOAuthStore()` perd l'état au redémarrage.
Le lecteur de métadonnées par défaut refuse les adresses spéciales et les
redirections, lie la connexion HTTPS à l'adresse DNS vérifiée et borne les
octets, le temps, la concurrence et le cache. Si l'application fournit
`readClient`, cette fonction doit fournir les mêmes garanties. Une portée
omise donne un accès sans portée. Les clients confidentiels et les redirections
natives par schéma privé sont hors du profil implémenté.
