'use strict';
/**
 * ATTAQUE : arrêter le serveur entier, sans compte.
 *
 * Sur une trame que la norme interdit, `ws` ferme la connexion et émet « error » sur le client. Sans écouteur, un
 * événement « error » est une exception que personne n'attrape : Node arrête le processus, et avec lui toutes les
 * autres routes de l'application. attachLive n'écoutait que « message » et « close », et ouvrait la connexion avant de
 * la refuser : il suffisait de finir la poignée de main, sans jeton. Même arrêt quand la ligne est coupée net pendant
 * que l'authentification répond.
 *
 * Le serveur attaqué tourne dans un processus à part : c'est sa survie qu'on mesure.
 *
 * Rejouer : pnpm --filter @astratra/live exec jest __tests__/attaque-trame-mal-formee.test.js
 */
const { spawn } = require('node:child_process');
const crypto = require('node:crypto');
const http = require('node:http');
const net = require('node:net');
const path = require('node:path');

const SERVEUR = `
const http = require('node:http');
const { WebSocketServer } = require(${JSON.stringify(require.resolve('ws'))});
const { attachLive } = require(${JSON.stringify(path.resolve(__dirname, '../src'))});
const pause = (ms) => new Promise((r) => setTimeout(r, ms));
const serveur = http.createServer((req, res) => res.end('vivant'));
attachLive({
  httpServer: serveur, websocketServer: new WebSocketServer({ noServer: true }),
  authenticate: async (req) => { await pause(40); return req.headers['x-jeton'] === 'bon' ? { userId: 'alice' } : null; },
  authorize: async () => { await pause(40); return true; },
  createSession: () => ({ start: () => pause(40), receive: async () => {}, close: async () => {} })
});
serveur.listen(0, '127.0.0.1', () => process.stdout.write('PORT ' + serveur.address().port + '\\n'));
`;

async function demarrer() {
  const enfant = spawn(process.execPath, ['-e', SERVEUR], { stdio: ['ignore', 'pipe', 'pipe'] });
  let erreurs = '';
  enfant.stderr.on('data', (d) => { erreurs += d; });
  const mort = new Promise((resolve) => enfant.on('exit', (code) => resolve(code)));
  const port = await new Promise((resolve, reject) => {
    enfant.stdout.on('data', (d) => { const lu = /PORT (\d+)/.exec(String(d)); if (lu) resolve(Number(lu[1])); });
    enfant.on('exit', () => reject(new Error(erreurs)));
  });
  return { port, erreurs: () => erreurs, enfant, arreter: async () => { enfant.kill('SIGKILL'); await mort; } };
}

const vivant = (port) => new Promise((resolve) => {
  http.get({ host: '127.0.0.1', port, path: '/', agent: false }, (res) => { res.resume(); resolve(res.statusCode === 200); }).on('error', () => resolve(false));
});
const attendre = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/* La poignée de main à la main : un vrai client refuserait d'écrire une trame interdite. */
function ouvrir(port, { entetes = '', chemin = '/live' } = {}) {
  const ligne = net.connect(port, '127.0.0.1');
  ligne.on('error', () => {});
  ligne.write(`GET ${chemin} HTTP/1.1\r\nHost: 127.0.0.1:${port}\r\nConnection: Upgrade\r\nUpgrade: websocket\r\nSec-WebSocket-Version: 13\r\nSec-WebSocket-Key: ${crypto.randomBytes(16).toString('base64')}\r\n${entetes}\r\n`);
  return ligne;
}
const premiereReponse = (ligne) => new Promise((resolve) => { ligne.once('data', (d) => resolve(String(d))); setTimeout(() => resolve(''), 400); });

const TRAMES = {
  'non masquée': Buffer.from([0x81, 0x02, 0x68, 0x69]),
  'd’un code inconnu': Buffer.from([0x83, 0x80, 1, 2, 3, 4]),
  'au bit réservé levé': Buffer.from([0xc1, 0x80, 1, 2, 3, 4])
};

describe.each([
  ['sans jeton', ''],
  ['depuis la page d’un autre site', 'Origin: https://pirate.example.test\r\n'],
  ['avec un jeton valable', 'X-Jeton: bon\r\n']
])('%s', (_nom, entetes) => {
  test.each(Object.entries(TRAMES))('une trame %s n’arrête pas le serveur', async (_trame, octets) => {
    const s = await demarrer();
    try {
      const ligne = ouvrir(s.port, { entetes });
      /* Collée à la poignée de main, puis après la réponse : les deux moments comptent. */
      ligne.write(octets);
      await premiereReponse(ligne);
      const seconde = ouvrir(s.port, { entetes });
      await premiereReponse(seconde);
      seconde.write(octets);
      await attendre(200);
      expect([await vivant(s.port), s.erreurs()]).toEqual([true, '']);
    } finally { await s.arreter(); }
  });

  test('une ligne coupée net, à chaque étape, n’arrête pas le serveur', async () => {
    const s = await demarrer();
    try {
      for (const delai of [0, 10, 30, 50, 70, 90, 120]) {
        const ligne = ouvrir(s.port, { entetes });
        await attendre(delai);
        ligne.resetAndDestroy();
      }
      await attendre(250);
      expect([await vivant(s.port), s.erreurs()]).toEqual([true, '']);
    } finally { await s.arreter(); }
  });
});

test('une personne partie pendant qu’on la vérifie n’ouvre pas d’appel', async () => {
  const { EventEmitter } = require('node:events');
  const { attachLive } = require('../src');
  const serveur = new EventEmitter();
  const client = Object.assign(new EventEmitter(), { readyState: 1, send: jest.fn(), close: jest.fn() });
  const createSession = jest.fn(() => ({ start: async () => {}, receive: async () => {}, close: async () => {} }));
  const live = attachLive({
    httpServer: serveur, websocketServer: { handleUpgrade: (_r, _s, _h, rappel) => rappel(client) },
    authenticate: async () => ({ userId: 'alice' }),
    authorize: async () => { client.readyState = 3; client.emit('close', 1006); return true; },
    createSession
  });
  serveur.emit('upgrade', { url: '/live', headers: {} }, new EventEmitter(), null);
  await attendre(20);
  expect(createSession).not.toHaveBeenCalled();
  expect(live.size).toBe(0);
  live.close();
});
