/*
 * Défaut : un type d'événement hérité de tout objet est pris pour un événement traité.
 *
 * Le pipeline cherchait le traitement d'un événement par events[type]. Pour « constructor », « toString » ou
 * « valueOf », JavaScript rend une fonction héritée : l'événement était « traité » par une fonction qui ne fait
 * rien, et inscrit au journal comme traité ; pour « __proto__ », l'appel échouait et le pipeline répondait 500, ce
 * qui demande au prestataire de renvoyer l'événement pendant des jours. Il faut un événement signé : seul le
 * prestataire (ou celui qui tient le secret de signature) peut l'envoyer. Même forme que les registres d'outils.
 *
 * L'essai monte le pipeline derrière une route (Express 5, corps brut, vraies requêtes HTTP).
 *
 * Rejouer : pnpm --filter @astratra/payments exec jest __tests__/attaque-type-herite.test.js
 */
const crypto = require('node:crypto');
const express = require('express');
const { createWebhookHandler, createMemoryEventLog } = require('../src');

const SECRET = 'secret-de-signature-des-essais';
const signer = (corps) => crypto.createHmac('sha256', SECRET).update(corps).digest('hex');

async function monter() {
  const traites = [];
  const eventLog = createMemoryEventLog();
  const webhook = createWebhookHandler({
    secret: SECRET,
    eventLog,
    verify: ({ payload, headers, secret }) => {
      const attendu = crypto.createHmac('sha256', secret).update(payload).digest('hex');
      if (headers['x-signature'] !== attendu) throw new Error('signature');
      return JSON.parse(payload.toString('utf8'));
    },
    events: { 'paiement.reussi': async (event) => { traites.push(event.id); } }
  });
  const app = express();
  app.post('/webhook', express.raw({ type: '*/*' }), webhook.middleware);
  const serveur = await new Promise((resolve) => { const s = app.listen(0, '127.0.0.1', () => resolve(s)); });
  const envoyer = async (evenement) => {
    const corps = JSON.stringify(evenement);
    const r = await globalThis.fetch(`http://127.0.0.1:${serveur.address().port}/webhook`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-signature': signer(corps) }, body: corps });
    return { status: r.status, body: await r.json() };
  };
  return { envoyer, traites, eventLog, fermer: () => new Promise((resolve) => serveur.close(resolve)) };
}

test.each(['constructor', 'toString', 'valueOf', 'hasOwnProperty', '__proto__'])('un événement de type « %s » est accusé sans être traité ni inscrit', async (type) => {
  const s = await monter();
  try {
    const r = await s.envoyer({ id: `evt-${type}`, type });
    expect([r.status, r.body.status]).toEqual([200, 'ignored']);
    expect(await s.eventLog.seen(`evt-${type}`)).toBe(false);
  } finally {
    await s.fermer();
  }
});

test('négatifs : un événement déclaré est traité une fois ; un type inconnu est accusé', async () => {
  const s = await monter();
  try {
    expect((await s.envoyer({ id: 'evt-1', type: 'paiement.reussi' })).body.status).toBe('handled');
    expect((await s.envoyer({ id: 'evt-1', type: 'paiement.reussi' })).body.status).toBe('duplicate');
    expect((await s.envoyer({ id: 'evt-2', type: 'facture.creee' })).body.status).toBe('ignored');
    expect(s.traites).toEqual(['evt-1']);
  } finally {
    await s.fermer();
  }
});
