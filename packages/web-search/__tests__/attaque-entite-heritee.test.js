/*
 * Attaque : une entité HTML au nom hérité fait écrire du texte que la page ne contient pas.
 *
 * Les titres et les extraits des résultats, comme le texte des pages lues, viennent de sites que personne ne contrôle.
 * Le pack y décode les entités HTML (« &eacute; » devient « é ») avec une table lue par son nom, propriétés héritées
 * comprises : « &constructor; », « &toString; » ou « &valueOf; » y « existent ». Le texte rendu au modèle disait alors
 * « function Object() { [native code] } » à la place de ce que la page avait écrit : la source citée ne contient plus
 * le texte qu'on lui prête, et la vérification des citations mot pour mot ne peut plus tenir.
 *
 * Ici un faux fournisseur de recherche local (un vrai service HTTP) rend de tels résultats au pack monté comme dans
 * une application : createWebSearch, puis l'outil web_search tel que le modèle le reçoit.
 *
 * Rejouer : pnpm --filter @astratra/web-search exec jest __tests__/attaque-entite-heritee.test.js
 */
const http = require('http');
const { createWebSearch, tavilyProvider } = require('../src');
const { runTool } = require('../src/tools');
const { extractPage } = require('../src/extract');
const { plainText } = require('../src/text');

const CLE = ['cle', 'essai', 'sans', 'valeur'].join('_');
const HERITES = ['constructor', 'toString', 'valueOf', 'hasOwnProperty', 'isPrototypeOf', '__proto__'];

let service;
let adresse;
let resultats = [];

beforeAll(async () => {
  service = http.createServer((req, res) => {
    req.resume();
    req.on('end', () => {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ results: resultats }));
    });
  });
  await new Promise((resolve) => { service.listen(0, '127.0.0.1', resolve); });
  adresse = `http://127.0.0.1:${service.address().port}/search`;
});

afterAll(() => new Promise((resolve) => { service.close(resolve); }));

const recherche = () => createWebSearch({ providers: [tavilyProvider({ key: CLE, endpoint: adresse })], sleep: async () => {} });

test.each(HERITES)('un résultat qui écrit « &%s; » garde ce texte, mot pour mot', async (nom) => {
  resultats = [{ title: `Prix &${nom}; fin`, url: 'https://example.com/a', content: `Le tarif est de &${nom}; euros.` }];
  const trouve = await recherche().search('tarif');
  expect(trouve.results[0].title).toBe(`Prix &${nom}; fin`);
  expect(trouve.results[0].snippet).toBe(`Le tarif est de &${nom}; euros.`);
});

test.each(HERITES)("l'outil web_search ne rend jamais au modèle le code d'une fonction (« &%s; »)", async (nom) => {
  resultats = [{ title: `Titre &${nom};`, url: 'https://example.com/p', content: `Extrait &${nom};` }];
  const { text } = await runTool(recherche(), 'web_search', { query: 'tarif' });
  expect(text).not.toMatch(/native code|\[object Object\]/);
  expect(text).toContain(`Titre &${nom};`);
  expect(text).toContain(`Extrait &${nom};`);
});

test('une page lue garde aussi ses entités inconnues telles quelles', () => {
  const page = extractPage(`<html><head><title>Avis &constructor;</title></head><body><article><p>${'Le produit vaut &toString; euros, selon le vendeur. '.repeat(8)}</p></article></body></html>`, { url: 'https://example.com/avis' });
  expect(page.title).toBe('Avis &constructor;');
  expect(page.text).toContain('Le produit vaut &toString; euros');
  expect(page.text).not.toMatch(/native code/);
});

/* Essais négatifs : le décodage habituel ne change pas. */
test('les entités connues se décodent toujours', () => {
  expect(plainText('caf&eacute; &amp; th&eacute; &lt;b&gt; &#233; &#xe9; &Eacute;t&eacute; &nbsp;&euro;')).toBe('café & thé <b> é é Été  €'.replace(/\s+/g, ' '));
  expect(plainText('&inconnue; &AMP; &Laquo;')).toBe('&inconnue; & «');
});
