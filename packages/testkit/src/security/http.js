'use strict';

const http = require('node:http');
const https = require('node:https');
const net = require('node:net');
const tls = require('node:tls');

/**
 * Les requêtes des outils réseau, écrites sur node:http et node:net seuls. `fetch` ne convient pas à une attaque : il
 * range les chemins (`../` disparaît), refuse des méthodes (TRACE) et cache la connexion. Ici le chemin part tel
 * qu'il est écrit, toute méthode est permise, et la connexion brute reste à portée.
 *
 * À n'employer que contre vos propres systèmes, ou avec une autorisation écrite.
 */

/** Une adresse lue une fois : hôte, port, TLS ou non, et le chemin tel qu'il est écrit. */
function parseTarget(url) {
  const parsed = url instanceof URL ? url : new URL(String(url));
  const secure = parsed.protocol === 'https:' || parsed.protocol === 'wss:';
  if (!['http:', 'https:', 'ws:', 'wss:'].includes(parsed.protocol)) throw new TypeError(`Unsupported protocol ${parsed.protocol} (http, https, ws or wss).`);
  const host = parsed.hostname.replace(/^\[|\]$/g, '');
  const port = Number(parsed.port) || (secure ? 443 : 80);
  return { secure, host, port, path: `${parsed.pathname}${parsed.search}`, hostHeader: parsed.host, origin: `${secure ? 'https' : 'http'}://${parsed.host}` };
}

/**
 * Une requête HTTP et sa réponse entière : `{ status, headers, rawHeaders, body (Buffer), text, ms }`. Jamais
 * d'exception pour un statut ; une erreur réseau ou un délai dépassé rejette avec un `code` (`ETIMEDOUT`…).
 * `path` remplace le chemin de l'adresse sans être rangé ni encodé. `maxBytes` coupe une réponse sans fin.
 */
function request(url, { method = 'GET', headers = {}, body, path, timeoutMs = 10_000, agent, maxBytes = 8 * 1024 * 1024, rejectUnauthorized = true } = {}) {
  const target = parseTarget(url);
  const payload = body === undefined || body === null ? null : Buffer.isBuffer(body) ? body : Buffer.from(typeof body === 'string' ? body : JSON.stringify(body));
  const sent = { ...headers };
  if (payload && !hasHeader(sent, 'content-length') && !hasHeader(sent, 'transfer-encoding')) sent['content-length'] = String(payload.length);
  if (payload && typeof body === 'object' && !Buffer.isBuffer(body) && !hasHeader(sent, 'content-type')) sent['content-type'] = 'application/json';
  return new Promise((resolve, reject) => {
    const started = process.hrtime.bigint();
    let done = false;
    const finish = (error, value) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      if (error) reject(error);
      else resolve(value);
    };
    const req = (target.secure ? https : http).request({ host: target.host, port: target.port, method, path: path ?? target.path, headers: sent, agent, rejectUnauthorized, setHost: !hasHeader(sent, 'host') }, (res) => {
      const chunks = [];
      let size = 0;
      let truncated = false;
      res.on('data', (chunk) => {
        size += chunk.length;
        if (size > maxBytes) {
          truncated = true;
          res.destroy();
          return;
        }
        chunks.push(chunk);
      });
      const end = () => {
        const buffer = Buffer.concat(chunks);
        finish(null, { status: res.statusCode, headers: res.headers, rawHeaders: res.rawHeaders, body: buffer, text: buffer.toString('utf8'), truncated, ms: Number(process.hrtime.bigint() - started) / 1e6 });
      };
      res.on('end', end);
      res.on('close', end);
      res.on('error', (error) => (truncated ? end() : finish(error)));
    });
    const timer = setTimeout(() => {
      req.destroy();
      finish(Object.assign(new Error(`No answer after ${timeoutMs} ms.`), { code: 'ETIMEDOUT' }));
    }, timeoutMs);
    req.on('error', (error) => finish(error));
    if (payload) req.write(payload);
    req.end();
  });
}

/** Une connexion brute (TCP, ou TLS pour https et wss), ouverte et prête. */
function connectRaw(url, { timeoutMs = 5_000, rejectUnauthorized = true } = {}) {
  const target = parseTarget(url);
  return new Promise((resolve, reject) => {
    const socket = target.secure
      ? tls.connect({ host: target.host, port: target.port, servername: net.isIP(target.host) ? undefined : target.host, rejectUnauthorized, ALPNProtocols: ['http/1.1'] })
      : net.connect({ host: target.host, port: target.port });
    const timer = setTimeout(() => {
      socket.destroy();
      reject(Object.assign(new Error(`No connection after ${timeoutMs} ms.`), { code: 'ETIMEDOUT' }));
    }, timeoutMs);
    socket.once(target.secure ? 'secureConnect' : 'connect', () => {
      clearTimeout(timer);
      socket.setNoDelay(true);
      resolve({ socket, target });
    });
    socket.once('error', (error) => {
      clearTimeout(timer);
      reject(error);
    });
  });
}

const hasHeader = (headers, name) => Object.keys(headers).some((key) => key.toLowerCase() === name);

/**
 * Les réponses HTTP/1.1 lues dans des octets bruts : autant de réponses que la connexion en porte (c'est le nombre de
 * réponses qui trahit une contrebande). Corps par Content-Length ou par morceaux ; sinon tout le reste est le corps.
 */
function parseResponses(buffer) {
  const responses = [];
  let offset = 0;
  while (offset < buffer.length) {
    const headEnd = buffer.indexOf('\r\n\r\n', offset);
    if (headEnd === -1) break;
    const head = buffer.toString('latin1', offset, headEnd).split('\r\n');
    const match = /^HTTP\/(\d\.\d) (\d{3})(?: (.*))?$/.exec(head[0]);
    if (!match) break;
    const headers = {};
    for (const line of head.slice(1)) {
      const colon = line.indexOf(':');
      if (colon > 0) headers[line.slice(0, colon).trim().toLowerCase()] = line.slice(colon + 1).trim();
    }
    const status = Number(match[2]);
    let bodyStart = headEnd + 4;
    let body;
    if (status < 200 || status === 204 || status === 304) body = Buffer.alloc(0);
    else if (/chunked/i.test(headers['transfer-encoding'] || '')) {
      const parts = [];
      let at = bodyStart;
      let complete = false;
      while (at < buffer.length) {
        const lineEnd = buffer.indexOf('\r\n', at);
        if (lineEnd === -1) break;
        const size = parseInt(buffer.toString('latin1', at, lineEnd), 16);
        if (!Number.isFinite(size)) break;
        at = lineEnd + 2;
        if (size === 0) {
          const trailerEnd = buffer.indexOf('\r\n', at);
          at = trailerEnd === -1 ? buffer.length : trailerEnd + 2;
          complete = true;
          break;
        }
        parts.push(buffer.subarray(at, at + size));
        at += size + 2;
      }
      body = Buffer.concat(parts);
      bodyStart = Math.min(at, buffer.length);
      responses.push({ status, reason: match[3] || '', version: match[1], headers, body, text: body.toString('utf8'), complete });
      offset = bodyStart;
      continue;
    } else if (headers['content-length'] !== undefined) {
      const length = Number(headers['content-length']);
      body = buffer.subarray(bodyStart, bodyStart + length);
      bodyStart += length;
    } else {
      body = buffer.subarray(bodyStart);
      bodyStart = buffer.length;
    }
    responses.push({ status, reason: match[3] || '', version: match[1], headers, body, text: body.toString('utf8'), complete: true });
    offset = bodyStart;
  }
  return responses;
}

module.exports = { parseTarget, request, connectRaw, parseResponses };
