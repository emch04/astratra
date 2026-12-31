'use strict';
/* La base redémarre pendant qu'une tâche tient le verrou : le processus reste debout, et la connexion morte ne retourne pas au pool. */
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const test = require('node:test');
const { createPostgresLock } = require('../src/coordinationPostgres');

function poolWith(query) {
  const client = Object.assign(new EventEmitter(), { query, released: [], release(broken) { this.released.push(broken); } });
  return { client, pool: { connect: async () => client } };
}

test('une connexion perdue pendant la tâche n’arrête pas le processus', async () => {
  let alive = true;
  const { client, pool } = poolWith(async () => { if (!alive) throw new Error('terminated'); return { rows: [{ ok: true }] }; });
  const held = await createPostgresLock(pool).acquire('tache');
  alive = false;
  client.emit('error', new Error('terminating connection'));
  await assert.rejects(held.release(), /terminated/);
  assert.deepEqual(client.released, [true]);
});

test('sans coupure, la connexion est rendue telle quelle, sans écoute en trop', async () => {
  const { client, pool } = poolWith(async () => ({ rows: [{ ok: true }] }));
  const held = await createPostgresLock(pool).acquire('tache');
  await held.release();
  assert.deepEqual(client.released, [undefined]);
  assert.equal(client.listenerCount('error'), 0);
});
