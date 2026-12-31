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
    usersStore: { ...usersStore, async findById(id) { const u = await usersStore.findById(id); await passer('refresh'); return u; } },
    verifyPassword: async (user, password) => { const bon = await verifyTestPassword(user, password); await passer('login'); return bon; },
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
  return { serveur, poster, retenir, reinitialiser };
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
