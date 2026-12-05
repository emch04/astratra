'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const {
  rawExchange, probeSlowConnections, probeOversized, probeSmuggling, probeWebSocketFrames, assertNoProbeFindings,
  wsFrame, readWsFrames, openRawWebSocket, parseHttpResponses,
} = require('../security');
const { listen, startHttp, startWsServer, startNaiveServer } = require('./helpers/servers');

const ws = (target) => target.url.replace('http', 'ws');

/** Un serveur Node réglé comme il faut : délais courts sur les en-têtes et la requête, corps plafonné. */
function startHardened() {
  const server = http.createServer({ headersTimeout: 400, requestTimeout: 800, connectionsCheckingInterval: 100 }, (req, res) => {
    let size = 0;
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > 100 * 1024 && !res.headersSent) res.writeHead(413, { connection: 'close' }).end('trop grand');
    });
    req.on('end', () => {
      if (!res.headersSent) res.writeHead(200, { 'content-type': 'text/plain' }).end(`${req.method} ${req.url}`);
    });
  });
  return listen(server);
}

test('rawExchange envoie des octets tels quels et rend toutes les réponses de la connexion', async () => {
  const target = await startHttp((req, res) => res.end(`vu ${req.url}`));
  try {
    const two = await rawExchange(target.url, 'GET /a HTTP/1.1\r\nHost: x\r\n\r\nGET /b HTTP/1.1\r\nHost: x\r\n\r\n');
    assert.deepEqual(two.responses.map((r) => [r.status, r.text]), [[200, 'vu /a'], [200, 'vu /b']]);
    assert.equal(two.connected, true);
    // Envoyé en morceaux, avec un délai entre eux.
    const parts = await rawExchange(target.url, ['GET /c HT', { data: 'TP/1.1\r\nHost: x\r\n', delayMs: 30 }, { data: '\r\n', delayMs: 30 }]);
    assert.equal(parts.responses[0].text, 'vu /c');
    const junk = await rawExchange(target.url, 'ceci n’est pas du HTTP\r\n\r\n');
    assert.equal(junk.responses[0].status, 400);
    assert.equal(junk.closedByServer, true);
  } finally {
    await target.close();
  }
  const dead = await rawExchange(target.url, 'GET / HTTP/1.1\r\n\r\n');
  assert.equal(dead.connected, false);
  assert.equal(dead.error, 'ECONNREFUSED');
  const chunked = parseHttpResponses(Buffer.from('HTTP/1.1 200 OK\r\nTransfer-Encoding: chunked\r\n\r\n3\r\nabc\r\n2\r\nde\r\n0\r\n\r\nHTTP/1.1 204 No Content\r\n\r\n'));
  assert.deepEqual(chunked.map((r) => [r.status, r.text]), [[200, 'abcde'], [204, '']]);
});

test('connexions lentes : un serveur sans délai les garde toutes, un serveur réglé les coupe', async () => {
  const naive = await startNaiveServer();
  try {
    for (const mode of ['headers', 'body']) {
      const report = await probeSlowConnections(naive.url, { mode, connections: 6, durationMs: 1_200, intervalMs: 100 });
      assert.equal(report.heldOpen, 6, mode);
      assert.equal(report.vulnerable, true);
      assert.equal(report.servedDuringAttack, true);
      assert.throws(() => assertNoProbeFindings(report, { name: 'serveur naïf' }), /serveur naïf: .*6 of 6 slow connections/);
    }
  } finally {
    await naive.close();
  }
  const hardened = await startHardened();
  try {
    for (const mode of ['headers', 'body']) {
      const report = await probeSlowConnections(hardened.url, { mode, connections: 6, durationMs: 2_500, intervalMs: 100 });
      assert.equal(report.heldOpen, 0, `${mode}: ${JSON.stringify(report)}`);
      assert.equal(report.vulnerable, false);
      assert.ok(report.firstClosedAfterMs > 200 && report.firstClosedAfterMs < 2_400, String(report.firstClosedAfterMs));
      assert.ok(report.statuses[408] > 0, JSON.stringify(report.statuses));
      assert.doesNotThrow(() => assertNoProbeFindings(report));
    }
  } finally {
    await hardened.close();
  }
});

test('en-têtes et corps géants : ce que le serveur répond, et ce qu’il avale', async () => {
  const naive = await startNaiveServer();
  try {
    const report = await probeOversized(naive.url, { headerBytes: [64 * 1024], headerCount: [2_000], bodyBytes: [512 * 1024] });
    assert.deepEqual(report.cases.map((c) => c.verdict), ['accepted', 'accepted', 'accepted'], JSON.stringify(report.cases));
    assert.equal(report.vulnerable, true);
    assert.throws(() => assertNoProbeFindings(report), /header of 65536 bytes.*accepted/s);
  } finally {
    await naive.close();
  }
  const hardened = await startHardened();
  try {
    const report = await probeOversized(hardened.url, { headerBytes: [64 * 1024], headerCount: [5_000], bodyBytes: [512 * 1024], chunkedBodyBytes: [512 * 1024] });
    assert.deepEqual(report.cases.map((c) => [c.kind, c.verdict, c.status]), [['header', 'refused', 431], ['header-count', 'refused', 431], ['body', 'refused', 413], ['chunked-body', 'refused', 413]], JSON.stringify(report.cases));
    assert.ok(report.cases[2].bytesSent < 512 * 1024 + 1024);
    assert.equal(report.vulnerable, false);
    assertNoProbeFindings(report);
  } finally {
    await hardened.close();
  }
});

test('contrebande : Node refuse les requêtes contradictoires, un serveur naïf les accepte', async () => {
  const strict = await startHttp((req, res) => {
    req.resume();
    req.on('end', () => res.end(`${req.method} ${req.url}`));
  });
  try {
    const report = await probeSmuggling(strict.url);
    assert.equal(report.baseline.status, 200);
    assert.ok(report.cases.length >= 8);
    assert.deepEqual(report.accepted, [], JSON.stringify(report.cases.filter((c) => c.verdict !== 'refused')));
    assert.equal(report.vulnerable, false);
    for (const c of report.cases) assert.ok(c.status === 400 || c.status === null, `${c.name}: ${c.status}`);
    assertNoProbeFindings(report);
  } finally {
    await strict.close();
  }
  // Le même serveur Node, avec l'analyseur tolérant (insecureHTTPParser) : la requête cachée est servie.
  const lax = await startHttp((req, res) => {
    req.resume();
    req.on('end', () => res.end(`${req.method} ${req.url}`));
  }, { insecureHTTPParser: true });
  try {
    const report = await probeSmuggling(lax.url);
    const clTe = report.cases.find((c) => c.name === 'content-length-and-chunked');
    assert.deepEqual([clTe.verdict, clTe.reading, clTe.smuggled, clTe.responses], ['accepted', 'transfer-encoding', true, 2], JSON.stringify(clTe));
    assert.throws(() => assertNoProbeFindings(report), /content-length-and-chunked: accepted \(status 200, the hidden request was served\)/);
  } finally {
    await lax.close();
  }
  const naive = await startNaiveServer();
  try {
    const report = await probeSmuggling(naive.url);
    assert.equal(report.vulnerable, true);
    for (const name of ['content-length-and-chunked', 'chunked-and-content-length', 'two-content-lengths', 'space-before-colon']) assert.ok(report.accepted.includes(name), `${name} in ${report.accepted}`);
    const clTe = report.cases.find((c) => c.name === 'content-length-and-chunked');
    assert.equal(clTe.status, 200);
    assert.equal(clTe.reading, 'content-length');
    // Le serveur naïf ne lit pas Transfer-Encoding : avec une longueur nulle, il sert la requête cachée dans le corps.
    const teCl = report.cases.find((c) => c.name === 'chunked-with-zero-content-length');
    assert.equal(teCl.smuggled, true, JSON.stringify(teCl));
    assert.throws(() => assertNoProbeFindings(report, { name: 'naïf' }), /naïf: .*content-length-and-chunked/s);
    assert.doesNotThrow(() => assertNoProbeFindings(report, { allow: report.accepted }));
  } finally {
    await naive.close();
  }
});

test('les trames WebSocket se fabriquent fausses à la demande et se relisent', () => {
  const plain = wsFrame({ payload: 'abc', mask: false });
  assert.deepEqual([...plain], [0x81, 3, 0x61, 0x62, 0x63]);
  const masked = wsFrame({ payload: 'abc', maskKey: Buffer.from([1, 2, 3, 4]) });
  assert.deepEqual([...masked], [0x81, 0x83, 1, 2, 3, 4, 0x61 ^ 1, 0x62 ^ 2, 0x63 ^ 3]);
  assert.equal(wsFrame({ payload: 'x', rsv: 4, fin: false, mask: false })[0], 0x41);
  assert.equal(wsFrame({ payload: Buffer.alloc(200), mask: false }).readUInt16BE(2), 200);
  const lying = wsFrame({ payload: 'abc', declaredLength: 2 ** 40, mask: false });
  assert.equal(lying[1], 127);
  assert.equal(lying.readBigUInt64BE(2), 2n ** 40n);
  assert.equal(wsFrame({ payload: 'abc', lengthBytes: 8, mask: false }).length, 2 + 8 + 3);
  const { frames, rest } = readWsFrames(Buffer.concat([plain, wsFrame({ opcode: 'close', payload: Buffer.from([0x03, 0xea]), mask: false }), Buffer.from([0x81])]));
  assert.deepEqual(frames.map((f) => [f.type, f.payload.toString('latin1'), f.code]), [['text', 'abc', undefined], ['close', '\u0003ê', 1002]]);
  assert.equal(rest.length, 1);
  assert.throws(() => wsFrame({ opcode: 'inconnu' }), /Unknown opcode/);
});

test('trames WebSocket piégées : un serveur strict ferme avec un code d’erreur, un serveur naïf les avale', async () => {
  const strict = await startWsServer({ strict: true });
  try {
    const socket = await openRawWebSocket(ws(strict));
    socket.send('bonjour');
    assert.equal((await socket.nextFrame()).payload.toString(), 'bonjour');
    socket.close();
    const report = await probeWebSocketFrames(ws(strict), { waitMs: 300 });
    assert.equal(report.baseline.verdict, 'answered');
    assert.ok(report.cases.length >= 12);
    assert.deepEqual(report.accepted, [], JSON.stringify(report.cases.filter((c) => c.verdict !== 'refused')));
    assert.equal(report.cases.find((c) => c.name === 'unmasked-frame').closeCode, 1002);
    assert.equal(report.cases.find((c) => c.name === 'invalid-utf8').closeCode, 1007);
    assert.equal(report.cases.find((c) => c.name === 'huge-declared-length').closeCode, 1009);
    assertNoProbeFindings(report);
  } finally {
    await strict.close();
  }
  const naive = await startWsServer({ strict: false });
  try {
    const report = await probeWebSocketFrames(ws(naive), { waitMs: 300 });
    assert.equal(report.vulnerable, true);
    for (const name of ['unmasked-frame', 'reserved-bits', 'invalid-utf8', 'oversized-control-frame', 'non-minimal-length']) assert.ok(report.accepted.includes(name), `${name} in ${report.accepted}`);
    // La taille mensongère : le serveur naïf attend sans fin un milliard d'octets qui ne viendront pas.
    assert.equal(report.cases.find((c) => c.name === 'huge-declared-length').outcome, 'held');
    assert.throws(() => assertNoProbeFindings(report), /unmasked-frame/);
  } finally {
    await naive.close();
  }
  const none = await startHttp((req, res) => res.end('pas de websocket'));
  try {
    await assert.rejects(probeWebSocketFrames(ws(none)), /handshake/i);
  } finally {
    await none.close();
  }
});
