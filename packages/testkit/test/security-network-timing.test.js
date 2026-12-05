'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const http = require('node:http');
const { measureNetworkTiming, checkNetworkTiming, assertNetworkConstantTime, httpRequest } = require('../security');
const { startHttp } = require('./helpers/servers');

const accounts = new Map([['connu@example.test', crypto.scryptSync('mot de passe', 'sel', 32, { N: 2048 })]]);
const decoy = crypto.scryptSync('leurre', 'sel', 32, { N: 2048 });

/** Une route de connexion : `leaky` répond tout de suite pour une adresse inconnue, l'autre calcule toujours. */
function loginServer({ leaky }) {
  return startHttp((req, res) => {
    let body = '';
    req.on('data', (chunk) => (body += chunk));
    req.on('end', () => {
      const { email, password } = JSON.parse(body);
      const stored = accounts.get(email);
      if (!stored && leaky) return res.writeHead(401).end('{"error":"invalid"}');
      crypto.scrypt(String(password), 'sel', 32, { N: 2048 }, (_error, derived) => {
        const ok = crypto.timingSafeEqual(derived, stored || decoy) && Boolean(stored);
        res.writeHead(ok ? 200 : 401).end(ok ? '{}' : '{"error":"invalid"}');
      });
    });
  });
}

function loginClasses(target) {
  const agent = new http.Agent({ keepAlive: true, maxSockets: 1 });
  const send = (email) => httpRequest(`${target.url}/login`, { method: 'POST', body: { email, password: 'faux' }, agent });
  return { agent, send, classes: [() => 'connu@example.test', (random) => `inconnu${random.int(0, 1e6)}@example.test`] };
}

test('une connexion qui répond plus vite pour un compte inconnu est trahie par le réseau', async () => {
  const target = await loginServer({ leaky: true });
  const { agent, send, classes } = loginClasses(target);
  try {
    const run = await measureNetworkTiming(send, { classes, samples: 80, warmup: 6 });
    assert.ok(run.absT > 5, `|t| = ${run.absT}`);
    assert.ok(run.medianAMs > run.medianBMs, 'le compte connu (classe A) est le plus lent');
    assert.ok(run.countA >= 10 && run.countB >= 10);
    const report = await checkNetworkTiming(send, { classes, samples: 80, warmup: 6, attempts: 2 });
    assert.equal(report.constant, false);
    assert.equal(report.runs.length, 2);
    await assert.rejects(assertNetworkConstantTime(send, { classes, samples: 80, warmup: 6, attempts: 2, name: 'connexion' }), /connexion: the response time depends on the input.*\n.*attempt 1: \|t\| = /);
  } finally {
    agent.destroy();
    await target.close();
  }
});

test('une connexion qui calcule toujours ne signale rien', async () => {
  const target = await loginServer({ leaky: false });
  const { agent, send, classes } = loginClasses(target);
  try {
    const report = await assertNetworkConstantTime(send, { classes, samples: 120, warmup: 6, attempts: 4 });
    assert.equal(report.constant, true, `|t| = ${report.runs.map((r) => r.absT.toFixed(1)).join(', ')}`);
  } finally {
    agent.destroy();
    await target.close();
  }
});

test('la différence minimale écarte un écart réel mais trop petit pour compter', async () => {
  // Deux classes à 2 ms et 4 ms : la différence est sûre, mais sous le plancher de 20 ms elle n'est pas retenue.
  const send = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
  const classes = [() => 2, () => 4];
  assert.equal((await checkNetworkTiming(send, { classes, samples: 60, warmup: 2, attempts: 2 })).constant, false);
  assert.equal((await checkNetworkTiming(send, { classes, samples: 60, warmup: 2, attempts: 2, minDifferenceMs: 20 })).constant, true);
});

test('measureNetworkTiming refuse des réglages impossibles et laisse passer une erreur d’envoi', async () => {
  await assert.rejects(measureNetworkTiming(null, { classes: [1, 2] }), /needs an async send function and two input classes/);
  await assert.rejects(measureNetworkTiming(async () => {}, { classes: [1] }), /two input classes/);
  await assert.rejects(measureNetworkTiming(async () => { throw new Error('coupé'); }, { classes: [1, 2], samples: 20 }), /coupé/);
});
