/*
 * Attaque : les réponses qui portent des données de compte restent dans un cache.
 *
 * GET /auth/me (le compte connecté), GET /users (tous les comptes) et GET /settings (les réglages) répondaient sans
 * « Cache-Control: no-store ». Un cache partagé (proxy d'entreprise, CDN mal réglé) ou le cache du navigateur d'un
 * poste partagé pouvait garder la réponse et la rendre à la personne suivante, après la déconnexion.
 *
 * Rejouer : pnpm --filter @astratra/saas-kit exec node --test __tests__/attaque-cache.test.js
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const { createSaasApp, createMemoryUsersStore } = require('../src');
const { TEST_PASSWORD, testUser, verifyTestPassword } = require('./fixtures');
const { demarrer, requete } = require('./attaque-outils');

async function application() {
  const app = createSaasApp({
    jwtSecret: 'secret-des-essais-du-cache',
    usersStore: createMemoryUsersStore({ users: [testUser('owner', 'owner@example.test', 'owner'), testUser('alice', 'alice@example.test', 'member')] }),
    verifyPassword: verifyTestPassword,
    notify: async () => ({ sent: true }),
    refreshTokens: { enabled: true },
    extendRoutes: (app) => {
      app.get('/api/public', (req, res) => res.json({ success: true }));
    }
  });
  const serveur = await demarrer(app);
  const connexion = (email) => requete(serveur.base, 'POST', '/auth/login', { body: { email, password: TEST_PASSWORD } });
  return { ...serveur, connexion };
}

const sansStockage = (r) => /(^|,)\s*no-store\s*(,|$)/i.test(r.headers.get('cache-control') || '');

test('les réponses qui portent un compte, la liste des comptes ou les réglages interdisent leur mise en cache', async () => {
  const s = await application();
  try {
    const owner = (await s.connexion('owner@example.test')).body.data.token;
    const lues = {
      'GET /auth/me': await requete(s.base, 'GET', '/auth/me', { token: owner }),
      'GET /users': await requete(s.base, 'GET', '/users', { token: owner }),
      'GET /users/alice': await requete(s.base, 'GET', '/users/alice', { token: owner }),
      'GET /settings': await requete(s.base, 'GET', '/settings', { token: owner }),
      'GET /dashboard/summary': await requete(s.base, 'GET', '/dashboard/summary', { token: owner })
    };
    for (const [route, r] of Object.entries(lues)) assert.equal(r.status, 200, `${route} : ${r.status}`);
    const fautives = Object.entries(lues).filter(([, r]) => !sansStockage(r)).map(([route, r]) => `${route} (${r.headers.get('cache-control')})`);
    assert.deepEqual(fautives, [], `réponses sans « no-store » : ${fautives.join(', ')}`);
  } finally {
    await s.fermer();
  }
});

test('la connexion et le renouvellement, qui rendent des jetons, interdisent aussi leur mise en cache', async () => {
  const s = await application();
  try {
    const connexion = await s.connexion('alice@example.test');
    assert.equal(connexion.status, 200);
    assert.ok(sansStockage(connexion), `POST /auth/login : ${connexion.headers.get('cache-control')}`);
    const renouvele = await requete(s.base, 'POST', '/auth/refresh', { body: { refreshToken: connexion.body.data.refreshToken } });
    assert.equal(renouvele.status, 200);
    assert.ok(sansStockage(renouvele), `POST /auth/refresh : ${renouvele.headers.get('cache-control')}`);
    /* Un refus aussi : la réponse 401 d'une session finie ne doit pas être resservie à la place d'une bonne. */
    assert.ok(sansStockage(await requete(s.base, 'GET', '/auth/me')), 'GET /auth/me sans session');
  } finally {
    await s.fermer();
  }
});

test('négatif : une route publique de l’application garde la politique de cache qu’elle choisit', async () => {
  const s = await application();
  try {
    const r = await requete(s.base, 'GET', '/api/public');
    assert.equal(r.status, 200);
    assert.equal(r.headers.get('cache-control'), null);
  } finally {
    await s.fermer();
  }
});
