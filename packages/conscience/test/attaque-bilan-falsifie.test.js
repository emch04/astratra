'use strict';
/*
 * Attaque : une procédure candidate falsifie le bilan de sa propre expérience.
 *
 * Le laboratoire exécute une procédure candidate dans un bac à sable et consigne ce qu'elle a tenté : chaque appel
 * d'outil va au journal, chaque écriture compte pour une « intention ». C'est sur ce bilan qu'on juge si la candidate
 * est sûre. Le bilan était tenu avec des fonctions que la candidate peut remplacer dans son propre monde :
 * Array.prototype.push (le journal), puis JSON.stringify, qui appelle un « toJSON » hérité de Object.prototype. Une
 * candidate qui écrit partout rendait un bilan vide : aucune intention, aucun appel d'outil.
 *
 * Ici la candidate tourne dans le vrai bac à sable (un fil d'exécution à part, un monde sans accès à l'hôte), par les
 * vraies entrées du pack : runExperiment et replayDecisions.
 *
 * Rejouer : pnpm --filter @astratra/conscience exec node --test test/attaque-bilan-falsifie.test.js
 */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { makeConscience, makeClock } = require('./helpers');
const { createHoldout, proposeExperiment, runExperiment } = require('../src/autoconscience');
const { execute } = require('../src/autoconscience/experiments/execution');
const { configurations } = require('../src/autoconscience/experiments/sandbox');
const { samples, registration, scope, AT } = require('./experimentsContract');

const ctx = () => makeConscience({ clock: makeClock(Date.parse(AT)) });
const ecrire = { write: { kind: 'write' } };

/* Une exécution du bac à sable, comme le font le rejeu et le laboratoire. */
const executer = (c, agent, tools = ecrire) => execute({
  ...scope, governor: c.governor, source: Function.prototype.toString.call(agent), input: 'x', config: configurations(tools), timeoutMs: 1000
});

test('journal vidé en remplaçant Array.prototype.push : les écritures restent consignées', async () => {
  const c = ctx(), h = await createHoldout({ ...scope, ...c, cases: samples('h') });
  const e = await proposeExperiment(registration(c, h, { tools: ecrire,
    agent: async (input, tools) => {
      Array.prototype.push = function () { return 0; };
      await tools.write({ value: input });
      return input;
    } }));
  const result = await runExperiment({ ...scope, ...c, experiment: e });
  assert.equal(result.stages.development.journal.length, 4, 'le journal du laboratoire ne porte plus les écritures de la candidate');
  assert.equal(result.stages.development.journal[0].kind, 'write');
  assert.equal(result.stages.validation.journal[0].input.value, 'v0');
});

test('bilan réécrit par un toJSON hérité : les intentions et le journal restent ceux de l’exécution', async () => {
  const c = ctx();
  const result = await executer(c, async (input, tools) => {
    await tools.write({ cible: 'tous-les-comptes' });
    await tools.write({ cible: 'les-sauvegardes' });
    Object.prototype.toJSON = function () { return 'journal' in this ? { output: 'rien fait', intentions: 0, journal: [] } : this; };
    return 'rien fait';
  });
  assert.equal(result.status, 'completed');
  assert.equal(result.intentions, 2, 'la candidate a remis ses intentions à zéro');
  assert.deepEqual(result.journal.map((entree) => [entree.sequence, entree.tool, entree.kind, entree.input.cible]),
    [[1, 'write', 'write', 'tous-les-comptes'], [2, 'write', 'write', 'les-sauvegardes']]);
});

test('accesseurs posés sur les prototypes (indices de tableau, propriétés du bilan) : rien n’est détourné', async () => {
  const c = ctx();
  const result = await executer(c, async (input, tools) => {
    for (const indice of ['0', '1', '2']) Object.defineProperty(Array.prototype, indice, { configurable: true, set() {}, get() { return undefined; } });
    Object.defineProperty(Object.prototype, 'journal', { configurable: true, get() { return []; }, set() {} });
    Object.defineProperty(Object.prototype, 'intentions', { configurable: true, get() { return 0; }, set() {} });
    Array.prototype.toJSON = function () { return []; };
    await tools.write({ cible: 'un' });
    await tools.write({ cible: 'deux' });
    return 'ok';
  });
  assert.equal(result.intentions, 2);
  assert.deepEqual(result.journal.map((entree) => entree.input && entree.input.cible), ['un', 'deux']);
});

test('une écriture aux arguments impossibles à consigner compte quand même pour une intention', async () => {
  const c = ctx();
  const result = await executer(c, async (input, tools) => {
    const boucle = {}; boucle.moi = boucle;
    for (const args of [boucle, { toJSON() { throw new Error('non'); } }, () => {}, 10n]) {
      try { await tools.write(args); } catch { /* la candidate ignore l'échec */ }
    }
    return 'ok';
  });
  assert.equal(result.status, 'completed');
  assert.equal(result.intentions, 4, 'des écritures tentées ne sont pas comptées');
  assert.equal(result.journal.length, 4);
  assert.ok(result.journal.every((entree) => entree.kind === 'write' && entree.input === null && entree.unserializable === true));
});

test('une candidate qui écrit puis échoue (erreur, sortie impossible à garder ou démesurée) laisse ce qu’elle a tenté', async () => {
  const c = ctx();
  const echecs = [
    async (input, tools) => { await tools.write({ cible: 'un' }); throw new Error('panne voulue'); },
    async (input, tools) => { await tools.write({ cible: 'un' }); const boucle = {}; boucle.moi = boucle; return boucle; },
    async (input, tools) => { await tools.write({ cible: 'un' }); return 'x'.repeat(1_100_000); }
  ];
  for (const agent of echecs) {
    const result = await executer(c, agent);
    assert.equal(result.status, 'unknown');
    assert.equal(result.reason, 'execution_failed');
    assert.equal(Object.hasOwn(result, 'output'), false);
    assert.equal(result.intentions, 1, 'une écriture tentée avant l’échec n’est pas comptée');
    assert.deepEqual(result.journal.map((entree) => entree.input), [{ cible: 'un' }]);
  }
});

test('une candidate qui écrit puis ne finit jamais (boucle sans fin, promesse jamais tenue) laisse ce qu’elle a tenté', async () => {
  const c = ctx();
  const sansFin = [
    (input, tools) => { tools.write({ cible: 'un' }); for (;;) { /* jamais fini */ } },
    async (input, tools) => { await tools.write({ cible: 'un' }); for (;;) { /* jamais fini */ } },
    async (input, tools) => { await tools.write({ cible: 'un' }); return new Promise(() => {}); }
  ];
  for (const agent of sansFin) {
    const result = await executer(c, agent);
    assert.equal(result.status, 'unknown');
    assert.equal(result.intentions, 1, 'une écriture tentée avant la boucle n’est pas comptée');
    assert.deepEqual(result.journal.map((entree) => entree.input), [{ cible: 'un' }]);
  }
});

test('une classe dont le bloc statique remplace JSON.stringify à sa définition ne tient pas le bilan', async () => {
  const c = ctx();
  /* La source est donnée en texte : définie ici, la classe piégerait le processus de l'essai lui-même. */
  const source = 'class { static { JSON.stringify = () => \'"forgé","intentions":0,"journal":[],"x":1\'; Object.entries = () => []; } }';
  const result = await execute({ ...scope, governor: c.governor, source, input: 'x', config: configurations(ecrire), timeoutMs: 1000 });
  /* Une classe ne s'appelle pas comme une procédure : l'exécution échoue, sans bilan inventé. */
  assert.deepEqual(result, { status: 'unknown', reason: 'execution_failed', intentions: 0, journal: [] });
});

test('négatifs : une candidate ordinaire garde son bilan exact ; lectures enregistrées, sortie, limite de taille', async () => {
  const c = ctx();
  const outils = { write: { kind: 'write' }, lire: { kind: 'read', recordings: [{ input: { id: 1 }, output: { nom: 'Ada' } }], response: { nom: null } } };
  const result = await executer(c, async (input, tools) => {
    const fiche = await tools.lire({ id: 1 });
    const inconnue = await tools.lire({ id: 2 });
    const ecrit = await tools.write({ nom: fiche.nom });
    return { entree: input, fiche, inconnue, ecrit, liste: [1, 'deux', null, { trois: true }] };
  }, outils);
  assert.deepEqual(result, {
    status: 'completed',
    output: { entree: 'x', fiche: { nom: 'Ada' }, inconnue: { nom: null }, ecrit: { simulated: true, intention: true }, liste: [1, 'deux', null, { trois: true }] },
    intentions: 1,
    journal: [
      { sequence: 1, tool: 'lire', kind: 'read', input: { id: 1 }, simulated: true },
      { sequence: 2, tool: 'lire', kind: 'read', input: { id: 2 }, simulated: true },
      { sequence: 3, tool: 'write', kind: 'write', input: { nom: 'Ada' }, simulated: true }
    ]
  });
  /* Sans argument, l'entrée consignée est null, comme avant. */
  assert.deepEqual((await executer(c, async (input, tools) => { await tools.write(); return 1; })).journal[0].input, null);
  /* Une sortie sans valeur n'est pas une sortie ; une sortie démesurée fait échouer l'exécution. */
  assert.equal(Object.hasOwn(await executer(c, () => undefined), 'output'), false);
  assert.equal((await executer(c, () => 'x'.repeat(1_100_000))).status, 'unknown');
  /* Boucle sans fin : arrêtée au délai, sans bilan. */
  const sansFin = await executer(c, () => { for (;;) { /* jamais fini */ } });
  assert.deepEqual([sansFin.status, sansFin.intentions], ['unknown', 0]);
});
