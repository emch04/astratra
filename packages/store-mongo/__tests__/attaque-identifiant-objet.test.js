/*
 * Attaque : lire ou modifier le compte de quelqu'un d'autre avec un identifiant qui n'en est pas un.
 *
 * Le magasin de comptes passait l'identifiant reçu tel quel à MongoDB. Un corps JSON peut porter un objet à la place
 * d'un texte : { "id": { "$ne": null } } veut dire « n'importe quel compte ». findById rendait alors le premier
 * compte de la base (souvent le propriétaire), update le modifiait, et les réglages se lisaient de la même façon.
 * saas-kit retire ces objets des corps par défaut (mongoSanitize) ; une application qui se sert du magasin sans ce
 * filtre, ou qui l'a coupé, était exposée.
 *
 * L'essai monte une route (node:http, vraies requêtes) sur un vrai MongoDB lancé pour l'essai : une application qui
 * lit et corrige « le compte dont voici l'identifiant », reçu dans le corps.
 *
 * Rejouer : pnpm --filter @astratra/store-mongo exec jest __tests__/attaque-identifiant-objet.test.js
 */
const http = require('node:http');
const mongoose = require('mongoose');
const { MongoMemoryServer } = require('mongodb-memory-server');
const { createMongoUsersStore, createMongoSettingsStore } = require('../src');

let mongo;
let connection;
beforeAll(async () => {
  mongo = await MongoMemoryServer.create();
  connection = await mongoose.createConnection(mongo.getUri(), { runtimeAdapters: { os: require('os') } }).asPromise();
}, 180000);
afterAll(async () => {
  await connection?.close();
  await mongo?.stop();
});

async function monter() {
  await connection.dropDatabase();
  const users = createMongoUsersStore({ connection, collection: `comptes_${Date.now()}` });
  const settings = createMongoSettingsStore({ connection, collection: `reglages_${Date.now()}` });
  const owner = await users.create({ email: 'owner@example.test', role: 'owner', name: 'Propriétaire' });
  await settings.set('cle_secrete', 'valeur-privee');
  const serveur = http.createServer((req, res) => {
    const morceaux = [];
    req.on('data', (m) => morceaux.push(m));
    req.on('end', async () => {
      const corps = JSON.parse(Buffer.concat(morceaux).toString('utf8') || '{}');
      let reponse;
      if (req.url === '/compte') reponse = await users.findById(corps.id);
      else if (req.url === '/compte/nom') reponse = await users.update(corps.id, { name: corps.name });
      else if (req.url === '/comptes') reponse = { comptes: await users.list({ role: corps.role }), nombre: await users.count({ role: corps.role }) };
      else reponse = { valeur: await settings.get(corps.key) };
      res.writeHead(reponse ? 200 : 404, { 'content-type': 'application/json' });
      res.end(JSON.stringify(reponse));
    });
  });
  await new Promise((resolve) => serveur.listen(0, '127.0.0.1', resolve));
  const appel = async (chemin, body) => {
    const r = await globalThis.fetch(`http://127.0.0.1:${serveur.address().port}${chemin}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
    return { status: r.status, body: await r.json() };
  };
  return { appel, users, owner, fermer: () => new Promise((resolve) => serveur.close(resolve)) };
}

const CONDITIONS = [{ $ne: null }, { $gt: '' }, { $exists: true }, { $in: ['x'] }, ['x'], true];

test('un identifiant qui n’est pas un texte ne désigne aucun compte : ni lecture ni écriture', async () => {
  const s = await monter();
  try {
    for (const id of CONDITIONS) {
      expect([JSON.stringify(id), (await s.appel('/compte', { id })).status]).toEqual([JSON.stringify(id), 404]);
      expect([JSON.stringify(id), (await s.appel('/compte/nom', { id, name: 'Pirate' })).status]).toEqual([JSON.stringify(id), 404]);
    }
    expect((await s.users.findById(s.owner.id)).name).toBe('Propriétaire');
  } finally {
    await s.fermer();
  }
});

test('un rôle ou une clé de réglage qui n’est pas un texte ne filtre et ne lit rien', async () => {
  const s = await monter();
  try {
    for (const condition of CONDITIONS) {
      const liste = await s.appel('/comptes', { role: condition });
      expect([JSON.stringify(condition), liste.body]).toEqual([JSON.stringify(condition), { comptes: [], nombre: 0 }]);
      expect([JSON.stringify(condition), (await s.appel('/reglage', { key: condition })).body]).toEqual([JSON.stringify(condition), { valeur: null }]);
    }
  } finally {
    await s.fermer();
  }
});

test('négatifs : avec de vrais identifiants, tout marche comme avant', async () => {
  const s = await monter();
  try {
    expect((await s.appel('/compte', { id: s.owner.id })).body.email).toBe('owner@example.test');
    expect((await s.appel('/compte/nom', { id: s.owner.id, name: 'Nouveau nom' })).body.name).toBe('Nouveau nom');
    expect((await s.appel('/compte', { id: 'pas-un-identifiant' })).status).toBe(404);
    expect((await s.appel('/comptes', { role: 'owner' })).body.nombre).toBe(1);
    expect((await s.appel('/comptes', {})).body.nombre).toBe(1);
    expect((await s.appel('/reglage', { key: 'cle_secrete' })).body).toEqual({ valeur: 'valeur-privee' });
  } finally {
    await s.fermer();
  }
});
