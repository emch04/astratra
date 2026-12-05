/*
 * Attaque : un jeton CSRF posé avant la connexion reste celui de la session.
 *
 * Le jeton CSRF (cookie « astratra_csrf », recopié dans l'en-tête x-csrf-token) n'était tiré que si le navigateur
 * n'en présentait aucun. Celui qui a pu poser ce cookie avant la connexion de la victime (un sous-domaine voisin, un
 * poste partagé, une page servie en clair sur le même domaine) connaissait donc le jeton de la session ouverte
 * ensuite : la protection CSRF ne le gênait plus. Une connexion doit toujours donner un jeton neuf.
 *
 * Rejouer : pnpm --filter @astratra/saas-kit exec node --test __tests__/attaque-csrf-connexion.test.js
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const { createSaasApp, createMemoryUsersStore } = require('../src');
const { TEST_PASSWORD, testUser, verifyTestPassword } = require('./fixtures');
const { demarrer, requete } = require('./attaque-outils');

async function application(options = {}) {
  const app = createSaasApp({
    jwtSecret: 'secret-des-essais-csrf',
    usersStore: createMemoryUsersStore({ users: [testUser('alice', 'alice@example.test', 'member')] }),
    verifyPassword: verifyTestPassword,
    notify: async () => ({ sent: true }),
    ...options
  });
  return demarrer(app);
}

/* Les cookies posés par une réponse, par nom. */
const cookiesPoses = (r) => Object.fromEntries(r.headers.getSetCookie().map((c) => {
  const [paire] = c.split(';');
  return [paire.slice(0, paire.indexOf('=')).trim(), paire.slice(paire.indexOf('=') + 1).trim()];
}));

const POSE = 'jeton-pose-par-l-attaquant-avant-la-connexion';

test('la connexion remplace un jeton CSRF déjà présent : celui posé par l’attaquant ne vaut plus rien', async () => {
  const s = await application();
  try {
    const connexion = await requete(s.base, 'POST', '/auth/login', {
      body: { email: 'alice@example.test', password: TEST_PASSWORD },
      cookie: `astratra_csrf=${POSE}`
    });
    assert.equal(connexion.status, 200);
    const poses = cookiesPoses(connexion);
    assert.ok(poses.astratra_csrf, 'la connexion ne donne aucun jeton CSRF neuf : celui d’avant la connexion reste en place');
    assert.notEqual(poses.astratra_csrf, POSE);
    assert.equal(connexion.headers.getSetCookie().filter((c) => c.startsWith('astratra_csrf=')).length, 1);
    assert.match(poses.astratra_csrf, /^[0-9a-f]{64}$/);

    /* Le navigateur de la victime porte maintenant la session et le jeton neuf. La page de l'attaquant, qui ne
       connaît que le jeton qu'il avait posé, est refusée ; l'application de la victime passe. */
    const session = `astratra_session=${poses.astratra_session}; astratra_csrf=${poses.astratra_csrf}`;
    const attaque = await requete(s.base, 'POST', '/auth/logout-all', { cookie: session, headers: { 'x-csrf-token': POSE } });
    assert.equal(attaque.status, 403);
    const legitime = await requete(s.base, 'POST', '/auth/logout', { cookie: session, headers: { 'x-csrf-token': poses.astratra_csrf } });
    assert.equal(legitime.status, 200);
  } finally {
    await s.fermer();
  }
});

test('deux connexions de suite donnent deux jetons CSRF différents, sous le nom de cookie choisi par l’application', async () => {
  const s = await application({ csrf: { name: 'mon_csrf' } });
  try {
    const une = cookiesPoses(await requete(s.base, 'POST', '/auth/login', { body: { email: 'alice@example.test', password: TEST_PASSWORD } }));
    const deux = cookiesPoses(await requete(s.base, 'POST', '/auth/login', {
      body: { email: 'alice@example.test', password: TEST_PASSWORD },
      cookie: `mon_csrf=${une.mon_csrf}`
    }));
    assert.ok(une.mon_csrf && deux.mon_csrf, 'pas de jeton CSRF à la connexion');
    assert.notEqual(une.mon_csrf, deux.mon_csrf);
    assert.equal(deux.astratra_csrf, undefined);
  } finally {
    await s.fermer();
  }
});

test('négatifs : une connexion refusée ne change pas le jeton ; une lecture garde celui qui est présent', async () => {
  const s = await application();
  try {
    const refusee = await requete(s.base, 'POST', '/auth/login', {
      body: { email: 'alice@example.test', password: 'mauvais-mot-de-passe' },
      cookie: 'astratra_csrf=abc'
    });
    assert.equal(refusee.status, 401);
    assert.equal(cookiesPoses(refusee).astratra_csrf, undefined);

    const lecture = await requete(s.base, 'GET', '/auth/me', { cookie: 'astratra_csrf=abc' });
    assert.equal(cookiesPoses(lecture).astratra_csrf, undefined);

    const premiere = await requete(s.base, 'GET', '/auth/me');
    assert.match(cookiesPoses(premiere).astratra_csrf, /^[0-9a-f]{64}$/);
  } finally {
    await s.fermer();
  }
});
