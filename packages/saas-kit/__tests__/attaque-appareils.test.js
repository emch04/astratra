/*
 * Attaque : prendre la fiche d'appareil (le téléphone qui reçoit les notifications) d'un autre compte.
 *
 * Les routes des appareils lisent et suppriment seulement les fiches de la personne connectée : un identifiant
 * d'installation se devine (le code le dit). Mais l'enregistrement (POST /notifications/devices) écrivait par-dessus
 * la fiche existante, quel qu'en soit le propriétaire : présenter l'identifiant d'installation d'une victime avec son
 * propre jeton de notification rattachait le téléphone de la victime à l'attaquant. La victime ne recevait plus rien.
 *
 * Rejouer : pnpm --filter @astratra/saas-kit exec node --test __tests__/attaque-appareils.test.js
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const { createSaasApp, createMemoryUsersStore } = require('../src');
const { TEST_PASSWORD, testUser, verifyTestPassword } = require('./fixtures');
const { demarrer, requete } = require('./attaque-outils');

async function application() {
  const envois = [];
  const app = createSaasApp({
    jwtSecret: 'secret-des-essais-d-appareils',
    usersStore: createMemoryUsersStore({ users: [testUser('alice', 'alice@example.test', 'member'), testUser('mallory', 'mallory@example.test', 'member')] }),
    verifyPassword: verifyTestPassword,
    notify: async (userId, notification) => { envois.push({ userId, notification }); return { sent: true }; }
  });
  const serveur = await demarrer(app);
  const jeton = async (email) => (await requete(serveur.base, 'POST', '/auth/login', { body: { email, password: TEST_PASSWORD } })).body.data.token;
  return { ...serveur, alice: await jeton('alice@example.test'), mallory: await jeton('mallory@example.test') };
}

test('un compte ne rattache pas à lui le téléphone d’un autre en reprenant son identifiant d’installation', async () => {
  const { base, fermer, alice, mallory } = await application();
  try {
    assert.equal((await requete(base, 'POST', '/notifications/devices', { token: alice, body: { installationId: 'installation-alice', pushToken: 'jeton-push-alice' } })).status, 200);

    const prise = await requete(base, 'POST', '/notifications/devices', { token: mallory, body: { installationId: 'installation-alice', pushToken: 'jeton-push-mallory' } });
    assert.notEqual(prise.status, 200, 'la fiche du téléphone d’Alice a été rattachée au compte de Mallory');

    const chezAlice = await requete(base, 'GET', '/notifications/devices', { token: alice });
    assert.equal(chezAlice.body.data.length, 1);
    assert.equal(chezAlice.body.data[0].pushToken, 'jeton-push-alice');
    assert.deepEqual((await requete(base, 'GET', '/notifications/devices', { token: mallory })).body.data, []);
  } finally {
    await fermer();
  }
});

test('négatifs : le même téléphone change de compte (même jeton de notification) ; son propriétaire le met à jour', async () => {
  const { base, fermer, alice, mallory } = await application();
  try {
    await requete(base, 'POST', '/notifications/devices', { token: alice, body: { installationId: 'tablette', pushToken: 'jeton-tablette' } });
    /* Alice met à jour sa fiche (le jeton de notification a tourné) : accepté. */
    assert.equal((await requete(base, 'POST', '/notifications/devices', { token: alice, body: { installationId: 'tablette', pushToken: 'jeton-tablette-2' } })).status, 200);
    /* Une autre personne se connecte sur la même tablette : l'application présente le même jeton de notification,
       celui que seul l'appareil connaît. La fiche change de compte. */
    assert.equal((await requete(base, 'POST', '/notifications/devices', { token: mallory, body: { installationId: 'tablette', pushToken: 'jeton-tablette-2' } })).status, 200);
    assert.deepEqual((await requete(base, 'GET', '/notifications/devices', { token: alice })).body.data, []);
    assert.equal((await requete(base, 'GET', '/notifications/devices', { token: mallory })).body.data.length, 1);
    /* Un identifiant neuf s'enregistre toujours. */
    assert.equal((await requete(base, 'POST', '/notifications/devices', { token: alice, body: { installationId: 'telephone', pushToken: 'jeton-telephone' } })).status, 200);
  } finally {
    await fermer();
  }
});
