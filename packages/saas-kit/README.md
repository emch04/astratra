# @astratra/saas-kit

Starter backend réutilisable pour démarrer une nouvelle API SaaS avec les
packages Astratra.

`createSaasApp(options)` retourne une app Express avec des routes
génériques auth, users, settings, notifications et dashboard. Il assemble :

- `@astratra/core` pour les request IDs, le format de réponse API, le 404 et
  la gestion d'erreurs.
- `@astratra/security` pour les primitives JWT/RBAC, le rate limiting, une
  CSP restrictive par défaut, le WAF heuristique et le service WebAuthn
  optionnel.

Le kit n'embarque pas `@astratra/ai` : un projet qui veut de l'IA à côté du
starter l'installe lui-même (`create-astratra-app` le fait déjà).

## Démarrage rapide

```js
const { createSaasApp } = require('@astratra/saas-kit');

const app = createSaasApp({
  jwtSecret: process.env.JWT_SECRET,
  jwtAlgorithms: ['HS256'],
  jwtIssuer: 'mon-app',
  jwtAudience: 'mon-api',
  usersStore,
  settingsStore,
  verifyPassword: async (user, password) => passwordService.verify(user, password),
  notify: async (userId, notification) => notificationService.send(userId, notification),
  roles: {
    adminRoles: ['owner', 'admin'],
    ownerRoles: ['owner']
  }
});

app.listen(3000);
```

Les routes `/users` n'écrivent que les champs de `writableUserFields` (par défaut
`email`, `role`, `name`) : `id`, mot de passe, empreinte et jetons envoyés dans
la requête sont ignorés. Un administrateur gère les comptes ordinaires ;
donner un rôle d'administrateur (propriétaire compris) ou modifier le compte
d'un autre administrateur est réservé aux `ownerRoles`. Le rôle de la personne
qui agit est relu dans le store, pas dans son jeton.

Ça donne immédiatement à un nouveau projet une API fonctionnelle :

- `POST /auth/login`
- `POST /auth/logout`
- `POST /auth/logout-all`
- `GET /auth/me`
- `GET /users`
- `GET /users/:id`
- `POST /users`
- `PATCH /users/:id`
- `GET /settings`
- `PATCH /settings/:key`
- `POST /notifications/send`
- `GET /dashboard/summary`

Toutes les routes protégées suivent le même ordre de middlewares de
sécurité que la mini-app de démo : request id, journal d'événements de
sécurité (`options.securityAudit`, actif par défaut), parseur de cookies,
amorçage CSRF, CSP (`default-src 'none'` par défaut, adapté à une API JSON
— surchargeable via `options.csp`), en-têtes de sécurité standard
(`options.securityHeaders` — X-Frame-Options, X-Content-Type-Options,
Referrer-Policy, Permissions-Policy, HSTS en production, ainsi que la signature
`X-Generator: Astratra` posée automatiquement sans numéro de version et sans
écraser un `X-Generator` déjà défini par l'application), parseur JSON, WAF
heuristique, limiteur API, limiteur de login pour `/auth`, auth JWT (cookie
ou `Authorization: Bearer`) pour les modules protégés, CSRF pour les routes
mutantes, puis 404 et gestion d'erreurs.

`jwtAlgorithms` vaut `['HS256']` par defaut. `jwtIssuer` et `jwtAudience` sont
optionnels, mais recommandes des qu'une app sort du simple developpement local.
`jwtKeyId` (depuis la 2.2.0) est ecrit en `kid` dans l'en-tete de chaque jeton
d'acces : il dit quelle cle a signe, pour changer de cle (ou en revoquer une)
sans deviner.

## Ajouter tes propres routes

`createSaasApp()` termine sa propre pile de middlewares par un
`notFoundMiddleware`/`errorMiddleware` avant de te rendre l'app. N'ajoute
donc **pas** tes routes avec `app.get(...)` / `app.use(...)` sur l'objet
retourné — elles tomberaient systématiquement sur ce 404 interne, puisque
Express évalue sa pile dans l'ordre d'enregistrement. Passe plutôt
`options.extendRoutes` : il s'exécute avant ce 404, avec les mêmes instances
`authMiddleware`/`csrfMiddleware`/`authorizeAdmin` que les routes intégrées.

```js
const app = createSaasApp({
  // ...
  extendRoutes: (app, { authMiddleware, csrfMiddleware, authorizeAdmin }) => {
    app.get('/api/products', authMiddleware, listProducts);
    app.post('/api/products', authMiddleware, authorizeAdmin, csrfMiddleware, createProduct);
  }
});
```

L'app retournée expose aussi directement `app.authMiddleware`,
`app.csrfMiddleware` et `app.authorizeAdmin`, au cas où tu préfères les
monter toi-même après coup plutôt que via `extendRoutes`.

### Ouvrir une session depuis ta propre route (Google, Apple, invitation)

Quand ta route a prouvé l'identité elle-même (jeton d'identité vérifié par
`createGoogleIdTokenVerifier` de `@astratra/security`, invitation acceptée),
`issueSession(res, compte)` ouvre **exactement** la session de `/auth/login` :
même jeton d'accès, même cookie `HttpOnly`, même chaîne de renouvellement.
Une seule fabrique, pour que les deux portes ne divergent jamais.

```js
createSaasApp({
  // ...
  extendRoutes: (app, { issueSession }) => {
    app.post('/auth/external/google', async (req, res) => {
      const profile = await google(req.body.idToken);
      const account = await accounts.findBySubject('google', profile.subject);
      if (!account) return res.status(403).json({ code: 'not_invited' });
      res.json(await issueSession(res, account)); // { token, user, refreshToken? }
    });
  }
});
```

Elle est aussi exposée en `app.issueSession`.

## CORS

`options.cors` active le CORS pour toute l'app en un seul champ de
configuration — origines autorisées, credentials, headers/méthodes — sans
middleware à écrire ni à monter toi-même. Astratra ne fixe pas de liste
d'origines par défaut (chaque projet a la sienne), mais gère le montage :
`createCorsMiddleware` (`@astratra/security`) est posé tout en premier,
avant absolument tout le reste, garantissant que les en-têtes CORS
s'appliquent à chaque route — y compris la réponse de preflight `OPTIONS` :

```js
const app = createSaasApp({
  // ...
  cors: { allowedOrigins: [process.env.WEB_ORIGIN] }
});
```

S'applique aussi bien aux routes intégrées (`/auth`, `/users`, ...) qu'à
celles ajoutées via `extendRoutes`. Omets `options.cors` et rien ne change —
comme avant, à toi de gérer CORS si tu en as besoin.

**Derrière un reverse proxy (nginx, un load balancer...)**, passe aussi
`trustProxy` — sinon Express ignore `X-Forwarded-For` et voit l'IP du proxy
pour absolument tous les visiteurs, y compris dans les rate limiters
ci-dessous (`apiRateLimit`, `loginRateLimit`) : un seul client "vu", donc un
seul quota partagé par tout le monde. Trouvé sur un projet consommateur
déployé derrière nginx, en production, via le monitoring d'erreurs — pas en
dev, où il n'y a pas de proxy pour révéler le problème.

```js
createSaasApp({
  // ...
  trustProxy: 1 // fait confiance à exactement un saut de proxy (nginx)
});
```

Non défini par défaut (comportement Express standard, inchangé) — dépend du
déploiement, Astratra ne peut pas le deviner à ta place.

`apiRateLimit`/`loginRateLimit` sont transmis tels quels à
`createApiLimiter`/`createLoginLimiter` (`@astratra/security`) : pour isoler
leurs compteurs sur une même instance Redis, fournis un store namespacé via
`createRedisRateLimitStore({ redisUrl, prefix })` :

```js
const { createRedisRateLimitStore } = require('@astratra/security');

createSaasApp({
  // ...
  apiRateLimit: {
    store: createRedisRateLimitStore({ redisUrl, prefix: 'mon-app:rate:api:' })
  },
  loginRateLimit: {
    store: createRedisRateLimitStore({ redisUrl, prefix: 'mon-app:rate:connexion:' })
  }
});
```

Le cookie CSRF (`astratra_csrf`) est amorcé automatiquement sur toute
requête sûre (GET/HEAD/OPTIONS) dès le démarrage de l'app — y compris tes
propres routes `GET` ajoutées via `extendRoutes` — donc pas besoin de monter
`csrfMiddleware` toi-même sur des routes qui ne font que lire.
`csrfMiddleware` reste nécessaire sur tes routes mutantes (POST/PATCH/DELETE)
pour valider le token.

## Session cookie HttpOnly, CSRF et révocation

`POST /auth/login` pose toujours un cookie `HttpOnly` (`astratra_session` par
défaut) en plus de renvoyer `{ token, user }` en JSON — le cookie sert les
clients web, le token JSON sert les clients API/mobile. Le nom, `sameSite`,
`secure`, `path`, `domain` et la durée de vie du cookie se configurent via
`options.cookie` :

```js
createSaasApp({
  // ...
  cookie: { name: 'ma_session', sameSite: 'strict' },
  csrf: { headerName: 'x-csrf-token' } // optionnel, défauts déjà sensés
});
```

Toutes les routes mutantes protégées (`/users`, `/settings`,
`/notifications`, `/dashboard`, `/auth/logout(-all)`, `/auth/webauthn/*`)
exigent un token CSRF (cookie non-`HttpOnly` `astratra_csrf` + header
`x-csrf-token`) **sauf** pour les clients authentifiés par `Authorization:
Bearer` (mobile/API — non exposés au CSRF) et `POST /auth/login`
(pas de session préexistante à protéger).

`POST /auth/logout` invalide immédiatement le JWT courant (via un
`revocationStore` en mémoire fourni par défaut — remplaçable par
`options.revocationStore` pour une prod multi-instance, ex. Redis).
`POST /auth/logout-all` invalide tous les JWT actifs de l'utilisateur, pas
seulement celui de la requête courante.

## Rester connecté, réinitialiser, notifier un téléphone

Trois choses qu'une application mobile réclame et qu'une application web n'a
pas toujours. Les trois sont **éteintes par défaut** ou montées seulement quand
tu fournis ce qu'il faut : une app fraîchement générée démarre sans
configuration.

### Rafraîchissement de session

```js
createSaasApp({
  refreshTokens: { enabled: true, ttlMs: 30 * 24 * 60 * 60 * 1000 }
});
```

`/auth/login` renvoie alors un `refreshToken` en plus du `token`, et
`/auth/refresh` l'échange contre un couple neuf. Le mécanisme est celui de
`@astratra/security` : rotation à chaque usage, empreinte en base, et un rejeu
révoque toute la chaîne issue de cette connexion.

Éteint, la route `/auth/refresh` **n'existe pas** — le client web sur cookie
`HttpOnly` n'en a pas besoin, et lui donner un identifiant à longue vie qu'il
n'utilise jamais ne ferait qu'élargir la cible.

Se déconnecter révoque aussi la chaîne : révoquer le seul jeton d'accès
laisserait la session revenir au prochain renouvellement.


### Une session de navigateur qui dure tant qu'on s'en sert

```js
createSaasApp({
  // …
  sessionRenewal: { enabled: true, maxMs: 12 * 60 * 60 * 1000 } // 12 heures par défaut
});
```

Le jeton d'accès vit une heure (`jwtExpiresIn`) : sans rien d'autre, une personne au travail est déconnectée en pleine
action. `POST /auth/renew` (le cookie de session et le jeton CSRF) rend un jeton neuf contre un jeton **encore bon**, et
répond `{ expiresAt, endsAt }`, en millisecondes. Le jeton lui-même ne sort que dans le cookie HttpOnly.

- **La page le demande quand la personne agit** (clic, clavier, toucher), jamais sur une minuterie : un onglet oublié
  s'éteint au bout de l'heure.
- **`maxMs` compte depuis la connexion** : aucun renouvellement ne la repousse, et le dernier jeton est raccourci pour ne
  pas la dépasser.
- **Une session, un identifiant** (`sid`) : « se déconnecter » ferme tous les jetons de cette connexion, plus anciens ou
  plus récents. Une copie ne rouvre rien. Les autres sessions du compte restent ouvertes.
- Le compte est relu à chaque fois : un rôle retiré l'est au renouvellement, un compte supprimé ne se renouvelle pas.
- Une application avec un jeton porteur n'emploie pas cette route : elle a `/auth/refresh`.

Éteint, la route n'existe pas. Un `revocationStore` partagé est nécessaire dès qu'il y a plusieurs processus.

### Mot de passe oublié

```js
createSaasApp({
  hashPassword: async (password) => bcrypt.hash(password, 12),
  passwordReset: {
    send: async ({ user, token }) => mailer.send({
      to: user.email,
      subject: 'Réinitialiser votre mot de passe',
      text: `https://app.exemple.cd/reset?token=${token}`
    })
  }
});
```

Sans `send`, les routes ne sont **pas montées du tout** : accepter des demandes
qui ne partent nulle part en répondant « c'est envoyé » est le pire des deux
mondes.

`/auth/forgot-password` répond **toujours pareil**, adresse connue ou non.
« Aucun compte avec cet e-mail » transforme l'écran en annuaire : on lui donne
une liste, il dit gratuitement lesquelles ont un compte ici.

`/auth/reset-password` consomme le lien (usage unique — consommer **supprime**)
et **révoque toutes les sessions** de la personne. C'est l'étape qu'on oublie :
quelqu'un qui réinitialise son mot de passe est peut-être en train de reprendre
un compte volé, et laisser vivre les sessions du voleur rend l'opération vaine.

### Enregistrement des téléphones

```js
createSaasApp({ devicesStore });   // adaptateur mémoire par défaut
```

`POST /notifications/devices`, `GET /notifications/devices/:installationId`,
`DELETE /notifications/devices/:installationId` — le contrat qu'attend
`@astratra/native` côté application.

Ces routes sont **avant** le garde d'administration du module : enregistrer son
propre téléphone n'est pas un acte d'administration, c'est ce que fait toute
application mobile au démarrage. Chacune est bornée à `req.user.id`, jamais à
l'identifiant de l'URL — un identifiant d'installation se devine.

## Validation des entrées

`POST /auth/login`, `POST /users`, `PATCH /settings/:key` et
`POST /notifications/send` valident leur payload via
`validateMiddleware` et les chaînes de validation de `@astratra/core` avant
d'appeler ton store — email au bon format, champs requis réellement présents
(pas juste "truthy"), longueurs raisonnables sur les champs texte libres
(titre, message). Une entrée invalide renvoie `400` avant même de toucher
`usersStore`/`settingsStore`/`notify`. Le kit ne valide que les champs qu'il
connaît lui-même — le reste du payload (champs propres à ton store) passe
tel quel, sans schéma imposé.

Ça ne couvre que les routes intégrées ci-dessus. Pour tes propres routes
(via `extendRoutes`), voir « Anti-injection Mongo » juste en dessous —
appliqué automatiquement, lui, à toute la surface de l'app.

## Anti-injection Mongo (par défaut, y compris `extendRoutes`)

`createMongoSanitizeMiddleware` (`@astratra/security`) est monté
automatiquement, sans configuration, sur `req.body`/`req.query`/
`req.params` — retire toute clé `$...` (opérateur Mongo) ou contenant un
`.` avant qu'elle n'atteigne une route, **y compris les tiennes** ajoutées
via `extendRoutes`. Trouvé sur un projet consommateur réel : une route
personnalisée passait `req.query.date` tel quel dans un filtre Mongoose, et
`?date[$gt]=` (notation crochet du parseur `qs` d'Express) devenait un
opérateur Mongo choisi par l'appelant plutôt qu'une simple chaîne — la
« Validation des entrées » ci-dessus ne protège que les routes intégrées,
pas le code que tu ajoutes toi-même. Express 4 et Express 5 sont acceptés :
avec Express 5, l'analyseur de requêtes par défaut (`simple`) laisse
`?date[$gt]=` en clé plate, inoffensive ; si tu actives
`app.set('query parser', 'extended')`, le nettoyage s'applique comme sous
Express 4.

```js
createSaasApp({
  // ...
  mongoSanitize: false // désactive complètement, si besoin
});
```

## Adapters requis

Une vraie application en production doit injecter ses propres adapters. Le
kit ne choisit ni base de données, ni algorithme de hash de mot de passe, ni
canal de notification, ni rôles spécifiques à un produit.

```js
const usersStore = {
  findByEmail(email) {},
  findById(id) {},
  create(userData) {},
  list({ role, limit, offset }) {},
  update(id, patch) {}
};

const settingsStore = {
  get(key) {},
  set(key, value) {},
  getAll() {}
};
```

`verifyPassword(user, password)` est également injecté, pour que
l'application consommatrice garde la main sur le hashing et les règles de
credentials. `notify(userId, { title, message, channel })` est injecté pour
que la livraison puisse être un email, un push, une notification in-app, ou
tout autre canal.

Pour une adresse inconnue, `verifyPassword` est aussi appelé, avec un compte
leurre (`{ decoy: true, email, passwordHash, password }`, l'empreinte d'un mot de
passe tiré au hasard, faite par `hashPassword` ou, sans lui, par
`@astratra/security`) : sa réponse est ignorée, personne n'entre. Sans cela, un
refus immédiat disait, par le seul temps de réponse, quelles adresses ont un
compte. Si la vérification du leurre, ou celle d'un compte sans mot de passe,
finit trop vite, le refus attend d'avoir duré autant qu'une vérification récente
(2 secondes au plus). Une connexion réussie n'attend jamais.

`email`, `password` et le jeton d'un lien sont des textes : un tableau ou un
objet est refusé (400) avant toute recherche. Le limiteur de connexion est posé
sur `/auth/login`, `/auth/forgot-password` et `/auth/reset-password` eux-mêmes :
il compte toutes les écritures que le routeur sert (`/auth/LOGIN`,
`/auth/login/`). `/auth/forgot-password` répond sans attendre l'envoi de
l'e-mail.

Les routes WebAuthn ne sont montées que si `webauthnStore` est fourni. Le
store est transmis au service WebAuthn de `@astratra/security`.

## Stores mémoire — développement uniquement

Le package exporte :

```js
const {
  createMemoryUsersStore,
  createMemorySettingsStore
} = require('@astratra/saas-kit');
```

Ces stores servent uniquement au développement local, aux démos et aux
tests. Les données restent en mémoire process, ne sont pas persistantes, et
sont perdues au redémarrage. À remplacer avant toute utilisation en
production.

Si `usersStore` ou `settingsStore` sont omis, `createSaasApp` utilise ces
stores mémoire dev-only pour que le starter démarre immédiatement.
`verifyPassword` et `notify` sont toujours injectés par l'app
consommatrice ; le kit ne fournit ni algorithme de mot de passe ni
comportement de livraison de notification.

Si `revocationStore` est omis, `createSaasApp` utilise de la même façon
`createMemoryRevocationStore()` de `@astratra/security` (pas mémorisé entre
process, ni partagé entre instances). Pour une prod multi-instance, fournis
ton propre store implémentant la même interface (Redis, etc.) via
`options.revocationStore`.

## Tableau de bord

`GET /dashboard/summary` retourne uniquement des stats génériques de
plateforme. La route est **réservée aux admins** (depuis la 3.0.0) : le nombre
de comptes par rôle n'a pas à être lu par n'importe quel compte connecté, surtout
quand l'inscription est ouverte. `dashboard: false` ne monte pas la route ;
`dashboard: { access: 'authenticated' }` la rend à tout compte connecté, comme
avant.

```json
{
  "userCount": 2,
  "roleBreakdown": {
    "owner": 1,
    "member": 1
  }
}
```

Les KPI spécifiques au projet doivent être ajoutés par l'app consommatrice,
en dehors de ce kit.

## Tests

```bash
npm test --workspace @astratra/saas-kit
```

Les tests d'intégration utilisent `node --test` et exercent l'app Express
sans ouvrir de vrai listener réseau, ce qui les rend exécutables dans des
sandboxes restreintes.
