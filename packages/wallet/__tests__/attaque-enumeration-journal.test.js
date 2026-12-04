/*
 * Deux attaques sans jeton sur le service web des cartes.
 *
 * 1. Deviner les numéros de carte. Le service cherchait la carte avant de regarder le jeton : 404 pour un numéro
 *    inconnu, 401 pour un numéro qui existe. Sans rien présenter, on apprenait quels numéros sont pris (des numéros
 *    de carte de fidélité se suivent : c'est la liste des clients).
 * 2. Remplir le journal du serveur. « POST /v1/log » est public (le protocole n'y met aucun jeton) et bornait chaque
 *    requête à vingt lignes, mais pas leur nombre : cent requêtes écrivaient deux mille lignes.
 *
 * Rejouer : pnpm --filter @astratra/wallet exec jest __tests__/attaque-enumeration-journal.test.js
 */
const express = require('express');
const { createAppleWebServiceRouter, createMemoryRegistrationStore } = require('../src');

const PASS_TYPE = 'pass.com.test.fidelite';
const JETON = 'jeton-de-la-carte-123456';

async function monter(options = {}) {
  const lignes = [];
  const app = express();
  app.use(express.json());
  app.use('/wallet/apple', createAppleWebServiceRouter({
    resolveConfig: async () => ({ passTypeIdentifier: PASS_TYPE }),
    findPass: async (serial) => (serial === 'C-1' ? { authenticationToken: JETON, updatedAt: '2026-09-22T10:00:00Z' } : null),
    buildPass: async () => Buffer.from('pkpass'),
    registrations: createMemoryRegistrationStore(),
    logger: { warn: (ligne) => lignes.push(ligne) },
    ...options
  }));
  const serveur = await new Promise((resolve) => { const s = app.listen(0, '127.0.0.1', () => resolve(s)); });
  const base = `http://127.0.0.1:${serveur.address().port}/wallet/apple`;
  const appel = async (method, chemin, { jeton, body } = {}) => (await globalThis.fetch(base + chemin, {
    method, headers: { ...(jeton ? { authorization: `ApplePass ${jeton}` } : {}), ...(body ? { 'content-type': 'application/json' } : {}) }, body: body ? JSON.stringify(body) : undefined
  })).status;
  return { appel, lignes, fermer: () => new Promise((resolve) => serveur.close(resolve)) };
}

test('sans le bon jeton, un numéro de carte pris et un numéro libre répondent pareil', async () => {
  const s = await monter();
  try {
    for (const [methode, chemin, body] of [
      ['GET', (n) => `/v1/passes/${PASS_TYPE}/${n}`],
      ['POST', (n) => `/v1/devices/appareil-1/registrations/${PASS_TYPE}/${n}`, { pushToken: 'abcdef0123456789' }],
      ['DELETE', (n) => `/v1/devices/appareil-1/registrations/${PASS_TYPE}/${n}`]
    ]) {
      for (const jeton of [undefined, 'un-jeton-invente']) {
        const pris = await s.appel(methode, chemin('C-1'), { jeton, body });
        const libre = await s.appel(methode, chemin('C-9'), { jeton, body });
        expect([methode, jeton, libre]).toEqual([methode, jeton, pris]);
        expect(pris).toBe(401);
      }
    }
  } finally {
    await s.fermer();
  }
});

test('cent requêtes au journal public n’écrivent pas deux mille lignes', async () => {
  const s = await monter();
  try {
    const statuts = new Set();
    for (let i = 0; i < 100; i += 1) statuts.add(await s.appel('POST', '/v1/log', { body: { logs: Array.from({ length: 20 }, (_, n) => `message ${i}-${n}`) } }));
    /* Le protocole attend toujours 200 : l'appareil n'a rien à faire d'un refus. */
    expect([...statuts]).toEqual([200]);
    expect(s.lignes.length).toBeLessThanOrEqual(60);
  } finally {
    await s.fermer();
  }
});

test('négatifs : le bon jeton ouvre sa carte ; quelques lignes de journal passent ; la borne se règle et se rouvre avec le temps', async () => {
  let maintenant = 1_000_000;
  const s = await monter({ maxLogLinesPerMinute: 5, now: () => maintenant });
  try {
    expect(await s.appel('GET', `/v1/passes/${PASS_TYPE}/C-1`, { jeton: JETON })).toBe(200);
    expect(await s.appel('GET', '/v1/passes/pass.autre/C-1', { jeton: JETON })).toBe(404);
    await s.appel('POST', '/v1/log', { body: { logs: ['a', 'b', 'c'] } });
    await s.appel('POST', '/v1/log', { body: { logs: ['d', 'e', 'f'] } });
    expect(s.lignes).toHaveLength(5);
    maintenant += 61_000;
    await s.appel('POST', '/v1/log', { body: { logs: ['g'] } });
    expect(s.lignes).toHaveLength(6);
  } finally {
    await s.fermer();
  }
});
