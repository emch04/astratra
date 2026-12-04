/*
 * Attaque : le voleur d'une session garde la main après la réinitialisation du mot de passe.
 *
 * Réinitialiser son mot de passe doit fermer toutes les sessions (c'est souvent ainsi qu'on reprend un compte volé).
 * Le magasin de révocation rangeait la personne sous l'identifiant tel qu'il lui était donné : la réinitialisation
 * le donne en texte ("1"), le jeton le porte tel que la base l'a rendu (1, une table SQL ordinaire). Le jeton du
 * voleur n'était donc jamais trouvé révoqué.
 *
 * Rejouer : pnpm --filter @astratra/saas-kit exec node --test __tests__/attaque-revocation-identifiants.test.js
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const { createSaasApp } = require('../src');
const { hashPassword, verifyPasswordHash, createMemoryRevocationStore } = require('@astratra/security');
const { TEST_PASSWORD, verifyTestPassword } = require('./fixtures');
const { demarrer, requete, baseSqlite, magasinComptesSqlite, magasinReinitialisationSqlite } = require('./attaque-outils');

async function application(options = {}) {
  const db = baseSqlite();
  const liens = [];
  const app = createSaasApp({
    jwtSecret: 'secret-des-essais-de-revocation',
    usersStore: magasinComptesSqlite(db, [{ email: 'alice@example.test', role: 'member' }]),
    verifyPassword: async (user, password) => (user.password ? verifyPasswordHash(password, user.password) : verifyTestPassword(user, password)),
    hashPassword,
    notify: async () => ({ sent: true }),
    passwordReset: { send: ({ token }) => { liens.push(token); }, store: magasinReinitialisationSqlite(db) },
    ...options
  });
  const serveur = await demarrer(app);
  return { ...serveur, liens };
}

const seConnecter = async (base, password = TEST_PASSWORD) => {
  const r = await requete(base, 'POST', '/auth/login', { body: { email: 'alice@example.test', password } });
  assert.equal(r.status, 200);
  return r.body.data.token;
};

const attendreLien = async (liens) => {
  for (let i = 0; i < 100 && liens.length === 0; i++) await new Promise((resolve) => setTimeout(resolve, 5));
  assert.equal(liens.length, 1);
  return liens[0];
};

test('après la réinitialisation du mot de passe, le jeton du voleur (identifiant entier) est refusé', async () => {
  const { base, fermer, liens } = await application();
  try {
    const jetonVole = await seConnecter(base);
    assert.equal((await requete(base, 'GET', '/auth/me', { token: jetonVole })).body.data.id, 1, 'la base rend un identifiant entier');

    await new Promise((resolve) => setTimeout(resolve, 1100)); // la réinitialisation vient au moins une seconde après
    assert.equal((await requete(base, 'POST', '/auth/forgot-password', { body: { email: 'alice@example.test' } })).status, 200);
    const lien = await attendreLien(liens);
    assert.equal((await requete(base, 'POST', '/auth/reset-password', { body: { token: lien, password: 'nouveau-mot-de-passe-solide' } })).status, 200);

    const apres = await requete(base, 'GET', '/auth/me', { token: jetonVole });
    assert.equal(apres.status, 401, 'le jeton émis avant la réinitialisation ouvre encore le compte');

    /* La personne, elle, se reconnecte avec son nouveau mot de passe (une seconde plus tard : « iat » est compté en
       secondes, un jeton de la même seconde que la réinitialisation est tenu pour antérieur). */
    await new Promise((resolve) => setTimeout(resolve, 1100));
    const neuf = await seConnecter(base, 'nouveau-mot-de-passe-solide');
    assert.equal((await requete(base, 'GET', '/auth/me', { token: neuf })).status, 200);
  } finally {
    await fermer();
  }
});

test('« déconnecter partout » avec un identifiant entier ferme aussi les autres sessions (déjà vrai, gardé)', async () => {
  const { base, fermer } = await application();
  try {
    const autreAppareil = await seConnecter(base);
    const ici = await seConnecter(base);
    assert.equal((await requete(base, 'POST', '/auth/logout-all', { token: ici })).status, 200);
    assert.equal((await requete(base, 'GET', '/auth/me', { token: autreAppareil })).status, 401);
  } finally {
    await fermer();
  }
});

test('le magasin de révocation range une personne sous un seul nom, qu’on la donne en texte ou en nombre', async () => {
  const magasin = createMemoryRevocationStore();
  await magasin.revokeAllForUser('42', 10_000);
  assert.equal(await magasin.isRevokedForUser(42, 5), true);
  await magasin.revokeAllForUser(7, 10_000);
  assert.equal(await magasin.isRevokedForUser('7', 5), true);
  /* Négatifs : une autre personne, ou un jeton émis après, ne sont pas révoqués. */
  assert.equal(await magasin.isRevokedForUser(43, 5), false);
  assert.equal(await magasin.isRevokedForUser(42, 11), false);
  /* L'identifiant 0 existe dans certaines bases : il se révoque aussi. */
  await magasin.revokeAllForUser(0, 10_000);
  assert.equal(await magasin.isRevokedForUser('0', 5), true);
});
