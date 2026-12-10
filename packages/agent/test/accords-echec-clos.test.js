'use strict';
// `closeOnFailure` : quand l'exécution d'une action approuvée échoue, la demande est close (refusée), au lieu de revenir
// en attente ; un nouveau clic ne peut plus la relancer, il faut une nouvelle demande. Et le magasin PostgreSQL relit
// un résultat qui n'est qu'un texte (« Soleil 24° »), qu'il redécodait comme du JSON.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const {
  createApprovalQueue, createMemoryApprovalStore, createSqliteApprovalStore, sqliteApprovalSchema,
  createPostgresApprovalStore, postgresApprovalSchema, ApprovalError, ApprovalRefused
} = require('../src');
const { sqlite, openDatabase, queryAdapter } = require('./sqlite');

const uri = process.env.AGENT_TEST_DATABASE_URL;
let safe = false;
try { const parsed = new URL(uri); safe = ['postgres:', 'postgresql:'].includes(parsed.protocol) && decodeURIComponent(parsed.pathname).endsWith('_test'); } catch (_error) { /* Pas de base désignée. */ }

/** Les trois magasins du pack : chacun rend { store, fin }. */
const magasins = [
  ['mémoire', false, async () => ({ store: createMemoryApprovalStore(), fin: async () => {} })],
  ['SQLite', !sqlite && 'node:sqlite absent', async () => {
    const db = openDatabase();
    db.exec(sqliteApprovalSchema());
    return { store: createSqliteApprovalStore(queryAdapter(db)), fin: async () => db.close() };
  }],
  ['PostgreSQL', !safe && 'AGENT_TEST_DATABASE_URL must name a database ending in _test', async () => {
    const { Pool } = require('pg');
    const pool = new Pool({ connectionString: uri, max: 4 });
    const table = `approvals_${randomUUID().replaceAll('-', '')}`;
    await pool.query(postgresApprovalSchema({ table }));
    return { store: createPostgresApprovalStore(pool, { table }), fin: async () => { await pool.query(`DROP TABLE IF EXISTS "${table}"`); await pool.end(); } };
  }]
];

for (const [nom, skip, ouvrir] of magasins) {
  test(`closeOnFailure : une exécution en échec close la demande (${nom})`, { skip }, async () => {
    const { store, fin } = await ouvrir();
    try {
      let appels = 0;
      const evenements = [];
      const queue = createApprovalQueue({
        store,
        // Seules les actions « outil » se closent ; les autres reviennent en attente, comme avant.
        closeOnFailure: ({ action }) => action.type === 'outil',
        onEvent: (e) => evenements.push(e.type),
        executors: {
          outil: async () => { appels += 1; throw new Error('le serveur extérieur a changé'); },
          refuse: async () => { appels += 1; throw new ApprovalRefused('incomplet', { manque: ['adresse'] }); },
          programme: async () => { appels += 1; throw new Error('panne passagère'); }
        }
      });

      const outil = await queue.propose({ type: 'outil', input: { ville: 'Lyon' }, requestedBy: 'agent', ttlMs: 60_000 });
      await assert.rejects(queue.approve(outil.id, { decider: 'alice' }), (e) => e instanceof ApprovalError && e.code === 'execution_failed' && e.closed === true);
      const close = await queue.get(outil.id);
      assert.equal(close.status, 'rejected');
      assert.equal(close.reason, 'execution_failed');
      assert.equal(close.decidedBy, 'alice');
      assert.ok(close.decidedAt);
      assert.equal(close.executedAt, null);
      assert.equal(close.refusal.reason, 'execution_failed');
      assert.equal(close.refusal.by, 'alice');
      // Un nouveau clic ne relance rien : la demande est close.
      await assert.rejects(queue.approve(outil.id, { decider: 'alice' }), (e) => e.code === 'already_decided');
      await assert.rejects(queue.reject(outil.id, { decider: 'alice' }), (e) => e.code === 'already_decided');
      assert.equal(appels, 1);
      assert.ok(evenements.includes('failed'));
      assert.deepEqual((await queue.list({ status: 'pending' })).map((a) => a.id), []);

      // Une autre action (« programme ») revient en attente, comme sans l'option.
      const programme = await queue.propose({ type: 'programme', input: {}, requestedBy: 'agent' });
      await assert.rejects(queue.approve(programme.id, { decider: 'alice' }), (e) => e.code === 'execution_failed' && e.closed !== true);
      assert.equal((await queue.get(programme.id)).status, 'pending');

      // Un refus de l'exécuteur (ApprovalRefused) se close aussi quand le prédicat le dit.
      const queueTout = createApprovalQueue({ store, closeOnFailure: true, executors: { refuse: async () => { throw new ApprovalRefused('incomplet', { manque: ['adresse'] }); } } });
      const refus = await queueTout.propose({ type: 'refuse', input: {}, requestedBy: 'agent' });
      await assert.rejects(queueTout.approve(refus.id, { decider: 'bob' }), (e) => e instanceof ApprovalRefused && e.closed === true);
      const refusClos = await queueTout.get(refus.id);
      assert.equal(refusClos.status, 'rejected');
      assert.equal(refusClos.reason, 'incomplet');
      assert.deepEqual(refusClos.refusal.details, { manque: ['adresse'] });
    } finally {
      await fin();
    }
  });

  test(`un résultat qui n'est qu'un texte, un nombre ou null se relit tel quel (${nom})`, { skip }, async () => {
    const { store, fin } = await ouvrir();
    try {
      const resultats = ['Soleil 24°', '{"pas":"un objet"}', 'true', 42, null, ['a', 1], { ok: true }];
      let rang = 0;
      const queue = createApprovalQueue({ store, executors: { lire: async () => resultats[rang++] } });
      for (const attendu of resultats) {
        const action = await queue.propose({ type: 'lire', input: { texte: 'é "guillemets"' }, requestedBy: 'agent', meta: 'une méta texte' });
        const { result, action: finie } = await queue.approve(action.id, { decider: 'alice' });
        assert.deepEqual(result, attendu);
        assert.deepEqual(finie.result, attendu);
        const relue = await queue.get(action.id);
        assert.deepEqual(relue.result, attendu);
        assert.equal(relue.meta, 'une méta texte');
        assert.deepEqual(relue.input, { texte: 'é "guillemets"' });
      }
    } finally {
      await fin();
    }
  });
}

test('un magasin écrit avant close() : la demande finit quand même refusée', async () => {
  const store = { ...createMemoryApprovalStore() };
  delete store.close;
  const queue = createApprovalQueue({ store, closeOnFailure: true, executors: { outil: async () => { throw new Error('échec'); } } });
  const action = await queue.propose({ type: 'outil', input: {}, requestedBy: 'agent' });
  await assert.rejects(queue.approve(action.id, { decider: 'alice' }), (e) => e.code === 'execution_failed' && e.closed === true);
  const lue = await queue.get(action.id);
  assert.equal(lue.status, 'rejected');
  assert.equal(lue.reason, 'execution_failed');
});

test('closeOnFailure se vérifie', () => {
  assert.throws(() => createApprovalQueue({ closeOnFailure: 'oui' }), /closeOnFailure/);
  assert.throws(() => createApprovalQueue({ closeOnFailure: 1 }), /closeOnFailure/);
  createApprovalQueue({ closeOnFailure: false });
  createApprovalQueue({ closeOnFailure: () => true });
});
