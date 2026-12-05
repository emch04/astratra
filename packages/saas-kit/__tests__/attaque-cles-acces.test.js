/*
 * Attaques sur les clés d'accès (WebAuthn) par les routes /auth/webauthn/*.
 *
 * Constat : un compte enregistrait une clé portant l'identifiant de la clé d'un AUTRE compte. L'attestation « none »
 * ne prouve rien de l'appareil : n'importe qui fabrique une réponse d'enregistrement avec l'identifiant de son choix et
 * sa propre clé publique. Le magasin rangeait alors la clé par identifiant en écrasant celle de la victime, dont la clé
 * d'accès ne marchait plus (« credential does not belong to this user »). La spécification (WebAuthn niveau 3, 7.1,
 * étape 26) demande de refuser un identifiant déjà enregistré, pour n'importe quel compte.
 *
 * Vérifié sain au passage : une réponse rejouée, une réponse d'un compte présentée par un autre, une réponse sans le
 * bon défi.
 *
 * Rejouer : pnpm --filter @astratra/saas-kit exec node --test __tests__/attaque-cles-acces.test.js
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const { createSaasApp, createMemoryUsersStore } = require('../src');
const { createMemoryWebauthnStore } = require('@astratra/security');
const { TEST_PASSWORD, testUser, verifyTestPassword } = require('./fixtures');
const { demarrer, requete, authentificateur, sansBlocageDuPareFeu } = require('./attaque-outils');

const ORIGINE = 'http://localhost:3000';

async function application() {
  const app = createSaasApp({
    jwtSecret: 'secret-des-essais-de-cles',
    usersStore: createMemoryUsersStore({ users: [testUser('alice', 'alice@example.test', 'member'), testUser('mallory', 'mallory@example.test', 'member')] }),
    verifyPassword: verifyTestPassword,
    notify: async () => ({ sent: true }),
    webauthnStore: createMemoryWebauthnStore(),
    webauthn: { allowedOrigins: [ORIGINE], recoveryCodeSecret: 'secret-des-codes-de-secours' }
  });
  const serveur = await demarrer(app);
  const jeton = async (email) => (await requete(serveur.base, 'POST', '/auth/login', { body: { email, password: TEST_PASSWORD } })).body.data.token;
  const appel = (token, chemin, body) => requete(serveur.base, 'POST', `/auth/webauthn/${chemin}`, { token, body, headers: { origin: ORIGINE } });
  const enregistrer = (token, cle) => sansBlocageDuPareFeu(async () => {
    const options = await appel(token, 'register/options', {});
    assert.equal(options.status, 200);
    return appel(token, 'register/verify', { response: cle.enregistrer(options.body.data), deviceName: 'téléphone' });
  });
  const authentifier = (token, cle) => sansBlocageDuPareFeu(async () => {
    const options = await appel(token, 'authenticate/options', {});
    if (options.status !== 200) return options;
    return appel(token, 'authenticate/verify', { response: cle.signer(options.body.data) });
  });
  return { ...serveur, alice: await jeton('alice@example.test'), mallory: await jeton('mallory@example.test'), appel, enregistrer, authentifier };
}

test('un compte ne peut pas enregistrer une clé portant l’identifiant de la clé d’un autre compte', async () => {
  const s = await application();
  try {
    const cleAlice = authentificateur();
    assert.equal((await s.enregistrer(s.alice, cleAlice)).status, 200);
    assert.equal((await s.authentifier(s.alice, cleAlice)).status, 200);

    /* Mallory fabrique une clé à elle, sous l'identifiant de celle d'Alice. */
    const usurpee = authentificateur({ credentialId: cleAlice.credentialId });
    const tentative = await s.enregistrer(s.mallory, usurpee);
    assert.equal(tentative.status, 400, `enregistrement accepté (${tentative.status}) d'un identifiant déjà pris par un autre compte`);

    /* La clé d'Alice marche toujours, celle de Mallory n'ouvre rien. */
    assert.equal((await s.authentifier(s.alice, cleAlice)).status, 200);
    assert.notEqual((await s.authentifier(s.mallory, usurpee)).status, 200);
  } finally {
    await s.fermer();
  }
});

test('la même clé enregistrée deux fois par le même compte est refusée aussi ; une autre clé passe', async () => {
  const s = await application();
  try {
    const cle = authentificateur();
    assert.equal((await s.enregistrer(s.alice, cle)).status, 200);
    assert.equal((await s.enregistrer(s.alice, cle)).status, 400);
    assert.equal((await s.enregistrer(s.alice, authentificateur())).status, 200);
    assert.equal((await s.enregistrer(s.mallory, authentificateur())).status, 200);
  } finally {
    await s.fermer();
  }
});

test('vérifié sain : réponse rejouée, réponse d’un autre compte, défi d’une autre cérémonie', async () => {
  const s = await application();
  try {
    const cleAlice = authentificateur();
    const cleMallory = authentificateur();
    await s.enregistrer(s.alice, cleAlice);
    await s.enregistrer(s.mallory, cleMallory);

    /* Rejouée : la même réponse présentée deux fois ; le défi est consommé à la première. */
    let reponse;
    const premiere = await sansBlocageDuPareFeu(async () => {
      const options = await s.appel(s.alice, 'authenticate/options', {});
      reponse = cleAlice.signer(options.body.data);
      return s.appel(s.alice, 'authenticate/verify', { response: reponse });
    });
    assert.equal(premiere.status, 200);
    assert.equal((await s.appel(s.alice, 'authenticate/verify', { response: reponse })).status, 400);

    /* Échangée : Mallory demande un défi, Alice le signe ; Mallory présente la réponse d'Alice. */
    const echangee = await sansBlocageDuPareFeu(async () => {
      const defiMallory = await s.appel(s.mallory, 'authenticate/options', {});
      return s.appel(s.mallory, 'authenticate/verify', { response: cleAlice.signer(defiMallory.body.data) });
    });
    assert.equal(echangee.status, 401);

    /* Défi d'une autre cérémonie : une réponse signée sur un défi inventé. */
    const inventee = await sansBlocageDuPareFeu(async () => {
      await s.appel(s.alice, 'authenticate/options', {});
      return s.appel(s.alice, 'authenticate/verify', { response: cleAlice.signer({ challenge: 'defi-invente' }) });
    });
    assert.ok([400, 401, 500].includes(inventee.status) && inventee.status !== 200, `défi inventé : ${inventee.status}`);
  } finally {
    await s.fermer();
  }
});
