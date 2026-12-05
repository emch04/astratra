/*
 * Attaque : faire « exécuter » une action dont l'outil n'existe pas.
 *
 * Le nom de l'action proposée vient du modèle, donc de ce qu'il a lu (une page, un courriel, un document : injection
 * de prompt). Le sas cherchait l'outil par tools[nom] : pour « constructor », « toString » ou « valueOf », JavaScript
 * rend une fonction héritée de tout objet. La proposition était acceptée comme un outil connu ; approuvée, elle
 * appelait cette fonction, qui ne fait rien, et l'action était marquée « exécutée » : le journal du sas affirmait
 * qu'une action avait été faite alors que rien n'était parti.
 *
 * Rejouer : pnpm --filter @astratra/ai exec jest __tests__/attaque-outil-herite.test.js
 */
/* Express est une dépendance de @astratra/core, dont ce pack dépend : on prend le sien. */
const express = require(require.resolve('express', { paths: [require.resolve('@astratra/core')] }));
const { errorMiddleware } = require('@astratra/core');
const { createPendingActions, createMemoryActionStore } = require('../src');

async function monter() {
  const envoyes = [];
  const store = createMemoryActionStore();
  const sas = createPendingActions({ store, tools: { envoyerMessage: async (payload) => { envoyes.push(payload.a); return { ok: true }; } } });
  const app = express();
  app.use(express.json());
  const route = (travail) => (req, res, next) => travail(req).then((corps) => res.json(corps), next);
  app.post('/actions', route((req) => sas.propose({ action: req.body.action, payload: req.body.payload, proposedBy: 'agent' })));
  app.post('/actions/:id/approve', route((req) => sas.approve(req.params.id, { approvedBy: 'alice' })));
  app.use(errorMiddleware);
  const serveur = await new Promise((resolve) => { const s = app.listen(0, '127.0.0.1', () => resolve(s)); });
  const appel = async (chemin, body) => {
    const r = await globalThis.fetch(`http://127.0.0.1:${serveur.address().port}${chemin}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body || {}) });
    return { status: r.status, body: await r.json() };
  };
  return { appel, envoyes, store, fermer: () => new Promise((resolve) => serveur.close(resolve)) };
}

test.each(['constructor', 'toString', 'valueOf', 'hasOwnProperty', '__proto__'])('une action nommée « %s » n’est pas un outil : refusée à la proposition', async (nom) => {
  const s = await monter();
  try {
    const proposition = await s.appel('/actions', { action: nom, payload: { a: 'client@example.test' } });
    expect(proposition.status).toBe(400);
    expect(s.store.size()).toBe(0);
  } finally {
    await s.fermer();
  }
});

test('une fiche déjà enregistrée sous un tel nom ne s’« exécute » pas à l’approbation', async () => {
  const s = await monter();
  try {
    const fiche = await s.store.create({ action: 'constructor', payload: {}, status: 'proposed' });
    const approbation = await s.appel(`/actions/${fiche.id}/approve`);
    expect(approbation.status).toBe(400);
    expect((await s.store.find(fiche.id)).status).toBe('proposed');
  } finally {
    await s.fermer();
  }
});

test('négatif : un vrai outil se propose et s’exécute', async () => {
  const s = await monter();
  try {
    const proposition = await s.appel('/actions', { action: 'envoyerMessage', payload: { a: 'client@example.test' } });
    expect(proposition.status).toBe(200);
    expect((await s.appel(`/actions/${proposition.body.action.id}/approve`)).body.executed).toBe(true);
    expect(s.envoyes).toEqual(['client@example.test']);
    expect((await s.appel('/actions', { action: 'outilInconnu' })).status).toBe(400);
  } finally {
    await s.fermer();
  }
});
