'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { createMemoryConscienceStore } = require('../src');
const { createMemoryGovernorStore } = require('../src/governor');
const api = require('../src/autoconscience');
const { makeConscience, makeClock, mask, policy, decisionInput } = require('./helpers');

const envelope = (kind, i, userId, extra = {}) => ({
  kind, id: `${kind}-${userId}-${i}`, organisationId: 'org-a', userId, agentId: 'agent-x', decisionId: kind === 'decision' ? `decision-${userId}-${i}` : null, lessonId: null,
  eventAt: null, recordedAt: '2026-10-01T00:00:00.000Z', fingerprint: `f-${kind}-${i}`, evidenceRefs: [], data: { id: `${kind}-${i}`, organisationId: 'org-a', userId, domain: 'general' }, ...extra
});

/* Le magasin rend 10 000 lignes au plus par lecture : ici 25, pour le même effet sans remplir la mémoire. */
function bounded(max) {
  const store = createMemoryConscienceStore();
  return { ...store, list: (kind, filter = {}) => store.list(kind, { ...filter, limit: Math.min(filter.limit ?? max, max) }) };
}

for (const erasure of ['delete', 'anonymise']) {
  test(`effacer une personne va jusqu'au bout d'une longue histoire (${erasure})`, async () => {
    const store = bounded(25);
    const { conscience } = makeConscience({ store, retention: { erasure } });
    for (let i = 0; i < 90; i += 1) {
      await store.put(envelope('decision', i, 'user-1'));
      // Écrite par quelqu'un d'autre sur une décision de la personne : elle part avec la décision.
      await store.put(envelope('correction', i, 'user-2', { decisionId: `decision-user-1-${i}` }));
    }
    const report = await conscience.eraseSubject({ organisationId: 'org-a', userId: 'user-1' });
    assert.equal((await store.list('decision', { organisationId: 'org-a', userId: 'user-1' })).length, 0);
    if (erasure === 'delete') {
      assert.deepEqual([report.removed.decisions, report.removed.corrections], [90, 90]);
      assert.equal((await store.list('correction', { organisationId: 'org-a' })).length, 0);
    } else assert.equal(report.anonymised, 90);
  });
}

test('une preuve déjà disparue n’empêche pas d’effacer quelqu’un d’autre', async () => {
  const store = createMemoryConscienceStore();
  const erased = [];
  const { conscience } = makeConscience({ store, erasers: [async ({ userId }) => { erased.push(userId); return { name: 'x', count: 1 }; }] });
  const one = (await conscience.recordDecision(decisionInput({ userId: 'user-1' }))).decision;
  const two = (await conscience.recordDecision(decisionInput({ userId: 'user-2', objective: 'autre' }))).decision;
  await conscience.recordLesson({ organisationId: 'org-a', summary: 'leçon commune', evidence: [{ kind: 'decision', ref: one.id }, { kind: 'decision', ref: two.id }] });
  await store.remove('decision', 'org-a', [one.id]); // un effacement coupé en route
  await conscience.eraseSubject({ organisationId: 'org-a', userId: 'user-2' });
  assert.deepEqual(erased, ['user-2']);
});

const human = (id) => ({ kind: 'human', id });
const engine = { kind: 'engine', id: 'e' };
async function approvedChange(governor, id, text) {
  await governor.evaluatePolicy({ id, organisationId: 'org-a', target: { kind: 'instructions', id: 'main' }, change: { text }, proposedBy: engine, risk: 'low' });
  await governor.approveProposal(id, { approver: human('boss'), organisationId: 'org-a' });
}
const register = (governor) => governor.registerObject({ organisationId: 'org-a', kind: 'instructions', id: 'main', content: { text: 'v1' }, by: human('boss') });

test('ombre : ce qui a tourné reste compté, même si l’enregistrement échoue', async () => {
  const { governor, clock } = makeConscience({ clock: makeClock() });
  await register(governor);
  await approvedChange(governor, 'p1', 'v2');
  await governor.stageChange('p1', { organisationId: 'org-a', by: engine });
  const store = { ...api.createMemoryShadowStore(), putShadowRun: async () => { throw new Error('base en panne'); } };
  const shadow = await api.createShadowRunner({
    governor, organisationId: 'org-a', candidate: { kind: 'instructions', id: 'main', agent: async (request) => ({ answer: request.input.n }) },
    sandbox: await api.createSandbox({ governor, organisationId: 'org-a', tools: {} }), sampleRate: 1, budget: { maxRuns: 2 }, masker: mask, store,
    metrics: [{ name: 'accuracy', score: () => true }, { name: 'sources', score: () => true }], target: 'accuracy', now: clock
  });
  const seen = [];
  for (let i = 0; i < 4; i += 1) seen.push((await shadow.observe({ request: { id: `r${i}`, input: { n: i } }, stableResult: { output: 1 } }).done).status);
  assert.deepEqual(seen, ['error', 'error', 'skipped', 'skipped']);
  assert.equal(shadow.stats().executed, 2);
});

test('un arrêt en pleine préparation ne bloque pas l’objet pour toujours', async () => {
  const governorStore = createMemoryGovernorStore();
  let cut = true;
  const store = { ...governorStore, updateObject: async (...args) => { if (cut) throw new Error('processus arrêté'); return governorStore.updateObject(...args); } };
  const { governor } = makeConscience({ governorStore: store, governorPolicy: policy() });
  await register(governor);
  await approvedChange(governor, 'p1', 'v2');
  await assert.rejects(governor.stageChange('p1', { organisationId: 'org-a', by: engine }), /arrêté/);
  cut = false;
  await approvedChange(governor, 'p2', 'autre');
  const staged = await governor.stageChange('p2', { organisationId: 'org-a', by: engine });
  assert.equal(staged.object.candidate, 'v3');
  assert.deepEqual(staged.version.content, { text: 'autre' });
});
