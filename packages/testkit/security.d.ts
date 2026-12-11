/// <reference types="node" />
// Types of `@astratra/testkit/security`: security tests with no dependency, for node:test and Jest.

export interface Random {
  uint32(): number;
  float(): number;
  int(min: number, max: number): number;
  chance(probability: number): boolean;
  pick<T>(list: readonly T[]): T;
  bytes(length: number): Buffer;
  shuffle<T>(list: readonly T[]): T[];
  fork(label?: string): Random;
}
export function createRandom(seed?: number | string): Random;
export function hashString(text: string): number;
/** SECURITY_TEST_SEED when set (to replay a failure), otherwise the fallback. */
export function seedFromEnv(fallback?: number | string): number | string;

export const payloads: {
  sqlInjection: string[];
  xss: string[];
  templateInjection: string[];
  pathTraversal: string[];
  commandInjection: string[];
  headerInjection: string[];
  unicode: string[];
  invalidUtf8(): Buffer[];
  numbers: number[];
  numericStrings: string[];
  noSqlOperators(): Record<string, unknown>[];
  prototypePollution(): Record<string, unknown>[];
  prototypeKeys: string[];
  ssrfUrls: string[];
  ipv6SameSubnet: string[];
  ipSpoofHeaders: Record<string, string>[];
  filenames: string[];
  emails: string[];
  contentTypes: string[];
  passwords: string[];
  all(): string[];
};

export function forgeJwt(options: { header?: Record<string, unknown>; payload?: unknown; secret?: string | Buffer; alg?: 'none' | 'HS256' | 'HS384' | 'HS512' | string }): string;
export function jwtAttacks(token: string, options?: { publicKey?: string | import('node:crypto').KeyObject }): { name: string; token: string }[];
export function jwtClaimAttacks(payload?: Record<string, unknown>, options?: { audience?: string; issuer?: string }): { name: string; payload: Record<string, unknown> }[];
export function decodeJwtPart(part: string): unknown;

export interface Generator<T> {
  generate(random: Random): T;
  shrink(value: T): T[];
}
export const gen: {
  constant<T>(value: T): Generator<T>;
  integer(min?: number, max?: number): Generator<number>;
  edgeNumber(): Generator<number>;
  boolean(): Generator<boolean>;
  elements<T>(list: readonly T[]): Generator<T>;
  oneOf<T>(...generators: Generator<T>[]): Generator<T>;
  string(options?: { min?: number; max?: number; alphabet?: 'alnum' | 'ascii' | 'hostile' | string }): Generator<string>;
  hostileString(): Generator<string>;
  bytes(options?: { min?: number; max?: number }): Generator<Buffer>;
  array<T>(item: Generator<T>, options?: { min?: number; max?: number }): Generator<T[]>;
  record<S extends Record<string, Generator<unknown>>>(shape: S): Generator<{ [K in keyof S]: S[K] extends Generator<infer V> ? V : never }>;
  json(options?: { depth?: number }): Generator<unknown>;
  mutated<T extends string | Buffer>(seeds: readonly T[]): Generator<T>;
  map<T, U>(generator: Generator<T>, transform: (value: T) => U): Generator<U>;
};
export const ALPHABETS: Record<'alnum' | 'ascii' | 'hostile', string>;

export interface PropertyReport<T> {
  passed: boolean;
  runs: number;
  seed: number | string;
  run?: number;
  original?: T;
  counterexample?: T;
  shrinks?: number;
  message?: string;
  error?: unknown;
}
export function checkProperty<T>(generator: Generator<T>, property: (value: T) => unknown, options?: { runs?: number; seed?: number | string; maxShrinks?: number }): Promise<PropertyReport<T>>;
export function assertProperty<T>(generator: Generator<T>, property: (value: T) => unknown, options?: { runs?: number; seed?: number | string; maxShrinks?: number; name?: string }): Promise<PropertyReport<T>>;

export interface FuzzFailure<T> { run: number; seed: number | string; input: T; ms: number; kind: 'crash' | 'timeout' | 'slow' | 'check'; message: string; error?: unknown; result?: unknown }
export interface FuzzOptions<T> {
  generator: Generator<T>;
  runs?: number;
  seed?: number | string;
  timeoutMs?: number;
  isExpectedError?: (error: unknown, input: T) => boolean;
  /** Return false or a message to fail the run. */
  check?: (result: unknown, input: T) => unknown;
  stopAfter?: number;
  name?: string;
}
export interface FuzzReport<T> { passed: boolean; runs: number; seed: number | string; slowestMs: number; failures: FuzzFailure<T>[] }
export function fuzz<T>(target: (input: T) => unknown, options: FuzzOptions<T>): Promise<FuzzReport<T>>;
export function assertFuzz<T>(target: (input: T) => unknown, options: FuzzOptions<T>): Promise<FuzzReport<T>>;
export function defaultExpectedError(error: unknown): boolean;

export interface RegexAttack { prefix: string; pump: string; suffix: string }
export interface RegexReport { safe: boolean; regex: string; tried?: number; attack?: RegexAttack; length?: number; ms?: number; input?: string }
export function checkRegex(regex: RegExp, options?: { maxMs?: number; maxLength?: number; attacks?: RegexAttack[] }): Promise<RegexReport>;
export function assertSafeRegex(regex: RegExp, options?: { maxMs?: number; maxLength?: number; attacks?: RegexAttack[] }): Promise<RegexReport>;
export function attackCandidates(regex: RegExp): RegexAttack[];
export function extractRegexLiterals(sourceText: string): RegExp[];
export interface LinearTimeOptions<T> { build: (size: number) => T; sizes?: number[]; repeats?: number; maxExponent?: number; minMs?: number; maxMs?: number; name?: string }
export interface LinearTimeReport { linear: boolean; timings: { size: number; ms: number }[]; exponent: number | null; reason?: string }
export function checkLinearTime<T>(fn: (input: T) => unknown, options: LinearTimeOptions<T>): LinearTimeReport;
export function assertLinearTime<T>(fn: (input: T) => unknown, options: LinearTimeOptions<T>): LinearTimeReport;

export const bombs: {
  deepJsonArray(depth?: number): string;
  deepJsonObject(depth?: number): string;
  wideJsonObject(keys?: number): string;
  wideJsonArray(items?: number): string;
  hugeString(bytes?: number, char?: string): string;
  endlessLine(bytes?: number): string;
  gzip(bytes?: number): Buffer;
  deflateRaw(bytes?: number): Buffer;
  brotli(bytes?: number): Buffer;
  nestedGzip(bytes?: number): Buffer;
  manyHeaders(count?: number): Record<string, string>;
  hugeHeader(bytes?: number): Record<string, string>;
  repeatedQuery(count?: number, key?: string): string;
  deepQuery(depth?: number): string;
};
export interface BoundedReport { bounded: boolean; ms: number; growthMB: number; refused: boolean; error?: unknown; result?: unknown; problems: string[] }
export function checkBounded(run: () => unknown, options?: { maxMs?: number; maxHeapGrowthMB?: number; sampleEveryMs?: number }): Promise<BoundedReport>;
export function assertBounded(run: () => unknown, options?: { maxMs?: number; maxHeapGrowthMB?: number; sampleEveryMs?: number; name?: string }): Promise<BoundedReport>;

export interface CompareOptions<T> {
  reference: (input: T) => unknown;
  candidate: (input: T) => unknown;
  inputs?: T[];
  generator?: Generator<T>;
  runs?: number;
  seed?: number | string;
  normalize?: (value: unknown, input: T) => unknown;
  normalizeError?: (error: unknown, input: T) => unknown;
  equal?: (a: unknown, b: unknown) => boolean;
  stopAfter?: number;
  name?: string;
}
export interface Outcome { ok: boolean; value?: unknown; message?: string }
export interface CompareReport<T> { same: boolean; compared: number; seed: number | string; mismatches: { index: number; input: T; reference: Outcome; candidate: Outcome }[] }
export function compareImplementations<T>(options: CompareOptions<T>): Promise<CompareReport<T>>;
export function assertSameBehavior<T>(options: CompareOptions<T>): Promise<CompareReport<T>>;

export interface Vector<I = unknown> { id: string; input: I; expected: 'valid' | 'invalid' | 'acceptable' | unknown; comment?: string }
export interface VectorReport { passed: boolean; total: number; failures: { vector: Vector; outcome: { ok: boolean; value?: unknown; error?: unknown } }[] }
export function runVectors<I>(vectors: Vector<I>[], run: (input: I, vector: Vector<I>) => unknown, options?: { equal?: (a: unknown, b: unknown) => boolean }): Promise<VectorReport>;
export function assertVectors<I>(vectors: Vector<I>[], run: (input: I, vector: Vector<I>) => unknown, options?: { equal?: (a: unknown, b: unknown) => boolean; name?: string; source?: string }): Promise<VectorReport>;
export function fromWycheproof(file: { testGroups: { tests: { tcId: number; result: string; comment?: string; flags?: string[] }[] }[] }): Vector[];
export const standardVectors: {
  hotpRfc4226: Vector<{ secret: Buffer; counter: number; digits: number; algorithm: string }>[];
  totpRfc6238: Vector<{ secret: Buffer; time: number; step: number; digits: number; algorithm: string }>[];
  jwsHs256Rfc7515: Vector<{ token: string; jwk: { kty: 'oct'; k: string } }>[];
  sigV4S3Aws: Vector<{ credentials: { accessKeyId: string; secretAccessKey: string }; region: string; service: string; date: string; host: string; kind: 'header' | 'presign'; method: string; key: string; query: Record<string, string>; headers: Record<string, string>; payload?: string; expiresIn?: number }>[];
  webPushRfc8291: (Vector<{ plaintext: Buffer; asPublic: string; asPrivate: string; uaPublic: string; uaPrivate: string; salt: string; authSecret: string; recordSize: number }> & { expected: { ecdhSecret: string; ikm: string; cek: string; nonce: string; body: string } })[];
};

export interface RelationOutcome { ok: boolean; value?: unknown; error?: unknown }
export interface RelationOptions<T> {
  inputs?: T[];
  generator?: Generator<T>;
  runs?: number;
  seed?: number | string;
  transform: (input: T, random: Random) => T;
  run: (input: T) => unknown;
  relation?: (a: RelationOutcome, b: RelationOutcome, input: T, changed: T) => unknown;
  stopAfter?: number;
  name?: string;
}
export interface RelationReport<T> { holds: boolean; checked: number; seed: number | string; failures: { input: T; changed: T; a: RelationOutcome; b: RelationOutcome }[] }
export function checkRelation<T>(options: RelationOptions<T>): Promise<RelationReport<T>>;
export function assertRelation<T>(options: RelationOptions<T>): Promise<RelationReport<T>>;
export const relations: {
  same(a: RelationOutcome, b: RelationOutcome): boolean;
  bothRefused(a: RelationOutcome, b: RelationOutcome): boolean;
  neverMorePermissive(a: RelationOutcome, b: RelationOutcome): boolean;
  changedRefused(a: RelationOutcome, b: RelationOutcome): boolean;
};
export const transforms: {
  reorderKeys<T>(value: T, random: Random): T;
  reformatJson(text: string, random: Random): string;
  upperCase(text: string): string;
  lowerCase(text: string): string;
  nfd(text: string): string;
  nfc(text: string): string;
  zeroWidth(text: string, random: Random): string;
  surroundingSpaces(text: string): string;
  percentEncode(text: string): string;
  flipBit<T extends string | Buffer>(value: T, random: Random): T;
};

export interface TimingOptions<T> { classes: [((random: Random) => T) | T, ((random: Random) => T) | T]; samples?: number; batch?: number; warmup?: number; seed?: number | string; copyInputs?: boolean }
export interface TimingMeasure { t: number; absT: number; percentile?: number; meanA?: number; meanB?: number; countA?: number; countB?: number }
export function measureTiming<T>(fn: (input: T) => unknown, options: TimingOptions<T>): TimingMeasure;
export function checkConstantTime<T>(fn: (input: T) => unknown, options: TimingOptions<T> & { threshold?: number; attempts?: number }): { constant: boolean; threshold: number; runs: TimingMeasure[] };
export function assertConstantTime<T>(fn: (input: T) => unknown, options: TimingOptions<T> & { threshold?: number; attempts?: number; name?: string }): { constant: boolean; threshold: number; runs: TimingMeasure[] };
export function welchT(a: number[], b: number[]): number;
/** Welch's t over two series of durations, after several trims of the extremes (dudect); the strongest one counts. */
export function strongestDifference(times: [number[], number[]]): { t: number; absT: number; percentile?: number; meanA?: number; meanB?: number; countA?: number; countB?: number };

export function captureOutput<T>(run: () => T | Promise<T>, options?: { passThrough?: boolean }): Promise<{ output: string; result?: T; error?: unknown }>;
export interface SecretFinding { kind: string; encoding?: string; excerpt: string }
export interface SecretOptions { secrets?: unknown[]; patterns?: { kind: string; pattern: RegExp }[]; allow?: (string | RegExp)[]; name?: string }
export function findSecrets(text: string, options?: SecretOptions): SecretFinding[];
export function assertNoSecrets(text: string, options?: SecretOptions): void;
export const DEFAULT_SECRET_PATTERNS: { kind: string; pattern: RegExp }[];

export type Decision = 'allow' | 'deny';
export interface MatrixCell { actor: string; action: string; resource: string; expected: Decision; actual: Decision; detail?: unknown }
export interface MatrixOptions<C, R> {
  actors: Record<string, C>;
  actions: string[];
  resources: Record<string, R>;
  expected: (cell: { actor: string; action: string; resource: string; context: C; target: R }) => Decision;
  attempt: (cell: { actor: string; context: C; action: string; resource: string; target: R }) => boolean | number | { status?: number; statusCode?: number; allowed?: boolean } | Promise<boolean | number | { status?: number; statusCode?: number; allowed?: boolean }>;
  name?: string;
}
export interface MatrixReport { passed: boolean; cells: MatrixCell[]; wrong: MatrixCell[]; tooOpen: MatrixCell[]; tooClosed: MatrixCell[] }
export function checkAuthorizationMatrix<C, R>(options: MatrixOptions<C, R>): Promise<MatrixReport>;
export function assertAuthorizationMatrix<C, R>(options: MatrixOptions<C, R>): Promise<MatrixReport>;
export function assertNoCrossAccountAccess<C, R>(options: { owner: C; intruder: C; resources: Record<string, R>; actions?: string[]; attempt: MatrixOptions<C, R>['attempt']; name?: string }): Promise<MatrixReport>;

export interface RaceOutcome<T> { index: number; ok: boolean; value?: T; error?: unknown }
export function race<T>(run: (index: number) => T | Promise<T>, options?: { concurrency?: number }): Promise<{ outcomes: RaceOutcome<T>[]; succeeded: RaceOutcome<T>[]; failed: RaceOutcome<T>[] }>;
export function assertAtMost<T>(run: (index: number) => T | Promise<T>, options?: { max?: number; concurrency?: number; isSuccess?: (outcome: RaceOutcome<T>) => boolean; name?: string }): Promise<{ outcomes: RaceOutcome<T>[]; succeeded: RaceOutcome<T>[]; failed: RaceOutcome<T>[]; successes: RaceOutcome<T>[] }>;

type Fault = ((...args: unknown[]) => unknown) | ((original: (...args: unknown[]) => unknown) => (...args: unknown[]) => unknown);
export const faults: {
  throwing(error?: unknown): Fault;
  rejecting(error?: unknown): Fault;
  hanging(): Fault;
  delayed(ms: number): Fault;
  flaky(every?: number, error?: unknown): Fault;
  returning(value: unknown): Fault;
};
export function withFault<T>(target: object, method: string, fault: Fault, run: () => T | Promise<T>): Promise<T>;
export function assertFailsClosed(target: object, method: string, fault: Fault, run: () => unknown, options?: { isDenied?: (value: unknown) => boolean; name?: string }): Promise<{ ok: boolean; value?: unknown; error?: unknown }>;

export interface MutationCase { name: string; file: string; before: string; after: string }
export interface MutationResult { name: string; file: string; killed: boolean; exitCode: number | null; timedOut: boolean; output: string }
export interface MutationOptions { cwd?: string; cases: MutationCase[]; command?: [string, string[]] | string[]; timeoutMs?: number; env?: NodeJS.ProcessEnv; onResult?: (result: MutationResult) => void; baseline?: boolean; /** Plateforme visée (par défaut process.platform) : sous Windows, npm, npx, pnpm et yarn passent par leur script JavaScript, sans shell ; tout autre .cmd ou .bat est refusé. */ platform?: string }
export function runMutations(options: MutationOptions): { allKilled: boolean; results: MutationResult[]; survivors: MutationResult[] };
export function assertMutationsKilled(options: MutationOptions): { allKilled: boolean; results: MutationResult[]; survivors: MutationResult[] };

export interface LockfileProblem { name: string; key: string; problem: string }
export interface LockfileOptions { allowedRegistries?: string[]; allowInstallScripts?: string[]; allowSha1?: boolean }
export function checkLockfile(lockfile: string | object, options?: LockfileOptions): { passed: boolean; problems: LockfileProblem[]; packages: number };
export function assertLockfile(lockfile: string | object, options?: LockfileOptions): { passed: boolean; problems: LockfileProblem[]; packages: number };
export interface AllowlistOptions { packageJsons: string | string[]; allowed: string[] | Record<string, string>; includeDev?: boolean; ignore?: (string | RegExp)[] }
export function checkDependencyAllowlist(options: AllowlistOptions): { passed: boolean; unexpected: { name: string; file: string; field: string }[]; unused: string[] };
export function assertDependencyAllowlist(options: AllowlistOptions): { passed: boolean; unexpected: { name: string; file: string; field: string }[]; unused: string[] };

export function describeValue(value: unknown, max?: number): string;

// --- 2.1.0 : attaques par le réseau (à n'employer que contre vos propres systèmes ou avec une autorisation écrite) ---

export interface HttpAnswer { status: number; headers: Record<string, string | string[] | undefined>; rawHeaders: string[]; body: Buffer; text: string; truncated: boolean; ms: number }
export interface HttpRequestOptions { method?: string; headers?: Record<string, string>; body?: string | Buffer | object; path?: string; timeoutMs?: number; agent?: unknown; maxBytes?: number; rejectUnauthorized?: boolean }
/** A request whose path is sent as written (never normalized), any method allowed; never throws on a status. */
export function httpRequest(url: string | URL, options?: HttpRequestOptions): Promise<HttpAnswer>;
export function connectRaw(url: string | URL, options?: { timeoutMs?: number; rejectUnauthorized?: boolean }): Promise<{ socket: import('node:net').Socket; target: { secure: boolean; host: string; port: number; path: string; hostHeader: string; origin: string } }>;
export interface RawResponse { status: number; reason: string; version: string; headers: Record<string, string>; body: Buffer; text: string; complete: boolean }
export function parseHttpResponses(buffer: Buffer): RawResponse[];

export interface Percentiles { count: number; min: number | null; mean: number | null; p50: number | null; p95: number | null; p99: number | null; max: number | null }
export function percentiles(values: number[]): Percentiles;
export interface MemorySample { t: number; rssBytes: number }
export interface MemoryTrend { samples: number; slopeBytesPerSecond: number; growthBytes: number; startBytes: number | null; endBytes: number | null; peakBytes: number | null; leaking: boolean }
export function readProcessMemory(pid: number): Promise<number | null>;
export function watchProcessMemory(pid: number, options?: { intervalMs?: number }): { samples: MemorySample[]; stop(): Promise<{ samples: MemorySample[] }> };
export function memoryTrend(samples: MemorySample[], options?: { warmupMs?: number; maxSlopeBytesPerSecond?: number }): MemoryTrend;
export interface LoadOptions {
  url: string | URL;
  kind?: 'http' | 'websocket' | 'sse';
  connections?: number;
  durationMs?: number;
  /** Target rate for the whole run, per second; without it each connection goes as fast as the server answers. */
  rate?: number;
  timeoutMs?: number;
  method?: string;
  headers?: Record<string, string>;
  body?: string | Buffer | object;
  request?: (count: number, connection: number) => { url?: string; method?: string; headers?: Record<string, string>; body?: string | Buffer | object; path?: string } | undefined | Promise<{ url?: string; method?: string; headers?: Record<string, string>; body?: string | Buffer | object; path?: string } | undefined>;
  message?: string | Buffer | ((count: number, connection: number) => string | Buffer);
  memory?: { pid: number; intervalMs?: number; warmupMs?: number; maxSlopeBytesPerSecond?: number };
  isFailure?: (status: number) => boolean;
  rejectUnauthorized?: boolean;
  name?: string;
}
export interface LoadReport {
  kind: 'http' | 'websocket' | 'sse';
  url: string;
  connections: number;
  durationMs: number;
  requests: number;
  failed: number;
  errorRate: number;
  throughput: number;
  statuses: Record<string, number>;
  errors: Record<string, number>;
  latency: Percentiles;
  bytes: number;
  connectionsOpened?: number;
  connectionsDropped?: number;
  events?: number;
  eventGap?: Percentiles;
  memory?: MemoryTrend & { pid: number; samples: MemorySample[] };
}
export function runLoad(options: LoadOptions): Promise<LoadReport>;
export function assertLoad(options: LoadOptions, limits?: { maxErrorRate?: number; maxP50Ms?: number; maxP95Ms?: number; maxP99Ms?: number; minThroughput?: number }): Promise<LoadReport>;

export interface NetworkTimingMeasure { t: number; absT: number; percentile?: number; meanAMs?: number; meanBMs?: number; medianAMs: number; medianBMs: number; differenceMs: number; countA: number; countB: number }
export interface NetworkTimingOptions<T> { classes: [((random: Random) => T) | T, ((random: Random) => T) | T]; samples?: number; warmup?: number; seed?: number | string }
export function measureNetworkTiming<T>(send: (input: T, which: 0 | 1) => Promise<unknown>, options: NetworkTimingOptions<T>): Promise<NetworkTimingMeasure>;
export function checkNetworkTiming<T>(send: (input: T, which: 0 | 1) => Promise<unknown>, options: NetworkTimingOptions<T> & { threshold?: number; attempts?: number; minDifferenceMs?: number }): Promise<{ constant: boolean; threshold: number; runs: NetworkTimingMeasure[] }>;
export function assertNetworkConstantTime<T>(send: (input: T, which: 0 | 1) => Promise<unknown>, options: NetworkTimingOptions<T> & { threshold?: number; attempts?: number; minDifferenceMs?: number; name?: string }): Promise<{ constant: boolean; threshold: number; runs: NetworkTimingMeasure[] }>;

export type RawPart = string | Buffer | { data: string | Buffer; delayMs?: number };
export interface RawExchange { connected: boolean; raw: Buffer; responses: RawResponse[]; closedByServer: boolean; timedOut: boolean; bytesSent: number; ms: number; error?: string | null }
export function rawExchange(url: string | URL, parts: RawPart | RawPart[], options?: { timeoutMs?: number; idleMs?: number; rejectUnauthorized?: boolean; stopWhenAnswered?: boolean }): Promise<RawExchange>;
export interface SlowConnectionsReport { probe: 'slow-connections'; mode: 'headers' | 'body'; connections: number; connected: number; durationMs: number; heldOpen: number; closed: number; firstClosedAfterMs: number | null; lastClosedAfterMs: number | null; statuses: Record<string, number>; servedDuringAttack: boolean; normalRequest: { ok: boolean; status?: number; ms?: number; error?: string }; vulnerable: boolean }
export function probeSlowConnections(url: string | URL, options?: { mode?: 'headers' | 'body'; connections?: number; durationMs?: number; intervalMs?: number; timeoutMs?: number; rejectUnauthorized?: boolean }): Promise<SlowConnectionsReport>;
export type ProbeVerdict = 'refused' | 'accepted' | 'unclear';
export interface OversizedCase { kind: 'header' | 'header-count' | 'body' | 'chunked-body'; size: number; name: string; status: number | null; verdict: ProbeVerdict; bytesSent: number; closedByServer: boolean; ms: number }
export interface OversizedReport { probe: 'oversized'; cases: OversizedCase[]; accepted: string[]; vulnerable: boolean }
export function probeOversized(url: string | URL, options?: { headerBytes?: number[]; headerCount?: number[]; bodyBytes?: number[]; chunkedBodyBytes?: number[]; method?: string; timeoutMs?: number; rejectUnauthorized?: boolean }): Promise<OversizedReport>;
export interface SmugglingCase { name: string; description: string; status: number | null; statuses: number[]; responses: number; verdict: ProbeVerdict; reading: 'content-length' | 'transfer-encoding' | null; smuggled: boolean; closedByServer: boolean }
export interface SmugglingReport { probe: 'smuggling'; baseline: { status: number | null; responses: number }; cases: SmugglingCase[]; accepted: string[]; vulnerable: boolean }
export function probeSmuggling(url: string | URL, options?: { method?: string; timeoutMs?: number; idleMs?: number; rejectUnauthorized?: boolean }): Promise<SmugglingReport>;
export interface WsFrameSpec { opcode?: 'continuation' | 'text' | 'binary' | 'close' | 'ping' | 'pong' | number; payload?: string | Buffer; fin?: boolean; mask?: boolean; maskKey?: Buffer; rsv?: number; declaredLength?: number | bigint; lengthBytes?: 0 | 2 | 8 }
export interface WsFrame { fin: boolean; rsv: number; opcode: number; type: string; masked: boolean; payload: Buffer; code?: number; reason?: string }
export function wsFrame(spec?: WsFrameSpec): Buffer;
export function readWsFrames(buffer: Buffer): { frames: WsFrame[]; rest: Buffer };
export interface RawWebSocket { socket: import('node:net').Socket; status: number; headers: Record<string, string>; readonly closed: boolean; readonly closedBy: 'client' | 'server' | null; readonly error?: Error; frames: WsFrame[]; send(frame: Buffer | string | WsFrameSpec): boolean; sendRaw(bytes: Buffer | string): boolean; nextFrame(waitMs?: number): Promise<WsFrame | null>; close(): void }
export function openRawWebSocket(url: string | URL, options?: { headers?: Record<string, string>; timeoutMs?: number; rejectUnauthorized?: boolean; protocols?: string | string[] }): Promise<RawWebSocket>;
export const WS_OPCODES: { continuation: 0; text: 1; binary: 2; close: 8; ping: 9; pong: 10 };
export interface WebSocketFramesCase { name: string; description: string; outcome: 'closed' | 'dropped' | 'answered' | 'swallowed' | 'held'; closeCode: number | null; answer?: string; verdict: 'refused' | 'accepted' }
export interface WebSocketFramesReport { probe: 'websocket-frames'; baseline: { outcome: string; verdict: string; closeCode?: number | null }; cases: WebSocketFramesCase[]; accepted: string[]; vulnerable: boolean }
export function probeWebSocketFrames(url: string | URL, options?: { waitMs?: number; timeoutMs?: number; headers?: Record<string, string>; rejectUnauthorized?: boolean }): Promise<WebSocketFramesReport>;
export function assertNoProbeFindings<R extends SlowConnectionsReport | OversizedReport | SmugglingReport | WebSocketFramesReport>(report: R, options?: { name?: string; allow?: string[] }): R;

export type CoverageTarget<T> = ((input: T) => unknown) | { module: string; export?: string } | { load: () => ((input: T) => unknown) | Promise<(input: T) => unknown> };
export interface CoverageFuzzOptions<T> {
  seeds?: T[];
  runs?: number;
  durationMs?: number;
  seed?: number | string;
  timeoutMs?: number;
  /** Files whose coverage guides the search: a RegExp, part of a path, a list, or a function of the script URL. */
  include?: RegExp | string | string[] | ((url: string) => boolean);
  dictionary?: (string | Buffer)[];
  autoDictionary?: boolean;
  maxLength?: number;
  corpusDir?: string;
  isExpectedError?: (error: unknown, input: T) => boolean;
  check?: (result: unknown, input: T) => boolean | string | void | Promise<boolean | string | void>;
  stopAfter?: number;
  minimize?: boolean;
  as?: 'string' | 'buffer';
  name?: string;
}
export interface CoverageFuzzFailure<T> { run: number; seed: number | string; input: T; minimized?: T; kind: 'crash' | 'timeout' | 'slow' | 'check'; message: string; error?: unknown; result?: unknown; ms: number }
export interface CoverageFuzzReport<T> {
  passed: boolean;
  runs: number;
  seed: number | string;
  ms: number;
  corpus: T[];
  newCoverageRuns: number;
  dictionary: number;
  coverage: { functions: { url: string; functionName: string; line: number | null; reached: boolean }[]; functionsReached: number; withoutBlocks: number; uncovered: { url: string; functionName: string; line: number | null; startOffset: number; endOffset: number; source: string | null }[] };
  failures: CoverageFuzzFailure<T>[];
}
export function fuzzCoverage<T extends string | Buffer = string>(target: CoverageTarget<T>, options?: CoverageFuzzOptions<T>): Promise<CoverageFuzzReport<T>>;
export function assertFuzzCoverage<T extends string | Buffer = string>(target: CoverageTarget<T>, options?: CoverageFuzzOptions<T>): Promise<CoverageFuzzReport<T>>;
export function minimizeFailure<T extends string | Buffer>(target: (input: T) => unknown, input: T, options?: { timeoutMs?: number; isExpectedError?: (error: unknown, input: T) => boolean; check?: (result: unknown, input: T) => boolean | string | void | Promise<boolean | string | void>; maxRuns?: number }): Promise<T>;

export interface LibFuzzerCrash { sanitizer: string; kind: string; message?: string; summary: string; stack: string[]; artifact: string | null; input: Buffer | null }
export function findFuzzerClang(options?: { clang?: string }): string | null;
export function buildLibFuzzer(options: { sources?: string[]; harness?: string; output?: string; clang?: string; runner?: string[]; sanitizers?: string[]; flags?: string[]; includeDirs?: string[]; timeoutMs?: number }): Promise<{ binary: string; command: string[]; output: string }>;
export function runLibFuzzer(options: { binary: string; corpusDir?: string; artifactDir?: string; maxTotalTimeSec?: number; maxLen?: number; seed?: number; dictionary?: string; inputTimeoutSec?: number; args?: string[]; runner?: string[]; env?: NodeJS.ProcessEnv }): Promise<{ crashed: boolean; crashes: LibFuzzerCrash[]; executions: number | null; coverage: number | null; exitCode: number | null; timedOut: boolean; output: string; command: string[] }>;
export function parseLibFuzzerOutput(text: string): { crashes: LibFuzzerCrash[]; executions: number | null; coverage: number | null };

export interface DistributedOutcome<T> { target: string; index: number; ok: boolean; value?: T; error?: unknown; startedAt: number }
export interface DistributedReport<T> { targets: { target: string; attempts: number; succeeded: number; errors: Record<string, number> }[]; total: number; outcomes: DistributedOutcome<T>[]; succeeded: DistributedOutcome<T>[]; failed: DistributedOutcome<T>[]; spreadMs: number }
export interface DistributedOptions<T> { targets: string[]; run: (target: string, index: number) => T | Promise<T>; perTarget?: number; isSuccess?: (outcome: DistributedOutcome<T>) => boolean }
export function distributedRace<T>(options: DistributedOptions<T>): Promise<DistributedReport<T>>;
export function assertDistributedAtMost<T>(options: DistributedOptions<T> & { max?: number; name?: string }): Promise<DistributedReport<T> & { successes: DistributedOutcome<T>[] }>;

export type BlackBoxKind = 'missing-security-header' | 'insecure-cookie' | 'information-leak' | 'dangerous-method' | 'reflected-input' | 'reflected-payload' | 'openapi-exposed';
export interface BlackBoxFinding { kind: BlackBoxKind; severity: 'high' | 'medium' | 'low'; message: string; detail: Record<string, unknown> }
export interface BlackBoxReport { base: string; unreachable: boolean; error?: string; routes: { path: string; source: string; params?: string[] }[]; findings: BlackBoxFinding[]; severityCounts: { high: number; medium: number; low: number }; clean: boolean; toText(): string }
export interface BlackBoxOptions { commonPaths?: string[]; routes?: (string | { path: string; params?: string[] })[]; commonParams?: string[]; attackCatalogue?: boolean; maxRoutesToAttack?: number; timeoutMs?: number; headers?: Record<string, string>; ignore?: (BlackBoxKind | { kind: BlackBoxKind; what?: string; header?: string })[]; rejectUnauthorized?: boolean; concurrency?: number }
export function scanBlackBox(base: string | URL, options?: BlackBoxOptions): Promise<BlackBoxReport>;
export function assertBlackBoxClean(base: string | URL, options?: BlackBoxOptions & { name?: string }): Promise<BlackBoxReport>;
