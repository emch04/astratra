'use strict';

const crypto = require('node:crypto');
const { connectRaw } = require('./http');

/**
 * Un client WebSocket écrit sur la connexion brute (RFC 6455) : il sert à la charge, et surtout à envoyer les trames
 * qu'un vrai client n'envoie jamais (sans masque, fragments faux, tailles mensongères).
 *
 * À n'employer que contre vos propres systèmes, ou avec une autorisation écrite.
 */

const OPCODES = { continuation: 0x0, text: 0x1, binary: 0x2, close: 0x8, ping: 0x9, pong: 0xa };

/**
 * Une trame. Tout ce qui devrait être juste peut être faussé : `mask: false` (interdit à un client), `rsv` (bits
 * réservés), `declaredLength` (une taille annoncée qui n'est pas celle des données), `lengthBytes` (8 pour écrire une
 * petite taille sur huit octets), `fin: false` (fragment).
 */
function wsFrame({ opcode = 'text', payload = '', fin = true, mask = true, maskKey, rsv = 0, declaredLength, lengthBytes } = {}) {
  const code = typeof opcode === 'number' ? opcode : OPCODES[opcode];
  if (code === undefined) throw new TypeError(`Unknown opcode ${opcode}.`);
  const data = Buffer.isBuffer(payload) ? payload : Buffer.from(String(payload));
  const length = declaredLength ?? data.length;
  const wide = lengthBytes ?? (length < 126 ? 0 : length < 65536 ? 2 : 8);
  const head = Buffer.alloc(2 + wide);
  head[0] = (fin ? 0x80 : 0) | ((rsv & 0x7) << 4) | (code & 0x0f);
  if (wide === 0) head[1] = Number(length) & 0x7f;
  else if (wide === 2) {
    head[1] = 126;
    head.writeUInt16BE(Number(length) & 0xffff, 2);
  } else {
    head[1] = 127;
    head.writeBigUInt64BE(BigInt(length), 2);
  }
  if (!mask) return Buffer.concat([head, data]);
  head[1] |= 0x80;
  const key = maskKey ?? crypto.randomBytes(4);
  const masked = Buffer.from(data);
  for (let i = 0; i < masked.length; i++) masked[i] ^= key[i % 4];
  return Buffer.concat([head, key, masked]);
}

/** Les trames entières lues dans des octets reçus du serveur, et ce qu'il reste (une trame pas encore finie). */
function readFrames(buffer) {
  const frames = [];
  let offset = 0;
  while (buffer.length - offset >= 2) {
    const first = buffer[offset];
    const second = buffer[offset + 1];
    let length = second & 0x7f;
    let at = offset + 2;
    if (length === 126) {
      if (buffer.length < at + 2) break;
      length = buffer.readUInt16BE(at);
      at += 2;
    } else if (length === 127) {
      if (buffer.length < at + 8) break;
      const wide = buffer.readBigUInt64BE(at);
      if (wide > BigInt(Number.MAX_SAFE_INTEGER)) break;
      length = Number(wide);
      at += 8;
    }
    const masked = Boolean(second & 0x80);
    if (masked) at += 4;
    if (buffer.length < at + length) break;
    const payload = Buffer.from(buffer.subarray(at, at + length));
    if (masked) {
      const key = buffer.subarray(at - 4, at);
      for (let i = 0; i < payload.length; i++) payload[i] ^= key[i % 4];
    }
    const opcode = first & 0x0f;
    const frame = { fin: Boolean(first & 0x80), rsv: (first >> 4) & 0x7, opcode, type: Object.keys(OPCODES).find((name) => OPCODES[name] === opcode) || 'unknown', masked, payload };
    if (opcode === OPCODES.close) {
      frame.code = payload.length >= 2 ? payload.readUInt16BE(0) : undefined;
      frame.reason = payload.length > 2 ? payload.toString('utf8', 2) : '';
    }
    frames.push(frame);
    offset = at + length;
  }
  return { frames, rest: buffer.subarray(offset) };
}

/**
 * Ouvre une connexion WebSocket : la poignée de main HTTP, puis la connexion brute. Rend
 * `{ socket, status, headers, send, sendRaw, nextFrame, frames, closed, close }`. `send` écrit une trame (voir
 * `wsFrame`), `sendRaw` des octets quelconques, `nextFrame(ms)` attend la trame suivante (ou `null` : rien reçu, ou
 * connexion fermée).
 */
async function openRawWebSocket(url, { headers = {}, timeoutMs = 5_000, rejectUnauthorized = true, protocols } = {}) {
  const { socket, target } = await connectRaw(url, { timeoutMs, rejectUnauthorized });
  const key = crypto.randomBytes(16).toString('base64');
  const lines = [
    `GET ${target.path} HTTP/1.1`,
    `Host: ${target.hostHeader}`,
    'Upgrade: websocket',
    'Connection: Upgrade',
    `Sec-WebSocket-Key: ${key}`,
    'Sec-WebSocket-Version: 13',
    ...(protocols ? [`Sec-WebSocket-Protocol: ${[].concat(protocols).join(', ')}`] : []),
    ...Object.entries(headers).map(([name, value]) => `${name}: ${value}`),
  ];
  const state = { frames: [], waiters: [], closed: false, closedBy: null, pending: Buffer.alloc(0) };
  const wake = () => {
    while (state.waiters.length && (state.frames.length || state.closed)) state.waiters.shift()(state.frames.shift() ?? null);
  };
  const opened = new Promise((resolve, reject) => {
    let head = Buffer.alloc(0);
    let upgraded = false;
    const timer = setTimeout(() => {
      socket.destroy();
      reject(Object.assign(new Error(`No WebSocket handshake after ${timeoutMs} ms.`), { code: 'ETIMEDOUT' }));
    }, timeoutMs);
    socket.on('data', (chunk) => {
      if (upgraded) {
        const read = readFrames(Buffer.concat([state.pending, chunk]));
        state.pending = read.rest;
        state.frames.push(...read.frames);
        wake();
        return;
      }
      head = Buffer.concat([head, chunk]);
      const end = head.indexOf('\r\n\r\n');
      if (end === -1) return;
      clearTimeout(timer);
      const [statusLine, ...rest] = head.toString('latin1', 0, end).split('\r\n');
      const status = Number(statusLine.split(' ')[1]);
      const received = Object.fromEntries(rest.map((line) => [line.slice(0, line.indexOf(':')).trim().toLowerCase(), line.slice(line.indexOf(':') + 1).trim()]));
      const expected = crypto.createHash('sha1').update(`${key}258EAFA5-E914-47DA-95CA-C5AB0DC85B11`).digest('base64');
      if (status !== 101 || received['sec-websocket-accept'] !== expected) {
        socket.destroy();
        reject(Object.assign(new Error(`WebSocket handshake refused (status ${status}).`), { code: 'EWSHANDSHAKE', status, headers: received }));
        return;
      }
      upgraded = true;
      const read = readFrames(head.subarray(end + 4));
      state.pending = read.rest;
      state.frames.push(...read.frames);
      resolve({ status, headers: received });
    });
    socket.on('error', (error) => {
      clearTimeout(timer);
      state.error = error;
      reject(error);
    });
    socket.on('close', () => {
      clearTimeout(timer);
      state.closed = true;
      state.closedBy ??= 'server';
      wake();
      reject(Object.assign(new Error('Connection closed during the WebSocket handshake.'), { code: 'ECONNRESET' }));
    });
  });
  socket.write(`${lines.join('\r\n')}\r\n\r\n`);
  const { status, headers: received } = await opened;
  return {
    socket,
    status,
    headers: received,
    get closed() {
      return state.closed;
    },
    get closedBy() {
      return state.closedBy;
    },
    get error() {
      return state.error;
    },
    frames: state.frames,
    send: (frame) => write(socket, Buffer.isBuffer(frame) ? frame : wsFrame(typeof frame === 'string' ? { payload: frame } : frame)),
    sendRaw: (bytes) => write(socket, bytes),
    nextFrame(waitMs = 1_000) {
      if (state.frames.length) return Promise.resolve(state.frames.shift());
      if (state.closed) return Promise.resolve(null);
      return new Promise((resolve) => {
        const waiter = (frame) => {
          clearTimeout(timer);
          resolve(frame);
        };
        const timer = setTimeout(() => {
          state.waiters.splice(state.waiters.indexOf(waiter), 1);
          resolve(null);
        }, waitMs);
        state.waiters.push(waiter);
      });
    },
    close() {
      state.closedBy ??= 'client';
      socket.destroy();
    },
  };
}

/** Écrit sans jamais lever : une connexion déjà fermée par le serveur est une réponse, pas une panne de l'outil. */
function write(socket, bytes) {
  if (socket.destroyed || !socket.writable) return false;
  try {
    socket.write(bytes);
    return true;
  } catch {
    return false;
  }
}

module.exports = { wsFrame, readFrames, openRawWebSocket, WS_OPCODES: OPCODES };
