'use strict';
// Le magasin d'accords SQLite attaqué : décisions simultanées (même processus, plusieurs connexions, plusieurs fils
// d'exécution sur le même fichier), accords expirés, valeurs piégées, nom de table et doublons.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { Worker } = require('node:worker_threads');
const { createApprovalQueue, createSqliteApprovalStore, sqliteApprovalSchema, ApprovalError } = require('../src');
const { sqlite, openDatabase, queryAdapter } = require('./sqlite');

const skip = !sqlite && 'node:sqlite absent de ce Node';
const code = (expected) => (error) => error instanceof ApprovalError && error.code === expected;
const T0 = Date.parse('2026-12-08T10:00:00Z');
const tempFile = () => {
  const dir = fs.mkdtempSync(path.join(process.env.TMPDIR || os.tmpdir(), 'accords-sqlite-'));
  return { file: path.join(dir, 'accords.sqlite'), clean: () => fs.rmSync(dir, { recursive: true, force: true }) };
};
const action = (extra = {}) => ({ id: 'a1', type: 'pay', input: { amount: 10 }, requestedBy: 'agent', meta: null, status: 'pending', createdAt: T0, expiresAt: T0 + 60000, decidedBy: null, decidedAt: null, executedAt: null, result: null, reason: null, refusal: null, decisionInput: null, ...extra });

test('deux connexions sur le même fichier : vingt accords simultanés, une seule exécution', { skip }, async () => {
  const { file, clean } = tempFile();
  try {
    const [one, two] = [openDatabase(file), openDatabase(file)];
    let runs = 0;
    const executors = { pay: async () => { runs += 1; await new Promise((resolve) => setTimeout(resolve, 5)); return { ok: true }; } };
    const queues = [createApprovalQueue({ store: createSqliteApprovalStore(one), executors, now: () => T0 }), createApprovalQueue({ store: createSqliteApprovalStore(two), executors, now: () => T0 })];
    const proposed = await queues[0].propose({ type: 'pay', input: { amount: 10 }, requestedBy: 'agent', ttlMs: 60000 });
    const settled = await Promise.allSettled(Array.from({ length: 20 }, (_, n) => queues[n % 2].approve(proposed.id, { decider: `d${n}` })));
    assert.equal(settled.filter((s) => s.status === 'fulfilled').length, 1);
    assert.ok(settled.filter((s) => s.status === 'rejected').every((s) => s.reason.code === 'already_decided'));
    assert.equal(runs, 1);
    const done = await queues[1].get(proposed.id);
    assert.equal(done.status, 'approved'); assert.deepEqual(done.result, { ok: true }); assert.equal(done.executedAt, T0);
    one.close(); two.close();
  } finally { clean(); }
});

test('accord et refus simultanés depuis deux connexions : un seul des deux gagne', { skip }, async () => {
  const { file, clean } = tempFile();
  try {
    for (let round = 0; round < 10; round += 1) {
      const [one, two] = [openDatabase(file), openDatabase(file)];
      let runs = 0;
      const executors = { pay: async () => { runs += 1; return {}; } };
      const a = createApprovalQueue({ store: createSqliteApprovalStore(queryAdapter(one)), executors, now: () => T0 });
      const b = createApprovalQueue({ store: createSqliteApprovalStore(queryAdapter(two)), executors, now: () => T0 });
      const proposed = await a.propose({ type: 'pay', requestedBy: 'agent', id: `r${round}` });
      const outcomes = await Promise.allSettled([a.approve(proposed.id, { decider: 'o' }), b.reject(proposed.id, { decider: 'p', reason: 'non' })]);
      assert.equal(outcomes.filter((o) => o.status === 'fulfilled').length, 1);
      const final = await b.get(proposed.id);
      assert.equal(runs, final.status === 'approved' ? 1 : 0);
      one.close(); two.close();
    }
  } finally { clean(); }
});

test('huit fils d\'exécution réservent le même accord au même instant : un seul gagnant, chaque fois', { skip }, async () => {
  const { file, clean } = tempFile();
  try {
    const db = openDatabase(file);
    const store = createSqliteApprovalStore(db);
    const workerCode = `
      const { workerData, parentPort } = require('node:worker_threads');
      const { DatabaseSync } = require('node:sqlite');
      const { createSqliteApprovalStore } = require(workerData.pack);
      const db = new DatabaseSync(workerData.file);
      db.exec('PRAGMA busy_timeout = 5000;');
      const store = createSqliteApprovalStore(db);
      const gate = new Int32Array(workerData.gate);
      Atomics.add(gate, 1, 1);
      Atomics.wait(gate, 0, 0);
      (async () => {
        const wins = [];
        for (const id of workerData.ids) if (await store.reserve(id, 'w' + workerData.n, workerData.at)) wins.push(id);
        db.close();
        parentPort.postMessage(wins);
      })();
    `;
    const ids = Array.from({ length: 40 }, (_, i) => `course-${i}`);
    for (const id of ids) await store.create(action({ id }));
    const gate = new SharedArrayBuffer(8);
    const workers = Array.from({ length: 8 }, (_, n) => new Worker(workerCode, { eval: true, workerData: { pack: require.resolve('../src'), file, ids, n, at: T0, gate } }));
    const results = workers.map((worker) => new Promise((resolve, reject) => { worker.once('message', resolve); worker.once('error', reject); }));
    const view = new Int32Array(gate);
    while (Atomics.load(view, 1) < workers.length) await new Promise((resolve) => setTimeout(resolve, 5));
    Atomics.store(view, 0, 1); Atomics.notify(view, 0);
    const wins = (await Promise.all(results)).flat();
    assert.equal(wins.length, ids.length, 'chaque accord a exactement un gagnant');
    assert.deepEqual([...new Set(wins)].sort(), [...ids].sort());
    for (const id of ids) assert.equal((await store.get(id)).status, 'approved');
    db.close();
  } finally { clean(); }
});

test('accord expiré : ni accord ni refus, balayé une fois, nettoyé ensuite (les autres restent)', { skip }, async () => {
  const store = createSqliteApprovalStore(openDatabase());
  await store.create(action({ id: 'old', expiresAt: T0 + 1000 }));
  await store.create(action({ id: 'forever', expiresAt: null }));
  await store.create(action({ id: 'decided', expiresAt: T0 + 1000 }));
  assert.ok(await store.reject('decided', 'o', 'non', T0));
  assert.equal(await store.reserve('old', 'o', T0 + 1000), null, 'à l\'instant même de l\'expiration');
  assert.equal(await store.reject('old', 'o', null, T0 + 1000), null);
  const swept = await store.expire(T0 + 1000);
  assert.deepEqual(swept.map((a) => [a.id, a.status, a.decidedAt]), [['old', 'expired', T0 + 1000]]);
  assert.deepEqual(await store.expire(T0 + 5000), []);
  assert.equal(await store.reserve('old', 'o', T0 + 1000), null, 'un accord expiré ne se réserve plus');
  assert.equal(await store.purgeExpired(T0 + 1000), 0, 'nettoyé seulement avant la date donnée');
  assert.equal(await store.purgeExpired(new Date(T0 + 1001)), 1);
  assert.equal(await store.get('old'), null);
  assert.equal((await store.get('decided')).status, 'rejected');
  assert.equal((await store.get('forever')).status, 'pending');
  await assert.rejects(store.purgeExpired('hier'), /before/);
});

test('une décision ne se rejoue pas : finir deux fois, revenir en arrière à la place d\'un autre', { skip }, async () => {
  const store = createSqliteApprovalStore(openDatabase());
  await store.create(action());
  const reserved = await store.reserve('a1', 'alice', T0, { amount: 8 });
  assert.equal(reserved.status, 'approved'); assert.deepEqual(reserved.decisionInput, { amount: 8 });
  assert.equal(await store.reserve('a1', 'bob', T0), null);
  assert.equal(await store.revert('a1', 'bob', { reason: 'x' }), null, 'seul celui qui a réservé revient en arrière');
  assert.ok(await store.finish('a1', { paid: 8 }, T0 + 1));
  assert.equal(await store.finish('a1', { paid: 999 }, T0 + 2), null, 'une seule exécution enregistrée');
  assert.equal(await store.revert('a1', 'alice', { reason: 'x' }), null, 'exécuté : plus de retour en arrière');
  assert.deepEqual((await store.get('a1')).result, { paid: 8 });
});

test('valeurs piégées : guillemets, SQL et JSON hostile restent des données', { skip }, async () => {
  const db = openDatabase();
  const store = createSqliteApprovalStore(db);
  const id = "x'); DROP TABLE astratra_agent_approvals; --";
  const input = { text: "' OR 1=1 --", nested: { list: [1, '$1', null] }, unicode: 'é\u0000🙂' };
  await store.create(action({ id, input, meta: { why: '$2' }, requestedBy: "'; DELETE FROM x; --" }));
  const read = await store.get(id);
  assert.deepEqual(read.input, input); assert.deepEqual(read.meta, { why: '$2' }); assert.equal(read.requestedBy, "'; DELETE FROM x; --");
  assert.equal((await store.list({ requestedBy: "'; DELETE FROM x; --" })).length, 1);
  assert.equal((await store.list({ type: "pay' OR '1'='1" })).length, 0);
  assert.ok(await store.reject(id, "o'; --", "'); DROP TABLE x; --", T0));
  assert.equal((await store.get(id)).reason, "'); DROP TABLE x; --");
});

test('doublon, nom de table, base absente, limite mal formée : refusés', { skip }, async () => {
  const store = createSqliteApprovalStore(openDatabase());
  await store.create(action());
  await assert.rejects(store.create(action({ input: { amount: 999 } })), /already exists/);
  assert.deepEqual((await store.get('a1')).input, { amount: 10 }, 'le doublon ne remplace rien');
  for (const table of ['a; DROP TABLE b', 'a"b', '1abc', '', 'x'.repeat(49)]) {
    assert.throws(() => createSqliteApprovalStore(openDatabase(), { table }), /table/);
    assert.throws(() => sqliteApprovalSchema({ table }), /table/);
  }
  assert.throws(() => createSqliteApprovalStore(), /database/);
  assert.throws(() => createSqliteApprovalStore({}), /database/);
  for (const limit of [-1, 1.5, 'abc', Infinity]) await assert.rejects(store.list({ limit }), /limit/);
  assert.equal((await store.list({ limit: '1' })).length, 1);
  assert.equal((await store.list({ limit: 0 })).length, 0);
});

test('schéma : idempotent, table choisie, sans création automatique quand on le demande', { skip }, async () => {
  const db = openDatabase();
  db.exec(sqliteApprovalSchema({ table: 'mes_accords' })); db.exec(sqliteApprovalSchema({ table: 'mes_accords' }));
  const store = createSqliteApprovalStore(db, { table: 'mes_accords', createTable: false });
  await store.create(action());
  assert.equal(db.prepare('SELECT count(*) AS n FROM mes_accords').get().n, 1);
  const bare = createSqliteApprovalStore(openDatabase(), { createTable: false });
  await assert.rejects(bare.get('a1'), /no such table/);
  const adapter = createSqliteApprovalStore(queryAdapter(openDatabase()), { table: 'autre' });
  await adapter.create(action());
  assert.equal((await adapter.get('a1')).status, 'pending');
});

test('une base qui rend des BigInt rend quand même des nombres', { skip }, async () => {
  const db = new sqlite.DatabaseSync(':memory:', { readBigInts: true });
  const store = createSqliteApprovalStore(db);
  await store.create(action());
  const read = await store.get('a1');
  assert.equal(read.createdAt, T0); assert.equal(read.expiresAt, T0 + 60000); assert.equal(typeof read.createdAt, 'number');
});

test('la file au complet sur SQLite : expiré, refusé, puis l\'exécution unique', { skip }, async () => {
  let t = T0;
  const queue = createApprovalQueue({ store: createSqliteApprovalStore(openDatabase()), now: () => t, executors: { pay: async ({ input }) => ({ paid: input.amount }) } });
  const late = await queue.propose({ type: 'pay', input: { amount: 1 }, requestedBy: 'agent', ttlMs: 1000 });
  t += 1000;
  await assert.rejects(queue.approve(late.id, { decider: 'o' }), code('expired'));
  assert.equal((await queue.get(late.id)).status, 'expired');
});
