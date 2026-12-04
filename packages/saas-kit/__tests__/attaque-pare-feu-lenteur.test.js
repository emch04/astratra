/*
 * Attaque : occuper le serveur avec des requêtes anonymes de moins de 100 Ko.
 *
 * Le pare-feu applicatif (createWafMiddleware) est monté sur toutes les routes, avant l'authentification et avant le
 * limiteur. Deux de ses motifs cherchaient « un début, n'importe quoi, une fin » : pour un corps fait de débuts sans
 * fin (« $( » répété, ou « union » répété), chaque début relisait toute la suite. Un corps de 95 Ko, sous la limite
 * du lecteur JSON, occupait le processus deux secondes ; pendant ce temps, personne d'autre n'était servi. Sans
 * compte, une dizaine de requêtes en parallèle suffisaient à tenir le service à l'arrêt.
 *
 * Rejouer : pnpm --filter @astratra/saas-kit exec node --test __tests__/attaque-pare-feu-lenteur.test.js
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const { createSaasApp, createMemoryUsersStore } = require('../src');
const { testUser, verifyTestPassword } = require('./fixtures');
const { demarrer, requete } = require('./attaque-outils');

async function application() {
  const app = createSaasApp({
    jwtSecret: 'secret-des-essais-du-pare-feu',
    usersStore: createMemoryUsersStore({ users: [testUser('alice', 'alice@example.test', 'member')] }),
    verifyPassword: verifyTestPassword,
    notify: async () => ({ sent: true }),
    loginRateLimit: { skip: () => true }
  });
  return demarrer(app);
}

const chrono = async (travail) => {
  const debut = Date.now();
  const reponse = await travail();
  return { reponse, ms: Date.now() - debut };
};

const TAILLE = 95000;
const HOSTILES = {
  'des « $( » sans fin': '$('.repeat(TAILLE / 2),
  'des « union » sans suite': 'union '.repeat(TAILLE / 6),
  'des « select » sans suite': 'select '.repeat(TAILLE / 7)
};

for (const [nom, texte] of Object.entries(HOSTILES)) {
  test(`un corps de 95 Ko (${nom}) est traité tout de suite, et les autres clients sont servis`, async () => {
    const s = await application();
    try {
      const [attaque, autre] = await Promise.all([
        chrono(() => requete(s.base, 'POST', '/auth/login', { body: { email: 'alice@example.test', password: texte } })),
        new Promise((resolve) => setTimeout(resolve, 20)).then(() => chrono(() => requete(s.base, 'GET', '/auth/me')))
      ]);
      assert.equal(attaque.reponse.status, 401);
      assert.ok(attaque.ms < 400, `la requête a occupé le serveur ${attaque.ms} ms`);
      assert.ok(autre.ms < 400, `un autre client a attendu ${autre.ms} ms`);
    } finally {
      await s.fermer();
    }
  });
}

test('négatifs : ce que le pare-feu bloquait est toujours bloqué, ce qu’il laissait passer passe toujours', async () => {
  const s = await application();
  try {
    const essayer = async (texte) => (await requete(s.base, 'POST', '/auth/login', { body: { email: 'alice@example.test', password: texte } })).status;
    const bloques = ['${7*7}', 'x $(id) y', 'a ${ b } c', 'union select mot from comptes', 'DROP TABLE comptes', 'select * from users', 'x; delete from t', 'insert into t values (1)',
      `${'$('.repeat(2000)})`, `${'union '.repeat(2000)}from t`];
    for (const texte of bloques) assert.equal(await essayer(texte), 403, `plus bloqué : ${texte.slice(0, 40)}`);
    const passes = ['un mot de passe ordinaire', 'prix: 5$ (environ)', '$(', ') puis $(', 'union européenne', 'selection naturelle', 'mise à jour du tableau',
      'union\nfrom', 'reunion from'];
    for (const texte of passes) assert.equal(await essayer(texte), 401, `bloqué à tort : ${JSON.stringify(texte)}`);
    /* Comportement d'avant, gardé tel quel : « ${ » seul est bloqué, parce que l'accolade qui ferme le JSON du corps
       lui sert de fin (un faux positif connu de ce motif, pas l'objet de cet essai). */
    assert.equal(await essayer('${'), 403);
  } finally {
    await s.fermer();
  }
});
