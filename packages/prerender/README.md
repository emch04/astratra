# @astratra/prerender

Prérendu SEO générique pour un site Vite + React. Il génère une page HTML par
route et conserve `dist/_shell.html` pour servir le shell SPA aux visiteurs.
Chaque page produite (ainsi que `dist/_shell.html`) reçoit automatiquement
`<meta name="generator" content="Astratra">` dans `<head>` sans numéro de
version ; une balise `generator` déjà posée par l'application est conservée à
côté, sauf si elle indique déjà `Humalis` ou `Astratra`.

## Installation

```bash
npm install -D @astratra/prerender playwright vite
```

## Configuration

Créez `astratra.prerender.config.cjs` :

```js
module.exports = {
  distDir: 'dist',
  siteUrl: 'https://example.com',
  routes: ['/', '/about', '/pricing'],
  waitFor: 'meta[name="description"]'
};
```

Puis ajoutez `vite build && astratra-prerender` à votre script `build`.

## Options

- `distDir` : dossier produit par Vite ; défaut `dist`.
- `routes` : URLs statiques à générer ; obligatoire. Une simple chaîne, ou une
  ligne de table `{ path, label?, lastmod?, changefreq?, priority?, sitemap? }`
  quand tu veux aussi un plan de site.
- `siteUrl` : URL publique utilisée dans le HTML généré ; obligatoire.
- `waitFor` : sélecteur CSS présent dans le DOM avant la capture de chaque
  page (`state: 'attached'` — pas la visibilité par défaut de Playwright, qui
  n'aboutirait jamais pour un élément sans rendu visuel comme une balise
  `<meta>`).
- `apiPatterns` : motifs Playwright dont les appels reçoivent `{}` au lieu de
  la vraie réponse pendant le prérendu ; défaut `['**/api/**']`. **`false`** (ou
  `[]`) laisse passer tous les appels. Remplace entièrement le défaut s'il est
  fourni, ne s'y ajoute pas — pour couvrir `/api/**` en plus d'un motif
  personnalisé, listez les deux motifs explicitement. Voir l'avertissement
  ci-dessous.
- `retries` : seconde tentative après un échec ; défaut `1`.
- `audit` : vérifie titre et description présents, titres et contenus visibles
  non dupliqués entre pages, avertit (sans bloquer) sur un contenu trop
  mince ; défaut `true`.
- `sitemap` : écrit `dist/sitemap.xml` depuis `routes` ; défaut `false`.
  `true`, ou `{ path?, defaultLastmod? }`. Laissé à `false`, un
  `dist/sitemap.xml` déjà présent est relu sans être touché et ses URLs sans
  page remontent dans `warnings`.
- `transformHtml(html, context)` : transforme le HTML d'un projet avant écriture.
- `isReady(page, route)` : attente asynchrone propre au projet avant capture.

`prerender()` renvoie `{ pages, warnings, sitemap }` : les pages capturées
(`{ route, html }`), les avertissements qui ne bloquent pas le build (contenu
mince, URL de sitemap sans page, appels API remplacés par le défaut
d'`apiPatterns`) et le chemin du sitemap écrit (ou `null`). La CLI affiche
chaque avertissement sur la sortie d'erreur, préfixé `[astratra-prerender]`,
sans faire échouer le build.


## ⚠️ Pages dont le contenu vient de l'API

Par défaut, tout appel vers `**/api/**` reçoit `{}` pendant le prérendu : une
page ne reste pas bloquée sur une API absente au moment du build. Mais une page
dont le **contenu** vient de l'API — une fiche produit, un article — est alors
capturée **vide**, et c'est ce HTML vide que lisent les robots.

Dans ce cas :

- `apiPatterns: false` laisse passer les appels : l'API doit alors répondre
  pendant le build (la page appelle l'URL qu'elle appellerait en vrai) ;
- ou listez seulement les appels à neutraliser (`['**/api/analytics/**']`).

Quand le défaut n'a pas été demandé explicitement et qu'il a remplacé des
appels, `prerender()` le signale dans `warnings`, page par page. Passer
`apiPatterns` (même égal au défaut) fait taire l'avertissement.

## Le sitemap, tiré de la même liste que les pages

Un sitemap est presque toujours un fichier écrit à la main, sans lien avec la
liste des routes — et les deux finissent par diverger. La panne est silencieuse
et coûteuse : le fichier dit à un robot d'aller chercher une URL jamais
prérendue, l'hébergeur retombe sur son repli SPA, et le robot reçoit la **page
d'accueil** — titre et description compris — sous cette adresse.

C'est exactement le doublon que `auditPages` détecte du côté du rendu. Le
sitemap ferme le même trou du côté de l'annonce.

```js
prerender({
  siteUrl: 'https://www.example.cd',
  routes: [
    { path: '/',        label: 'Accueil', changefreq: 'daily',   priority: '1.0' },
    { path: '/pricing', label: 'Tarifs',  changefreq: 'monthly', priority: '0.9' },
    // Rendue pour un robot qui suit un lien, sans mériter sa place au plan de site.
    { path: '/login',   sitemap: false },
  ],
  sitemap: true,   // écrit dist/sitemap.xml
});
```

Une route reste acceptée sous forme de simple chaîne : `routes: ['/', '/about']`
fonctionne comme avant. La forme objet n'est utile que si tu veux un sitemap ou
des métadonnées éditoriales.

`lastmod`, `changefreq` et `priority` sont des choix éditoriaux ; `lastmod`
prend la date du jour par défaut, ou celle de `sitemap.defaultLastmod`.
Chaque valeur est échappée en XML (`&` d'une URL avec paramètres devient
`&amp;`) et un `label` ne peut pas refermer son commentaire (`--` est réduit).

### Pourquoi c'est optionnel

`sitemap` vaut `false` par défaut, et c'est délibéré : beaucoup de projets ont
déjà un `public/sitemap.xml` recopié dans `dist` par Vite. L'écraser sans qu'on
l'ait demandé serait une surprise destructrice.

En revanche, si un `dist/sitemap.xml` existe et que tu ne demandes pas de
génération, il est **relu sans être touché** : toute URL qu'il annonce sans page
derrière remonte dans `warnings`. C'est ainsi qu'on découvre qu'il réclame
encore une page retirée du prérendu il y a six mois.

Un avertissement, pas une erreur : un site parfaitement sain peut lister des
URLs rendues ailleurs — pages serveur, contenu dynamique — dont ce prérendu n'a
aucune connaissance.

### Fonctions exportées

`buildSitemap(routes, { siteUrl, defaultLastmod })` et
`auditSitemap(xml, cheminsRendus, siteUrl)` sont exportées telles quelles, pour
qui préfère garder son propre pipeline et n'emprunter que le contrôle.

## CLI

```bash
astratra-prerender
astratra-prerender --config config/prerender.js
```

Sans option, la commande lit `astratra.prerender.config.cjs` à la racine du
projet. Elle doit être exécutée après `vite build` : le package copie d'abord
le shell non rendu dans `dist/_shell.html`, puis écrit le HTML SEO des routes.

Les routes privées, paramétrées ou nécessitant une session ne doivent pas être
placées dans `routes`. `apiPatterns` remplace les appels API par une réponse JSON
vide (`false` pour l'éviter, voir plus haut). `transformHtml(html, context)` et `isReady(page, route)` permettent une
adaptation par projet sans modifier le framework.
