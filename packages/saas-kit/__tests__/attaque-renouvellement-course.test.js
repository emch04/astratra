/*
 * Attaque : le même jeton de renouvellement présenté deux fois EN MÊME TEMPS.
 *
 * Un jeton de renouvellement volé et rejoué doit tuer toute la famille (voir refreshTokens.js). Mais si le voleur
 * l'envoie au même instant que le client légitime, les deux requêtes lisaient la ligne avant que l'une ne la marque
 * consommée : chacune recevait alors un jeton neuf et valide, et le rejeu n'était jamais vu.
 *
 * Rejouer : pnpm --filter @astratra/saas-kit exec node --test __tests__/attaque-renouvellement-course.test.js
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const { createSaasApp } = require('../src');
const { createMemoryRefreshTokenStore } = require('@astratra/security');
const { TEST_PASSWORD, verifyTestPassword } = require('./fixtures');
const { demarrer, requete, baseSqlite, magasinComptesSqlite, magasinRenouvellementSqlite } = require('./attaque-outils');

async function application(magasinRenouvellement) {
  const db = baseSqlite();
  const app = createSaasApp({
    jwtSecret: 'secret-des-essais-de-renouvellement',
    usersStore: magasinComptesSqlite(db, [{ email: 'alice@example.test', role: 'member' }]),
    verifyPassword: verifyTestPassword,
    notify: async () => ({ sent: true }),
    refreshTokens: { enabled: true, store: magasinRenouvellement(db) }
  });
  const serveur = await demarrer(app);
  const connexion = await requete(serveur.base, 'POST', '/auth/login', { body: { email: 'alice@example.test', password: TEST_PASSWORD } });
  assert.equal(connexion.status, 200);
  return { ...serveur, refreshToken: connexion.body.data.refreshToken };
}

const magasins = {
  'SQLite (UPDATE … WHERE consumedAt IS NULL)': magasinRenouvellementSqlite,
  'mémoire (celui du paquet)': () => createMemoryRefreshTokenStore(),
  /* Un magasin écrit avant cette correction : markConsumed ne rend rien. Dans un même processus, la course doit
     être fermée quand même. */
  'SQLite à l’ancien contrat (markConsumed ne rend rien)': (db) => {
    const interne = magasinRenouvellementSqlite(db);
    return { ...interne, markConsumed: async (id, at) => { await interne.markConsumed(id, at); } };
  }
};

for (const [nom, magasin] of Object.entries(magasins)) {
  test(`deux /auth/refresh simultanés avec le même jeton : un seul reçoit un jeton neuf — ${nom}`, async () => {
    const { base, fermer, refreshToken } = await application(magasin);
    try {
      const reponses = await Promise.all([1, 2, 3].map(() => requete(base, 'POST', '/auth/refresh', { body: { refreshToken } })));
      const reussies = reponses.filter((r) => r.status === 200);
      assert.equal(reussies.length, 1, `jetons neufs délivrés pour un seul jeton présenté : ${reussies.length}`);
      for (const r of reponses.filter((r) => r.status !== 200)) assert.equal(r.status, 401);

      /* Le rejeu a été vu : toute la famille est révoquée, y compris le jeton que la requête gagnante a reçu. */
      const suite = await requete(base, 'POST', '/auth/refresh', { body: { refreshToken: reussies[0].body.data.refreshToken } });
      assert.equal(suite.status, 401);
    } finally {
      await fermer();
    }
  });
}

test('sans course, la rotation ordinaire marche toujours : chaque jeton sert une fois, en chaîne', async () => {
  const { base, fermer, refreshToken } = await application(magasinRenouvellementSqlite);
  try {
    let courant = refreshToken;
    for (let i = 0; i < 3; i++) {
      const r = await requete(base, 'POST', '/auth/refresh', { body: { refreshToken: courant } });
      assert.equal(r.status, 200);
      assert.notEqual(r.body.data.refreshToken, courant);
      courant = r.body.data.refreshToken;
    }
    /* Deux jetons DIFFÉRENTS de deux connexions distinctes, en même temps : aucun ne gêne l'autre. */
    const autre = await requete(base, 'POST', '/auth/login', { body: { email: 'alice@example.test', password: TEST_PASSWORD } });
    const [a, b] = await Promise.all([
      requete(base, 'POST', '/auth/refresh', { body: { refreshToken: courant } }),
      requete(base, 'POST', '/auth/refresh', { body: { refreshToken: autre.body.data.refreshToken } })
    ]);
    assert.equal(a.status, 200);
    assert.equal(b.status, 200);
  } finally {
    await fermer();
  }
});

test('un jeton rejoué APRÈS coup reste refusé et tue la famille (comportement déjà en place, gardé)', async () => {
  const { base, fermer, refreshToken } = await application(magasinRenouvellementSqlite);
  try {
    const premier = await requete(base, 'POST', '/auth/refresh', { body: { refreshToken } });
    assert.equal(premier.status, 200);
    const rejeu = await requete(base, 'POST', '/auth/refresh', { body: { refreshToken } });
    assert.equal(rejeu.status, 401);
    const legitime = await requete(base, 'POST', '/auth/refresh', { body: { refreshToken: premier.body.data.refreshToken } });
    assert.equal(legitime.status, 401);
  } finally {
    await fermer();
  }
});

test('deux serveurs sur la même base, le même jeton présenté aux deux en même temps : au plus un jeton neuf, et la session est finie', async () => {
  const db = baseSqlite();
  const comptes = magasinComptesSqlite(db, [{ email: 'alice@example.test', role: 'member' }]);
  const magasin = magasinRenouvellementSqlite(db);
  const options = {
    jwtSecret: 'secret-des-essais-de-renouvellement',
    usersStore: comptes,
    verifyPassword: verifyTestPassword,
    notify: async () => ({ sent: true }),
    refreshTokens: { enabled: true, store: magasin }
  };
  const a = await demarrer(createSaasApp(options));
  const b = await demarrer(createSaasApp(options));
  try {
    const connexion = await requete(a.base, 'POST', '/auth/login', { body: { email: 'alice@example.test', password: TEST_PASSWORD } });
    const { refreshToken } = connexion.body.data;
    const reponses = await Promise.all([a, b, a, b].map((s) => requete(s.base, 'POST', '/auth/refresh', { body: { refreshToken } })));
    /* Un rejeu tue la session : le premier servi est refusé tout de suite, ou ne tient qu'un jeton déjà mort. */
    const servis = reponses.filter((r) => r.status === 200);
    assert.ok(servis.length <= 1);
    for (const servi of servis) {
      const suite = await requete(b.base, 'POST', '/auth/refresh', { body: { refreshToken: servi.body.data.refreshToken } });
      assert.equal(suite.status, 401);
    }
  } finally {
    await a.fermer();
    await b.fermer();
  }
});
