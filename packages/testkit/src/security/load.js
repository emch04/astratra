'use strict';

const { AssertionError } = require('node:assert');
const fs = require('node:fs');
const http = require('node:http');
const https = require('node:https');
const { execFile } = require('node:child_process');
const { request, parseTarget } = require('./http');
const { openRawWebSocket, wsFrame } = require('./websocket');

/**
 * La charge soutenue : des connexions simultanées qui tiennent un débit pendant une durée, en HTTP, en WebSocket ou en
 * SSE. Le rapport donne les centiles (p50, p95, p99), les réponses par statut, les erreurs par nom, et, si le pid du
 * processus visé est donné, sa mémoire suivie dans le temps avec une pente : une mémoire qui monte encore après
 * l'échauffement est le signe d'une fuite.
 *
 * À n'employer que contre vos propres systèmes, ou avec une autorisation écrite : une charge est une attaque pour
 * celui qui ne l'attend pas.
 */

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const now = () => Number(process.hrtime.bigint()) / 1e6;

/** Les centiles d'une série de durées (le rang le plus proche) : `{ count, min, mean, p50, p95, p99, max }`. */
function percentiles(values) {
  if (!values.length) return { count: 0, min: null, mean: null, p50: null, p95: null, p99: null, max: null };
  const sorted = Float64Array.from(values).sort();
  const at = (p) => sorted[Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1))];
  let sum = 0;
  for (const value of sorted) sum += value;
  return { count: sorted.length, min: sorted[0], mean: sum / sorted.length, p50: at(50), p95: at(95), p99: at(99), max: sorted[sorted.length - 1] };
}

/** La mémoire résidente (RSS) d'un processus, en octets : /proc sous Linux, `ps` ailleurs. `null` s'il n'existe plus. */
function readProcessMemory(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return Promise.reject(new TypeError('readProcessMemory needs a pid.'));
  return new Promise((resolve) => {
    const viaPs = () =>
      execFile('ps', ['-o', 'rss=', '-p', String(pid)], (error, stdout) => {
        const kilobytes = Number(String(stdout).trim());
        resolve(error || !Number.isFinite(kilobytes) || kilobytes <= 0 ? null : kilobytes * 1024);
      });
    if (process.platform !== 'linux') return viaPs();
    fs.readFile(`/proc/${pid}/status`, 'utf8', (error, text) => {
      const match = error ? null : /^VmRSS:\s+(\d+) kB/m.exec(text);
      if (match) resolve(Number(match[1]) * 1024);
      else if (error && error.code === 'ENOENT' && fs.existsSync('/proc/self/status')) resolve(null);
      else viaPs();
    });
  });
}

/** Relève la mémoire d'un processus à intervalle régulier ; `stop()` rend `{ samples: [{ t (ms), rssBytes }] }`. */
function watchProcessMemory(pid, { intervalMs = 250 } = {}) {
  const started = now();
  const samples = [];
  let busy = null;
  const take = () => {
    if (busy) return busy;
    busy = readProcessMemory(pid).then((rssBytes) => {
      if (rssBytes !== null) samples.push({ t: now() - started, rssBytes });
      busy = null;
    });
    return busy;
  };
  take();
  const timer = setInterval(take, intervalMs);
  timer.unref?.();
  return {
    samples,
    async stop() {
      clearInterval(timer);
      await busy;
      await take();
      return { samples };
    },
  };
}

/**
 * La tendance d'une mémoire suivie : la pente (octets par seconde) est la médiane des pentes entre toutes les paires
 * de relevés (Theil-Sen), qu'une marche isolée ou un passage du ramasse-miettes ne trompe pas. Les relevés d'avant
 * `warmupMs` sont écartés : tout serveur grossit en démarrant. `leaking` : la pente dépasse `maxSlopeBytesPerSecond`.
 */
function memoryTrend(samples, { warmupMs = 0, maxSlopeBytesPerSecond = 1024 * 1024 } = {}) {
  const kept = samples.filter((sample) => sample.t >= warmupMs);
  const used = kept.length >= 3 ? kept : [];
  if (!used.length) return { samples: samples.length, slopeBytesPerSecond: 0, growthBytes: 0, startBytes: samples[0]?.rssBytes ?? null, endBytes: samples.at(-1)?.rssBytes ?? null, peakBytes: samples.reduce((m, s) => Math.max(m, s.rssBytes), 0) || null, leaking: false };
  const step = Math.ceil(used.length / 300);
  const points = used.filter((_, i) => i % step === 0);
  const slopes = [];
  for (let i = 0; i < points.length; i++) for (let j = i + 1; j < points.length; j++) if (points[j].t > points[i].t) slopes.push((points[j].rssBytes - points[i].rssBytes) / ((points[j].t - points[i].t) / 1000));
  slopes.sort((a, b) => a - b);
  const slope = slopes.length ? slopes[Math.floor(slopes.length / 2)] : 0;
  return {
    samples: samples.length,
    slopeBytesPerSecond: slope,
    growthBytes: used.at(-1).rssBytes - used[0].rssBytes,
    startBytes: used[0].rssBytes,
    endBytes: used.at(-1).rssBytes,
    peakBytes: samples.reduce((m, s) => Math.max(m, s.rssBytes), 0),
    leaking: slope > maxSlopeBytesPerSecond,
  };
}

/**
 * Lance la charge. `kind` : `'http'` (par défaut), `'websocket'` ou `'sse'`.
 *   - `connections` connexions simultanées pendant `durationMs` ; `rate` est le débit visé pour l'ensemble (requêtes
 *     ou messages par seconde), sans quoi chaque connexion enchaîne aussi vite que le serveur répond ;
 *   - HTTP : `method`, `headers`, `body`, ou `request(numéro)` qui rend ces champs (et `path`) pour varier ;
 *   - WebSocket : `message` (texte ou Buffer, ou une fonction du numéro) est envoyé et la réponse attendue ;
 *   - SSE : les connexions restent ouvertes ; le délai du premier événement et l'écart entre événements sont mesurés ;
 *   - `memory: { pid, intervalMs, warmupMs, maxSlopeBytesPerSecond }` suit la mémoire du processus visé ;
 *   - `isFailure(status)` dit quels statuts comptent comme des échecs (par défaut 400 et plus).
 * Une erreur réseau n'est jamais une exception : elle est comptée sous son nom (`ECONNREFUSED`, `ETIMEDOUT`…).
 */
async function runLoad({ url, kind = 'http', connections = 10, durationMs = 5_000, rate, timeoutMs = 5_000, method = 'GET', headers = {}, body, request: makeRequest, message = 'ping', memory, isFailure = (status) => status >= 400, rejectUnauthorized = true } = {}) {
  if (!url) throw new TypeError('runLoad needs a url.');
  if (!['http', 'websocket', 'sse'].includes(kind)) throw new TypeError(`runLoad: unknown kind ${kind} (http, websocket or sse).`);
  if (!Number.isInteger(connections) || connections < 1) throw new RangeError('runLoad: connections must be a positive integer.');
  if (rate !== undefined && !(rate > 0)) throw new RangeError('runLoad: rate must be positive.');
  const target = parseTarget(url);
  const state = { requests: 0, failed: 0, statuses: {}, errors: {}, latencies: [], gaps: [], events: 0, bytes: 0, connectionsOpened: 0, connectionsDropped: 0 };
  const started = now();
  const deadline = started + durationMs;
  // Le débit visé : un même calendrier pour toutes les connexions, chacune y prend le créneau suivant.
  const interval = rate ? 1000 / rate : 0;
  let nextSlot = started;
  const pace = async () => {
    if (!interval) return now() < deadline;
    const slot = Math.max(nextSlot, now() - interval);
    nextSlot = slot + interval;
    if (slot >= deadline) return false;
    const wait = slot - now();
    if (wait > 0) await sleep(wait);
    return true;
  };
  const fail = (code) => {
    state.failed++;
    state.errors[code] = (state.errors[code] || 0) + 1;
  };
  const errorCode = (error) => (error && (error.code || error.name)) || 'ERROR';
  const watch = memory && memory.pid ? watchProcessMemory(memory.pid, { intervalMs: memory.intervalMs }) : null;

  if (kind === 'http') {
    const agent = new (target.secure ? https : http).Agent({ keepAlive: true, maxSockets: connections });
    const workers = Array.from({ length: connections }, async (_, index) => {
      while (await pace()) {
        const spec = makeRequest ? (await makeRequest(state.requests, index)) || {} : {};
        state.requests++;
        try {
          const answer = await request(spec.url ?? url, { method: spec.method ?? method, headers: spec.headers ?? headers, body: spec.body ?? body, path: spec.path, timeoutMs, agent, rejectUnauthorized });
          state.latencies.push(answer.ms);
          state.bytes += answer.body.length;
          state.statuses[answer.status] = (state.statuses[answer.status] || 0) + 1;
          if (isFailure(answer.status)) state.failed++;
        } catch (error) {
          fail(errorCode(error));
          if (errorCode(error) === 'ECONNREFUSED') await sleep(20);
        }
      }
    });
    await Promise.all(workers);
    agent.destroy();
  } else if (kind === 'websocket') {
    await Promise.all(
      Array.from({ length: connections }, async (_, index) => {
        let ws = null;
        while (now() < deadline) {
          if (!ws || ws.closed) {
            try {
              ws = await openRawWebSocket(url, { headers, timeoutMs, rejectUnauthorized });
              state.connectionsOpened++;
            } catch (error) {
              state.requests++;
              fail(errorCode(error));
              ws = null;
              await sleep(20);
              continue;
            }
          }
          if (!(await pace())) break;
          const payload = typeof message === 'function' ? message(state.requests, index) : message;
          state.requests++;
          const sentAt = now();
          ws.send(wsFrame({ opcode: Buffer.isBuffer(payload) ? 'binary' : 'text', payload }));
          let frame;
          do {
            frame = await ws.nextFrame(Math.max(1, timeoutMs - (now() - sentAt)));
            if (frame && frame.type === 'ping') ws.send(wsFrame({ opcode: 'pong', payload: frame.payload }));
          } while (frame && (frame.type === 'ping' || frame.type === 'pong'));
          if (frame && frame.type !== 'close') {
            state.latencies.push(now() - sentAt);
            state.bytes += frame.payload.length;
          } else {
            fail(frame ? `CLOSED_${frame.code ?? 'NO_CODE'}` : ws.closed ? 'ECONNRESET' : 'ETIMEDOUT');
            state.connectionsDropped++;
            ws.close();
            ws = null;
          }
        }
        ws?.close();
      }),
    );
  } else {
    await Promise.all(Array.from({ length: connections }, () => sseWorker({ target, headers, timeoutMs, deadline, state, fail, errorCode, isFailure, rejectUnauthorized })));
  }

  const elapsed = now() - started;
  const report = {
    kind,
    url: String(url),
    connections,
    durationMs: elapsed,
    requests: state.requests,
    failed: state.failed,
    errorRate: state.requests ? state.failed / state.requests : 0,
    throughput: (state.latencies.length / elapsed) * 1000,
    statuses: state.statuses,
    errors: state.errors,
    latency: percentiles(state.latencies),
    bytes: state.bytes,
  };
  if (kind !== 'http') Object.assign(report, { connectionsOpened: state.connectionsOpened, connectionsDropped: state.connectionsDropped });
  if (kind === 'sse') Object.assign(report, { events: state.events, eventGap: percentiles(state.gaps), throughput: (state.events / elapsed) * 1000 });
  if (watch) {
    const { samples } = await watch.stop();
    report.memory = { pid: memory.pid, ...memoryTrend(samples, memory), samples };
  }
  return report;
}

/** Une connexion SSE gardée jusqu'à l'échéance, rouverte si le serveur la ferme. */
async function sseWorker({ target, headers, timeoutMs, deadline, state, fail, errorCode, isFailure, rejectUnauthorized }) {
  while (now() < deadline) {
    state.requests++;
    const outcome = await new Promise((resolve) => {
      const openedAt = now();
      let lastEvent = null;
      let buffer = '';
      let settled = false;
      const done = (value) => {
        if (settled) return;
        settled = true;
        clearTimeout(firstTimer);
        clearTimeout(endTimer);
        req.destroy();
        resolve(value);
      };
      const req = (target.secure ? https : http).get({ host: target.host, port: target.port, path: target.path, headers: { accept: 'text/event-stream', 'cache-control': 'no-store', ...headers }, agent: false, rejectUnauthorized }, (res) => {
        state.statuses[res.statusCode] = (state.statuses[res.statusCode] || 0) + 1;
        if (isFailure(res.statusCode) || !/text\/event-stream/i.test(res.headers['content-type'] || '')) {
          res.resume();
          return done({ failed: isFailure(res.statusCode) ? null : 'NOT_EVENT_STREAM', countStatus: isFailure(res.statusCode) });
        }
        state.connectionsOpened++;
        res.setEncoding('utf8');
        res.on('data', (chunk) => {
          state.bytes += Buffer.byteLength(chunk);
          buffer += chunk.replace(/\r\n?/g, '\n');
          let end;
          while ((end = buffer.indexOf('\n\n')) !== -1) {
            const block = buffer.slice(0, end);
            buffer = buffer.slice(end + 2);
            if (!/^(data|event|id):/m.test(block)) continue; // un commentaire de maintien n'est pas un événement
            const at = now();
            state.events++;
            if (lastEvent === null) {
              clearTimeout(firstTimer);
              state.latencies.push(at - openedAt);
            } else state.gaps.push(at - lastEvent);
            lastEvent = at;
          }
        });
        res.on('end', () => done({ dropped: true }));
        res.on('error', () => done({ dropped: true }));
      });
      const firstTimer = setTimeout(() => done({ failed: 'ETIMEDOUT' }), timeoutMs);
      const endTimer = setTimeout(() => done({}), Math.max(0, deadline - now()));
      req.on('error', (error) => done({ failed: errorCode(error) }));
    });
    if (outcome.failed) fail(outcome.failed);
    else if (outcome.countStatus) state.failed++;
    if (outcome.dropped) state.connectionsDropped++;
    if (outcome.failed || outcome.countStatus || outcome.dropped) await sleep(20);
  }
}

/**
 * La charge, avec ses limites : `maxErrorRate` (0 par défaut), `maxP50Ms`, `maxP95Ms`, `maxP99Ms`, `minThroughput`, et
 * la fuite de mémoire quand `memory.pid` est donné. Lève une AssertionError qui nomme chaque limite dépassée.
 */
async function assertLoad(options = {}, { maxErrorRate = 0, maxP50Ms, maxP95Ms, maxP99Ms, minThroughput } = {}) {
  const report = await runLoad(options);
  const problems = [];
  if (report.errorRate > maxErrorRate) problems.push(`error rate ${(report.errorRate * 100).toFixed(1)} % (limit ${(maxErrorRate * 100).toFixed(1)} %; statuses ${JSON.stringify(report.statuses)}, errors ${JSON.stringify(report.errors)})`);
  for (const [name, limit] of [['p50', maxP50Ms], ['p95', maxP95Ms], ['p99', maxP99Ms]]) {
    if (limit !== undefined && (report.latency[name] === null || report.latency[name] > limit)) problems.push(`${name} ${report.latency[name] === null ? 'not measured' : `${report.latency[name].toFixed(1)} ms`} (limit ${limit} ms)`);
  }
  if (minThroughput !== undefined && report.throughput < minThroughput) problems.push(`throughput ${report.throughput.toFixed(1)}/s (at least ${minThroughput}/s expected)`);
  if (report.memory?.leaking) problems.push(`memory of process ${report.memory.pid} grows by ${(report.memory.slopeBytesPerSecond / 1048576).toFixed(2)} MB/s under load (from ${(report.memory.startBytes / 1048576).toFixed(0)} MB to ${(report.memory.endBytes / 1048576).toFixed(0)} MB): a leak`);
  if (problems.length) throw new AssertionError({ message: `${options.name ? `${options.name}: ` : ''}${problems.join('; ')}.` });
  return report;
}

module.exports = { runLoad, assertLoad, percentiles, readProcessMemory, watchProcessMemory, memoryTrend };
