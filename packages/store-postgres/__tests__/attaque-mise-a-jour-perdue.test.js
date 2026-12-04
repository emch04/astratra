/*
 * Attaque : un rôle retiré revient, parce qu'une autre écriture du même compte arrive au même instant.
 *
 * Le magasin de comptes relisait la ligne, fusionnait le changement, puis réécrivait tout le compte. Deux écritures
 * simultanées du même compte lisaient toutes deux l'ancien compte : la seconde écrivait par-dessus la première. Le
 * propriétaire retire le rôle admin à un compte pendant qu'une autre écriture de ce compte passe (un nom corrigé par
 * un autre propriétaire, un mot de passe réinitialisé par le compte lui-même) : la réponse dit « member », la base
 * dit « admin ».
 *
 * L'essai monte saas-kit sur ce magasin (Express 5, vraies requêtes HTTP, PostgreSQL en mémoire). Chaque requête à la
 * base attend 2 ms, comme un aller-retour vers un vrai serveur : sans cela, une base en mémoire répondrait d'un seul
 * trait et masquerait la course.
 *
 * Rejouer : pnpm --filter @astratra/store-postgres exec jest __tests__/attaque-mise-a-jour-perdue.test.js
 */
const { newDb } = require('pg-mem');
const { createSaasApp } = require('@astratra/saas-kit');
const { createPostgresUsersStore } = require('../src');

function baseLente() {
  const db = newDb();
  db.public.registerFunction({ name: 'current_database', returns: 'text', implementation: () => 'astratra_test' });
  const { Pool } = db.adapters.createPg();
  const pool = new Pool();
  const requete = pool.query.bind(pool);
  pool.query = async (...args) => { await new Promise((resolve) => setTimeout(resolve, 2)); return requete(...args); };
  return pool;
}

async function monter() {
  const usersStore = createPostgresUsersStore({ pool: baseLente() });
  const owner = await usersStore.create({ email: 'owner@example.test', role: 'owner', password: 'mot-de-passe' });
  const bob = await usersStore.create({ email: 'bob@example.test', role: 'admin', password: 'mot-de-passe', name: 'Bob' });
  const app = createSaasApp({
    jwtSecret: 'secret-des-essais-du-magasin', usersStore, notify: async () => ({ sent: true }),
    verifyPassword: async (user, password) => user.password === password,
    writableUserFields: ['email', 'role', 'name']
  });
  const serveur = await new Promise((resolve) => { const s = app.listen(0, '127.0.0.1', () => resolve(s)); });
  const base = `http://127.0.0.1:${serveur.address().port}`;
  const appel = async (method, chemin, { token, body } = {}) => {
    const r = await globalThis.fetch(base + chemin, { method, headers: { ...(token ? { authorization: `Bearer ${token}` } : {}), ...(body ? { 'content-type': 'application/json' } : {}) }, body: body ? JSON.stringify(body) : undefined });
    return { status: r.status, body: await r.json() };
  };
  const jeton = (await appel('POST', '/auth/login', { body: { email: 'owner@example.test', password: 'mot-de-passe' } })).body.data.token;
  return { appel, jeton, bob, owner, usersStore, fermer: () => new Promise((resolve) => serveur.close(resolve)) };
}

test('retirer un rôle et corriger un nom en même temps : les deux changements sont gardés', async () => {
  const s = await monter();
  try {
    const [role, nom] = await Promise.all([
      s.appel('PATCH', `/users/${s.bob.id}`, { token: s.jeton, body: { role: 'member' } }),
      s.appel('PATCH', `/users/${s.bob.id}`, { token: s.jeton, body: { name: 'Robert' } })
    ]);
    expect([role.status, nom.status]).toEqual([200, 200]);
    const enBase = await s.usersStore.findById(s.bob.id);
    expect({ role: enBase.role, name: enBase.name }).toEqual({ role: 'member', name: 'Robert' });
  } finally {
    await s.fermer();
  }
});

test('dix écritures simultanées de champs différents du même compte : aucune n’est perdue', async () => {
  const s = await monter();
  try {
    /* Des valeurs non nulles : la base en mémoire des essais tient 0, false et '' pour absents quand elle compare
       deux JSON (défaut de l'émulateur, pas de PostgreSQL). */
    await Promise.all(Array.from({ length: 10 }, (_, i) => s.usersStore.update(s.bob.id, { [`champ${i}`]: `valeur-${i}` })));
    const enBase = await s.usersStore.findById(s.bob.id);
    expect(Array.from({ length: 10 }, (_, i) => enBase[`champ${i}`])).toEqual(Array.from({ length: 10 }, (_, i) => `valeur-${i}`));
    expect(enBase.role).toBe('admin');
  } finally {
    await s.fermer();
  }
});

test('négatifs : une écriture seule, un compte inconnu, une adresse déjà prise', async () => {
  const s = await monter();
  try {
    expect((await s.usersStore.update(s.bob.id, { name: 'Bobby', email: 'BOB@Example.test ' })).name).toBe('Bobby');
    expect((await s.usersStore.findById(s.bob.id)).email).toBe('bob@example.test');
    expect(await s.usersStore.update('00000000-0000-4000-8000-000000000000', { name: 'x' })).toBeNull();
    expect(await s.usersStore.update('pas-un-identifiant', { name: 'x' })).toBeNull();
    await expect(s.usersStore.update(s.bob.id, { email: 'owner@example.test' })).rejects.toBeTruthy();
    /* L'identifiant ne se change pas par une mise à jour. */
    expect((await s.usersStore.update(s.bob.id, { id: s.owner.id, name: 'Encore Bob' })).id).toBe(s.bob.id);
  } finally {
    await s.fermer();
  }
});
