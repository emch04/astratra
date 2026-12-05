import { assertSafeTestDatabaseUri, createFakeData, isDockerAvailable, isSafeTestDatabaseUri, startMongo, startPostgres, supportedCountries, UnsafeTestDatabaseError } from './src';
import type { FakeData, FakePerson, TestDatabase } from './src';

const data: FakeData = createFakeData({ country: 'CD', seed: 42 });
const people: FakePerson[] = data.people(3, { minAge: 6, maxAge: 18 });
const phone: string = data.phone();
const countries: string[] = supportedCountries();

async function exercise(): Promise<void> {
  assertSafeTestDatabaseUri('mongodb://localhost:27017/app_test', { allowRemoteHosts: ['ci-db.internal.example'] });
  const safe: boolean = isSafeTestDatabaseUri('mongodb+srv://x.mongodb.net/app');
  if (isDockerAvailable()) {
    const mongo: TestDatabase = await startMongo({ database: 'app_test' });
    const pg: TestDatabase = await startPostgres();
    await mongo.stop();
    await pg.stop();
  }
  try {
    assertSafeTestDatabaseUri('x');
  } catch (error) {
    if (error instanceof UnsafeTestDatabaseError) void error.reason;
  }
  void [people, phone, countries, safe];
}
void exercise;

import { evaluateAgent } from './src';
void evaluateAgent({ scenarios: [{ id: 'lookup', question: 'Find', expect: { content: [/found/] }, score: ({ text }) => text ? 1 : 0 }], run: async () => ({ text: 'found' }) });

// L'entrée sécurité : chaque famille d'essais garde ses types.
import { assertFuzz, gen, payloads, assertSafeRegex, assertConstantTime, assertAuthorizationMatrix, assertAtMost, faults, assertFailsClosed, assertNoSecrets, captureOutput, jwtAttacks, forgeJwt, assertVectors, standardVectors, assertRelation, relations, transforms, bombs, assertBounded, assertLockfile } from './security';
import type { FuzzReport, MatrixReport } from './security';

async function exerciseSecurity(): Promise<void> {
  const fuzzed: FuzzReport<string> = await assertFuzz((input: string) => input.trim(), { generator: gen.hostileString(), runs: 10 });
  const sql: string[] = payloads.sqlInjection;
  await assertSafeRegex(/^[a-z]+$/);
  assertConstantTime((b: Buffer) => b.length, { classes: [() => Buffer.alloc(8), () => Buffer.alloc(8, 1)] });
  const matrix: MatrixReport = await assertAuthorizationMatrix({ actors: { anonymous: null }, actions: ['read'], resources: { note: { owner: 'a' } }, expected: () => 'deny', attempt: () => 401 });
  await assertAtMost(async () => ({ status: 201 }), { max: 1 });
  const store = { increment: async () => 1 };
  await assertFailsClosed(store, 'increment', faults.rejecting(), async () => ({ status: 503 }));
  const { output } = await captureOutput(() => 1);
  assertNoSecrets(output, { secrets: ['secret-value'] });
  const forged: { name: string; token: string }[] = jwtAttacks(forgeJwt({ payload: { sub: 'u' }, secret: 's' }));
  await assertVectors(standardVectors.hotpRfc4226, ({ counter }) => String(counter));
  await assertRelation({ inputs: ['a'], transform: transforms.nfd, run: (s: string) => s, relation: relations.same });
  await assertBounded(() => bombs.gzip(1024));
  assertLockfile({ packages: {} });
  void fuzzed;
  void sql;
  void matrix;
  void forged;
}
void exerciseSecurity;

// 2.1.0 : les attaques par le réseau gardent leurs types.
import { runLoad, assertLoad, measureNetworkTiming, assertNetworkConstantTime, httpRequest, probeSmuggling, probeSlowConnections, probeOversized, probeWebSocketFrames, assertNoProbeFindings, wsFrame, openRawWebSocket, fuzzCoverage, assertFuzzCoverage, minimizeFailure, buildLibFuzzer, runLibFuzzer, distributedRace, assertDistributedAtMost, scanBlackBox, assertBlackBoxClean } from './security';
import type { LoadReport, CoverageFuzzReport, BlackBoxReport, SmugglingReport } from './security';

async function exerciseNetwork(): Promise<void> {
  const load: LoadReport = await runLoad({ url: 'http://127.0.0.1:3000/', connections: 4, durationMs: 100, rate: 50, memory: { pid: 1234 } });
  await assertLoad({ url: 'ws://127.0.0.1:3000/', kind: 'websocket', message: 'ping' }, { maxErrorRate: 0, maxP99Ms: 200 });
  const timing = await measureNetworkTiming((email: string) => httpRequest('http://127.0.0.1:3000/login', { method: 'POST', body: { email } }), { classes: ['known@example.test', () => 'unknown@example.test'] });
  await assertNetworkConstantTime(async (n: number) => n, { classes: [1, 2], attempts: 2 });
  const smuggling: SmugglingReport = await probeSmuggling('http://127.0.0.1:3000/');
  assertNoProbeFindings(smuggling, { allow: ['signed-content-length'] });
  assertNoProbeFindings(await probeSlowConnections('http://127.0.0.1:3000/', { mode: 'body' }));
  assertNoProbeFindings(await probeOversized('http://127.0.0.1:3000/'));
  assertNoProbeFindings(await probeWebSocketFrames('ws://127.0.0.1:3000/'));
  const frame: Buffer = wsFrame({ payload: 'x', mask: false, declaredLength: 2n ** 40n });
  const socket = await openRawWebSocket('ws://127.0.0.1:3000/');
  socket.send({ opcode: 'ping' });
  const fuzzed: CoverageFuzzReport<string> = await fuzzCoverage({ module: './parser.js', export: 'parse' }, { seeds: ['a=1'], include: /parser\.js$/ });
  await assertFuzzCoverage((b: Buffer) => b.length, { seeds: [Buffer.alloc(4)] });
  const smallest: string = await minimizeFailure((s: string) => s, 'abc');
  const built = await buildLibFuzzer({ sources: ['parser.c'], harness: 'int LLVMFuzzerTestOneInput(const unsigned char *d, unsigned long n) { return 0; }' });
  const ran = await runLibFuzzer({ binary: built.binary, maxTotalTimeSec: 5 });
  const raced = await distributedRace({ targets: ['http://a', 'http://b'], run: (url) => httpRequest(url), perTarget: 3 });
  await assertDistributedAtMost({ targets: ['http://a'], run: async () => ({ status: 200 }), max: 1 });
  const report: BlackBoxReport = await scanBlackBox('http://127.0.0.1:3000', { attackCatalogue: true, ignore: [{ kind: 'information-leak', what: 'server version' }] });
  await assertBlackBoxClean('http://127.0.0.1:3000', { name: 'service' });
  void [load, timing, frame, fuzzed, smallest, ran.crashed, raced.spreadMs, report.toText()];
}
void exerciseNetwork;
