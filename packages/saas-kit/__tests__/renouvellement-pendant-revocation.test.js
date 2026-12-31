/*
 * POST /auth/renew pendant « se déconnecter partout » : le jeton présenté était encore bon à l'entrée, et le jeton neuf
 * sortait APRÈS la révocation, daté d'après elle. La session volée passait au travers, et se renouvelait douze heures.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const { createSaasApp, createMemoryUsersStore } = require('../src');
const { TEST_PASSWORD, testUser, verifyTestPassword } = require('./fixtures');
const { demarrer, requete } = require('./attaque-outils');

const attendre = (ms) => new Promise((fini) => { setTimeout(fini, ms); });

for (const sortie of ['/auth/logout-all', '/auth/logout']) {
  test(`un renouvellement en cours ne survit pas à ${sortie}`, async () => {
    const usersStore = createMemoryUsersStore({ users: [testUser('alice', 'alice@example.test', 'member')] });
    let porte = null;
    let arrive = () => {};
    const app = createSaasApp({
      jwtSecret: 'secret-des-essais-de-session',
      usersStore: { ...usersStore, async findById(id) { if (porte) { arrive(); await porte; } return usersStore.findById(id); } },
      verifyPassword: verifyTestPassword,
      notify: async () => ({ sent: true }),
      sessionRenewal: { enabled: true }
    });
    const serveur = await demarrer(app);
    try {
      const entree = await requete(serveur.base, 'POST', '/auth/login', { body: { email: 'alice@example.test', password: TEST_PASSWORD } });
      assert.equal(entree.status, 200);
      const pot = Object.fromEntries(entree.headers.getSetCookie().map((l) => l.split(';')[0].split(/=(.*)/s).slice(0, 2)));
      const cookies = (p) => ({ cookie: Object.entries(p).map(([n, v]) => `${n}=${v}`).join('; '), headers: { 'x-csrf-token': decodeURIComponent(p.astratra_csrf) } });

      let ouvrir;
      porte = new Promise((ok) => { ouvrir = ok; });
      const enAttente = new Promise((ok) => { arrive = ok; });
      const vol = requete(serveur.base, 'POST', '/auth/renew', cookies(pot));
      await enAttente;
      assert.equal((await requete(serveur.base, 'POST', sortie, cookies(pot))).status, 200);
      await attendre(1100);
      ouvrir();
      porte = null;
      const reponse = await vol;
      assert.equal(reponse.status, 401);
      const neuf = reponse.headers.getSetCookie().find((l) => l.startsWith('astratra_session='));
      assert.equal(neuf === undefined || /max-age=0/i.test(neuf), true);
    } finally {
      await serveur.fermer?.();
    }
  });
}
