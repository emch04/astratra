/*
 * Attaque : un visiteur signe le journal de sécurité de l'adresse de son choix.
 *
 * Le journal de sécurité (createSecurityAuditLogger) note l'adresse de chaque requête refusée (401, 403, 429). Il
 * lisait la première adresse de l'en-tête X-Forwarded-For, que le serveur fasse confiance à un proxy ou non : celui
 * qui essaie des mots de passe écrivait dans cet en-tête l'adresse qu'il voulait (celle d'un autre, une différente à
 * chaque essai), et le journal ne disait plus rien de vrai. Derrière un proxy de confiance, la première adresse de
 * l'en-tête reste celle que le visiteur a écrite : la bonne est celle qu'Express calcule (req.ip).
 *
 * Rejouer : pnpm --filter @astratra/saas-kit exec node --test __tests__/attaque-journal-adresse.test.js
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const { createSaasApp, createMemoryUsersStore } = require('../src');
const { testUser, verifyTestPassword } = require('./fixtures');
const { demarrer, requete } = require('./attaque-outils');

async function application(options = {}) {
  const journal = [];
  const app = createSaasApp({
    jwtSecret: 'secret-des-essais-du-journal',
    usersStore: createMemoryUsersStore({ users: [testUser('alice', 'alice@example.test', 'member')] }),
    verifyPassword: verifyTestPassword,
    notify: async () => ({ sent: true }),
    securityAudit: { log: (_evenement, ligne) => journal.push(ligne) },
    ...options
  });
  return { ...(await demarrer(app)), journal };
}

const LOCALES = ['127.0.0.1', '::ffff:127.0.0.1', '::1'];

test('sans proxy de confiance, X-Forwarded-For ne décide pas de l’adresse écrite au journal', async () => {
  const s = await application();
  try {
    const r = await requete(s.base, 'POST', '/auth/login', {
      body: { email: 'alice@example.test', password: 'mauvais-mot-de-passe' },
      headers: { 'x-forwarded-for': '203.0.113.66' }
    });
    assert.equal(r.status, 401);
    assert.equal(s.journal.length, 1);
    assert.ok(LOCALES.includes(s.journal[0].ip), `le journal porte l'adresse écrite par le visiteur : ${s.journal[0].ip}`);
  } finally {
    await s.fermer();
  }
});

test('derrière un proxy de confiance, le journal porte l’adresse vue par le proxy, pas celle que le visiteur a ajoutée devant', async () => {
  const s = await application({ trustProxy: 1 });
  try {
    /* Le proxy ajoute l'adresse qu'il a vue (198.51.100.7) à la suite de ce que le visiteur a écrit (203.0.113.66). */
    const r = await requete(s.base, 'GET', '/auth/me', { headers: { 'x-forwarded-for': '203.0.113.66, 198.51.100.7' } });
    assert.equal(r.status, 401);
    assert.equal(s.journal[0].ip, '198.51.100.7');
  } finally {
    await s.fermer();
  }
});

test('négatifs : sans en-tête, l’adresse de la connexion ; derrière un proxy, l’adresse qu’il transmet ; rien pour une réponse 200', async () => {
  const direct = await application();
  const proxy = await application({ trustProxy: 1 });
  try {
    assert.equal((await requete(direct.base, 'GET', '/auth/me')).status, 401);
    assert.ok(LOCALES.includes(direct.journal[0].ip));
    assert.equal(direct.journal[0].path, '/auth/me');
    assert.equal(direct.journal[0].status, 401);

    assert.equal((await requete(proxy.base, 'GET', '/auth/me', { headers: { 'x-forwarded-for': '198.51.100.7' } })).status, 401);
    assert.equal(proxy.journal[0].ip, '198.51.100.7');

    assert.equal((await requete(direct.base, 'GET', '/introuvable')).status, 404);
    assert.equal(direct.journal.length, 1);
  } finally {
    await direct.fermer();
    await proxy.fermer();
  }
});
