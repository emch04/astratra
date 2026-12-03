const test = require('node:test');
const assert = require('node:assert/strict');
const {
  generateJwtKeyPair,
  decodeJwt,
  createMemoryServerSessionStore,
  createServerSessions,
} = require('@astratra/security');
const { createSaasApp, createMemoryUsersStore } = require('../src');
const { testUsers, verifyTestPassword } = require('./fixtures');

/*
 * PQ2 : des jetons d'accès composites (ML-DSA-65-ES256) dans un projet en services. Un tel jeton fait environ 5 ko :
 * il ne tient pas dans un cookie (4 096 octets). Le navigateur et l'application ne gardent qu'un identifiant de session
 * court ; le jeton reste sur le serveur (serverSessions). Les autres services vérifient avec un jeu de clés publiques
 * (rotation sans coupure) et lisent la session par son empreinte.
 */

const base = (options) => createSaasApp({
  notify: async () => ({ queued: true }),
  usersStore: createMemoryUsersStore({ users: testUsers() }),
  verifyPassword: verifyTestPassword,
  loginRateLimit: { max: 1000 },
  apiRateLimit: { max: 1000 },
  ...options,
});

async function demarrer(app) {
  const serveur = await new Promise((ok) => {
    const s = app.listen(0, '127.0.0.1', () => ok(s));
  });
  return { adresse: `http://127.0.0.1:${serveur.address().port}`, fermer: () => new Promise((ok) => serveur.close(ok)) };
}

async function connexion(adresse) {
  const reponse = await fetch(`${adresse}/auth/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email: 'owner@example.test', password: 'password' }) });
  assert.equal(reponse.status, 200);
  const corps = await reponse.json();
  const cookie = reponse.headers.getSetCookie().find((c) => c.startsWith('astratra_session='));
  return { corps, cookie, valeur: cookie && cookie.split(';')[0].split('=')[1] };
}

const moi = (adresse, entetes) => fetch(`${adresse}/auth/me`, { headers: entetes });

test('jetons composites : le cookie et le « token » rendu ne portent que l’identifiant court ; le jeton composite reste sur le serveur', async () => {
  const cles = generateJwtKeyPair('ML-DSA-65-ES256');
  const store = createMemoryServerSessionStore();
  const { adresse, fermer } = await demarrer(base({ jwtSecret: cles.privateJwk, jwtAlgorithms: ['ML-DSA-65-ES256'], serverSessions: { store } }));
  try {
    const { corps, cookie, valeur } = await connexion(adresse);
    assert.match(corps.data.token, /^[0-9a-f]{64}$/);
    assert.equal(valeur, corps.data.token);
    assert.ok(cookie.length < 300, `le cookie entier fait ${cookie.length} octets`);
    // Le jeton gardé sur le serveur : composite, kid rempli, environ 5 ko.
    const jeton = await createServerSessions({ store }).resolve(valeur);
    const { header } = decodeJwt(jeton, { complete: true });
    assert.equal(header.alg, 'ML-DSA-65-ES256');
    assert.equal(header.kid, cles.publicJwk.kid);
    assert.ok(jeton.length > 4096, `le jeton fait ${jeton.length} octets`);
    // Le cookie, ou l'identifiant en Bearer (application), ouvrent la session.
    assert.equal((await moi(adresse, { cookie: `astratra_session=${valeur}` })).status, 200);
    assert.equal((await moi(adresse, { authorization: `Bearer ${valeur}` })).status, 200);
    // Un identifiant inventé : refusé.
    assert.equal((await moi(adresse, { cookie: `astratra_session=${'a'.repeat(64)}` })).status, 401);
  } finally {
    await fermer();
  }
});

test('la déconnexion ferme la session côté serveur : l’identifiant ne vaut plus rien', async () => {
  const cles = generateJwtKeyPair('ML-DSA-65-ES256');
  const store = createMemoryServerSessionStore();
  const { adresse, fermer } = await demarrer(base({ jwtSecret: cles.privateJwk, jwtAlgorithms: ['ML-DSA-65-ES256'], serverSessions: { store }, csrf: { skip: () => true } }));
  try {
    const { valeur } = await connexion(adresse);
    assert.equal(store.dump().length, 1);
    const sortie = await fetch(`${adresse}/auth/logout`, { method: 'POST', headers: { authorization: `Bearer ${valeur}` } });
    assert.equal(sortie.status, 200);
    assert.equal(store.dump().length, 0);
    assert.equal((await moi(adresse, { authorization: `Bearer ${valeur}` })).status, 401);
  } finally {
    await fermer();
  }
});

test('un jeton post-quantique sans session côté serveur est refusé à la création (il ne tiendrait pas dans le cookie)', () => {
  const cles = generateJwtKeyPair('ML-DSA-65-ES256');
  assert.throws(() => base({ jwtSecret: cles.privateJwk, jwtAlgorithms: ['ML-DSA-65-ES256'] }), /serverSessions/);
  assert.throws(() => base({ jwtSecret: generateJwtKeyPair('ML-DSA-65').privateJwk, jwtAlgorithms: ['ML-DSA-65'] }), /serverSessions/);
});

test("un autre service : il vérifie avec un jeu de clés publiques (rotation) et lit la session par son empreinte ; une clé révoquée est refusée", async () => {
  const ancienne = generateJwtKeyPair('ML-DSA-65-ES256');
  const nouvelle = generateJwtKeyPair('ML-DSA-65-ES256');
  const store = createMemoryServerSessionStore();
  const comptes = await demarrer(base({ jwtSecret: nouvelle.privateJwk, jwtAlgorithms: ['ML-DSA-65-ES256'], serverSessions: { store } }));
  // Le magasin du service des comptes, lu à distance : seulement par l'empreinte (find), jamais l'identifiant.
  const vues = [];
  const distant = { find: async (cle) => { vues.push(cle); return store.find(cle); }, save: async () => { throw new Error('lecture seule'); }, delete: async () => {} };
  const jeu = { keys: [nouvelle.publicJwk, ancienne.publicJwk] };
  const catalogue = await demarrer(base({ jwtSecret: nouvelle.publicJwk, jwtVerificationKeys: jeu, jwtAlgorithms: ['ML-DSA-65-ES256'], serverSessions: { store: distant } }));
  const revoque = await demarrer(base({ jwtSecret: nouvelle.publicJwk, jwtVerificationKeys: jeu, jwtRevokedKeyIds: [nouvelle.publicJwk.kid], jwtAlgorithms: ['ML-DSA-65-ES256'], serverSessions: { store: distant } }));
  const sansCle = await demarrer(base({ jwtSecret: ancienne.publicJwk, jwtVerificationKeys: { keys: [ancienne.publicJwk] }, jwtAlgorithms: ['ML-DSA-65-ES256'], serverSessions: { store: distant } }));
  try {
    const { valeur } = await connexion(comptes.adresse);
    assert.equal((await moi(catalogue.adresse, { cookie: `astratra_session=${valeur}` })).status, 200);
    assert.ok(vues.length > 0 && vues.every((cle) => /^[0-9a-f]{64}$/.test(cle) && cle !== valeur));
    assert.equal((await moi(revoque.adresse, { cookie: `astratra_session=${valeur}` })).status, 401);
    assert.equal((await moi(sansCle.adresse, { cookie: `astratra_session=${valeur}` })).status, 401);
  } finally {
    await Promise.all([comptes.fermer(), catalogue.fermer(), revoque.fermer(), sansCle.fermer()]);
  }
});

test('HS256 sans session côté serveur ne change pas : le jeton reste dans le cookie, comme avant', async () => {
  const { adresse, fermer } = await demarrer(base({ jwtSecret: 's'.repeat(40) }));
  try {
    const { corps, valeur } = await connexion(adresse);
    assert.equal(decodeJwt(corps.data.token, { complete: true }).header.alg, 'HS256');
    assert.equal(valeur, corps.data.token);
  } finally {
    await fermer();
  }
});
