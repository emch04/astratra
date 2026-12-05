'use strict';

const { AssertionError } = require('node:assert');
const crypto = require('node:crypto');
const fs = require('node:fs');
const Module = require('node:module');
const path = require('node:path');
const { fileURLToPath } = require('node:url');
const { createRandom, seedFromEnv } = require('./random');
const { describeValue } = require('./describe');
const { defaultExpectedError } = require('./fuzz');

/**
 * Le fuzz guidé par la couverture. Après chaque essai, V8 dit quel code vient de tourner (node:inspector,
 * `Profiler.takePreciseCoverage`, au bloc près) : une entrée qui atteint du code jamais atteint est gardée dans le
 * corpus, et les suivantes sont fabriquées à partir d'elle. Pas à pas, la recherche franchit des conditions que le
 * hasard seul ne franchit jamais. Le dictionnaire (les chaînes et les nombres écrits dans les fichiers suivis)
 * fournit les mots entiers ; le corpus se garde sur le disque ; un échec est réduit au plus petit cas qui casse.
 *
 * Limites : la couverture précise est un réglage du processus entier. Deux recherches ne tournent pas en même temps
 * (elles attendent leur tour), et un autre relevé de couverture en cours (NODE_V8_COVERAGE, un outil de couverture)
 * est faussé pendant la recherche. Une boucle sans fin synchrone ne peut pas être interrompue.
 */

let turn = Promise.resolve();

async function fuzzCoverage(target, options = {}) {
  const valid = typeof target === 'function' || (target && typeof target === 'object' && (typeof target.module === 'string' || typeof target.load === 'function'));
  if (!valid) throw new TypeError('fuzzCoverage needs a target function, { module, export } or { load }.');
  const previous = turn;
  let release;
  turn = new Promise((resolve) => (release = resolve));
  await previous;
  try {
    return await search(target, options);
  } finally {
    release();
  }
}

async function search(given, { seeds = [], runs = 10_000, durationMs, seed = 1, timeoutMs = 250, include, dictionary = [], autoDictionary = true, maxLength = 4096, corpusDir, isExpectedError = defaultExpectedError, check, stopAfter = 1, minimize = true, as } = {}) {
  const usedSeed = seedFromEnv(seed);
  const random = createRandom(usedSeed);
  const binary = as ? as === 'buffer' : seeds.length > 0 && Buffer.isBuffer(seeds[0]);
  const ops = binary ? bufferOps : stringOps;
  const included = includeFilter(include);
  const sources = new Map();
  const known = new Map();
  const tokens = new Map();
  const addToken = (token) => {
    const value = ops.fromToken(token);
    if (ops.length(value) > 0 && ops.length(value) <= 64 && tokens.size < 512) tokens.set(ops.key(value), value);
  };
  dictionary.forEach(addToken);

  const corpus = [];
  const corpusKeys = new Set();
  const keep = (input, save) => {
    const key = ops.key(input);
    if (corpusKeys.has(key)) return false;
    corpusKeys.add(key);
    corpus.push(input);
    if (save && corpusDir) writeEntry(corpusDir, input);
    return true;
  };
  if (corpusDir) {
    fs.mkdirSync(corpusDir, { recursive: true });
    for (const name of fs.readdirSync(corpusDir).sort()) {
      const file = path.join(corpusDir, name);
      if (fs.statSync(file).isFile()) keep(binary ? fs.readFileSync(file) : fs.readFileSync(file, 'utf8'), false);
    }
  }
  for (const entry of seeds) keep(binary ? Buffer.from(entry) : String(entry), true);
  if (!corpus.length) keep(ops.empty, false);

  const coverage = await openCoverage();
  let restoreModules = () => {};
  let target = given;
  // Ce qu'un relevé apporte : une fonction atteinte pour la première fois, ou des octets de code jamais atteints
  // jusque-là. Pour chaque fonction, on garde ce qui n'a encore jamais tourné ; un relevé le rétrécit, ou non.
  const absorb = (result) => {
    let gained = false;
    for (const script of result) {
      if (!script.url || !included(script.url)) continue;
      if (!sources.has(script.url)) {
        const text = readSource(script.url);
        sources.set(script.url, text);
        if (autoDictionary && text) for (const token of literalsOf(text, binary)) addToken(token);
      }
      for (const fn of script.functions) {
        const [whole, ...inner] = fn.ranges;
        const key = `${script.url}:${whole.startOffset}:${whole.endOffset}`;
        let entry = known.get(key);
        if (!entry) {
          entry = { url: script.url, functionName: fn.functionName, blocks: fn.isBlockCoverage, startOffset: whole.startOffset, endOffset: whole.endOffset, reached: false, uncovered: [[whole.startOffset, whole.endOffset]], topLevel: fn.functionName === '' && whole.startOffset === 0 };
          known.set(key, entry);
        }
        if (whole.count === 0) continue;
        // Un même fichier rechargé laisse deux scripts à la même adresse (l'ancien compilé avant le relevé, sans
        // compteurs de blocs) : on ne redescend jamais de « avec blocs » à « sans ».
        if (fn.isBlockCoverage) entry.blocks = true;
        if (!entry.reached) {
          entry.reached = true;
          gained = true;
        }
        // Sans compteurs de blocs (fonction compilée avant le relevé), V8 ne dit rien de l'intérieur : rien à en tirer.
        if (!fn.isBlockCoverage) continue;
        const next = intersect(entry.uncovered, merge(inner.filter((range) => range.count === 0).map((range) => [range.startOffset, range.endOffset])));
        if (size(next) < size(entry.uncovered)) gained = true;
        entry.uncovered = next;
      }
    }
    return gained;
  };

  const failures = [];
  const signatures = new Set();
  let executed = 0;
  let newCoverageRuns = 0;
  const started = Date.now();
  try {
    await coverage.take(); // ce qui a tourné avant la recherche ne compte pas
    if (typeof given !== 'function') {
      if (given.load) target = await given.load();
      else {
        const reloaded = reloadModule(given.module, included);
        restoreModules = reloaded.restore;
        target = given.export ? reloaded.exports[given.export] : reloaded.exports;
      }
      if (typeof target !== 'function') throw new TypeError(`fuzzCoverage: the target ${given.export ? `"${given.export}" ` : ''}is not a function once loaded.`);
      absorb(await coverage.take()); // le chargement lui-même (le code de premier niveau du fichier)
    }
    const attempt = async (input, fromCorpus) => {
      const outcome = await execute(target, input, { timeoutMs, isExpectedError, check });
      const gained = absorb(await coverage.take());
      if (gained) newCoverageRuns++;
      if (outcome.failure) {
        const signature = signatureOf(outcome.failure);
        if (!signatures.has(signature)) {
          signatures.add(signature);
          const failure = { run: executed, seed: usedSeed, input, ...outcome.failure };
          if (minimize && outcome.failure.kind !== 'timeout') {
            failure.minimized = await reduce(target, input, signature, { timeoutMs, isExpectedError, check, ops });
            await coverage.take();
          }
          if (corpusDir) writeEntry(path.join(corpusDir, 'crashes'), input, failure.minimized);
          failures.push(failure);
        }
      } else if (gained && !fromCorpus) keep(input, true);
    };
    for (const entry of [...corpus]) {
      if (failures.length >= stopAfter) break;
      await attempt(entry, true);
      executed++;
    }
    while (executed < runs && failures.length < stopAfter && !(durationMs && Date.now() - started >= durationMs)) {
      // La moitié du temps, une entrée parmi les dernières gardées (elles sont au bord du code connu).
      const parent = random.chance(0.5) ? corpus[Math.max(0, corpus.length - 1 - random.int(0, 3))] : random.pick(corpus);
      let input = parent;
      const dict = [...tokens.values()];
      for (let n = 1 + (random.chance(0.5) ? 0 : random.int(1, 4)); n > 0; n--) input = mutate(input, { random, ops, dict, corpus });
      if (ops.length(input) > maxLength) input = ops.slice(input, 0, maxLength);
      await attempt(input, false);
      executed++;
    }
  } finally {
    restoreModules();
    await coverage.close();
  }

  const lineOf = (url, offset) => {
    const text = sources.get(url);
    return text ? text.slice(0, offset).split('\n').length : null;
  };
  const functions = [...known.values()].filter((entry) => !entry.topLevel).map((entry) => ({ url: entry.url, functionName: entry.functionName, line: lineOf(entry.url, entry.startOffset), reached: entry.reached }));
  const uncovered = [...known.values()]
    .filter((entry) => entry.reached && entry.blocks)
    .flatMap((entry) => entry.uncovered.map(([startOffset, endOffset]) => ({ url: entry.url, functionName: entry.functionName, line: lineOf(entry.url, startOffset), startOffset, endOffset, source: excerpt(sources.get(entry.url), startOffset, endOffset) })));
  return { passed: failures.length === 0, runs: executed, seed: usedSeed, ms: Date.now() - started, corpus, newCoverageRuns, dictionary: tokens.size, coverage: { functions, functionsReached: functions.filter((f) => f.reached).length, withoutBlocks: [...known.values()].filter((entry) => entry.reached && !entry.blocks && !entry.topLevel).length, uncovered }, failures };
}

async function assertFuzzCoverage(target, options = {}) {
  const report = await fuzzCoverage(target, options);
  if (!report.passed) {
    const lines = report.failures.map((f) => `  - run ${f.run} [${f.kind}] ${f.message}\n    input: ${describeValue(f.input)}${f.minimized !== undefined ? `\n    smallest input: ${describeValue(f.minimized)}` : ''}`);
    throw new AssertionError({ message: `${options.name ? `${options.name}: ` : ''}coverage-guided fuzzing found ${report.failures.length} failure(s) after ${report.runs} runs (seed ${report.seed}):\n${lines.join('\n')}\nReplay with SECURITY_TEST_SEED=${report.seed}.` });
  }
  return report;
}

/** Le plus petit cas qui casse encore de la même façon que `input` (même erreur, au même endroit). */
async function minimizeFailure(target, input, { timeoutMs = 250, isExpectedError = defaultExpectedError, check, maxRuns = 2_000 } = {}) {
  const ops = Buffer.isBuffer(input) ? bufferOps : stringOps;
  const first = await execute(target, input, { timeoutMs, isExpectedError, check });
  if (!first.failure) throw new RangeError('minimizeFailure: this input does not fail.');
  return reduce(target, input, signatureOf(first.failure), { timeoutMs, isExpectedError, check, ops, maxRuns });
}

/** La réduction : retirer des morceaux, de plus en plus petits, tant que l'échec reste le même. */
async function reduce(target, input, signature, { timeoutMs, isExpectedError, check, ops, maxRuns = 2_000 }) {
  let current = input;
  let budget = maxRuns;
  const same = async (candidate) => {
    budget--;
    const outcome = await execute(target, candidate, { timeoutMs, isExpectedError, check });
    return Boolean(outcome.failure) && signatureOf(outcome.failure) === signature;
  };
  for (let chunk = Math.max(1, Math.ceil(ops.length(current) / 2)); chunk >= 1 && budget > 0; ) {
    let removed = false;
    for (let start = 0; start < ops.length(current) && budget > 0; ) {
      const candidate = ops.concat([ops.slice(current, 0, start), ops.slice(current, start + chunk)]);
      if (await same(candidate)) {
        current = candidate;
        removed = true;
      } else start += chunk;
    }
    if (chunk === 1 && !removed) break;
    chunk = removed && chunk === 1 ? 1 : Math.max(1, Math.floor(chunk / 2));
  }
  // Un élément seul ne s'enlève parfois pas (« a=1 » sans son « a » n'est plus lu) : des fenêtres de 2 à 16 éléments.
  for (let again = true; again && budget > 0; ) {
    again = false;
    for (let width = 2; width <= Math.min(16, ops.length(current)) && budget > 0; width++) {
      for (let start = 0; start + width <= ops.length(current) && budget > 0; ) {
        const candidate = ops.concat([ops.slice(current, 0, start), ops.slice(current, start + width)]);
        if (await same(candidate)) {
          current = candidate;
          again = true;
        } else start++;
      }
    }
  }
  return current;
}

async function execute(target, input, { timeoutMs, isExpectedError, check }) {
  const started = process.hrtime.bigint();
  let outcome;
  try {
    const value = target(Buffer.isBuffer(input) ? Buffer.from(input) : input);
    outcome = { result: value && typeof value.then === 'function' ? await withTimeout(value, timeoutMs) : value };
  } catch (error) {
    outcome = { error };
  }
  const ms = Number(process.hrtime.bigint() - started) / 1e6;
  if (outcome.error && outcome.error.code === 'FUZZ_TIMEOUT') return { failure: { kind: 'timeout', message: `no answer after ${timeoutMs} ms`, ms } };
  if (ms > timeoutMs) return { failure: { kind: 'slow', message: `answered after ${ms.toFixed(1)} ms (limit ${timeoutMs} ms)`, ms } };
  if (outcome.error && !isExpectedError(outcome.error, input)) return { failure: { kind: 'crash', message: errorText(outcome.error), error: outcome.error, ms } };
  if (!outcome.error && check) {
    let verdict;
    try {
      verdict = await check(outcome.result, input);
    } catch (error) {
      verdict = errorText(error);
    }
    if (verdict === false || typeof verdict === 'string') return { failure: { kind: 'check', message: typeof verdict === 'string' ? verdict : 'check returned false', result: outcome.result, ms } };
  }
  return { result: outcome.result, ms };
}

function withTimeout(promise, ms) {
  let timer;
  return Promise.race([
    promise,
    new Promise((_, reject) => {
      timer = setTimeout(() => reject(Object.assign(new Error('timeout'), { code: 'FUZZ_TIMEOUT' })), ms);
    }),
  ]).finally(() => clearTimeout(timer));
}

const errorText = (error) => (error && error.stack ? String(error.stack).split('\n').slice(0, 3).join(' | ') : String(error));

/** Deux échecs sont le même quand ils ont la même nature et, pour une erreur, le même nom au même endroit du code. */
function signatureOf(failure) {
  if (failure.kind !== 'crash') return `${failure.kind}:${failure.kind === 'check' ? failure.message : ''}`;
  const error = failure.error;
  const frame = error && error.stack ? String(error.stack).split('\n').find((line) => /^\s+at /.test(line)) : '';
  return `crash:${error && error.name}:${(frame || String(error && error.message)).trim()}`;
}

// --- La couverture de V8 ---

async function openCoverage() {
  let inspector;
  try {
    inspector = require('node:inspector');
  } catch {
    throw Object.assign(new Error('fuzzCoverage needs node:inspector, which this Node build does not have.'), { code: 'ENOINSPECTOR' });
  }
  const session = new inspector.Session();
  session.connect();
  const post = (method, params) => new Promise((resolve, reject) => session.post(method, params, (error, result) => (error ? reject(error) : resolve(result))));
  await post('Profiler.enable');
  await post('Profiler.startPreciseCoverage', { callCount: true, detailed: true });
  return {
    take: async () => (await post('Profiler.takePreciseCoverage')).result,
    async close() {
      try {
        await post('Profiler.stopPreciseCoverage');
        await post('Profiler.disable');
      } finally {
        session.disconnect();
      }
    },
  };
}

let freshCounter = 0;

/**
 * Recharge un fichier CommonJS (et les fichiers suivis qu'il charge) pour que V8 les compile avec ses compteurs de
 * blocs. Deux obstacles : le cache de `require`, et surtout le cache de compilation de V8, qui, pour une même source
 * et un même nom, ressert le bytecode d'avant (sans instrumentation) — un commentaire unique ajouté à la fin change la
 * source et force une vraie recompilation, sans décaler aucune position du code (les offsets de la couverture
 * continuent de pointer dans le fichier du disque). Le temps du chargement, `Module._compile` est détourné pour en
 * faire autant à chaque fichier suivi ; `restore` remet `require.cache` et `_compile` comme ils étaient.
 */
function reloadModule(file, included) {
  const resolved = require.resolve(file);
  const tracked = (filename) => filename === resolved || (included(filename) && !filename.includes(`${path.sep}node_modules${path.sep}`) && !filename.includes(__dirname));
  const saved = new Map();
  for (const key of Object.keys(require.cache)) {
    if (tracked(key)) {
      saved.set(key, require.cache[key]);
      delete require.cache[key];
    }
  }
  const before = new Set(Object.keys(require.cache));
  const originalCompile = Module.prototype._compile;
  Module.prototype._compile = function compileFresh(content, filename) {
    return originalCompile.call(this, tracked(filename) ? `${content}\n/* @astratra/testkit coverage ${freshCounter++} */` : content, filename);
  };
  const restore = () => {
    Module.prototype._compile = originalCompile;
    for (const key of Object.keys(require.cache)) if (!before.has(key)) delete require.cache[key];
    for (const [key, entry] of saved) require.cache[key] = entry;
  };
  try {
    delete require.cache[resolved];
    return { exports: require(resolved), restore };
  } catch (error) {
    restore();
    throw error;
  }
}

/** Les fichiers suivis : par défaut, tout le code de l'application (ni Node, ni node_modules, ni cet outil). */
function includeFilter(include) {
  if (typeof include === 'function') return include;
  if (include instanceof RegExp) return (url) => include.test(url);
  if (include !== undefined) {
    const list = [].concat(include).map(String);
    return (url) => list.some((part) => url.includes(part));
  }
  return (url) => (url.startsWith('/') || url.startsWith('file:') || /^[A-Za-z]:\\/.test(url)) && !url.includes('node_modules') && !url.includes(__dirname);
}

function readSource(url) {
  try {
    return fs.readFileSync(url.startsWith('file:') ? fileURLToPath(url) : url, 'utf8');
  } catch {
    return null;
  }
}

/** Les chaînes courtes et les nombres écrits dans un fichier : ce que le code compare a des chances d'y être. */
function literalsOf(text, binary) {
  const out = new Set();
  for (const match of text.matchAll(/(['"`])((?:\\.|(?!\1)[^\\\n]){1,40})\1/g)) {
    let value = match[2];
    try {
      value = JSON.parse(`"${value.replace(/\\'/g, "'").replace(/(?<!\\)"/g, '\\"')}"`);
    } catch {
      // une chaîne aux échappements que JSON ne lit pas est gardée telle qu'elle est écrite
    }
    out.add(binary ? Buffer.from(value) : value);
  }
  for (const match of text.matchAll(/\b(0x[0-9a-fA-F]+|\d+)\b/g)) {
    const value = Number(match[1]);
    if (!Number.isSafeInteger(value) || value > 0xffffffff) continue;
    if (!binary) {
      out.add(String(value));
      continue;
    }
    const width = value <= 0xff ? 1 : value <= 0xffff ? 2 : 4;
    const big = Buffer.alloc(width);
    big.writeUIntBE(value, 0, width);
    out.add(big);
    if (width > 1) out.add(Buffer.from(big).reverse());
  }
  return [...out].slice(0, 400);
}

function excerpt(text, start, end) {
  if (!text) return null;
  const flat = text.slice(start, end).replace(/\s+/g, ' ').trim();
  return flat.length > 160 ? `${flat.slice(0, 160)}…` : flat;
}

// --- Les intervalles de code jamais atteint ---

function merge(intervals) {
  const sorted = intervals.filter(([a, b]) => b > a).sort((x, y) => x[0] - y[0]);
  const out = [];
  for (const [a, b] of sorted) {
    if (out.length && a <= out[out.length - 1][1]) out[out.length - 1][1] = Math.max(out[out.length - 1][1], b);
    else out.push([a, b]);
  }
  return out;
}
function intersect(left, right) {
  const out = [];
  let i = 0;
  let j = 0;
  while (i < left.length && j < right.length) {
    const a = Math.max(left[i][0], right[j][0]);
    const b = Math.min(left[i][1], right[j][1]);
    if (b > a) out.push([a, b]);
    if (left[i][1] < right[j][1]) i++;
    else j++;
  }
  return out;
}
const size = (intervals) => intervals.reduce((sum, [a, b]) => sum + (b - a), 0);

// --- Les mutations ---

const PRINTABLE = Array.from({ length: 95 }, (_, i) => String.fromCharCode(0x20 + i));
const SPECIAL_CHARS = ['\u0000', '\n', '\r', '\t', 'é', ' ', '\ud800', '￿', '‮'];
const SPECIAL_BYTES = [0x00, 0x01, 0x7f, 0x80, 0xff, 0x0a, 0x0d, 0x20, 0x22, 0x27, 0x2f, 0x5c];

const stringOps = {
  empty: '',
  length: (value) => value.length,
  slice: (value, start, end) => value.slice(start, end),
  concat: (parts) => parts.join(''),
  unit: (random) => (random.chance(0.85) ? random.pick(PRINTABLE) : random.chance(0.5) ? random.pick(SPECIAL_CHARS) : String.fromCharCode(random.int(0, 0x7ff))),
  nudge: (value, at, random) => value.slice(0, at) + String.fromCharCode((value.charCodeAt(at) + random.pick([-1, 1, -32, 32])) & 0xffff) + value.slice(at + 1),
  fromToken: (token) => (Buffer.isBuffer(token) ? token.toString('latin1') : String(token)),
  key: (value) => value,
};
const bufferOps = {
  empty: Buffer.alloc(0),
  length: (value) => value.length,
  slice: (value, start, end) => value.subarray(start, end),
  concat: (parts) => Buffer.concat(parts),
  unit: (random) => Buffer.from([random.chance(0.7) ? random.int(0, 255) : random.pick(SPECIAL_BYTES)]),
  nudge(value, at, random) {
    const copy = Buffer.from(value);
    if (random.chance(0.5)) copy[at] ^= 1 << random.int(0, 7);
    else copy[at] = (copy[at] + random.pick([-1, 1])) & 0xff;
    return copy;
  },
  fromToken: (token) => (Buffer.isBuffer(token) ? token : Buffer.from(String(token))),
  key: (value) => value.toString('latin1'),
};

function mutate(value, { random, ops, dict, corpus }) {
  const length = ops.length(value);
  const at = random.int(0, length);
  const within = length ? random.int(0, length - 1) : 0;
  const token = () => (dict.length ? random.pick(dict) : ops.unit(random));
  switch (random.int(0, 9)) {
    case 0:
    case 1: // un élément remplacé
      return length ? ops.concat([ops.slice(value, 0, within), ops.unit(random), ops.slice(value, within + 1)]) : ops.unit(random);
    case 2: // un élément inséré
      return ops.concat([ops.slice(value, 0, at), ops.unit(random), ops.slice(value, at)]);
    case 3: // un morceau retiré
      return ops.concat([ops.slice(value, 0, within), ops.slice(value, within + random.int(1, 8))]);
    case 4: // un mot du dictionnaire inséré
      return ops.concat([ops.slice(value, 0, at), token(), ops.slice(value, at)]);
    case 5: { // un mot du dictionnaire écrit par-dessus
      const word = token();
      return ops.concat([ops.slice(value, 0, at), word, ops.slice(value, at + ops.length(word))]);
    }
    case 6: { // un morceau répété
      const end = Math.min(length, at + random.int(1, 16));
      return ops.concat([ops.slice(value, 0, end), ops.slice(value, at, end), ops.slice(value, end)]);
    }
    case 7: { // le début de l'une, la fin d'une autre entrée du corpus
      const other = random.pick(corpus);
      return ops.concat([ops.slice(value, 0, at), ops.slice(other, random.int(0, ops.length(other)))]);
    }
    case 8: // un élément à peine changé (un bit, une lettre voisine)
      return length ? ops.nudge(value, within, random) : ops.unit(random);
    default: // un mot du dictionnaire au début ou à la fin
      return random.chance(0.5) ? ops.concat([token(), value]) : ops.concat([value, token()]);
  }
}

// --- Le corpus sur le disque ---

function writeEntry(dir, input, minimized) {
  fs.mkdirSync(dir, { recursive: true });
  const name = crypto.createHash('sha1').update(input).digest('hex').slice(0, 20);
  fs.writeFileSync(path.join(dir, name), input);
  if (minimized !== undefined) fs.writeFileSync(path.join(dir, `${name}.min`), minimized);
}

module.exports = { fuzzCoverage, assertFuzzCoverage, minimizeFailure };
