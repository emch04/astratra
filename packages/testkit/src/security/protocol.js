'use strict';

const { AssertionError } = require('node:assert');
const crypto = require('node:crypto');
const { request, connectRaw, parseResponses, parseTarget } = require('./http');
const { wsFrame, readFrames, openRawWebSocket, WS_OPCODES } = require('./websocket');

/**
 * Les sondes de protocole : des octets écrits sur la connexion brute, que nul client honnête n'envoie, et ce que le
 * serveur en fait. Connexions lentes (slowloris), en-têtes et corps géants, requêtes contradictoires (contrebande),
 * trames WebSocket piégées. Chaque sonde rend un rapport : ce qui a été envoyé, ce qui a été répondu, et un verdict.
 *
 * À n'employer que contre vos propres systèmes, ou avec une autorisation écrite.
 */

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const now = () => Number(process.hrtime.bigint()) / 1e6;
const toBuffer = (data) => (Buffer.isBuffer(data) ? data : Buffer.from(String(data), 'latin1'));

/**
 * Envoie des octets tels quels et rend ce qui revient. `parts` : un texte, un Buffer, ou une liste de morceaux
 * (`{ data, delayMs }` attend avant d'envoyer). L'échange finit quand le serveur ferme, quand il se tait `idleMs`
 * après avoir répondu, ou au bout de `timeoutMs`. Rend `{ connected, raw, responses, closedByServer, timedOut,
 * bytesSent, ms, error }` ; jamais d'exception pour un serveur qui refuse ou coupe.
 */
async function rawExchange(url, parts, { timeoutMs = 3_000, idleMs = 250, rejectUnauthorized = true, stopWhenAnswered = false } = {}) {
  const list = (Array.isArray(parts) ? parts : [parts]).map((part) => (part && typeof part === 'object' && !Buffer.isBuffer(part) ? { data: toBuffer(part.data), delayMs: part.delayMs || 0 } : { data: toBuffer(part), delayMs: 0 }));
  const started = now();
  let connection;
  try {
    connection = await connectRaw(url, { timeoutMs, rejectUnauthorized });
  } catch (error) {
    return { connected: false, raw: Buffer.alloc(0), responses: [], closedByServer: false, timedOut: error.code === 'ETIMEDOUT', bytesSent: 0, ms: now() - started, error: error.code || error.message };
  }
  const { socket } = connection;
  const chunks = [];
  const state = { closed: false, error: null, lastData: 0, sentAll: false, bytesSent: 0 };
  socket.on('data', (chunk) => {
    chunks.push(chunk);
    state.lastData = now();
  });
  socket.on('error', (error) => {
    state.error = error.code || error.message;
  });
  const closed = new Promise((resolve) => socket.on('close', () => ((state.closed = true), resolve())));
  const sending = (async () => {
    for (const part of list) {
      if (part.delayMs) await sleep(part.delayMs);
      if (state.closed || socket.destroyed || (stopWhenAnswered && chunks.length)) break;
      // Un gros morceau attend que la connexion l'ait écoulé : c'est ainsi qu'on sait ce que le serveur a pris.
      const flushed = socket.write(part.data);
      state.bytesSent += part.data.length;
      if (!flushed) await Promise.race([new Promise((resolve) => socket.once('drain', resolve)), closed, sleep(timeoutMs)]);
    }
    state.sentAll = true;
  })();
  let timedOut = false;
  for (;;) {
    if (state.closed) break;
    if (state.sentAll && chunks.length && now() - state.lastData >= idleMs) break;
    if (stopWhenAnswered && chunks.length && now() - state.lastData >= idleMs) break;
    if (now() - started >= timeoutMs) {
      timedOut = true;
      break;
    }
    await sleep(10);
  }
  const closedByServer = state.closed;
  socket.destroy();
  await sending.catch(() => {});
  const raw = Buffer.concat(chunks);
  return { connected: true, raw, responses: parseResponses(raw), closedByServer, timedOut: timedOut && !raw.length, bytesSent: state.bytesSent, ms: now() - started, error: state.error };
}

/**
 * Les connexions lentes. `mode: 'headers'` (slowloris) : des en-têtes qui n'en finissent pas, une ligne toutes les
 * `intervalMs` ; `mode: 'body'` : un corps annoncé, envoyé octet par octet. Un serveur réglé coupe (souvent par un
 * 408) ; un serveur sans délai garde chaque connexion, et quelques centaines suffisent à l'occuper tout entier.
 * `durationMs` doit dépasser le délai qu'on attend du serveur (Node laisse 60 s par défaut aux en-têtes).
 * `vulnerable` : il reste des connexions lentes ouvertes à la fin. `servedDuringAttack` : une requête ordinaire,
 * lancée à mi-parcours, a-t-elle été servie.
 */
async function probeSlowConnections(url, { mode = 'headers', connections = 10, durationMs = 10_000, intervalMs = 1_000, timeoutMs = 5_000, rejectUnauthorized = true } = {}) {
  if (!['headers', 'body'].includes(mode)) throw new TypeError(`probeSlowConnections: unknown mode ${mode} (headers or body).`);
  const target = parseTarget(url);
  const started = now();
  const opening = mode === 'headers' ? `GET ${target.path} HTTP/1.1\r\nHost: ${target.hostHeader}\r\nUser-Agent: slow-probe\r\n` : `POST ${target.path} HTTP/1.1\r\nHost: ${target.hostHeader}\r\nContent-Type: application/octet-stream\r\nContent-Length: 1000000\r\n\r\n`;
  const slots = await Promise.all(
    Array.from({ length: connections }, async (_, index) => {
      const slot = { index, connected: false, closedAfterMs: null, chunks: [], sent: 0 };
      try {
        const { socket } = await connectRaw(url, { timeoutMs, rejectUnauthorized });
        slot.socket = socket;
        slot.connected = true;
        socket.on('data', (chunk) => slot.chunks.push(chunk));
        socket.on('error', () => {});
        socket.on('close', () => {
          slot.closedAfterMs ??= now() - started;
          clearInterval(slot.timer);
        });
        socket.write(opening);
        slot.timer = setInterval(() => {
          if (socket.destroyed || !socket.writable) return;
          socket.write(mode === 'headers' ? `X-Slow-${slot.sent++}: ${index}\r\n` : 'a');
        }, intervalMs);
      } catch (error) {
        slot.error = error.code || error.message;
      }
      return slot;
    }),
  );
  await sleep(durationMs / 2);
  let served;
  try {
    const answer = await request(url, { timeoutMs: Math.min(timeoutMs, Math.max(500, durationMs / 2)), rejectUnauthorized, headers: { connection: 'close' } });
    served = { ok: true, status: answer.status, ms: answer.ms };
  } catch (error) {
    served = { ok: false, error: error.code || error.message };
  }
  await sleep(Math.max(0, durationMs - (now() - started)));
  const statuses = {};
  let heldOpen = 0;
  for (const slot of slots) {
    if (!slot.connected) continue;
    clearInterval(slot.timer);
    if (slot.closedAfterMs === null) heldOpen++;
    for (const response of parseResponses(Buffer.concat(slot.chunks))) statuses[response.status] = (statuses[response.status] || 0) + 1;
    slot.socket.destroy();
  }
  const closedTimes = slots.filter((slot) => slot.closedAfterMs !== null).map((slot) => slot.closedAfterMs);
  const connected = slots.filter((slot) => slot.connected).length;
  return {
    probe: 'slow-connections',
    mode,
    connections,
    connected,
    durationMs,
    heldOpen,
    closed: closedTimes.length,
    firstClosedAfterMs: closedTimes.length ? Math.min(...closedTimes) : null,
    lastClosedAfterMs: closedTimes.length ? Math.max(...closedTimes) : null,
    statuses,
    servedDuringAttack: served.ok,
    normalRequest: served,
    vulnerable: heldOpen > 0,
  };
}

const REFUSALS = new Set([400, 408, 411, 413, 414, 417, 431, 501, 505]);

/** Le verdict d'un échange brut : refusé (statut de refus ou connexion coupée sans réponse), accepté, ou sans réponse. */
function verdictOf(exchange, { anyErrorRefuses = false } = {}) {
  const first = exchange.responses[0];
  if (!first) return exchange.closedByServer || exchange.error ? 'refused' : 'unclear';
  if (REFUSALS.has(first.status) || (anyErrorRefuses && first.status >= 400)) return 'refused';
  return 'accepted';
}

/**
 * Les géants : un en-tête immense, des en-têtes par milliers, un corps annoncé immense, un corps par morceaux sans
 * annonce. Pour chaque cas : le statut répondu (431, 413, 400… ou rien), les octets envoyés avant la réponse, et le
 * verdict (`refused`, `accepted`, `unclear`). Un corps accepté n'est une faute que si la route n'en attendait pas
 * tant : choisissez les tailles au-delà de ce que la route doit recevoir.
 */
async function probeOversized(url, { headerBytes = [16 * 1024, 128 * 1024, 1024 * 1024], headerCount = [200, 5_000], bodyBytes = [1024 * 1024, 32 * 1024 * 1024], chunkedBodyBytes = [], method = 'POST', timeoutMs = 10_000, rejectUnauthorized = true } = {}) {
  const target = parseTarget(url);
  const start = (verb, extra) => `${verb} ${target.path} HTTP/1.1\r\nHost: ${target.hostHeader}\r\nConnection: close\r\n${extra}`;
  const block = Buffer.alloc(64 * 1024, 0x61);
  const cases = [];
  const run = async (kind, size, name, parts) => {
    const exchange = await rawExchange(url, parts, { timeoutMs, rejectUnauthorized, stopWhenAnswered: true });
    if (!exchange.connected) throw Object.assign(new Error(`probeOversized: cannot connect (${exchange.error}).`), { code: exchange.error });
    const first = exchange.responses[0];
    cases.push({ kind, size, name, status: first ? first.status : null, verdict: verdictOf(exchange, { anyErrorRefuses: true }), bytesSent: exchange.bytesSent, closedByServer: exchange.closedByServer, ms: exchange.ms });
  };
  for (const size of headerBytes) await run('header', size, `header of ${size} bytes`, [start('GET', `X-Huge: ${'a'.repeat(size)}\r\n\r\n`)]);
  for (const count of headerCount) await run('header-count', count, `${count} headers`, [start('GET', `${Array.from({ length: count }, (_, i) => `X-H${i}: v\r\n`).join('')}\r\n`)]);
  for (const size of bodyBytes) {
    const parts = [start(method, `Content-Type: application/octet-stream\r\nContent-Length: ${size}\r\n\r\n`)];
    for (let left = size; left > 0; left -= block.length) parts.push(left >= block.length ? block : block.subarray(0, left));
    await run('body', size, `body of ${size} bytes`, parts);
  }
  for (const size of chunkedBodyBytes) {
    const parts = [start(method, 'Content-Type: application/octet-stream\r\nTransfer-Encoding: chunked\r\n\r\n')];
    for (let left = size; left > 0; left -= block.length) {
      const piece = left >= block.length ? block : block.subarray(0, left);
      parts.push(Buffer.concat([Buffer.from(`${piece.length.toString(16)}\r\n`), piece, Buffer.from('\r\n')]));
    }
    parts.push('0\r\n\r\n');
    await run('chunked-body', size, `chunked body of ${size} bytes`, parts);
  }
  const accepted = cases.filter((c) => c.verdict === 'accepted').map((c) => c.name);
  return { probe: 'oversized', cases, accepted, vulnerable: accepted.length > 0 };
}

/**
 * La contrebande de requêtes : des requêtes dont la longueur se lit de deux façons (Content-Length et
 * Transfer-Encoding contradictoires, longueurs en double, écritures tordues). Deux serveurs en chaîne qui ne lisent
 * pas de la même façon laissent passer une requête cachée dans le corps d'une autre. Un serveur sûr répond 400 (ou
 * coupe) à chacune ; tout autre statut dit qu'il a choisi une lecture. Chaque cas cache une seconde requête : `reading`
 * dit quelle longueur le serveur a suivie, `smuggled` que la requête cachée a été servie sur la même connexion.
 */
async function probeSmuggling(url, { method = 'POST', timeoutMs = 3_000, idleMs = 250, rejectUnauthorized = true } = {}) {
  const target = parseTarget(url);
  const id = crypto.randomBytes(4).toString('hex');
  const hidden = `GET ${target.path}${target.path.includes('?') ? '&' : '?'}smuggled=${id} HTTP/1.1\r\nHost: ${target.hostHeader}\r\n\r\n`;
  const head = (lines) => `${method} ${target.path} HTTP/1.1\r\nHost: ${target.hostHeader}\r\n${lines.join('\r\n')}\r\n\r\n`;
  const zero = `0\r\n\r\n${hidden}`;
  const list = [
    { name: 'content-length-and-chunked', description: 'Content-Length and Transfer-Encoding: chunked together; the body ends at the zero chunk for one reading, after the hidden request for the other', data: head([`Content-Length: ${zero.length}`, 'Transfer-Encoding: chunked']) + zero, byLength: 1 },
    { name: 'chunked-and-content-length', description: 'the same, Transfer-Encoding first', data: head(['Transfer-Encoding: chunked', `Content-Length: ${zero.length}`]) + zero, byLength: 1 },
    { name: 'chunked-with-zero-content-length', description: 'Content-Length: 0 with Transfer-Encoding: chunked; a server that follows the length serves the body as a second request', data: head(['Content-Length: 0', 'Transfer-Encoding: chunked']) + hidden, byLength: 2 },
    { name: 'unknown-transfer-coding', description: 'Transfer-Encoding: xchunked with a Content-Length', data: head(['Transfer-Encoding: xchunked', `Content-Length: ${zero.length}`]) + zero, byLength: 1 },
    { name: 'folded-transfer-encoding', description: 'Transfer-Encoding folded on two lines, with a Content-Length', data: head(['Transfer-Encoding:', ' chunked', `Content-Length: ${zero.length}`]) + zero, byLength: 1 },
    { name: 'two-content-lengths', description: 'two Content-Length headers that disagree', data: head([`Content-Length: ${hidden.length}`, 'Content-Length: 0']) + hidden, byLength: 1 },
    { name: 'content-length-list', description: 'Content-Length: 0, n', data: head([`Content-Length: 0, ${hidden.length}`]) + hidden, byLength: 2 },
    { name: 'signed-content-length', description: 'Content-Length: +5', data: `${head(['Content-Length: +5'])}hello`, byLength: 1 },
    { name: 'space-before-colon', description: 'Content-Length : 5 (a space before the colon)', data: `${head(['Content-Length : 5'])}hello`, byLength: 1 },
    { name: 'invalid-chunk-size', description: 'a chunk size written 0x5', data: `${head(['Transfer-Encoding: chunked'])}0x5\r\nhello\r\n0\r\n\r\n`, byLength: null },
    { name: 'nul-in-header', description: 'a NUL byte in a header name', data: `${head(['X-A\u0000B: 1', 'Content-Length: 5'])}hello`, byLength: 1 },
  ];
  const baselineExchange = await rawExchange(url, `${head(['Content-Length: 5'])}hello`, { timeoutMs, idleMs, rejectUnauthorized });
  if (!baselineExchange.connected) throw Object.assign(new Error(`probeSmuggling: cannot connect (${baselineExchange.error}).`), { code: baselineExchange.error });
  const baseline = { status: baselineExchange.responses[0]?.status ?? null, responses: baselineExchange.responses.length };
  const cases = [];
  for (const item of list) {
    const exchange = await rawExchange(url, item.data, { timeoutMs, idleMs, rejectUnauthorized });
    const statuses = exchange.responses.map((response) => response.status);
    const verdict = verdictOf(exchange);
    const second = exchange.responses[1];
    const smuggled = verdict === 'accepted' && Boolean(second) && !REFUSALS.has(second.status);
    let reading = null;
    if (verdict === 'accepted' && item.byLength) reading = (item.byLength === 2) === smuggled ? 'content-length' : 'transfer-encoding';
    cases.push({ name: item.name, description: item.description, status: statuses[0] ?? null, statuses, responses: statuses.length, verdict, reading, smuggled, closedByServer: exchange.closedByServer });
  }
  const accepted = cases.filter((c) => c.verdict === 'accepted').map((c) => c.name);
  return { probe: 'smuggling', baseline, cases, accepted, vulnerable: accepted.length > 0 };
}

const WS_FAILURE_CODES = new Set([1002, 1003, 1007, 1008, 1009, 1010, 1011]);

/**
 * Les trames WebSocket piégées, chacune sur une connexion neuve : sans masque, bits réservés, trames de contrôle
 * fragmentées ou trop longues, fragments dans le désordre, code d'opération inconnu, texte qui n'est pas de l'UTF-8,
 * tailles mensongères. La RFC 6455 demande de fermer avec un code d'erreur (1002, 1007, 1009…). `outcome` dit ce que
 * le serveur a fait : `closed` (avec `closeCode`), `dropped` (connexion coupée), `answered` (il a répondu comme si de
 * rien n'était), `swallowed` (rien dit, mais toujours là), `held` (il attend des octets qui ne viendront pas).
 */
async function probeWebSocketFrames(url, { waitMs = 1_000, timeoutMs = 5_000, headers, rejectUnauthorized = true } = {}) {
  const list = [
    { name: 'unmasked-frame', description: 'a client frame without a mask', frames: [{ payload: 'unmasked', mask: false }] },
    { name: 'reserved-bits', description: 'a reserved bit set with no extension negotiated', frames: [{ payload: 'rsv', rsv: 4 }] },
    { name: 'fragmented-control-frame', description: 'a ping split into fragments', frames: [{ opcode: 'ping', payload: 'a', fin: false }, { opcode: 'continuation', payload: 'b' }] },
    { name: 'oversized-control-frame', description: 'a ping of 126 bytes (125 at most)', frames: [{ opcode: 'ping', payload: Buffer.alloc(126, 0x70) }] },
    { name: 'continuation-without-start', description: 'a continuation frame with nothing to continue', frames: [{ opcode: 'continuation', payload: 'orphan' }] },
    { name: 'interleaved-message', description: 'a new text frame in the middle of a fragmented message', frames: [{ payload: 'first', fin: false }, { payload: 'second' }] },
    { name: 'unknown-opcode', description: 'the reserved opcode 0x3', frames: [{ opcode: 0x3, payload: 'x' }] },
    { name: 'invalid-utf8', description: 'a text frame that is not UTF-8', frames: [{ payload: Buffer.from([0xc3, 0x28, 0xff, 0xfe]) }] },
    { name: 'non-minimal-length', description: 'a 5-byte payload with its length written on 8 bytes', frames: [{ payload: 'short', lengthBytes: 8 }] },
    { name: 'huge-declared-length', description: 'a frame that declares 2^40 bytes and sends 16', frames: [{ opcode: 'binary', payload: Buffer.alloc(16), declaredLength: 2 ** 40 }] },
    { name: 'length-with-high-bit', description: 'a 64-bit length with its highest bit set', frames: [{ opcode: 'binary', payload: Buffer.alloc(16), declaredLength: 2n ** 63n + 16n }] },
    { name: 'invalid-close-code', description: 'a close frame with the code 1005, which must never be sent', frames: [{ opcode: 'close', payload: Buffer.from([0x03, 0xed]) }] },
    { name: 'one-byte-close-payload', description: 'a close frame with a single byte of payload', frames: [{ opcode: 'close', payload: Buffer.from([0x03]) }] },
  ];
  const attempt = async (frames) => {
    const socket = await openRawWebSocket(url, { timeoutMs, headers, rejectUnauthorized });
    for (const frame of frames) socket.send(wsFrame(frame));
    const first = await socket.nextFrame(waitMs);
    let result;
    if (first && first.type === 'close') result = { outcome: 'closed', closeCode: first.code ?? null };
    else if (first) result = { outcome: 'answered', answer: first.type };
    else if (socket.closed) result = { outcome: 'dropped' };
    else {
      // Rien reçu, connexion ouverte : un ping dit si le serveur écoute encore (il a avalé la trame) ou s'il attend
      // la suite d'une trame qui ne finira jamais.
      socket.send(wsFrame({ opcode: 'ping', payload: 'probe' }));
      const pong = await socket.nextFrame(waitMs);
      if (pong && pong.type === 'close') result = { outcome: 'closed', closeCode: pong.code ?? null };
      else if (pong) result = { outcome: 'swallowed' };
      else result = { outcome: socket.closed ? 'dropped' : 'held' };
    }
    socket.close();
    return result;
  };
  const baselineResult = await attempt([{ payload: 'baseline' }]);
  const baseline = { ...baselineResult, verdict: baselineResult.outcome === 'answered' ? 'answered' : baselineResult.outcome === 'swallowed' ? 'silent' : baselineResult.outcome };
  const cases = [];
  for (const item of list) {
    const result = await attempt(item.frames);
    const refused = result.outcome === 'dropped' || (result.outcome === 'closed' && WS_FAILURE_CODES.has(result.closeCode));
    cases.push({ name: item.name, description: item.description, ...result, closeCode: result.closeCode ?? null, verdict: refused ? 'refused' : 'accepted' });
  }
  const accepted = cases.filter((c) => c.verdict === 'accepted').map((c) => c.name);
  return { probe: 'websocket-frames', baseline, cases, accepted, vulnerable: accepted.length > 0 };
}

/**
 * Le rapport d'une sonde ne doit rien avoir trouvé. `allow` : les cas acceptés en connaissance de cause (par leur
 * nom). Lève une AssertionError qui nomme chaque cas et ce que le serveur a répondu.
 */
function assertNoProbeFindings(report, { name, allow = [] } = {}) {
  if (!report || typeof report !== 'object' || !report.probe) throw new TypeError('assertNoProbeFindings needs the report of a probe.');
  const prefix = name ? `${name}: ` : '';
  if (report.probe === 'slow-connections') {
    if (report.vulnerable) throw new AssertionError({ message: `${prefix}${report.heldOpen} of ${report.connections} slow connections (${report.mode}) were still open after ${report.durationMs} ms: the server has no timeout for them${report.servedDuringAttack ? '' : ', and an ordinary request was not served meanwhile'}.` });
    return report;
  }
  const found = report.cases.filter((c) => c.verdict === 'accepted' && !allow.includes(c.name));
  if (found.length) {
    const lines = found.map((c) => `  - ${c.name}: accepted (${c.outcome ? `${c.outcome}${c.closeCode ? ` ${c.closeCode}` : ''}` : `status ${c.status}`}${c.smuggled ? ', the hidden request was served' : ''})${c.description ? ` — ${c.description}` : ''}`);
    throw new AssertionError({ message: `${prefix}${report.probe}: ${found.length} hostile input(s) accepted:\n${lines.join('\n')}` });
  }
  return report;
}

module.exports = {
  httpRequest: request, connectRaw, parseHttpResponses: parseResponses, wsFrame, readWsFrames: readFrames, openRawWebSocket, WS_OPCODES,
  rawExchange, probeSlowConnections, probeOversized, probeSmuggling, probeWebSocketFrames, assertNoProbeFindings,
};
