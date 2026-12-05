/*
 * Attaque : une action d'agent refusée par un humain est quand même exécutée, et le refus est confirmé à l'humain.
 *
 * Le sas des actions (createPendingActions) garde ce qu'un agent propose (envoyer un message, payer, supprimer) tant
 * qu'un humain n'a pas tranché. L'approbation réserve l'action d'un seul geste (store.claim). Le refus, lui, lisait
 * l'état puis écrivait « refusée » sans condition : quand deux personnes tranchaient en même temps (ou la même, par
 * deux onglets, ou un script qui approuve pendant que le responsable refuse), l'approbation gagnait la réservation,
 * l'outil partait, et le refus répondait quand même « refusée » en écrasant l'état. Le responsable voyait un refus
 * confirmé pour une action qui s'exécutait.
 *
 * L'essai monte le sas comme une application (Express 5, vraies requêtes HTTP, vrai magasin SQLite en mémoire qui
 * laisse la main avant chaque requête comme un vrai pilote de base).
 *
 * Rejouer : pnpm --filter @astratra/ai exec jest __tests__/attaque-actions-refusees.test.js
 */
const { DatabaseSync } = require('node:sqlite');
/* Express est une dépendance de @astratra/core, dont ce pack dépend : on prend le sien. */
const express = require(require.resolve('express', { paths: [require.resolve('@astratra/core')] }));
const { errorMiddleware } = require('@astratra/core');
const { createPendingActions, createMemoryActionStore } = require('../src');

const tour = () => new Promise((resolve) => setTimeout(resolve, 2));

function magasinSqlite() {
  const db = new DatabaseSync(':memory:');
  db.exec('CREATE TABLE actions (id INTEGER PRIMARY KEY, status TEXT NOT NULL, data TEXT NOT NULL)');
  const lire = (r) => (r ? { ...JSON.parse(r.data), id: String(r.id), status: r.status } : null);
  const trouver = (id) => db.prepare('SELECT * FROM actions WHERE id = ?').get(Number(id));
  return {
    async create(d) { await tour(); const r = db.prepare('INSERT INTO actions (status, data) VALUES (?, ?)').run(d.status, JSON.stringify(d)); return lire(trouver(r.lastInsertRowid)); },
    async find(id) { await tour(); return lire(trouver(id)); },
    async claim(id, depuis, patch) {
      await tour();
      const avant = trouver(id);
      if (!avant) return null;
      const r = db.prepare(`UPDATE actions SET status = ?, data = ? WHERE id = ? AND status IN (${depuis.map(() => '?').join(',')}) RETURNING *`)
        .get(patch.status, JSON.stringify({ ...JSON.parse(avant.data), ...patch }), Number(id), ...depuis);
      return lire(r);
    },
    async update(id, patch) {
      await tour();
      const avant = trouver(id);
      if (!avant) return null;
      return lire(db.prepare('UPDATE actions SET status = ?, data = ? WHERE id = ? RETURNING *').get(patch.status || avant.status, JSON.stringify({ ...JSON.parse(avant.data), ...patch }), Number(id)));
    }
  };
}

async function monter(store) {
  const envoyes = [];
  const sas = createPendingActions({
    store,
    tools: { envoyerMessage: async (payload) => { await tour(); envoyes.push(payload.a); return { ok: true }; } }
  });
  const app = express();
  app.use(express.json());
  const route = (travail) => (req, res, next) => travail(req).then((corps) => res.json(corps), next);
  app.post('/actions', route((req) => sas.propose({ action: req.body.action, payload: req.body.payload, proposedBy: 'agent' })));
  app.post('/actions/:id/approve', route((req) => sas.approve(req.params.id, { approvedBy: req.get('x-user') })));
  app.post('/actions/:id/reject', route((req) => sas.reject(req.params.id, { rejectedBy: req.get('x-user') })));
  app.use(errorMiddleware);
  const serveur = await new Promise((resolve) => { const s = app.listen(0, '127.0.0.1', () => resolve(s)); });
  const appel = async (chemin, qui, body) => {
    const r = await globalThis.fetch(`http://127.0.0.1:${serveur.address().port}${chemin}`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-user': qui }, body: JSON.stringify(body || {}) });
    return { status: r.status, body: await r.json() };
  };
  return { appel, envoyes, store, fermer: () => new Promise((resolve) => serveur.close(resolve)) };
}

describe.each([['magasin SQLite', magasinSqlite], ['magasin en mémoire du pack', createMemoryActionStore]])('%s', (_nom, magasin) => {
  test('approuver et refuser en même temps : un seul des deux l’emporte, et chacun reçoit la vérité', async () => {
    for (let tour = 0; tour < 10; tour += 1) {
      const s = await monter(magasin());
      try {
        const { body } = await s.appel('/actions', 'agent', { action: 'envoyerMessage', payload: { a: 'client@example.test' } });
        const id = body.action.id;
        const [approbation, refus] = await Promise.all([s.appel(`/actions/${id}/approve`, 'alice'), s.appel(`/actions/${id}/reject`, 'bob')]);
        const execute = approbation.body.executed === true;
        const refuse = refus.status === 200 && refus.body.status === 'rejected';
        /* Jamais les deux : un refus confirmé pour une action partie. */
        expect({ execute, refuse, envoyes: s.envoyes.length }).toEqual(execute ? { execute: true, refuse: false, envoyes: 1 } : { execute: false, refuse: true, envoyes: 0 });
        if (execute) expect(refus.status).toBe(409);
        const finale = await s.store.find(id);
        expect(finale.status).toBe(execute ? 'executed' : 'rejected');
        expect(Boolean(finale.rejectedBy)).toBe(!execute);
      } finally {
        await s.fermer();
      }
    }
  });

  test('négatifs : un refus seul ferme l’action, on ne l’approuve plus ; une action exécutée ne se refuse plus', async () => {
    const s = await monter(magasin());
    try {
      const une = (await s.appel('/actions', 'agent', { action: 'envoyerMessage', payload: { a: 'x@example.test' } })).body.action.id;
      expect((await s.appel(`/actions/${une}/reject`, 'bob')).body.status).toBe('rejected');
      expect((await s.appel(`/actions/${une}/approve`, 'alice')).status).toBe(409);
      expect((await s.appel(`/actions/${une}/reject`, 'bob')).status).toBe(409);
      expect(s.envoyes).toEqual([]);

      const deux = (await s.appel('/actions', 'agent', { action: 'envoyerMessage', payload: { a: 'y@example.test' } })).body.action.id;
      expect((await s.appel(`/actions/${deux}/approve`, 'alice')).body.executed).toBe(true);
      expect((await s.appel(`/actions/${deux}/reject`, 'bob')).status).toBe(409);
      expect((await s.appel('/actions/999/reject', 'bob')).status).toBe(404);
      expect(s.envoyes).toEqual(['y@example.test']);
    } finally {
      await s.fermer();
    }
  });
});
