'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { fuzzCoverage, assertFuzzCoverage, minimizeFailure, fuzz, gen, findFuzzerClang, buildLibFuzzer, runLibFuzzer, parseLibFuzzerOutput } = require('../security');
const targets = require('./helpers/fuzz-targets');

const include = /fuzz-targets\.js$/;
// La cible est donnée par son fichier : rechargé une fois le relevé commencé, pour que V8 en compte les blocs.
const fresh = (name) => ({ module: require.resolve('./helpers/fuzz-targets'), export: name });

test('la couverture mène au défaut enfoui que le hasard seul ne trouve pas, et le réduit au plus petit cas', async () => {
  const blind = await fuzz(targets.deepBug, { generator: gen.oneOf(gen.hostileString(), gen.mutated(['aaaa', 'bonjour'])), runs: 20_000 });
  assert.equal(blind.passed, true, 'le fuzz sans couverture ne trouve rien');
  const report = await fuzzCoverage(fresh('deepBug'), { seeds: ['aaaa', 'bonjour'], runs: 60_000, include });
  assert.equal(report.passed, false, `rien trouvé en ${report.runs} essais (corpus ${report.corpus.length})`);
  const [failure] = report.failures;
  assert.equal(failure.kind, 'crash');
  assert.match(failure.message, /TypeError: enfoui/);
  assert.equal(failure.input.slice(0, 4), 'bug!');
  assert.equal(failure.minimized, 'bug!');
  assert.ok(report.runs < 60_000, 'arrêt au premier défaut');
  // Le corpus garde une entrée par pas franchi : « b… », « bu… », « bug… ».
  for (const prefix of ['b', 'bu', 'bug']) assert.ok(report.corpus.some((entry) => entry.startsWith(prefix)), `${prefix} in ${JSON.stringify(report.corpus)}`);
  await assert.rejects(assertFuzzCoverage(fresh('deepBug'), { seeds: ['aaaa'], runs: 60_000, include, name: 'cible enfouie' }), /cible enfouie: coverage-guided fuzzing found 1 failure.*smallest input: "bug!".*SECURITY_TEST_SEED=1/s);
});

test('la même graine rejoue la même recherche', async () => {
  const a = await fuzzCoverage(fresh('deepBug'), { seeds: ['aaaa'], runs: 3_000, include, seed: 7 });
  const b = await fuzzCoverage(fresh('deepBug'), { seeds: ['aaaa'], runs: 3_000, include, seed: 7 });
  assert.deepEqual(a.corpus, b.corpus);
  assert.equal(a.newCoverageRuns, b.newCoverageRuns);
});

test('en octets : la couverture franchit quatre octets magiques et trouve la lecture hors du tampon', async () => {
  const report = await fuzzCoverage(fresh('deepBytes'), { seeds: [Buffer.from('00000000', 'hex')], runs: 60_000, include });
  assert.equal(report.passed, false, `corpus ${report.corpus.map((b) => b.toString('hex'))}`);
  assert.match(report.failures[0].message, /RangeError/);
  assert.ok(Buffer.isBuffer(report.failures[0].minimized));
  assert.equal(report.failures[0].minimized.subarray(0, 4).toString('hex'), 'cafebabe');
  assert.ok(report.failures[0].minimized.length < 12);
});

test('un mot entier vient du dictionnaire tiré des chaînes du fichier suivi', async () => {
  const without = await fuzzCoverage(fresh('needsToken'), { seeds: ['bonjour'], runs: 4_000, include, autoDictionary: false });
  assert.equal(without.passed, true);
  const report = await fuzzCoverage(fresh('needsToken'), { seeds: ['bonjour'], runs: 20_000, include });
  assert.equal(report.passed, false);
  assert.match(report.failures[0].message, /TypeError/);
  assert.match(report.failures[0].minimized, /^END-SEALED-BLOCK.*BEGIN-SEALED-BLOCK$/s);
  const given = await fuzzCoverage(fresh('needsToken'), { seeds: ['bonjour'], runs: 20_000, include, autoDictionary: false, dictionary: ['BEGIN-SEALED-BLOCK', 'END-SEALED-BLOCK'] });
  assert.equal(given.passed, false);
});

test('une cible saine ne signale rien ; le rapport dit le code atteint et celui qui ne l’est jamais', async () => {
  // Les entrées de départ couvrent déjà chaque branche (une paire vide, une sans clé, une clé interdite, une trop
  // longue) ; la couverture est alors sûre, sans dépendre du hasard des 4 000 essais.
  const seeds = ['a=1&b=2', 'a=1&&b=2', 'novalue', '__proto__=x', `${'k'.repeat(70)}=1`];
  const report = await assertFuzzCoverage(fresh('safeParse'), { seeds, runs: 4_000, include });
  assert.equal(report.passed, true);
  assert.equal(report.runs, 4_000);
  assert.ok(report.newCoverageRuns >= 3, String(report.newCoverageRuns));
  assert.ok(report.corpus.length >= 3);
  const reached = report.coverage.functions.filter((f) => f.reached).map((f) => f.functionName);
  assert.deepEqual(reached, ['safeParse']);
  // Les autres fonctions du fichier n'ont jamais été appelées : elles sont nommées, avec leur ligne.
  const never = report.coverage.functions.filter((f) => !f.reached).map((f) => f.functionName);
  for (const name of ['deepBug', 'needsToken']) assert.ok(never.includes(name), `${name} in ${never}`);
  assert.ok(report.coverage.functions.find((f) => f.functionName === 'deepBug').line > 3);
  // Toutes les branches de safeParse ont fini par être prises (les trois refus compris).
  assert.deepEqual(report.coverage.uncovered.filter((u) => u.functionName === 'safeParse'), []);
  // Sans les bonnes entrées de départ et avec peu d'essais, il reste du code jamais atteint, et il est montré.
  const short = await fuzzCoverage(fresh('deepBug'), { seeds: ['zzzz'], runs: 50, include });
  assert.ok(short.coverage.uncovered.some((u) => u.functionName === 'deepBug' && u.line > 5 && /throw|return/.test(u.source)), JSON.stringify(short.coverage.uncovered));
});

test('le corpus est gardé sur le disque : une seconde recherche repart de lui, et le plantage y est rangé', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'testkit-corpus-'));
  try {
    const first = await fuzzCoverage(fresh('deepBug'), { seeds: ['aaaa', 'bonjour'], runs: 60_000, include, corpusDir: dir });
    assert.equal(first.passed, false);
    const kept = fs.readdirSync(dir).filter((name) => name !== 'crashes');
    assert.ok(kept.length >= 3, String(kept));
    const crashes = fs.readdirSync(path.join(dir, 'crashes'));
    assert.ok(crashes.some((name) => name.endsWith('.min')));
    assert.equal(fs.readFileSync(path.join(dir, 'crashes', crashes.find((name) => name.endsWith('.min'))), 'utf8'), 'bug!');
    // Reparti du corpus gardé (qui porte déjà « bug… »), le défaut tombe en peu d'essais, sans entrée de départ.
    const second = await fuzzCoverage(fresh('deepBug'), { runs: 20_000, include, corpusDir: dir, seed: 2 });
    assert.equal(second.passed, false);
    assert.ok(second.runs < first.runs, `${second.runs} vs ${first.runs}`);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('la réduction rend le plus petit cas qui casse encore de la même façon', async () => {
  const smallest = await minimizeFailure(targets.xThenY, 'aaaaXbbbbbbbbbbbbYcccc et la suite, longue, qui ne sert à rien');
  assert.equal(smallest, 'XY');
  assert.deepEqual(await minimizeFailure((b) => { if (b.includes(0xff)) throw new Error('ff'); }, Buffer.from('0102ff0304', 'hex')), Buffer.from('ff', 'hex'));
  await assert.rejects(minimizeFailure(targets.xThenY, 'rien'), /does not fail/);
});

test('une cible asynchrone qui ne répond pas, et une règle violée, sont des échecs', async () => {
  const hang = await fuzzCoverage((text) => (text.includes('z') ? new Promise(() => {}) : Promise.resolve(1)), { seeds: ['abc'], runs: 5_000, timeoutMs: 30, include: () => false, minimize: false });
  assert.equal(hang.failures[0].kind, 'timeout');
  const rule = await fuzzCoverage(fresh('safeParse'), { seeds: ['a=1&b=2'], runs: 20_000, include, check: (result, input) => !input.includes('&&') || 'deux esperluettes' });
  assert.equal(rule.failures[0].kind, 'check');
  assert.equal(rule.failures[0].message, 'deux esperluettes');
  assert.equal(rule.failures[0].minimized, '&&');
  await assert.rejects(fuzzCoverage(null), /needs a target function/);
});

const libFuzzerOutput = `INFO: Running with entropic power schedule (0xFF, 100).
INFO: Seed: 1234
#2	INITED cov: 3 ft: 3 corp: 1/1b exec/s: 0 rss: 30Mb
#1024	NEW    cov: 7 ft: 7 corp: 5/14b lim: 11 exec/s: 0 rss: 31Mb
=================================================================
==4242==ERROR: AddressSanitizer: heap-buffer-overflow on address 0x602000000154 at pc 0x0001 bp 0x0002 sp 0x0003
READ of size 1 at 0x602000000154 thread T0
    #0 0x55d0 in parse_record /src/parser.c:17:14
    #1 0x55d1 in LLVMFuzzerTestOneInput /src/harness.c:5:3
SUMMARY: AddressSanitizer: heap-buffer-overflow /src/parser.c:17:14 in parse_record
MS: 1 InsertByte-; base unit: adc83b19e793491b1c6ea0fd8b46cd9f32e592fc
artifact_prefix='/tmp/out/'; Test unit written to /tmp/out/crash-0eb8e4ed029b774d80f2b66408203801cb982a60
Base64: RlVaWg==
stat::number_of_executed_units: 1870
`;

test('la sortie de libFuzzer est lue : plantage, résumé, pile, fichier et entrée', () => {
  const parsed = parseLibFuzzerOutput(libFuzzerOutput);
  assert.equal(parsed.executions, 1870);
  assert.equal(parsed.coverage, 7);
  assert.equal(parsed.crashes.length, 1);
  const [crash] = parsed.crashes;
  assert.equal(crash.sanitizer, 'AddressSanitizer');
  assert.equal(crash.kind, 'heap-buffer-overflow');
  assert.match(crash.summary, /parser\.c:17:14 in parse_record/);
  assert.equal(crash.artifact, '/tmp/out/crash-0eb8e4ed029b774d80f2b66408203801cb982a60');
  assert.deepEqual(crash.input, Buffer.from('FUZZ'));
  assert.equal(crash.stack.length, 2);
  assert.deepEqual(parseLibFuzzerOutput('#10 DONE cov: 4 ft: 4 corp: 2/2b exec/s: 5\nDone 10 runs in 2 second(s)\n').crashes, []);
  const ub = parseLibFuzzerOutput('parser.c:9:12: runtime error: signed integer overflow: 2147483647 + 1 cannot be represented in type \'int\'\nSUMMARY: UndefinedBehaviorSanitizer: undefined-behavior parser.c:9:12\n');
  assert.equal(ub.crashes[0].kind, 'undefined-behavior');
  const fuzzerOwn = parseLibFuzzerOutput('==7== ERROR: libFuzzer: timeout after 3 seconds\nSUMMARY: libFuzzer: timeout\nartifact_prefix=\'./\'; Test unit written to ./timeout-abc\n');
  assert.deepEqual([fuzzerOwn.crashes[0].sanitizer, fuzzerOwn.crashes[0].kind, fuzzerOwn.crashes[0].artifact], ['libFuzzer', 'timeout', './timeout-abc']);
});

test('sans compilateur capable, le banc libFuzzer le dit par une erreur nommée', async () => {
  await assert.rejects(buildLibFuzzer({ sources: ['rien.c'], clang: path.join(os.tmpdir(), 'pas-de-clang-ici') }), (error) => error.code === 'ENOFUZZER' && /-fsanitize=fuzzer/.test(error.message));
  await assert.rejects(buildLibFuzzer({}), /needs sources or a harness/);
});

const runner = process.env.TESTKIT_FUZZER_RUNNER ? JSON.parse(process.env.TESTKIT_FUZZER_RUNNER) : undefined;

test('C : un banc libFuzzer est construit, lancé un temps donné, et rend le débordement trouvé', { skip: !runner && !findFuzzerClang() && 'aucun clang avec libFuzzer sur cette machine (TESTKIT_FUZZER_RUNNER pour passer par un conteneur)' }, async () => {
  const dir = fs.mkdtempSync(path.join(runner ? process.cwd() : os.tmpdir(), '.testkit-libfuzzer-'));
  try {
    fs.writeFileSync(path.join(dir, 'parser.c'), `#include <stddef.h>
#include <stdint.h>
int parse_record(const uint8_t *data, size_t size) {
  /* Le défaut : après l'en-tête « REC: », l'octet suivant est lu sans regarder la taille. */
  if (size >= 4 && data[0] == 'R' && data[1] == 'E' && data[2] == 'C' && data[3] == ':') return data[size + 1];
  return 0;
}
`);
    const harness = 'int parse_record(const unsigned char *data, unsigned long size);\nint LLVMFuzzerTestOneInput(const unsigned char *data, unsigned long size) { parse_record(data, size); return 0; }\n';
    const built = await buildLibFuzzer({ sources: [path.join(dir, 'parser.c')], harness, output: path.join(dir, 'banc'), runner });
    assert.ok(fs.existsSync(built.binary));
    const report = await runLibFuzzer({ binary: built.binary, corpusDir: path.join(dir, 'corpus'), maxTotalTimeSec: 60, runner });
    assert.equal(report.crashed, true, report.output.slice(-800));
    assert.equal(report.crashes[0].kind, 'heap-buffer-overflow');
    assert.equal(report.crashes[0].input.subarray(0, 4).toString(), 'REC:');
    assert.match(report.crashes[0].summary, /parse_record/);
    // Corrigé (la taille est regardée), le même banc tourne son temps sans rien trouver.
    fs.writeFileSync(path.join(dir, 'parser.c'), fs.readFileSync(path.join(dir, 'parser.c'), 'utf8').replace('return data[size + 1];', 'return size > 4 ? data[4] : 0;'));
    const fixed = await buildLibFuzzer({ sources: [path.join(dir, 'parser.c')], harness, output: path.join(dir, 'banc-sain'), runner });
    const clean = await runLibFuzzer({ binary: fixed.binary, corpusDir: path.join(dir, 'corpus-sain'), maxTotalTimeSec: 5, runner });
    assert.equal(clean.crashed, false, clean.output.slice(-800));
    assert.ok(clean.executions > 1_000);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
