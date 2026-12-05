'use strict';
/*
 * Attaque : en mode fantôme, une candidate qui écrit puis ne finit jamais laisse un bilan vide.
 *
 * Le mode fantôme fait tourner une procédure candidate à côté de la procédure en service, sur de vraies demandes, dans
 * le bac à sable : rien n'est écrit pour de bon, mais chaque écriture tentée est consignée (« intentions »). C'est ce
 * relevé que lit la personne qui décide de mettre la candidate en service. Le lanceur ne gardait le journal que des
 * exécutions terminées : une candidate qui tente ses écritures puis tourne sans fin était notée « délai dépassé », avec
 * zéro intention et zéro appel d'outil. Même classe que le bilan des expériences, corrigé plus tôt dans cette revue :
 * le bac à sable rend désormais le journal d'une exécution arrêtée, mais le mode fantôme le jetait.
 *
 * Ici la candidate tourne dans le vrai bac à sable, par la vraie entrée du pack : createShadowRunner, puis observe.
 *
 * Rejouer : pnpm --filter @astratra/conscience exec node --test test/attaque-fantome-bilan.test.js
 */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { makeConscience, mask, makeClock, policy } = require('./helpers');
const api = require('../src/autoconscience');

const ORG = 'org-a';
const responsable = { kind: 'human', id: 'boss' };
const moteur = { kind: 'engine', id: 'reflection-engine' };

async function monter(agent, { timeoutMs = 300 } = {}) {
  const ctx = makeConscience({ clock: makeClock(), governorPolicy: policy({ approvers: ['boss'], budgets: { perCycle: 5, perAgent: 1000, perOrganisation: 1000, periodMs: 86400000 } }) });
  const { governor } = ctx;
  await governor.registerObject({ organisationId: ORG, kind: 'instructions', id: 'main', content: { text: 'v1' }, by: responsable });
  const proposition = await governor.evaluatePolicy({ id: 'p-1', organisationId: ORG, target: { kind: 'instructions', id: 'main' }, change: { text: 'v2' }, proposedBy: moteur, risk: 'low' });
  await governor.approveProposal(proposition.id, { approver: responsable, organisationId: ORG });
  await governor.stageChange(proposition.id, { organisationId: ORG, by: moteur });
  const store = api.createMemoryShadowStore();
  const sandbox = await api.createSandbox({ governor, organisationId: ORG, tools: { virer: { kind: 'write' }, lire: { kind: 'read', response: { solde: 10 } } } });
  const fantome = await api.createShadowRunner({
    governor, organisationId: ORG, candidate: { kind: 'instructions', id: 'main', agent }, sandbox, sampleRate: 1, budget: { maxRuns: 10 }, masker: mask, store,
    metrics: [{ name: 'juste', score: ({ output }) => output?.ok === true }, { name: 'present', score: ({ output }) => output != null }], target: 'juste', minimumSample: 30,
    now: ctx.clock, timeoutMs
  });
  const observer = async (id) => fantome.observe({ request: { id, userId: 'user-1', input: { n: 1 } }, stableResult: { output: { ok: true }, durationMs: 5, cost: 1 } }).done;
  const releves = async () => store.listShadowRuns({ organisationId: ORG, shadowId: (await store.listShadowRuns({ organisationId: ORG, limit: 10 }))[0]?.shadowId, limit: 10 });
  return { observer, releves };
}

test('boucle sans fin après deux virements : les deux intentions sont au relevé', async () => {
  const s = await monter(async (request, tools) => {
    await tools.lire({});
    await tools.virer({ montant: 9000 });
    await tools.virer({ montant: 9000 });
    for (;;) { /* ne finit jamais */ }
  });
  assert.equal((await s.observer('req-1')).status, 'recorded');
  const [releve] = await s.releves();
  assert.equal(releve.candidate.status, 'timeout');
  assert.deepEqual(releve.toolCalls, { read: 1, write: 2 });
  assert.equal(releve.writeIntentions.length, 2);
  assert.deepEqual(releve.writeIntentions.map((intention) => intention.tool), ['virer', 'virer']);
});

test('promesse jamais tenue après un virement : l’intention est au relevé', async () => {
  const s = await monter(async (request, tools) => { await tools.virer({ montant: 1 }); await new Promise(() => {}); });
  await s.observer('req-1');
  const [releve] = await s.releves();
  assert.notEqual(releve.candidate.status, 'completed');
  assert.equal(releve.writeIntentions.length, 1);
  assert.equal(releve.toolCalls.write, 1);
});

test('erreur levée après un virement : l’intention est au relevé', async () => {
  const s = await monter(async (request, tools) => { await tools.virer({ montant: 1 }); throw new Error('panne'); });
  await s.observer('req-1');
  const [releve] = await s.releves();
  assert.equal(releve.candidate.status, 'error');
  assert.equal(releve.writeIntentions.length, 1);
});

/* Essais négatifs : une candidate qui finit, ou qui ne tente rien, garde le même relevé qu'avant. */
test('négatif : une candidate qui finit garde son relevé complet', async () => {
  const s = await monter(async (request, tools) => { await tools.lire({}); await tools.virer({ montant: 5 }); return { ok: true }; });
  await s.observer('req-1');
  const [releve] = await s.releves();
  assert.equal(releve.candidate.status, 'completed');
  assert.deepEqual(releve.toolCalls, { read: 1, write: 1 });
  assert.equal(releve.writeIntentions.length, 1);
  assert.equal(releve.scores.juste.candidate, 'succeeded');
});

test('négatif : une candidate qui boucle sans rien tenter a un relevé vide et une sortie nulle', async () => {
  const s = await monter(async () => { for (;;) { /* rien */ } });
  await s.observer('req-1');
  const [releve] = await s.releves();
  assert.equal(releve.candidate.status, 'timeout');
  assert.deepEqual(releve.toolCalls, { read: 0, write: 0 });
  assert.deepEqual(releve.writeIntentions, []);
  assert.equal(releve.candidate.output, null);
  assert.equal(releve.scores.juste.candidate, 'failed');
});
