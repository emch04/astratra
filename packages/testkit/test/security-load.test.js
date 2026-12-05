'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { runLoad, assertLoad, percentiles, memoryTrend, readProcessMemory, watchProcessMemory } = require('../security');
const { startHttp, forkServer, startWsServer, startSseServer } = require('./helpers/servers');

const MB = 1024 * 1024;

test('les centiles et la pente de la mémoire se calculent sur des séries connues', () => {
  const p = percentiles(Array.from({ length: 100 }, (_, i) => i + 1));
  assert.deepEqual([p.min, p.p50, p.p95, p.p99, p.max], [1, 50, 95, 99, 100]);
  assert.equal(percentiles([]).p50, null);
  // 10 Mo par seconde, avec du bruit et une marche au début : la pente est retrouvée, et la marche du début oubliée.
  const rising = Array.from({ length: 40 }, (_, i) => ({ t: i * 100, rssBytes: 200 * MB + i * MB + (i % 3) * 20_000 }));
  const trend = memoryTrend(rising, { maxSlopeBytesPerSecond: 2 * MB });
  assert.ok(Math.abs(trend.slopeBytesPerSecond - 10 * MB) < MB, String(trend.slopeBytesPerSecond));
  assert.equal(trend.leaking, true);
  const plateau = Array.from({ length: 40 }, (_, i) => ({ t: i * 100, rssBytes: (i < 8 ? 100 + i * 10 : 180) * MB + (i % 5) * 50_000 }));
  const flat = memoryTrend(plateau, { warmupMs: 1_000, maxSlopeBytesPerSecond: 2 * MB });
  assert.equal(flat.leaking, false, String(flat.slopeBytesPerSecond));
  assert.equal(memoryTrend([], {}).leaking, false);
});

test('la mémoire d’un processus se lit par son pid ; un pid disparu rend null', async () => {
  const mine = await readProcessMemory(process.pid);
  assert.ok(mine > 10 * MB && mine < 8 * 1024 * MB, String(mine));
  assert.equal(await readProcessMemory(2 ** 22 - 3), null);
  const watch = watchProcessMemory(process.pid, { intervalMs: 20 });
  await new Promise((resolve) => setTimeout(resolve, 150));
  const { samples } = await watch.stop();
  assert.ok(samples.length >= 2 && samples.every((s) => s.rssBytes > 0 && s.t >= 0));
});

test('charge HTTP : connexions simultanées, débit visé, centiles et erreurs par statut', async () => {
  let inFlight = 0;
  let peak = 0;
  let count = 0;
  const target = await startHttp((req, res) => {
    inFlight++;
    peak = Math.max(peak, inFlight);
    count++;
    const status = req.url === '/parfois' && count % 10 === 0 ? 503 : 200;
    setTimeout(() => {
      inFlight--;
      res.writeHead(status).end('ok');
    }, 5);
  });
  try {
    const report = await runLoad({ url: `${target.url}/parfois`, connections: 8, durationMs: 600, rate: 200 });
    assert.equal(report.kind, 'http');
    assert.ok(report.requests >= 60 && report.requests <= 140, `débit visé 200/s pendant 0,6 s : ${report.requests} requêtes`);
    assert.ok(peak > 1 && peak <= 8, `au plus 8 connexions à la fois : ${peak}`);
    assert.ok(report.statuses[200] > 0 && report.statuses[503] > 0);
    assert.equal(report.failed, report.statuses[503]);
    assert.ok(report.errorRate > 0.05 && report.errorRate < 0.2);
    const { latency } = report;
    assert.ok(latency.p50 >= 4 && latency.p50 <= latency.p95 && latency.p95 <= latency.p99 && latency.p99 <= latency.max, JSON.stringify(latency));
    assert.ok(report.throughput > 50);
    await assert.rejects(assertLoad({ url: `${target.url}/parfois`, connections: 4, durationMs: 300, name: 'route instable' }, { maxErrorRate: 0.01 }), /route instable: .*error rate/);
    // Sans débit visé : aussi vite que les connexions le permettent, et rien à signaler sur une route saine.
    const free = await assertLoad({ url: `${target.url}/`, connections: 4, durationMs: 300 }, { maxErrorRate: 0, maxP99Ms: 2_000 });
    assert.ok(free.requests > 40, String(free.requests));
  } finally {
    await target.close();
  }
});

test('charge HTTP : un serveur éteint ou trop lent donne des erreurs nommées, pas une exception', async () => {
  const slow = await startHttp((req, res) => setTimeout(() => res.end('tard'), 400));
  try {
    const report = await runLoad({ url: slow.url, connections: 2, durationMs: 300, timeoutMs: 100 });
    assert.ok(report.errors.ETIMEDOUT > 0, JSON.stringify(report.errors));
    assert.equal(report.failed, report.requests);
  } finally {
    await slow.close();
  }
  const dead = await runLoad({ url: `http://127.0.0.1:${slow.port}/`, connections: 2, durationMs: 150 });
  assert.ok(dead.errors.ECONNREFUSED > 0, JSON.stringify(dead.errors));
});

test('charge : une fuite de mémoire du processus visé est signalée par la pente ; un serveur sain ne l’est pas', async () => {
  const leaky = await forkServer('leaky');
  try {
    // 48 Ko gardés par requête, à 400 requêtes par seconde : près de 19 Mo par seconde.
    const report = await runLoad({ url: leaky.url, connections: 4, durationMs: 2_500, rate: 400, memory: { pid: leaky.pid, intervalMs: 100, warmupMs: 500, maxSlopeBytesPerSecond: 4 * MB } });
    assert.ok(report.memory.samples.length >= 10);
    assert.equal(report.memory.leaking, true, `pente ${(report.memory.slopeBytesPerSecond / MB).toFixed(1)} Mo/s`);
    assert.ok(report.memory.slopeBytesPerSecond > 6 * MB);
    await assert.rejects(assertLoad({ url: leaky.url, connections: 4, durationMs: 1_500, rate: 400, memory: { pid: leaky.pid, intervalMs: 100, warmupMs: 300, maxSlopeBytesPerSecond: 4 * MB } }), /memory of process \d+ grows/);
  } finally {
    await leaky.stop();
  }
  const healthy = await forkServer('healthy');
  try {
    // La mémoire d'un serveur sain monte pendant ses deux premières secondes (Node s'échauffe) puis se pose : les
    // relevés du début sont écartés, et une seconde tentative, sur le serveur déjà chaud, suffit si la machine peine.
    let last;
    for (let attempt = 0; attempt < 3; attempt++) {
      last = await runLoad({ url: healthy.url, connections: 4, durationMs: 4_000, rate: 400, memory: { pid: healthy.pid, intervalMs: 100, warmupMs: 2_500, maxSlopeBytesPerSecond: 4 * MB } });
      if (!last.memory.leaking) break;
    }
    assert.equal(last.memory.leaking, false, `pente ${(last.memory.slopeBytesPerSecond / MB).toFixed(1)} Mo/s`);
    assert.equal(last.failed, 0);
  } finally {
    await healthy.stop();
  }
});

test('charge WebSocket : chaque connexion envoie et attend l’écho ; les centiles sont ceux de l’aller-retour', async () => {
  const target = await startWsServer();
  try {
    const report = await runLoad({ url: target.url.replace('http', 'ws'), kind: 'websocket', connections: 5, durationMs: 400, rate: 250, message: 'bonjour' });
    assert.equal(report.kind, 'websocket');
    assert.ok(report.requests >= 40 && report.requests <= 160, String(report.requests));
    assert.equal(report.failed, 0, JSON.stringify(report.errors));
    assert.equal(report.connectionsOpened, 5);
    assert.ok(report.latency.p50 > 0 && report.latency.p99 < 500);
  } finally {
    await target.close();
  }
  const refused = await runLoad({ url: `ws://127.0.0.1:${target.port}/`, kind: 'websocket', connections: 2, durationMs: 150 });
  assert.equal(refused.connectionsOpened, 0);
  assert.ok(refused.errors.ECONNREFUSED > 0);
});

test('charge SSE : les connexions restent ouvertes et les événements sont comptés', async () => {
  const target = await startSseServer({ everyMs: 20 });
  try {
    const report = await runLoad({ url: target.url, kind: 'sse', connections: 6, durationMs: 500 });
    assert.equal(report.kind, 'sse');
    assert.equal(report.connectionsOpened, 6);
    assert.ok(report.events >= 6 * 10 && report.events <= 6 * 30, String(report.events));
    assert.equal(report.failed, 0);
    assert.ok(report.latency.p50 >= 0 && report.latency.p50 < 400, 'le délai du premier événement');
    assert.ok(report.eventGap.p50 >= 10 && report.eventGap.p50 <= 60, JSON.stringify(report.eventGap));
  } finally {
    await target.close();
  }
  const notSse = await startHttp((req, res) => res.writeHead(500).end('non'));
  try {
    const report = await runLoad({ url: notSse.url, kind: 'sse', connections: 2, durationMs: 150 });
    assert.ok(report.statuses[500] > 0 && report.failed > 0);
  } finally {
    await notSse.close();
  }
});

test('runLoad refuse des réglages impossibles', async () => {
  await assert.rejects(runLoad({}), /needs a url/);
  await assert.rejects(runLoad({ url: 'http://127.0.0.1:1/', kind: 'gopher' }), /kind/);
  await assert.rejects(runLoad({ url: 'http://127.0.0.1:1/', connections: 0 }), /connections/);
});
