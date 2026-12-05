/*
 * Attaque : l'admin d'un locataire approuve (ou refuse) l'action en attente d'un autre locataire.
 *
 * Le sas des actions garde le locataire de chaque action proposée, mais approve() et reject() ne prenaient que
 * l'identifiant de l'action : une route qui donne « l'action n° 2 » ne pouvait pas dire au sas « pour le locataire
 * de cette personne ». Les identifiants se suivent ; l'admin du locataire A approuvait l'action n° 1 du locataire B,
 * et l'outil s'exécutait chez B.
 *
 * L'essai monte le sas derrière des routes (Express 5, vraies requêtes HTTP) ; le locataire vient de la session.
 *
 * Rejouer : pnpm --filter @astratra/ai exec jest __tests__/attaque-sas-locataires.test.js
 */
/* Express est une dépendance de @astratra/core, dont ce pack dépend : on prend le sien. */
const express = require(require.resolve('express', { paths: [require.resolve('@astratra/core')] }));
const { errorMiddleware } = require('@astratra/core');
const { createPendingActions, createMemoryActionStore } = require('../src');

async function monter() {
  const envoyes = [];
  const store = createMemoryActionStore();
  const sas = createPendingActions({ store, tools: { envoyer: async (payload, { action }) => { envoyes.push(`${action.tenant}:${payload.a}`); return { ok: true }; } } });
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => { req.user = { id: req.get('x-user'), tenant: req.get('x-tenant') }; next(); });
  const route = (travail) => (req, res, next) => travail(req).then((corps) => res.json(corps), next);
  app.post('/actions', route((req) => sas.propose({ action: 'envoyer', payload: req.body.payload, proposedBy: 'agent', tenant: req.user.tenant })));
  /* La route donne au sas le locataire de la personne qui tranche. */
  app.post('/actions/:id/approve', route((req) => sas.approve(req.params.id, { approvedBy: req.user.id, tenant: req.user.tenant })));
  app.post('/actions/:id/reject', route((req) => sas.reject(req.params.id, { rejectedBy: req.user.id, tenant: req.user.tenant })));
  app.use(errorMiddleware);
  const serveur = await new Promise((resolve) => { const s = app.listen(0, '127.0.0.1', () => resolve(s)); });
  const appel = async (chemin, locataire, body) => {
    const r = await globalThis.fetch(`http://127.0.0.1:${serveur.address().port}${chemin}`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-user': `admin-${locataire}`, 'x-tenant': locataire }, body: JSON.stringify(body || {}) });
    return { status: r.status, body: await r.json() };
  };
  return { appel, envoyes, store, sas, fermer: () => new Promise((resolve) => serveur.close(resolve)) };
}

test('l’admin d’un locataire ne peut ni approuver ni refuser l’action d’un autre locataire', async () => {
  const s = await monter();
  try {
    const deB = (await s.appel('/actions', 'boutique-b', { payload: { a: 'tous-les-clients' } })).body.action.id;
    const approbation = await s.appel(`/actions/${deB}/approve`, 'boutique-a');
    expect(approbation.status).toBe(404);
    expect(s.envoyes).toEqual([]);
    const refus = await s.appel(`/actions/${deB}/reject`, 'boutique-a');
    expect(refus.status).toBe(404);
    expect((await s.store.find(deB)).status).toBe('proposed');
    /* Même réponse que pour une action qui n'existe pas. */
    expect((await s.appel('/actions/999/approve', 'boutique-a')).status).toBe(404);
  } finally {
    await s.fermer();
  }
});

test('négatifs : chacun tranche chez soi ; sans locataire donné, le sas se comporte comme avant', async () => {
  const s = await monter();
  try {
    const deB = (await s.appel('/actions', 'boutique-b', { payload: { a: 'x' } })).body.action.id;
    expect((await s.appel(`/actions/${deB}/approve`, 'boutique-b')).body.executed).toBe(true);
    const deA = (await s.appel('/actions', 'boutique-a', { payload: { a: 'y' } })).body.action.id;
    expect((await s.appel(`/actions/${deA}/reject`, 'boutique-a')).body.status).toBe('rejected');
    expect(s.envoyes).toEqual(['boutique-b:x']);

    /* Un produit sans locataires n'en donne pas : rien n'est comparé. */
    const { action } = await s.sas.propose({ action: 'envoyer', payload: { a: 'z' }, proposedBy: 'agent' });
    expect((await s.sas.approve(action.id, { approvedBy: 'admin' })).executed).toBe(true);
    /* Une action sans locataire n'appartient à aucun : qui en donne un ne la trouve pas. */
    const sans = await s.sas.propose({ action: 'envoyer', payload: { a: 'w' }, proposedBy: 'agent' });
    await expect(s.sas.approve(sans.action.id, { approvedBy: 'admin', tenant: 'boutique-a' })).rejects.toMatchObject({ statusCode: 404 });
  } finally {
    await s.fermer();
  }
});
