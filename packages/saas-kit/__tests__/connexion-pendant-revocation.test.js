/*
 * Une porte qui se ferme pendant que quelqu'un la franchit : la connexion avec l'ANCIEN mot de passe (sa vérification
 * dure un dixième de seconde) ou un /auth/refresh, commencés avant la réinitialisation du mot de passe et finis après.
 * La session naissait après la révocation, donc vivante, avec un jeton de renouvellement de trente jours.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const { createSaasApp, createMemoryUsersStore } = require('../src');
const { TEST_PASSWORD, testUser, verifyTestPassword } = require('./fixtures');
const { demarrer, requete } = require('./attaque-outils');

const attendre = (ms) => new Promise((fini) => { setTimeout(fini, ms); });

async function monter() {
  const usersStore = createMemoryUsersStore({ users: [testUser('alice', 'alice@example.test', 'member')] });
  const etat = { porte: null, arrive: () => {}, lien: null };
  const passer = async (nom) => { if (etat.ou === nom) { etat.ou = null; etat.arrive(); await etat.porte; } };
  const app = createSaasApp({
    jwtSecret: 'secret-des-essais-de-session',
    usersStore: { ...usersStore, async findByEmail(email) { const u = await usersStore.findByEmail(email); await passer('lecture'); return u; }, async findById(id) { const u = await usersStore.findById(id); await passer('refresh'); return u; } },
    verifyPassword: async (user, password) => {
      const bon = user.password ? user.password === `neuf:${password}` : await verifyTestPassword(user, password);
      await passer('login');
      return bon;
    },
    hashPassword: async (p) => `neuf:${p}`,
    passwordReset: { send: async ({ token }) => { etat.lien = token; } },
    refreshTokens: { enabled: true },
    notify: async () => ({ sent: true })
  });
  const serveur = await demarrer(app);
  const poster = (chemin, body) => requete(serveur.base, 'POST', chemin, { body });
  const retenir = (ou) => {
    let ouvrir;
    etat.ou = ou;
    etat.porte = new Promise((ok) => { ouvrir = ok; });
    const enAttente = new Promise((ok) => { etat.arrive = ok; });
    return { enAttente, lacher: () => ouvrir() };
  };
  const reinitialiser = async () => {
    assert.equal((await poster('/auth/reset-password', { token: etat.lien, password: 'Nouveau-Mot-2026!' })).status, 200);
  };
  await poster('/auth/forgot-password', { email: 'alice@example.test' });
  await attendre(20);
  const toutDeconnecter = async (token) => { assert.equal((await requete(serveur.base, 'POST', '/auth/logout-all', { body: {}, token })).status, 200); };
  return { toutDeconnecter, serveur, poster, retenir, reinitialiser };
}

test('une connexion avec l’ancien mot de passe, finie après la réinitialisation, est refusée', async () => {
  const { serveur, poster, retenir, reinitialiser } = await monter();
  try {
    const { enAttente, lacher } = retenir('login');
    const vol = poster('/auth/login', { email: 'alice@example.test', password: TEST_PASSWORD });
    await enAttente;
    await reinitialiser();
    await attendre(1100);
    lacher();
    const reponse = await vol;
    assert.equal(reponse.status, 401);
    assert.doesNotMatch(JSON.stringify(reponse.body), /refreshToken/);
  } finally { await serveur.fermer(); }
});

test('un /auth/refresh fini après la réinitialisation ne rend pas de jeton d’accès', async () => {
  const { serveur, poster, retenir, reinitialiser } = await monter();
  try {
    const entree = await poster('/auth/login', { email: 'alice@example.test', password: TEST_PASSWORD });
    const corps = entree.body;
    const { enAttente, lacher } = retenir('refresh');
    const vol = poster('/auth/refresh', { refreshToken: corps.data.refreshToken });
    await enAttente;
    await reinitialiser();
    await attendre(1100);
    lacher();
    const reponse = await vol;
    assert.equal(reponse.status, 401);
    assert.doesNotMatch(JSON.stringify(reponse.body), /"token"/);
  } finally { await serveur.fermer(); }
});

/** Attend le début d'une seconde : la suite tient alors dans la même, où un jeton neuf passerait pour révoqué. */
const debutDeSeconde = () => attendre(1000 - (Date.now() % 1000) + 5);

test('juste après la réinitialisation, dans la même seconde, le nouveau mot de passe ouvre une session vivante', async () => {
  const { serveur, poster, reinitialiser } = await monter();
  try {
    await debutDeSeconde();
    await reinitialiser();
    const entree = await poster('/auth/login', { email: 'alice@example.test', password: 'Nouveau-Mot-2026!' });
    assert.equal(entree.status, 200, JSON.stringify(entree.body));
    const moi = await requete(serveur.base, 'GET', '/auth/me', { headers: { authorization: `Bearer ${entree.body.data.token}` } });
    assert.equal(moi.status, 200, JSON.stringify(moi.body));
  } finally { await serveur.fermer(); }
});

test('juste après la réinitialisation, dans la même seconde, l’ancien mot de passe reste refusé', async () => {
  const { serveur, poster, reinitialiser } = await monter();
  try {
    await debutDeSeconde();
    await reinitialiser();
    assert.equal((await poster('/auth/login', { email: 'alice@example.test', password: TEST_PASSWORD })).status, 401);
  } finally { await serveur.fermer(); }
});

test('une connexion commencée avec l’ancien mot de passe est refusée même si tout tient dans la même seconde', async () => {
  const { serveur, poster, retenir, reinitialiser } = await monter();
  try {
    await debutDeSeconde();
    const { enAttente, lacher } = retenir('login');
    const vol = poster('/auth/login', { email: 'alice@example.test', password: TEST_PASSWORD });
    await enAttente;
    await reinitialiser();
    lacher();
    assert.equal((await vol).status, 401);
  } finally { await serveur.fermer(); }
});

test('deux révocations dans la même seconde : l’ancien mot de passe, vérifié entre les deux, est refusé', async () => {
  const { serveur, poster, retenir, reinitialiser, toutDeconnecter } = await monter();
  try {
    const entree = await poster('/auth/login', { email: 'alice@example.test', password: TEST_PASSWORD });
    await debutDeSeconde();
    await toutDeconnecter(entree.body.data.token);
    const { enAttente, lacher } = retenir('login');
    const vol = poster('/auth/login', { email: 'alice@example.test', password: TEST_PASSWORD });
    await enAttente;
    await reinitialiser();
    lacher();
    assert.equal((await vol).status, 401);
  } finally { await serveur.fermer(); }
});
