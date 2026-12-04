/*
 * Attaque : une réponse de clé d'accès signée pour un autre défi, ou pour un autre site, fait tomber le serveur en 500.
 *
 * La bibliothèque de vérification lève une erreur ordinaire (sans code HTTP) dès que le défi, l'origine ou
 * l'identifiant du site ne sont pas ceux attendus. Le service la laissait passer : la route répondait 500, avec un
 * rapport d'erreur à chaque fois. N'importe quel compte connecté remplissait
 * ainsi les rapports d'erreur du serveur à volonté, et une attaque (réponse volée sur un autre site, défi rejoué) se
 * lisait comme une panne au lieu d'un refus. Attendu : 401 à la connexion, 400 à l'enregistrement, comme les autres
 * refus du service.
 *
 * Rejouer : pnpm --filter @astratra/saas-kit exec node --test __tests__/attaque-cles-acces-defi.test.js
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const { createSaasApp, createMemoryUsersStore } = require('../src');
const { createMemoryWebauthnStore } = require('@astratra/security');
const { TEST_PASSWORD, testUser, verifyTestPassword } = require('./fixtures');
const { demarrer, requete, authentificateur, sansBlocageDuPareFeu } = require('./attaque-outils');

const ORIGINE = 'http://localhost:3000';
const AUTRE_SITE = 'https://autre-site.example';

async function application() {
  const app = createSaasApp({
    jwtSecret: 'secret-des-essais-de-defi',
    usersStore: createMemoryUsersStore({ users: [testUser('alice', 'alice@example.test', 'member')] }),
    verifyPassword: verifyTestPassword,
    notify: async () => ({ sent: true }),
    webauthnStore: createMemoryWebauthnStore(),
    webauthn: { allowedOrigins: [ORIGINE], recoveryCodeSecret: 'secret-des-codes-de-secours' }
  });
  const serveur = await demarrer(app);
  const alice = (await requete(serveur.base, 'POST', '/auth/login', { body: { email: 'alice@example.test', password: TEST_PASSWORD } })).body.data.token;
  const appel = (chemin, body) => requete(serveur.base, 'POST', `/auth/webauthn/${chemin}`, { token: alice, body, headers: { origin: ORIGINE } });
  /* « fabriquer » reçoit les options du serveur et rend la réponse envoyée. */
  const enregistrer = (fabriquer) => sansBlocageDuPareFeu(async () => {
    const options = await appel('register/options', {});
    assert.equal(options.status, 200);
    return appel('register/verify', { response: fabriquer(options.body.data), deviceName: 'téléphone' });
  });
  const authentifier = (fabriquer) => sansBlocageDuPareFeu(async () => {
    const options = await appel('authenticate/options', {});
    assert.equal(options.status, 200);
    return appel('authenticate/verify', { response: fabriquer(options.body.data) });
  });
  return { ...serveur, enregistrer, authentifier };
}

const autreDefi = (options) => ({ ...options, challenge: Buffer.from('un-defi-que-le-serveur-n-a-pas-donne').toString('base64url') });

test('connexion : une réponse signée pour un autre défi, ou pour un autre site, est refusée en 401 (pas en 500)', async () => {
  const s = await application();
  try {
    const cle = authentificateur();
    assert.equal((await s.enregistrer((o) => cle.enregistrer(o))).status, 200);

    const defi = await s.authentifier((o) => cle.signer(autreDefi(o)));
    assert.equal(defi.status, 401, `réponse signée pour un autre défi : ${defi.status} ${JSON.stringify(defi.body.message)}`);
    assert.equal(defi.body.message, 'WebAuthn authentication verification failed.');

    const site = await s.authentifier((o) => cle.signer(o, { origine: AUTRE_SITE }));
    assert.equal(site.status, 401, `réponse signée sur un autre site : ${site.status} ${JSON.stringify(site.body.message)}`);

    const identifiantSite = authentificateur({ rpID: 'autre-site.example', credentialId: cle.credentialId });
    const rp = await s.authentifier((o) => ({ ...identifiantSite.signer(o), id: cle.id, rawId: cle.id }));
    assert.equal(rp.status, 401, `réponse signée pour un autre identifiant de site : ${rp.status}`);

    /* La clé n'est pas abîmée par ces refus. */
    assert.equal((await s.authentifier((o) => cle.signer(o))).status, 200);
  } finally {
    await s.fermer();
  }
});

test('enregistrement : une réponse signée pour un autre défi, ou pour un autre site, est refusée en 400 (pas en 500)', async () => {
  const s = await application();
  try {
    const defi = await s.enregistrer((o) => authentificateur().enregistrer(autreDefi(o)));
    assert.equal(defi.status, 400, `enregistrement signé pour un autre défi : ${defi.status} ${JSON.stringify(defi.body.message)}`);
    assert.equal(defi.body.message, 'WebAuthn registration verification failed.');

    const site = await s.enregistrer((o) => authentificateur().enregistrer(o, { origine: AUTRE_SITE }));
    assert.equal(site.status, 400, `enregistrement signé sur un autre site : ${site.status}`);

    const rp = await s.enregistrer((o) => authentificateur({ rpID: 'autre-site.example' }).enregistrer(o));
    assert.equal(rp.status, 400, `enregistrement pour un autre identifiant de site : ${rp.status}`);
  } finally {
    await s.fermer();
  }
});

test('une réponse absente ou mal formée est refusée (400 ou 401), jamais en 500', async () => {
  const s = await application();
  try {
    const cle = authentificateur();
    assert.equal((await s.enregistrer((o) => cle.enregistrer(o))).status, 200);

    for (const [nom, reponse] of [['absente', undefined], ['nulle', null], ['texte', 'x'], ['vide', {}], ['sans contenu', { id: cle.id, rawId: cle.id, type: 'public-key' }]]) {
      const e = await s.enregistrer(() => reponse);
      assert.equal(e.status, 400, `enregistrement, réponse ${nom} : ${e.status}`);
      const a = await s.authentifier(() => reponse);
      assert.ok([400, 401].includes(a.status), `connexion, réponse ${nom} : ${a.status}`);
    }
    /* Une signature d'une autre clé sous le même identifiant : 401. */
    const autre = authentificateur({ credentialId: cle.credentialId });
    assert.equal((await s.authentifier((o) => autre.signer(o))).status, 401);
  } finally {
    await s.fermer();
  }
});

test('négatifs : la bonne clé s’enregistre et se présente ; un défi ne sert qu’une fois', async () => {
  const s = await application();
  try {
    const cle = authentificateur();
    assert.equal((await s.enregistrer((o) => cle.enregistrer(o))).status, 200);
    let gardee;
    assert.equal((await s.authentifier((o) => (gardee = cle.signer(o)))).status, 200);
    /* La réponse d'hier, rejouée devant un défi neuf : refusée en 401. */
    assert.equal((await s.authentifier(() => gardee)).status, 401);
    assert.equal((await s.authentifier((o) => cle.signer(o))).status, 200);
  } finally {
    await s.fermer();
  }
});
