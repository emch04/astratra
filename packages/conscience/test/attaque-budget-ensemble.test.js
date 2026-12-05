'use strict';
/*
 * Attaque : des appels d'outils demandés ensemble passent tous sous le budget.
 *
 * La politique des outils refuse un appel dont le coût estimé ferait dépasser le budget du mois (ou du jour). Le
 * budget était lu avant chaque appel et la dépense consignée après : dix appels demandés dans le même tour lisaient
 * tous la même dépense, et passaient tous. Un modèle qui obéit à une page piégée (« lance dix recherches à la fois »)
 * dépensait dix fois le budget. Les plafonds par exécution, eux, sont comptés d'un coup : le pack l'écrit (« des
 * appels demandés ensemble ne passent pas tous sous un plafond ») ; le budget n'avait pas la même protection.
 *
 * Ici la politique est montée comme dans une application, avec son budget calendaire et son magasin, et les appels
 * partent ensemble par les deux entrées du pack : execute (l'outil tourne) et decide (le verdict seul).
 *
 * Rejouer : pnpm --filter @astratra/conscience exec node --test test/attaque-budget-ensemble.test.js
 */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { createToolPolicy, createMemoryGovernorStore, createMemoryToolBudgetStore } = require('../src/governor');
const { makeClock } = require('./helpers');

const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function monter({ limite = 100, cout = 60 } = {}) {
  const depenses = createMemoryToolBudgetStore();
  /* Un magasin comme une vraie base : il rend la main avant de répondre. */
  const magasin = { getSpent: async (...args) => { await pause(2); return depenses.getSpent(...args); }, addSpend: async (...args) => { await pause(2); return depenses.addSpend(...args); } };
  const politique = createToolPolicy({
    tools: [{ name: 'recherche', family: 'web', level: 'read', estimatedCost: cout }, { name: 'etat', family: 'web', level: 'read', budgetExempt: true }],
    store: createMemoryGovernorStore(), now: makeClock(), pollMs: 0,
    settings: () => ({ budgetLimit: limite }), budget: { period: 'month', timeZone: 'UTC', store: magasin }
  });
  let lances = 0;
  /* L'outil tourne, puis l'application consigne ce qu'il a coûté, comme la notice le montre. */
  const lancer = (i, organisationId = 'org-a') => politique.execute({ tool: 'recherche', input: { q: i }, organisationId }, async () => {
    lances += 1; await pause(10);
    await politique.recordSpend({ id: `appel-${organisationId}-${i}`, amount: cout, organisationId });
    return 'ok';
  });
  return { politique, lancer, lances: () => lances };
}

test('dix recherches lancées ensemble : une seule tient dans le budget, les autres sont refusées avant de partir', async () => {
  const s = monter({ limite: 100, cout: 60 });
  const verdicts = await Promise.all(Array.from({ length: 10 }, (_, i) => s.lancer(i)));
  assert.equal(s.lances(), 1, `${s.lances()} recherches sont parties pour un budget qui en permet une`);
  assert.equal(verdicts.filter((v) => v.executed).length, 1);
  assert.ok(verdicts.filter((v) => !v.executed).every((v) => v.code === 'budget_exceeded'));
  assert.equal((await s.politique.budgetStatus({ organisationId: 'org-a' })).spent, 60);
});

test('dix verdicts demandés ensemble (decide) : un seul « permis »', async () => {
  const s = monter({ limite: 100, cout: 60 });
  const verdicts = await Promise.all(Array.from({ length: 10 }, (_, i) => s.politique.decide({ tool: 'recherche', input: { q: i }, organisationId: 'org-a' })));
  assert.equal(verdicts.filter((v) => v.allowed).length, 1);
});

/* Essais négatifs : l'un après l'autre, d'une organisation à l'autre, hors budget, rien ne change. */
test('négatif : l’une après l’autre, chaque recherche qui tient dans le budget part, et le refus vient au même moment qu’avant', async () => {
  const s = monter({ limite: 200, cout: 60 });
  const verdicts = [];
  for (let i = 0; i < 5; i += 1) verdicts.push(await s.lancer(i));
  /* 60, 120, 180 passent ; la quatrième ferait 240. */
  assert.deepEqual(verdicts.map((v) => v.executed), [true, true, true, false, false]);
  assert.equal(s.lances(), 3);
});

test('négatif : une recherche refusée ou terminée ne retient rien ; la suivante se juge sur la dépense réelle', async () => {
  const s = monter({ limite: 100, cout: 60 });
  await Promise.all([s.lancer(0), s.lancer(1), s.lancer(2)]);
  /* Une seule est partie (60) : une seconde ferait 120, refusée ; mais un verdict demandé seul n'est pas faussé par les refus. */
  assert.equal((await s.politique.decide({ tool: 'recherche', input: {}, organisationId: 'org-a' })).allowed, false);
  assert.equal((await s.politique.decide({ tool: 'etat', input: {}, organisationId: 'org-a' })).allowed, true);
  const autre = monter({ limite: 130, cout: 60 });
  await autre.lancer(0);
  assert.equal((await autre.lancer(1)).executed, true, 'la réserve de la première recherche n’a pas été rendue');
});

test('négatif : chaque organisation a son budget, et un outil hors budget n’est jamais retenu', async () => {
  const s = monter({ limite: 100, cout: 60 });
  const verdicts = await Promise.all([s.lancer(0, 'org-a'), s.lancer(1, 'org-b'), s.lancer(2, 'org-c')]);
  assert.deepEqual(verdicts.map((v) => v.executed), [true, true, true]);
  const etats = await Promise.all(Array.from({ length: 5 }, () => s.politique.decide({ tool: 'etat', input: {}, organisationId: 'org-a' })));
  assert.ok(etats.every((v) => v.allowed));
});

test('négatif : sans coût estimé, des appels ensemble passent comme avant (rien à retenir)', async () => {
  const s = monter({ limite: 100, cout: 0 });
  const verdicts = await Promise.all(Array.from({ length: 5 }, (_, i) => s.politique.decide({ tool: 'recherche', input: { q: i }, organisationId: 'org-a' })));
  assert.ok(verdicts.every((v) => v.allowed));
});
