/*
 * Attaque : une application qui donne sa propre vérification de session (`verifySession`, « le compte existe-t-il
 * encore ? ») perd, sans le savoir, toute la révocation des jetons d'accès.
 *
 * Le middleware d'authentification ne dérivait la vérification du magasin de révocation que si aucune
 * `verifySession` n'était donnée : avec la sienne, le magasin n'était plus jamais lu. Or saas-kit y écrit à chaque
 * déconnexion, « déconnecter partout », réinitialisation du mot de passe et changement de rôle. Toutes ces routes
 * répondaient « succès », et le jeton volé ouvrait toujours le compte jusqu'à son expiration.
 *
 * Rejouer : pnpm --filter @astratra/saas-kit exec node --test __tests__/attaque-verification-session.test.js
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const { createSaasApp } = require('../src');
const { TEST_PASSWORD, verifyTestPassword } = require('./fixtures');
const { demarrer, requete, baseSqlite, magasinComptesSqlite } = require('./attaque-outils');

async function application({ verifySession } = {}) {
  const db = baseSqlite();
  const usersStore = magasinComptesSqlite(db, [
    { email: 'owner@example.test', role: 'owner' },
    { email: 'bob@example.test', role: 'admin' }
  ]);
  const app = createSaasApp({
    jwtSecret: 'secret-des-essais-de-verification-de-session',
    usersStore,
    verifyPassword: verifyTestPassword,
    notify: async () => ({ sent: true }),
    /* La vérification de l'application : le compte existe encore. */
    verifySession: verifySession || (async (decoded) => Boolean(await usersStore.findById(decoded.id)))
  });
  const serveur = await demarrer(app);
  const connexion = async (email) => (await requete(serveur.base, 'POST', '/auth/login', { body: { email, password: TEST_PASSWORD } })).body.data.token;
  return { ...serveur, connexion };
}

const uneSecondePlusTard = () => new Promise((resolve) => setTimeout(resolve, 1100));

test('avec la vérification de session de l’application, se déconnecter ferme quand même le jeton', async () => {
  const { base, fermer, connexion } = await application();
  try {
    const vole = await connexion('bob@example.test');
    assert.equal((await requete(base, 'GET', '/auth/me', { token: vole })).status, 200);
    assert.equal((await requete(base, 'POST', '/auth/logout', { token: vole })).status, 200);
    assert.equal((await requete(base, 'GET', '/auth/me', { token: vole })).status, 401, 'le jeton déconnecté ouvre encore le compte');
  } finally {
    await fermer();
  }
});

test('avec la vérification de session de l’application, « déconnecter partout » et un rôle retiré ferment les jetons', async () => {
  const { base, fermer, connexion } = await application();
  try {
    const vole = await connexion('bob@example.test');
    const autre = await connexion('bob@example.test');
    await uneSecondePlusTard();
    assert.equal((await requete(base, 'POST', '/auth/logout-all', { token: autre })).status, 200);
    assert.equal((await requete(base, 'GET', '/auth/me', { token: vole })).status, 401, '« déconnecter partout » laisse le jeton volé ouvert');

    await uneSecondePlusTard();
    const bob = await connexion('bob@example.test');
    const owner = await connexion('owner@example.test');
    await uneSecondePlusTard();
    assert.equal((await requete(base, 'PATCH', '/users/2', { token: owner, body: { role: 'member' } })).status, 200);
    assert.equal((await requete(base, 'GET', '/users', { token: bob })).status, 401, 'l’admin rétrogradé garde son jeton d’admin');
  } finally {
    await fermer();
  }
});

test('négatifs : la vérification de l’application compte toujours, et un jeton non révoqué passe', async () => {
  let refuser = false;
  const { base, fermer, connexion } = await application({ verifySession: async () => !refuser });
  try {
    const jeton = await connexion('bob@example.test');
    assert.equal((await requete(base, 'GET', '/auth/me', { token: jeton })).status, 200);
    refuser = true;
    assert.equal((await requete(base, 'GET', '/auth/me', { token: jeton })).status, 401);
    refuser = false;
    assert.equal((await requete(base, 'GET', '/auth/me', { token: jeton })).status, 200);
  } finally {
    await fermer();
  }
});
