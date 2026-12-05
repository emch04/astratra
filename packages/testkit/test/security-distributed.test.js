'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { distributedRace, assertDistributedAtMost, httpRequest } = require('../security');
const { startHttp } = require('./helpers/servers');

/**
 * Plusieurs exemplaires d'un même service, derrière une réserve partagée. `atomic: true` : la réserve est protégée
 * (un seul gagnant quel que soit l'exemplaire) ; `atomic: false` : chaque exemplaire lit puis écrit sans verrou, et
 * deux exemplaires frappés au même instant servent la même place deux fois.
 */
function fleet({ atomic, instances = 3 }) {
  const shared = { stock: 1, used: new Set() };
  const servers = [];
  const make = () =>
    startHttp(async (req, res) => {
      const code = new URL(req.url, 'http://x').searchParams.get('code') || 'x';
      if (atomic) {
        // Un seul fil d'exécution par processus Node : lecture et écriture ne sont pas entrecoupées.
        if (shared.used.has(code) || shared.stock <= 0) return res.writeHead(409).end('déjà pris');
        shared.used.add(code);
        shared.stock--;
        return res.writeHead(200).end('accordé');
      }
      // Volontairement vulnérable : un tour d'« attente » entre la lecture et l'écriture laisse les autres passer.
      const free = !shared.used.has(code) && shared.stock > 0;
      await new Promise((resolve) => setImmediate(resolve));
      if (!free) return res.writeHead(409).end('déjà pris');
      shared.used.add(code);
      shared.stock--;
      res.writeHead(200).end('accordé');
    });
  return {
    async start() {
      for (let i = 0; i < instances; i++) servers.push(await make());
      return servers.map((s) => s.url);
    },
    reset() {
      shared.stock = 1;
      shared.used.clear();
    },
    async stop() {
      await Promise.all(servers.map((s) => s.close()));
    },
  };
}

test('la même requête part au même instant sur tous les exemplaires, et chaque issue est relevée', async () => {
  const park = fleet({ atomic: true, instances: 3 });
  const urls = await park.start();
  try {
    const report = await distributedRace({
      targets: urls,
      run: (url) => httpRequest(`${url}/reserver?code=UNIQUE`),
      perTarget: 4,
    });
    assert.equal(report.targets.length, 3);
    assert.equal(report.total, 12);
    assert.equal(report.outcomes.length, 12);
    for (const target of report.targets) assert.equal(target.attempts, 4);
    // Toutes les requêtes ont une issue (statut), et chacune sait de quel exemplaire elle vient.
    assert.ok(report.outcomes.every((o) => o.ok && [200, 409].includes(o.value.status) && urls.includes(o.target)));
    assert.equal(report.succeeded.length + report.outcomes.filter((o) => o.value.status === 409).length, 12);
    // L'écart d'instant entre le premier départ et le dernier est relevé : il doit être petit.
    assert.ok(report.spreadMs >= 0 && report.spreadMs < 250, `départs étalés sur ${report.spreadMs} ms`);
  } finally {
    await park.stop();
  }
});

test('une réserve protégée : un seul gagnant sur toute la flotte ; assertDistributedAtMost passe', async () => {
  const park = fleet({ atomic: true, instances: 3 });
  const urls = await park.start();
  try {
    for (let round = 0; round < 5; round++) {
      park.reset();
      const code = `R${round}`;
      const report = await assertDistributedAtMost({
        targets: urls,
        run: (url) => httpRequest(`${url}/reserver?code=${code}`),
        perTarget: 5,
        max: 1,
        isSuccess: (o) => o.ok && o.value.status === 200,
      });
      assert.equal(report.successes.length, 1, `tour ${round} : ${report.successes.length} gagnants`);
    }
  } finally {
    await park.stop();
  }
});

test('une réserve sans verrou : plusieurs exemplaires accordent la même place ; l’outil l’attrape', async () => {
  const park = fleet({ atomic: false, instances: 3 });
  const urls = await park.start();
  try {
    let caught = 0;
    // La course est intrinsèquement incertaine : sur quelques tours, le double octroi doit se voir au moins une fois.
    for (let round = 0; round < 8; round++) {
      park.reset();
      const code = `D${round}`;
      const report = await distributedRace({
        targets: urls,
        run: (url) => httpRequest(`${url}/reserver?code=${code}`),
        perTarget: 3,
        isSuccess: (o) => o.ok && o.value.status === 200,
      });
      if (report.succeeded.length > 1) caught++;
    }
    assert.ok(caught >= 1, `aucun double octroi vu en 8 tours (la flotte sans verrou devrait en montrer)`);
    // Et assertDistributedAtMost finit par échouer sur une telle flotte.
    let threw = false;
    for (let round = 0; round < 8 && !threw; round++) {
      park.reset();
      try {
        await assertDistributedAtMost({ targets: urls, run: (url) => httpRequest(`${url}/reserver?code=A${round}`), perTarget: 3, max: 1, isSuccess: (o) => o.ok && o.value.status === 200, name: 'flotte sans verrou' });
      } catch (error) {
        assert.match(error.message, /flotte sans verrou:.*concurrent attempts succeeded across 3 targets/);
        threw = true;
      }
    }
    assert.ok(threw, 'assertDistributedAtMost aurait dû échouer');
  } finally {
    await park.stop();
  }
});

test('distributedRace refuse des réglages impossibles et garde les erreurs par exemplaire', async () => {
  await assert.rejects(distributedRace({ targets: [], run: () => 1 }), /at least one target/);
  await assert.rejects(distributedRace({ targets: ['a'], run: 5 }), /run must be a function/);
  const report = await distributedRace({ targets: ['http://127.0.0.1:1', 'http://127.0.0.1:2'], run: (url) => httpRequest(`${url}/`, { timeoutMs: 300 }), perTarget: 2 });
  assert.equal(report.succeeded.length, 0);
  assert.equal(report.failed.length, 4);
  assert.ok(report.failed.every((o) => o.error));
  for (const target of report.targets) assert.ok(target.errors.ECONNREFUSED >= 1, JSON.stringify(target.errors));
});
