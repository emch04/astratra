'use strict';

// Les petits serveurs des essais réseau : chacun écoute sur un port libre de la boucle locale, et se ferme après.
const crypto = require('node:crypto');
const { isUtf8 } = require('node:buffer');
const http = require('node:http');
const net = require('node:net');
const path = require('node:path');
const { spawn } = require('node:child_process');

/** Met un serveur à l'écoute sur un port libre : `{ url, port, close }`. */
function listen(server) {
  return new Promise((resolve, reject) => {
    // Les connexions sont suivies pour être coupées à la fermeture (une connexion passée en WebSocket ne l'est pas
    // par closeAllConnections).
    const sockets = new Set();
    server.on('connection', (socket) => {
      sockets.add(socket);
      socket.on('close', () => sockets.delete(socket));
    });
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address();
      resolve({
        server,
        port,
        url: `http://127.0.0.1:${port}`,
        close: () =>
          new Promise((done) => {
            for (const socket of sockets) socket.destroy();
            server.close(() => done());
          }),
      });
    });
  });
}

const startHttp = (handler, options = {}) => listen(http.createServer(options, handler));

/** Un serveur lancé dans un autre processus (pour suivre sa mémoire par son pid) : `{ url, pid, stop }`. */
function forkServer(kind) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [path.join(__dirname, 'server-process.js'), kind], { stdio: ['ignore', 'pipe', 'inherit'] });
    let out = '';
    child.stdout.on('data', (chunk) => {
      out += chunk;
      const match = /PORT (\d+)/.exec(out);
      if (match) resolve({ url: `http://127.0.0.1:${match[1]}`, pid: child.pid, stop: () => new Promise((done) => (child.once('exit', done), child.kill('SIGKILL'))) });
    });
    child.once('error', reject);
    child.once('exit', (code) => reject(new Error(`server-process ${kind} exited (${code})`)));
  });
}

const acceptKey = (key) => crypto.createHash('sha1').update(`${key}258EAFA5-E914-47DA-95CA-C5AB0DC85B11`).digest('base64');

function serverFrame(opcode, payload = Buffer.alloc(0)) {
  const data = Buffer.isBuffer(payload) ? payload : Buffer.from(payload);
  const head = data.length < 126 ? Buffer.from([0x80 | opcode, data.length]) : data.length < 65536 ? Buffer.from([0x80 | opcode, 126, data.length >> 8, data.length & 0xff]) : Buffer.concat([Buffer.from([0x80 | opcode, 127]), bigLength(data.length)]);
  return Buffer.concat([head, data]);
}
function bigLength(length) {
  const out = Buffer.alloc(8);
  out.writeBigUInt64BE(BigInt(length));
  return out;
}
const closeFrame = (code) => serverFrame(0x8, Buffer.from([code >> 8, code & 0xff]));

/**
 * Un serveur WebSocket d'écho. `strict: true` suit la RFC 6455 (masque exigé, bits réservés nuls, trames de contrôle
 * courtes et entières, fragments en ordre, taille plafonnée, texte en UTF-8) et ferme avec le code qui convient ;
 * `strict: false` est volontairement naïf : il lit ce qu'on lui donne et renvoie tout.
 */
function startWsServer({ strict = true, maxPayload = 64 * 1024 } = {}) {
  const server = http.createServer((req, res) => res.writeHead(426).end());
  server.on('upgrade', (req, socket) => {
    socket.write(`HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${acceptKey(req.headers['sec-websocket-key'])}\r\n\r\n`);
    let buffer = Buffer.alloc(0);
    let fragments = null;
    const fail = (code) => {
      socket.end(closeFrame(code));
    };
    socket.on('error', () => {});
    socket.on('data', (chunk) => {
      buffer = Buffer.concat([buffer, chunk]);
      while (buffer.length >= 2) {
        const fin = Boolean(buffer[0] & 0x80);
        const rsv = (buffer[0] >> 4) & 0x7;
        const opcode = buffer[0] & 0x0f;
        const masked = Boolean(buffer[1] & 0x80);
        let length = buffer[1] & 0x7f;
        let at = 2;
        if (length === 126) {
          if (buffer.length < 4) return;
          length = buffer.readUInt16BE(2);
          at = 4;
          if (strict && length < 126) return fail(1002);
        } else if (length === 127) {
          if (buffer.length < 10) return;
          const wide = buffer.readBigUInt64BE(2);
          at = 10;
          if (strict && (wide > BigInt(maxPayload) || wide < 65536n)) return fail(wide > BigInt(maxPayload) ? 1009 : 1002);
          length = Number(wide > BigInt(Number.MAX_SAFE_INTEGER) ? BigInt(Number.MAX_SAFE_INTEGER) : wide);
        }
        if (strict) {
          if (!masked || rsv !== 0) return fail(1002);
          if (length > maxPayload) return fail(1009);
          if (opcode >= 0x8 && (!fin || length > 125)) return fail(1002);
          if (![0x0, 0x1, 0x2, 0x8, 0x9, 0xa].includes(opcode)) return fail(1002);
        }
        if (masked) at += 4;
        if (buffer.length < at + length) return; // le serveur naïf attend ici, sans limite, la taille annoncée
        const payload = Buffer.from(buffer.subarray(at, at + length));
        if (masked) for (let i = 0; i < payload.length; i++) payload[i] ^= buffer[at - 4 + (i % 4)];
        buffer = buffer.subarray(at + length);
        if (opcode === 0x8) {
          if (strict && payload.length === 1) return fail(1002);
          const code = payload.length >= 2 ? payload.readUInt16BE(0) : 1000;
          if (strict && (code < 1000 || [1004, 1005, 1006].includes(code) || (code > 1013 && code < 3000))) return fail(1002);
          return void socket.end(serverFrame(0x8, payload.subarray(0, 2)));
        }
        if (opcode === 0x9) {
          socket.write(serverFrame(0xa, payload));
          continue;
        }
        if (opcode === 0xa) continue;
        if (strict) {
          if (opcode === 0x0 && !fragments) return fail(1002);
          if (opcode !== 0x0 && fragments) return fail(1002);
        }
        if (opcode !== 0x0 && !fin) {
          fragments = { opcode, parts: [payload] };
          continue;
        }
        let whole = payload;
        let kind = opcode;
        if (opcode === 0x0 && fragments) {
          fragments.parts.push(payload);
          if (!fin) continue;
          whole = Buffer.concat(fragments.parts);
          kind = fragments.opcode;
          fragments = null;
        }
        if (strict && kind === 0x1 && !isUtf8(whole)) return fail(1007);
        socket.write(serverFrame(kind === 0x0 ? 0x1 : kind, whole));
      }
    });
  });
  return listen(server);
}

/** Un flux SSE : un événement toutes les `everyMs` millisecondes, tant que le client reste. */
function startSseServer({ everyMs = 20 } = {}) {
  return startHttp((req, res) => {
    res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-store' });
    let n = 0;
    const timer = setInterval(() => res.write(`id: ${++n}\ndata: tic ${n}\n\n`), everyMs);
    req.on('close', () => clearInterval(timer));
  });
}

/**
 * Un serveur HTTP écrit à la main sur node:net, volontairement naïf : il ne lit que Content-Length, ignore
 * Transfer-Encoding, accepte les en-têtes de toute taille et n'a aucun délai. C'est la cible des sondes de protocole
 * (contrebande acceptée, connexions lentes gardées, en-têtes géants avalés).
 */
function startNaiveServer() {
  const server = net.createServer((socket) => {
    let buffer = Buffer.alloc(0);
    socket.on('error', () => {});
    socket.on('data', (chunk) => {
      buffer = Buffer.concat([buffer, chunk]);
      for (;;) {
        const headEnd = buffer.indexOf('\r\n\r\n');
        if (headEnd === -1) return;
        const lines = buffer.toString('latin1', 0, headEnd).split('\r\n');
        const [method, target] = lines[0].split(' ');
        const length = Number((lines.find((line) => /^content-length\s*:/i.test(line)) || ':0').split(':')[1]) || 0;
        if (buffer.length < headEnd + 4 + length) return;
        buffer = buffer.subarray(headEnd + 4 + length);
        const body = `${method} ${target}`;
        socket.write(`HTTP/1.1 200 OK\r\nContent-Type: text/plain\r\nContent-Length: ${Buffer.byteLength(body)}\r\n\r\n${body}`);
      }
    });
  });
  return listen(server);
}

module.exports = { listen, startHttp, forkServer, startWsServer, startSseServer, startNaiveServer };
