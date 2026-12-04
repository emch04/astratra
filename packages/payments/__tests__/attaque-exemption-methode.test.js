/*
 * Attaque : passer sans jeton CSRF ni garde par une route voisine du webhook.
 *
 * L'exemption partagée dit à chaque couche (CSRF, garde d'abonnement, limiteur) quelles requêtes laisser passer :
 * celles du webhook. Elle ne regardait que le chemin. Toute route de l'application dont le chemin finit comme le
 * webhook était donc exemptée aussi, quelle que soit sa méthode : avec { prefix: '/api/finance/', suffix: '/webhook' }
 * (l'exemple de la notice), « DELETE /api/finance/factures/webhook » traverse le CSRF et la garde et atteint la route
 * « DELETE /api/finance/factures/:id ». Un prestataire de paiement n'envoie que des POST.
 *
 * L'essai monte une application (Express 5, vraies requêtes HTTP) avec un CSRF et une garde qui suivent l'exemption.
 *
 * Rejouer : pnpm --filter @astratra/payments exec jest __tests__/attaque-exemption-methode.test.js
 */
const express = require('express');
const { createWebhookExemption } = require('../src');

async function monter(options = { prefix: '/api/finance/', suffix: '/webhook' }) {
  const isWebhook = createWebhookExemption(options);
  const atteintes = [];
  const app = express();
  /* Les couches de l'application : chacune saute le webhook, comme le dit la notice. */
  app.use((req, res, next) => (isWebhook(req) || req.get('x-csrf-token') === 'bon' ? next() : res.status(403).json({ refus: 'csrf' })));
  app.use((req, res, next) => (isWebhook(req) || req.get('authorization') === 'Bearer compte' ? next() : res.status(401).json({ refus: 'garde' })));
  app.post('/api/finance/abonnement/webhook', (req, res) => { atteintes.push('webhook'); res.json({ recu: true }); });
  for (const methode of ['get', 'put', 'patch', 'delete']) {
    app[methode]('/api/finance/factures/:id', (req, res) => { atteintes.push(`${methode} ${req.params.id}`); res.json({ fait: true }); });
  }
  const serveur = await new Promise((resolve) => { const s = app.listen(0, '127.0.0.1', () => resolve(s)); });
  const appel = async (method, chemin, headers = {}) => (await globalThis.fetch(`http://127.0.0.1:${serveur.address().port}${chemin}`, { method, headers })).status;
  return { appel, atteintes, isWebhook, fermer: () => new Promise((resolve) => serveur.close(resolve)) };
}

test('une requête qui n’est pas un POST n’est pas exemptée parce que son chemin finit comme le webhook', async () => {
  const s = await monter();
  try {
    const statuts = {};
    for (const methode of ['DELETE', 'PATCH', 'PUT', 'GET']) statuts[methode] = await s.appel(methode, '/api/finance/factures/webhook');
    expect(statuts).toEqual({ DELETE: 403, PATCH: 403, PUT: 403, GET: 403 });
    expect(s.atteintes).toEqual([]);
  } finally {
    await s.fermer();
  }
});

test('négatifs : le POST du prestataire passe sans jeton ; une route ordinaire garde ses couches ; un chemin donné en texte se compare comme avant', async () => {
  const s = await monter();
  try {
    expect(await s.appel('POST', '/api/finance/abonnement/webhook')).toBe(200);
    expect(await s.appel('POST', '/api/finance/abonnement/webhook?retry=1')).toBe(200);
    expect(await s.appel('DELETE', '/api/finance/factures/12')).toBe(403);
    expect(await s.appel('DELETE', '/api/finance/factures/12', { 'x-csrf-token': 'bon', authorization: 'Bearer compte' })).toBe(200);
    expect(s.atteintes).toEqual(['webhook', 'webhook', 'delete 12']);
    /* Sans méthode (un chemin en texte, ou un objet sans méthode), seul le chemin compte, comme avant. */
    expect(s.isWebhook('/api/finance/abonnement/webhook')).toBe(true);
    expect(s.isWebhook({ path: '/api/finance/abonnement/webhook' })).toBe(true);
    expect(s.isWebhook({ method: 'post', originalUrl: '/api/finance/abonnement/webhook?x=1' })).toBe(true);
  } finally {
    await s.fermer();
  }
});

test('négatif : une application dont le prestataire appelle autrement règle les méthodes exemptées', async () => {
  const s = await monter({ suffix: '/webhook', methods: ['POST', 'PUT'] });
  try {
    expect(s.isWebhook({ method: 'PUT', path: '/x/webhook' })).toBe(true);
    expect(s.isWebhook({ method: 'DELETE', path: '/x/webhook' })).toBe(false);
    expect(() => createWebhookExemption({ suffix: '/webhook', methods: [] })).toThrow();
  } finally {
    await s.fermer();
  }
});
