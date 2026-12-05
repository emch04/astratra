/*
 * Attaque : un admin rétrogradé garde ses droits d'admin jusqu'à l'expiration de son jeton.
 *
 * Le rôle voyage dans le jeton d'accès, et les gardes (authorizeAdmin, authorizeRoles) le lisent là. Quand le
 * propriétaire retire le rôle admin à quelqu'un (PATCH /users/:id), le jeton déjà émis disait toujours « admin » :
 * pendant une heure (la durée par défaut), la personne écartée lisait la liste des comptes, changeait les réglages
 * et envoyait des notifications.
 *
 * Rejouer : pnpm --filter @astratra/saas-kit exec node --test __tests__/attaque-retrogradation.test.js
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const { createSaasApp } = require('../src');
const { authorizeRoles } = require('@astratra/security');
const { TEST_PASSWORD, verifyTestPassword } = require('./fixtures');
const { demarrer, requete, baseSqlite, magasinComptesSqlite, magasinRenouvellementSqlite } = require('./attaque-outils');

async function application() {
  const db = baseSqlite();
  const app = createSaasApp({
    jwtSecret: 'secret-des-essais-de-retrogradation',
    usersStore: magasinComptesSqlite(db, [
      { email: 'owner@example.test', role: 'owner' },
      { email: 'bob@example.test', role: 'admin' },
      { email: 'carol@example.test', role: 'member' }
    ]),
    verifyPassword: verifyTestPassword,
    notify: async () => ({ sent: true }),
    refreshTokens: { enabled: true, store: magasinRenouvellementSqlite(db) },
    /* Une route de l'application, gardée par le rôle du jeton. */
    extendRoutes: (app, { authMiddleware }) => {
      app.get('/api/rapports', authMiddleware, authorizeRoles('admin', 'owner'), (req, res) => res.json({ success: true }));
    }
  });
  const serveur = await demarrer(app);
  const connexion = async (email) => (await requete(serveur.base, 'POST', '/auth/login', { body: { email, password: TEST_PASSWORD } })).body.data;
  return { ...serveur, connexion };
}

test('retirer le rôle admin coupe tout de suite les droits d’admin du jeton déjà émis', async () => {
  const { base, fermer, connexion } = await application();
  try {
    const owner = (await connexion('owner@example.test')).token;
    const bob = await connexion('bob@example.test');
    assert.equal((await requete(base, 'PATCH', '/settings/theme', { token: bob.token, body: { value: 'clair' } })).status, 200);

    await new Promise((resolve) => setTimeout(resolve, 1100)); // la rétrogradation vient au moins une seconde après
    const retrograde = await requete(base, 'PATCH', '/users/2', { token: owner, body: { role: 'member' } });
    assert.equal(retrograde.status, 200);
    assert.equal(retrograde.body.data.role, 'member');

    const essais = {
      'PATCH /settings/theme': await requete(base, 'PATCH', '/settings/theme', { token: bob.token, body: { value: 'sombre' } }),
      'GET /users': await requete(base, 'GET', '/users', { token: bob.token }),
      'POST /notifications/send': await requete(base, 'POST', '/notifications/send', { token: bob.token, body: { userId: '3', title: 'x', message: 'y' } }),
      'GET /api/rapports': await requete(base, 'GET', '/api/rapports', { token: bob.token })
    };
    const passes = Object.entries(essais).filter(([, r]) => r.status === 200).map(([route]) => route);
    assert.deepEqual(passes, [], `le jeton de l'admin rétrogradé ouvre encore : ${passes.join(', ')}`);

    /* Bob reste un compte ordinaire : son jeton de renouvellement lui donne un jeton de « member ». */
    await new Promise((resolve) => setTimeout(resolve, 1100));
    const renouvele = await requete(base, 'POST', '/auth/refresh', { body: { refreshToken: bob.refreshToken } });
    if (renouvele.status === 200) {
      assert.equal(renouvele.body.data.user.role, 'member');
      assert.equal((await requete(base, 'GET', '/users', { token: renouvele.body.data.token })).status, 403);
    }
    const reconnecte = (await connexion('bob@example.test')).token;
    assert.equal((await requete(base, 'GET', '/auth/me', { token: reconnecte })).body.data.role, 'member');
    assert.equal((await requete(base, 'GET', '/users', { token: reconnecte })).status, 403);
  } finally {
    await fermer();
  }
});

test('négatifs : changer le nom d’un compte ne ferme pas ses sessions ; le propriétaire garde la main', async () => {
  const { base, fermer, connexion } = await application();
  try {
    const owner = (await connexion('owner@example.test')).token;
    const bob = (await connexion('bob@example.test')).token;
    assert.equal((await requete(base, 'PATCH', '/users/2', { token: owner, body: { name: 'Bob' } })).status, 200);
    assert.equal((await requete(base, 'GET', '/users', { token: bob })).status, 200);
    /* Même rôle réécrit à l'identique : rien ne change. */
    assert.equal((await requete(base, 'PATCH', '/users/2', { token: owner, body: { role: 'admin' } })).status, 200);
    assert.equal((await requete(base, 'GET', '/users', { token: bob })).status, 200);
    assert.equal((await requete(base, 'GET', '/users', { token: owner })).status, 200);
  } finally {
    await fermer();
  }
});
