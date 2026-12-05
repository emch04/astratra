'use strict';
/*
 * Attaque : faire « approuver et exécuter » une action dont l'exécuteur n'existe pas.
 *
 * Le type de l'action proposée vient du modèle, donc de ce qu'il a lu (injection de prompt). La file d'approbation
 * cherchait l'exécuteur par executors[type] : pour « constructor », « toString » ou « valueOf », JavaScript rend une
 * fonction héritée de tout objet. La proposition passait pour un type connu ; approuvée, elle appelait cette fonction,
 * qui ne fait rien, et l'action sortait « approuvée, exécutée » avec un résultat : le journal affirmait qu'une action
 * avait été faite alors que rien n'était parti.
 *
 * L'essai monte la file comme une application (Express 5, vraies requêtes HTTP).
 *
 * Rejouer : pnpm --filter @astratra/agent exec node --test test/attaque-executeur-herite.test.js
 */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const express = require('express');
const { createApprovalQueue, ApprovalError } = require('../src');

async function monter() {
  const envoyes = [];
  const file = createApprovalQueue({ executors: { envoyer: async ({ input }) => { envoyes.push(input.a); return { envoye: input.a }; } } });
  const app = express();
  app.use(express.json());
  const route = (travail) => (req, res) => travail(req).then((corps) => res.json(corps), (error) => res.status(error instanceof ApprovalError ? 400 : 500).json({ code: error.code || null }));
  app.post('/actions', route((req) => file.propose({ type: req.body.type, input: req.body.input, requestedBy: 'agent' })));
  app.post('/actions/:id/approve', route((req) => file.approve(req.params.id, { decider: 'alice' })));
  const serveur = await new Promise((resolve) => { const s = app.listen(0, '127.0.0.1', () => resolve(s)); });
  const appel = async (chemin, body) => {
    const r = await globalThis.fetch(`http://127.0.0.1:${serveur.address().port}${chemin}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body || {}) });
    return { status: r.status, body: await r.json() };
  };
  return { appel, envoyes, file, fermer: () => new Promise((resolve) => serveur.close(resolve)) };
}

test('un type d’action hérité de tout objet n’a pas d’exécuteur : refusé à la proposition', async () => {
  const s = await monter();
  try {
    for (const type of ['constructor', 'toString', 'valueOf', 'hasOwnProperty', '__proto__']) {
      const proposition = await s.appel('/actions', { type, input: { a: 'client@example.test' } });
      assert.deepEqual([type, proposition.status, proposition.body.code], [type, 400, 'no_executor']);
    }
    assert.deepEqual(await s.file.list(), []);
  } finally {
    await s.fermer();
  }
});

test('négatif : un vrai type se propose, s’approuve et s’exécute ; un type inconnu est refusé', async () => {
  const s = await monter();
  try {
    const proposition = await s.appel('/actions', { type: 'envoyer', input: { a: 'client@example.test' } });
    assert.equal(proposition.status, 200);
    const approbation = await s.appel(`/actions/${proposition.body.id}/approve`);
    assert.deepEqual(approbation.body.result, { envoye: 'client@example.test' });
    assert.deepEqual(s.envoyes, ['client@example.test']);
    assert.equal((await s.appel('/actions', { type: 'inconnu' })).body.code, 'no_executor');
  } finally {
    await s.fermer();
  }
});
