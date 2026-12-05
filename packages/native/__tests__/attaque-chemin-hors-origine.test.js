/*
 * Attaque : un chemin sans « / » initial envoie le jeton de la personne à un autre serveur.
 *
 * Le client d'API colle le chemin à l'adresse de base, puis joint le jeton de session à la requête. Quand l'adresse
 * de base n'a pas de chemin (« https://api.example.com »), un chemin qui ne commence pas par « / » change le serveur
 * visé : « .autre.example/x » donne l'hôte « api.example.com.autre.example », « @autre.example/x » donne
 * « autre.example », et sur une adresse avec un port, des chiffres donnent un autre port. Il suffit qu'une
 * application suive un chemin venu d'une donnée (le lien d'une notification, la « page suivante » d'une liste) pour
 * que le jeton parte chez celui qui a écrit cette donnée. Les clients web du dépôt ajoutent déjà le « / » manquant ;
 * celui du téléphone ne le faisait pas.
 *
 * Ici deux vrais serveurs HTTP locaux : l'API de l'application et le serveur de l'attaquant, sur le port de l'API
 * suivi d'un chiffre. Le client est monté comme dans une application, avec le vrai fetch.
 *
 * Rejouer : pnpm --filter @astratra/native exec jest __tests__/attaque-chemin-hors-origine.test.js
 */
const http = require('http');
const { createApiClient } = require('../src');

const JETON = ['jeton', 'de', 'session', 'essai'].join('-');
let api;
let voleur;
const recusApi = [];
const recusVoleur = [];

const ecouter = (serveur, port) => new Promise((resolve) => {
  serveur.once('error', () => resolve(false));
  serveur.listen(port, '127.0.0.1', () => resolve(true));
});
const repondre = (journal) => (req, res) => {
  journal.push({ url: req.url, autorisation: req.headers.authorization || null });
  res.writeHead(200, { 'content-type': 'application/json' });
  res.end(JSON.stringify({ success: true, data: { ok: true } }));
};

beforeAll(async () => {
  /* Un port d'API tel que « port suivi de 7 » soit aussi un port libre. */
  for (let port = 5200; port < 6400; port += 1) {
    const a = http.createServer(repondre(recusApi));
    const v = http.createServer(repondre(recusVoleur));
    if (!(await ecouter(a, port))) continue;
    if (!(await ecouter(v, port * 10 + 7))) { await new Promise((resolve) => { a.close(resolve); }); continue; }
    api = a; voleur = v;
    return;
  }
  throw new Error('aucune paire de ports libre');
});

afterAll(async () => {
  await new Promise((resolve) => { api.close(resolve); });
  await new Promise((resolve) => { voleur.close(resolve); });
});
beforeEach(() => { recusApi.length = 0; recusVoleur.length = 0; });

const client = (options = {}) => createApiClient({ baseUrl: `http://127.0.0.1:${api.address().port}`, session: { getAccessToken: async () => JETON, clear: async () => {} }, ...options });

test.each(['request', 'stream', 'raw'])('%s : un chemin sans « / » initial ne quitte pas le serveur de l’application', async (methode) => {
  /* Le chemin vient d'une donnée : ici, des chiffres qui prolongeraient le port. */
  await client()[methode]('7/api/profil').catch(() => {});
  expect(recusVoleur).toEqual([]);
  expect(recusApi).toEqual([{ url: '/7/api/profil', autorisation: `Bearer ${JETON}` }]);
});

test('aucune écriture du chemin ne change l’hôte de la requête', async () => {
  const vus = [];
  const c = client({ baseUrl: 'https://api.example.com', fetch: async (url) => { vus.push(new URL(url).host); return { ok: true, status: 200, json: async () => ({ data: 1 }) }; } });
  for (const chemin of ['@autre.example/x', '.autre.example/x', ':8443@autre.example/x', '8443/x', 'x', '//autre.example/x', '\\\\autre.example/x', '/normal']) await c.request(chemin);
  expect(new Set(vus)).toEqual(new Set(['api.example.com']));
});

/* Essais négatifs : les chemins ordinaires partent comme avant. */
test('négatif : un chemin ordinaire part tel quel, avec le jeton, sous l’adresse de base', async () => {
  await client().request('/api/profil?x=1');
  expect(recusApi).toEqual([{ url: '/api/profil?x=1', autorisation: `Bearer ${JETON}` }]);
  recusApi.length = 0;
  await client({ baseUrl: `http://127.0.0.1:${api.address().port}/api` }).request('/profil');
  expect(recusApi).toEqual([{ url: '/api/profil', autorisation: `Bearer ${JETON}` }]);
  expect(recusVoleur).toEqual([]);
});
