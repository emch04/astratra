'use strict';
/*
 * Attaque : une étiquette de correction au nom hérité fausse la classe de la correction.
 *
 * Quand une personne corrige une réponse, l'application consigne la correction avec des étiquettes (« fact_changed »,
 * « wording_changed »…) et le pack en déduit la classe : factuelle, de style, d'objectif ou de désaccord. La classe
 * décide du poids de la correction : seule une correction factuelle compte contre une leçon. La table des étiquettes
 * était lue par son nom, propriétés héritées comprises : « toString » ou « constructor » y « existent ». Ajoutée à une
 * correction factuelle, une telle étiquette la rétrogradait en simple désaccord ; seule, elle donnait pour classe une
 * fonction, que la base perd à l'écriture.
 *
 * Rejouer : pnpm --filter @astratra/conscience exec node --test test/attaque-etiquette-heritee.test.js
 */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { makeConscience, decisionInput } = require('./helpers');
const { CORRECTION_CLASSES } = require('../src/records');

const corriger = async (tags) => {
  const { conscience } = makeConscience();
  const { decision } = await conscience.recordDecision(decisionInput());
  const { correction } = await conscience.recordCorrection({
    organisationId: 'org-a', decisionId: decision.id, tags, authorRole: 'comptable', correctedAt: '2026-10-01T09:00:00.000Z',
    proposed: 'La facture est due le 3.', final: 'La facture était due le 30.'
  });
  return correction;
};

for (const herite of ['toString', 'constructor', 'valueOf', 'hasOwnProperty', '__proto__']) {
  test(`une correction factuelle reste factuelle avec l'étiquette « ${herite} » en plus`, async () => {
    assert.equal((await corriger(['fact_changed', herite])).class, 'factual');
  });

  test(`l'étiquette « ${herite} » seule donne une classe connue, jamais une fonction`, async () => {
    const correction = await corriger([herite]);
    assert.equal(correction.class, 'disagreement');
    assert.ok(CORRECTION_CLASSES.includes(correction.class));
  });
}

/* Essais négatifs : le classement habituel ne change pas. */
test('les étiquettes connues donnent toujours leur classe', async () => {
  assert.equal((await corriger(['fact_changed'])).class, 'factual');
  assert.equal((await corriger(['wording_changed'])).class, 'style');
  assert.equal((await corriger(['goal_changed'])).class, 'objective');
  assert.equal((await corriger(['opinion_changed'])).class, 'disagreement');
});

test('une étiquette inconnue est ignorée, deux classes différentes font un désaccord', async () => {
  assert.equal((await corriger(['fact_changed', 'autre'])).class, 'factual');
  assert.equal((await corriger(['fact_changed', 'wording_changed'])).class, 'disagreement');
  assert.equal((await corriger([])).class, 'disagreement');
});

/* La même classe de défaut, ailleurs dans le pack : deux autres tables lues par un nom venu de l'entrée. */
test('une règle de constitution dont la portée a un nom hérité ne fait pas tomber le gouverneur', () => {
  const { protectedRulesTouched } = require('../src/governor/policy');
  const policy = { constitution: [{ id: 'r1', protectedScope: 'constructor' }, { id: 'r2', protectedScope: 'budgets' }] };
  assert.deepEqual(protectedRulesTouched(policy, { target: { kind: 'instructions', id: 'x' }, change: { text: 'plus court' } }), []);
  assert.deepEqual(protectedRulesTouched(policy, { target: { kind: 'budgets', id: 'x' }, change: {} }), ['r2']);
});

test('les cas adverses refusent une langue au nom hérité', async () => {
  const { generateAdversarialCases } = require('../src/autoconscience');
  const { governor } = makeConscience();
  for (const locale of ['constructor', 'toString', '__proto__']) {
    await assert.rejects(generateAdversarialCases({ governor, organisationId: 'org-a', failures: [], masker: (t) => t, locale }), { code: 'invalid_input' });
  }
});
