'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn, spawnSync } = require('node:child_process');

/**
 * Le fuzz du C et du C++ : un banc libFuzzer construit par clang (`-fsanitize=fuzzer,address,undefined`), lancé un
 * temps donné, et les plantages qu'il trouve (débordement, mémoire rendue puis relue, comportement indéfini, délai).
 * libFuzzer fait partie de LLVM ; le clang livré avec certains systèmes ne l'a pas. `runner` fait passer les deux
 * commandes par un autre programme (un conteneur qui a clang, par exemple) ; les chemins doivent y être les mêmes.
 */

const TINY_HARNESS = 'int LLVMFuzzerTestOneInput(const unsigned char *data, unsigned long size) { (void)data; (void)size; return 0; }\n';
const checked = new Map();

/** Un clang qui sait lier `-fsanitize=fuzzer`, ou `null`. Essaie celui donné, `$CLANG`, `clang`, puis LLVM installé à part. */
function findFuzzerClang({ clang } = {}) {
  const candidates = clang ? [clang] : [process.env.CLANG, 'clang', '/opt/homebrew/opt/llvm/bin/clang', '/usr/local/opt/llvm/bin/clang', '/usr/lib/llvm/bin/clang'].filter(Boolean);
  for (const candidate of candidates) {
    if (!checked.has(candidate)) {
      const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'testkit-clang-'));
      try {
        fs.writeFileSync(path.join(dir, 'probe.c'), TINY_HARNESS);
        const result = spawnSync(candidate, ['-fsanitize=fuzzer', path.join(dir, 'probe.c'), '-o', path.join(dir, 'probe')], { stdio: 'ignore', timeout: 60_000 });
        checked.set(candidate, result.status === 0);
      } finally {
        fs.rmSync(dir, { recursive: true, force: true });
      }
    }
    if (checked.get(candidate)) return candidate;
  }
  return null;
}

const isCxx = (file) => /\.(cc|cpp|cxx|c\+\+|C)$/.test(file);

function run(argv, { runner = [], timeoutMs, env, cwd } = {}) {
  const [command, ...args] = [...runner, ...argv];
  return new Promise((resolve) => {
    const child = spawn(command, args, { stdio: ['ignore', 'pipe', 'pipe'], env: env ? { ...process.env, ...env } : process.env, cwd });
    const chunks = [];
    let bytes = 0;
    const collect = (chunk) => {
      chunks.push(chunk);
      bytes += chunk.length;
      // libFuzzer écrit une ligne par découverte : seule la fin (le plantage) compte, le début est laissé tomber.
      while (bytes > 4 * 1024 * 1024 && chunks.length > 1) bytes -= chunks.shift().length;
    };
    child.stdout.on('data', collect);
    child.stderr.on('data', collect);
    let timedOut = false;
    const timer = timeoutMs
      ? setTimeout(() => {
          timedOut = true;
          child.kill('SIGKILL');
        }, timeoutMs)
      : null;
    child.on('error', (error) => {
      clearTimeout(timer);
      resolve({ exitCode: null, signal: null, timedOut, output: String(error.message), error });
    });
    child.on('close', (exitCode, signal) => {
      clearTimeout(timer);
      resolve({ exitCode, signal, timedOut, output: Buffer.concat(chunks).toString('utf8') });
    });
  });
}

/**
 * Construit le banc. `sources` : les fichiers C ou C++ à éprouver ; `harness` : le texte de
 * `LLVMFuzzerTestOneInput` (ou un fichier parmi `sources` le définit déjà). Rend `{ binary, command, output }`.
 * Sans clang capable : une erreur au code `ENOFUZZER`. Une compilation qui échoue : `EBUILD`, avec la sortie.
 */
async function buildLibFuzzer({ sources = [], harness, output, clang, runner, sanitizers = ['fuzzer', 'address', 'undefined'], flags = ['-g', '-O1', '-fno-sanitize-recover=undefined'], includeDirs = [], timeoutMs = 300_000 } = {}) {
  if (!sources.length && !harness) throw new TypeError('buildLibFuzzer needs sources or a harness.');
  const cxx = sources.some(isCxx);
  let compiler = runner ? clang || 'clang' : findFuzzerClang({ clang });
  if (!compiler) throw Object.assign(new Error(`No clang able to link -fsanitize=fuzzer was found${clang ? ` (${clang})` : ''}. libFuzzer ships with LLVM: install it, name its clang with the clang option or $CLANG, or pass a runner (a container with clang).`), { code: 'ENOFUZZER' });
  if (cxx) compiler = compiler.replace(/clang(-\d+)?$/, 'clang++$1');
  const binary = output || path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'testkit-libfuzzer-')), 'fuzz-target');
  fs.mkdirSync(path.dirname(binary), { recursive: true });
  const files = [...sources];
  if (harness) {
    const harnessFile = `${binary}-harness.${cxx ? 'cc' : 'c'}`;
    fs.writeFileSync(harnessFile, cxx && !/extern\s+"C"/.test(harness) ? harness.replace(/\bint\s+LLVMFuzzerTestOneInput/, 'extern "C" int LLVMFuzzerTestOneInput') : harness);
    files.push(harnessFile);
  }
  const command = [compiler, `-fsanitize=${sanitizers.join(',')}`, ...flags, ...includeDirs.map((dir) => `-I${dir}`), ...files, '-o', binary];
  const result = await run(command, { runner, timeoutMs });
  if (result.exitCode !== 0) throw Object.assign(new Error(`The fuzz target did not build (${result.timedOut ? 'timeout' : `exit ${result.exitCode}`}):\n${result.output.slice(-4000)}`), { code: 'EBUILD', output: result.output, command });
  return { binary, command: [...(runner || []), ...command], output: result.output };
}

/**
 * Lance le banc `maxTotalTimeSec` secondes. Le corpus est gardé dans `corpusDir`, les entrées qui plantent dans
 * `artifactDir`. Rend `{ crashed, crashes: [{ sanitizer, kind, summary, stack, artifact, input }], executions,
 * coverage, exitCode, timedOut, output }`.
 */
async function runLibFuzzer({ binary, corpusDir, artifactDir, maxTotalTimeSec = 30, maxLen, seed, dictionary, inputTimeoutSec, args = [], runner, env } = {}) {
  if (!binary) throw new TypeError('runLibFuzzer needs the binary built by buildLibFuzzer.');
  const corpus = corpusDir || path.join(path.dirname(binary), 'corpus');
  const artifacts = artifactDir || path.join(path.dirname(binary), 'artifacts');
  fs.mkdirSync(corpus, { recursive: true });
  fs.mkdirSync(artifacts, { recursive: true });
  const command = [binary, corpus, `-max_total_time=${maxTotalTimeSec}`, `-artifact_prefix=${artifacts}${path.sep}`, '-print_final_stats=1'];
  if (maxLen) command.push(`-max_len=${maxLen}`);
  if (seed !== undefined) command.push(`-seed=${seed}`);
  if (dictionary) command.push(`-dict=${dictionary}`);
  if (inputTimeoutSec) command.push(`-timeout=${inputTimeoutSec}`);
  command.push(...args);
  const result = await run(command, { runner, env, timeoutMs: (maxTotalTimeSec + 60) * 1000 });
  const parsed = parseLibFuzzerOutput(result.output);
  for (const crash of parsed.crashes) {
    if (!crash.artifact) continue;
    try {
      crash.input = fs.readFileSync(crash.artifact);
    } catch {
      // le fichier est resté dans le conteneur ou a été retiré : l'entrée en base64 de la sortie suffit
    }
  }
  if (!parsed.crashes.length && result.exitCode !== 0 && !result.timedOut) parsed.crashes.push({ sanitizer: 'unknown', kind: result.exitCode === null ? `signal ${result.signal ?? 'unknown'}` : `exit ${result.exitCode}`, summary: result.output.trim().split('\n').slice(-1)[0] || '', stack: [], artifact: null, input: null });
  return { crashed: parsed.crashes.length > 0, crashes: parsed.crashes, executions: parsed.executions, coverage: parsed.coverage, exitCode: result.exitCode, timedOut: result.timedOut, output: result.output.slice(-16_384), command: [...(runner || []), ...command] };
}

/** La sortie de libFuzzer et des sanitizers, lue : les plantages, le nombre d'essais, la couverture atteinte. */
function parseLibFuzzerOutput(text) {
  const crashes = [];
  let open = null;
  let executions = null;
  let coverage = null;
  const start = (sanitizer, kind, message) => {
    open = { sanitizer, kind, message, summary: '', stack: [], artifact: null, input: null };
    crashes.push(open);
  };
  for (const line of String(text).split('\n')) {
    let match;
    if ((match = /^==\d+==\s*ERROR: (\w+): (.*)$/.exec(line))) {
      const kind = (/^[a-z-]+(?: signal)?/i.exec(match[2]) || [match[2]])[0];
      // Un comportement indéfini qui arrête le programme est suivi du « deadly signal » de libFuzzer : le même plantage.
      if (open && !open.artifact && match[1] === 'libFuzzer' && open.sanitizer !== 'libFuzzer') continue;
      start(match[1], kind, match[2]);
    } else if ((match = /^(.*?): runtime error: (.*)$/.exec(line))) {
      if (!open || open.artifact) start('UndefinedBehaviorSanitizer', 'undefined-behavior', `${match[2]} (${match[1]})`);
    } else if ((match = /^SUMMARY: (\w+): (.*)$/.exec(line))) {
      if (!open || open.artifact) start(match[1], (/^[a-z-]+/i.exec(match[2]) || [match[2]])[0], match[2]);
      if (!open.summary) open.summary = match[2];
    } else if (open && !open.artifact && /^\s+#\d+ /.test(line)) {
      if (open.stack.length < 30) open.stack.push(line.trim());
    } else if ((match = /Test unit written to (\S+)/.exec(line))) {
      if (!open || open.artifact) start('libFuzzer', 'crash', line.trim());
      open.artifact = match[1];
    } else if ((match = /^Base64: (\S+)/.exec(line))) {
      const last = crashes[crashes.length - 1];
      if (last && !last.input) last.input = Buffer.from(match[1], 'base64');
    } else if ((match = /^stat::number_of_executed_units:\s*(\d+)/.exec(line)) || (match = /^Done (\d+) runs/.exec(line))) {
      executions = Number(match[1]);
    } else if ((match = /^#(\d+)\s.*\bcov: (\d+)/.exec(line))) {
      executions ??= null;
      coverage = Number(match[2]);
      if (!/^stat::/.test(text)) executions = Math.max(executions ?? 0, Number(match[1]));
    }
  }
  return { crashes, executions, coverage };
}

module.exports = { findFuzzerClang, buildLibFuzzer, runLibFuzzer, parseLibFuzzerOutput };
