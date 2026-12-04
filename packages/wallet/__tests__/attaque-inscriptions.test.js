/*
 * Attaque : le porteur d'une carte inscrit autant d'appareils qu'il veut, avec le jeton de notification de son choix.
 *
 * Le jeton d'une carte (« ApplePass … ») est dans la carte : tout client qui en porte une le lit. Avec lui,
 * POST /v1/devices/:appareil/registrations/:type/:numero acceptait un nombre illimité d'appareils inventés, et un
 * « pushToken » quelconque (n'importe quel texte, de n'importe quelle longueur). À chaque mise à jour de la carte,
 * notifyApplePass ouvrait une connexion vers le service de notifications PAR inscription, et collait le jeton tel
 * quel dans le chemin de la requête : un client faisait ouvrir des milliers de connexions à chaque mise à jour de sa
 * carte (de quoi faire bloquer le certificat du commerçant pour toutes ses cartes), et choisissait le chemin appelé.
 *
 * L'essai monte le service comme une application (Express 5, vraies requêtes HTTP) devant un faux service de
 * notifications local (HTTP/2), qui compte les connexions et les chemins reçus.
 *
 * Rejouer : pnpm --filter @astratra/wallet exec jest __tests__/attaque-inscriptions.test.js
 */
const express = require('express');
const http2 = require('node:http2');
const { createAppleWebServiceRouter, createMemoryRegistrationStore, notifyApplePass } = require('../src');

const PASS_TYPE = 'pass.com.test.fidelite';
const JETON = 'jeton-de-la-carte-123456';
const hex = (n) => n.toString(16).padStart(64, '0');

async function monter(options = {}) {
  const registrations = createMemoryRegistrationStore();
  const app = express();
  app.use(express.json());
  app.use('/wallet/apple', createAppleWebServiceRouter({
    resolveConfig: async () => ({ passTypeIdentifier: PASS_TYPE }),
    findPass: async (serial) => (['C-1', 'C-2'].includes(serial) ? { authenticationToken: JETON, updatedAt: '2026-09-22T10:00:00Z' } : null),
    buildPass: async () => Buffer.from('pkpass'),
    registrations,
    logger: { warn() {} },
    ...options
  }));
  const serveur = await new Promise((resolve) => { const s = app.listen(0, '127.0.0.1', () => resolve(s)); });
  const base = `http://127.0.0.1:${serveur.address().port}/wallet/apple`;
  const inscrire = (appareil, pushToken, { numero = 'C-1', jeton = JETON } = {}) => globalThis.fetch(`${base}/v1/devices/${appareil}/registrations/${PASS_TYPE}/${numero}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: `ApplePass ${jeton}` },
    body: JSON.stringify({ pushToken })
  }).then((r) => r.status);

  /* Le faux service de notifications : il note chaque connexion et chaque chemin demandé. */
  const recu = { connexions: 0, chemins: [] };
  const notifications = http2.createServer();
  notifications.on('session', () => { recu.connexions += 1; });
  notifications.on('stream', (flux, entetes) => {
    recu.chemins.push(entetes[':path']);
    flux.respond({ ':status': 200 });
    flux.end();
  });
  await new Promise((resolve) => notifications.listen(0, '127.0.0.1', resolve));
  const notifier = (numero = 'C-1') => notifyApplePass({
    registrations, passTypeIdentifier: PASS_TYPE, serialNumber: numero, host: `http://127.0.0.1:${notifications.address().port}`
  });
  const fermer = async () => {
    await new Promise((resolve) => serveur.close(resolve));
    await new Promise((resolve) => notifications.close(resolve));
  };
  return { registrations, inscrire, notifier, recu, fermer };
}

test('le porteur d’une carte ne peut pas inscrire des centaines d’appareils inventés', async () => {
  const s = await monter();
  try {
    const statuts = [];
    for (let i = 0; i < 300; i += 1) statuts.push(await s.inscrire(`appareil-invente-${i}`, hex(i)));
    const inscrits = (await s.registrations.listForPass(PASS_TYPE, 'C-1')).length;
    expect(inscrits).toBeLessThanOrEqual(20);
    expect(statuts.filter((statut) => statut === 201)).toHaveLength(20);
    expect(new Set(statuts.slice(20))).toEqual(new Set([429]));

    /* Une mise à jour de la carte n'ouvre donc qu'un nombre borné de connexions vers le service de notifications. */
    await s.notifier();
    expect(s.recu.connexions).toBeLessThanOrEqual(20);
  } finally {
    await s.fermer();
  }
});

test('un jeton de notification qui n’est pas un jeton d’appareil est refusé : il ne choisit pas le chemin appelé', async () => {
  const s = await monter();
  try {
    const refuses = {
      'autre chemin': '../../3/device/' + hex(7),
      'paramètres': hex(1) + '?priorite=10',
      'texte libre': 'pas un jeton',
      'démesuré': 'a'.repeat(5000),
      'vide': '',
      'objet': { $ne: null },
      'tableau': [hex(1)]
    };
    for (const [nom, jeton] of Object.entries(refuses)) {
      expect([nom, await s.inscrire(`appareil-${nom.length}`, jeton)]).toEqual([nom, 400]);
    }
    expect(await s.registrations.listForPass(PASS_TYPE, 'C-1')).toEqual([]);

    /* Un identifiant d'appareil démesuré ou hors format est refusé aussi. */
    expect(await s.inscrire('a'.repeat(300), hex(1))).toBe(400);
    expect(await s.inscrire('appareil%20avec%20espaces', hex(1))).toBe(400);
  } finally {
    await s.fermer();
  }
});

test('un magasin déjà rempli de jetons hors format : l’envoi ne les colle pas dans le chemin et les oublie', async () => {
  const s = await monter();
  try {
    await s.registrations.register({ deviceLibraryIdentifier: 'ancien', passTypeIdentifier: PASS_TYPE, serialNumber: 'C-1', pushToken: '../../autre/chemin' });
    await s.registrations.register({ deviceLibraryIdentifier: 'bon', passTypeIdentifier: PASS_TYPE, serialNumber: 'C-1', pushToken: hex(9) });
    await s.notifier();
    expect(s.recu.chemins).toEqual([`/3/device/${hex(9)}`]);
    expect((await s.registrations.listForPass(PASS_TYPE, 'C-1')).map((r) => r.deviceLibraryIdentifier)).toEqual(['bon']);
  } finally {
    await s.fermer();
  }
});

test('négatifs : un vrai appareil s’inscrit, se réinscrit et reçoit sa notification ; la limite est par carte et se règle', async () => {
  const s = await monter({ maxDevicesPerPass: 2 });
  try {
    expect(await s.inscrire('0123456789abcdef0123456789abcdef', hex(1))).toBe(201);
    /* Le même appareil change de jeton : mise à jour, pas une inscription de plus. */
    expect(await s.inscrire('0123456789abcdef0123456789abcdef', hex(2))).toBe(200);
    expect(await s.inscrire('appareil-2', hex(3))).toBe(201);
    expect(await s.inscrire('appareil-3', hex(4))).toBe(429);
    /* Un appareil déjà inscrit se met encore à jour quand la carte est pleine. */
    expect(await s.inscrire('appareil-2', hex(5))).toBe(200);
    /* Une autre carte a sa propre limite. */
    expect(await s.inscrire('appareil-3', hex(4), { numero: 'C-2' })).toBe(201);
    /* Sans le jeton de la carte : rien. */
    expect(await s.inscrire('appareil-9', hex(6), { jeton: 'faux' })).toBe(401);

    expect(await s.notifier()).toBe(2);
    expect(s.recu.chemins.sort()).toEqual([`/3/device/${hex(2)}`, `/3/device/${hex(5)}`]);
  } finally {
    await s.fermer();
  }
});
