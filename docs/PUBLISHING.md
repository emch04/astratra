# Publication npm

Les paquets Astratra sont publiés depuis le poste de développement, par le
compte npm du mainteneur, avec `scripts/publish-all.sh`. C'est la seule méthode
réellement utilisée : aucune version en ligne ne porte de provenance npm.

## Versions : plus de 0.x

Depuis le 1er octobre 2026, tous les paquets sont en 1.x ou plus.

- **Un nouveau paquet naît en `1.0.0`**, jamais en `0.x`.
- Correctif sans changement d'API : version de correctif (`1.2.3` → `1.2.4`).
- Ajout rétrocompatible (nouvelle fonction, nouvelle option) : version
  mineure (`1.2.3` → `1.3.0`).
- Rupture (signature changée, export retiré, comportement par défaut
  modifié) : version majeure (`1.2.3` → `2.0.0`), décrite sous « Rupture »
  dans `CHANGELOG.md`.
- Relever le minimum de Node (`engines.node`) quand l'ancienne version est en
  fin de vie : version mineure, pas majeure (décidé le 16 novembre 2026 pour
  Node 20 → 22).
- Un paquet dont le contenu publié ne change pas garde sa version. Pour savoir
  si un paquet a changé depuis sa publication, comparer le contenu de
  l'archive (`pnpm pack`, dans le dossier du paquet) à celui de la version en
  ligne (`npm pack <nom>@<version>`) : liste des fichiers, fichiers un à un,
  et `package.json` lu en JSON. Pas les empreintes (`shasum`) : pnpm n'écrit
  pas l'archive octet pour octet comme npm (il range `scripts` à la fin du
  `package.json`), donc l'empreinte diffère même quand rien n'a changé, au
  moins jusqu'à la première publication faite par pnpm.
- Les dépendances internes s'écrivent en caret sur une 1.x, précédé de
  `workspace:` (`"workspace:^1.0.0"`) : pnpm les relie au dossier du dépôt, et
  `pnpm pack` les publie en `"^1.0.0"`. La plage suit les mineures. Un caret sur une `0.x` ne franchissait pas la mineure
  (`^0.2.0` n'installait jamais la `0.3.0`) : c'est la raison du passage en 1.x.

## Avant de publier

1. Monter la version dans le `package.json` du paquet selon les règles
   ci-dessus et l'inscrire dans `CHANGELOG.md`.
2. Si un paquet voisin doit exiger cette nouvelle version, relever son
   plancher. Idem pour les planchers écrits par `create-astratra-app`
   (`src/bricks.js`, `src/createProject.js`, gabarit mobile) ; ses tests
   comparent chaque plancher aux versions du dépôt. Changer ces planchers
   change le paquet publié : monter aussi sa version mineure.
3. `pnpm install` à la racine pour mettre `pnpm-lock.yaml` à jour.
4. Un nouveau paquet s'ajoute à `ORDER` dans `scripts/publish-all.sh`, après
   toutes ses dépendances internes (le script refuse de démarrer sinon).
   `scripts/verify-package-installation.js` lit `packages/` tout seul.
5. Tout vérifier depuis la racine :

```bash
pnpm test && pnpm run lint && pnpm run typecheck && pnpm run verify:packages
```

   Puis les tests des paquets liés à Express avec Express 4, comme le travail
   `express-4` de la CI (le dépôt s'installe avec Express 5) :

```bash
printf "  express: '^4'\n" >> pnpm-workspace.yaml
pnpm install --no-frozen-lockfile
pnpm --workspace-concurrency=1 --filter @astratra/agent --filter @astratra/core \
  --filter @astratra/credentials --filter @astratra/entitlements --filter @astratra/i18n-server \
  --filter @astratra/payments --filter @astratra/saas-kit --filter @astratra/security \
  --filter @astratra/wallet --filter @astratra/dashboard-ui-example test
git checkout pnpm-workspace.yaml pnpm-lock.yaml && pnpm install
```

6. Contrôler chaque archive qui partira :

```bash
cd packages/<nom> && pnpm pack --dry-run
```

   Elle ne doit contenir que ce que liste `files` : pas de `__tests__`, pas de
   `.env`, de clé ni de jeton, pas de fichiers de travail. Deux paquets sont
   lourds par nature : `@astratra/models` (catalogue des prix, environ 3 Mo
   décompressé) et `@astratra/ledger` (plans comptables et taxes).
7. Licences : toute donnée ou tout code repris d'un tiers est accompagné de
   son fichier `NOTICE` dans le paquet, et ce fichier figure dans `files`.
   Dépendances MIT, Apache 2.0 ou BSD seulement ; LGPL uniquement comme
   fichier de données séparé et mentionné ; rien de GPL, AGPL, BSL, ELv2 ou
   FSL.
8. Aucune vulnérabilité haute ou critique dans ce que chaque paquet publié
   installe chez l'utilisateur. `pnpm audit --prod` à la racine, puis, pour
   chaque alerte haute ou critique, `pnpm why -r <dépendance>` : elle bloque la
   publication seulement si elle arrive par les `dependencies` d'un paquet
   publié. À la racine, l'audit compte aussi les dépendances d'appairage et de
   développement des paquets (Expo pour `@astratra/native-ui`, promptfoo pour
   `@astratra/tooling`) : elles appartiennent au projet de l'utilisateur, qui
   les met à jour lui-même. Une dépendance tierce qui fige une version
   vulnérable (une version exacte d'une autre dépendance, par exemple) se
   signale en amont, avec la surcharge (`overrides`) qu'une application peut
   ajouter en attendant.

## Ordre de publication

Un paquet part après toutes ses dépendances internes (`dependencies`,
`peerDependencies`, `devDependencies`, `optionalDependencies`), et
`create-astratra-app` en dernier car ses gabarits réclament les autres.
L'ordre de `ORDER` dans `scripts/publish-all.sh`, calculé le 1er octobre 2026
par tri topologique des dépendances réelles :

1. `@astratra/core`
2. `@astratra/security` (core)
3. `@astratra/rag`
4. `@astratra/credentials` (core, security)
5. `@astratra/entitlements`
6. `@astratra/notify`
7. `@astratra/client`
8. `@astratra/native` (client)
9. `@astratra/native-ui` (native)
10. `@astratra/payments`
11. `@astratra/privacy`
12. `@astratra/resilience`
13. `@astratra/ai` (core ; resilience en développement)
14. `@astratra/agent` (ai)
15. `@astratra/memory` (ai en développement)
16. `@astratra/conscience` (ai ; après agent et memory)
17. `@astratra/models`
18. `@astratra/i18n-server`
19. `@astratra/pdf`
20. `@astratra/loyalty`
21. `@astratra/wallet` (core)
22. `@astratra/closure`
23. `@astratra/app-version`
24. `@astratra/app-guide`
25. `@astratra/voice`
26. `@astratra/live` (voice, ai)
27. `@astratra/prerender`
28. `@astratra/react`
29. `@astratra/tooling` (core)
30. `@astratra/saas-kit` (ai, core, security)
31. `@astratra/saas-kit-ui`
32. `@astratra/store-mongo`
33. `@astratra/store-postgres`
34. `@astratra/booking`
35. `@astratra/collab`
36. `@astratra/fhir`
37. `@astratra/flags`
38. `@astratra/ledger` (store-postgres en développement)
39. `@astratra/repomap`
40. `@astratra/srs`
41. `@astratra/testkit`
42. `create-astratra-app` (planchers de ses gabarits : ai, core, saas-kit,
    security, store-mongo, saas-kit-ui, credentials, entitlements, notify,
    payments, privacy, resilience, i18n-server, pdf, closure, client,
    prerender, native)

Le script vérifie lui-même, avant toute publication, que chaque dépendance
interne est placée avant le paquet qui la réclame.

## Publier

Voir d'abord ce qui partirait :

```bash
bash scripts/publish-all.sh --dry-run
```

Puis publier :



bash scripts/publish-all.sh
```

Le script :

- publie seulement les paquets dont la version locale diffère de celle du
  registre, donc il se relance sans danger ;
- suit l'ordre des dépendances (`core` et `security` d'abord,
  `create-astratra-app` en dernier), pour qu'un projet installé pendant la
  publication ne réclame jamais une version encore absente ;
- refuse de démarrer si un dossier de `packages/` manque à sa liste `ORDER`.
  Un nouveau paquet doit y être ajouté à sa place dans l'ordre des
  dépendances ;
- refuse aussi de démarrer si un paquet de `ORDER` est placé avant une de
  ses dépendances internes ;
- s'arrête au premier échec, pour ne jamais publier un paquet qui réclame
  une version absente du registre ;
- compare la version exacte au registre, pas l'étiquette `latest`, que npm
  met quelques minutes à rafraîchir après une publication.

Chaque paquet est empaqueté par `pnpm pack`, qui remplace les `workspace:` par
les vraies plages de versions, puis l'archive est envoyée par `npm publish`.
`npm publish --workspace` n'est plus possible : npm publierait les
`workspace:` tels quels, que personne ne saurait installer.

npm demande de valider chaque paquet : un lien « Authenticate your account
at… » à ouvrir dans le navigateur, ou le code 2FA. Le script laisse npm écrire
directement dans le terminal pour que cette demande reste visible ; un
échec E401 veut dire qu'il faut d'abord `npm login`. Un jeton
d'**automatisation** dans `~/.npmrc` évite la validation ; un jeton classique
ne suffit pas.

## Après

Pousser les commits sur `main` : une version publiée dont le code n'est pas
sur GitHub ne peut être relue par personne.

Secret Scanning et Push Protection doivent rester actifs dans les réglages de
sécurité du dépôt ; la CI Gitleaks complète ce contrôle, elle ne le remplace
pas. Une fausse clé de test s'écrit donc en morceaux assemblés à l'exécution
(voir `packages/privacy/__tests__/dlp.test.js`), jamais en entier : écrite
telle quelle, elle bloque le push.

## Chromium du navigateur intégré : chaque mois

Le service `astratra-web-browser` de `@astratra/web-search` ouvre des pages
du web dans Chromium : un Chromium en retard est une faille ouverte. Une fois
par mois (et dès qu'une faille critique de Chromium est annoncée) :

1. Monter `playwright` dans les `devDependencies` de `@astratra/web-search`
   à la dernière version, `pnpm install` à la racine, puis
   `pnpm --filter @astratra/web-search test` : les tests du navigateur tournent sur
   le Chromium de cette version.
2. Sur chaque serveur où tourne le service : `npm install playwright@<version>`
   dans son dossier, `PLAYWRIGHT_BROWSERS_PATH=… npx playwright install
   chromium-headless-shell`, relancer `astratra-web-browser setup` si le chemin
   du binaire a changé (profil AppArmor), puis
   `systemctl restart astratra-web-browser` et vérifier `/health`
   (version de Chromium, `isolation.ok`).
3. Noter la version de Chromium dans le `CHANGELOG.md`.

## Workflow GitHub Actions (non utilisé)

`.github/workflows/publish.yml` publie un workspace avec provenance npm, sans
jeton npm dans GitHub. Il n'est pas utilisé et ne fonctionnerait pas en l'état :

- aucun `package.json` ne déclare de champ `repository`, que la provenance
  exige pour relier le paquet au dépôt ;
- chaque paquet devrait être déclaré sur npm avec un **trusted publisher**
  GitHub Actions (dépôt, workflow `.github/workflows/publish.yml`,
  environnement `npm`), et l'environnement `npm` créé dans GitHub avec
  validation manuelle.
