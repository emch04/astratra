/*
 * Attaque : l'admin d'un locataire ferme les invitations d'un AUTRE locataire.
 *
 * Inviter une adresse retire d'abord les invitations encore ouvertes pour cette adresse (un vieux lien ne doit pas
 * resservir). Le retrait ne regardait que l'adresse : dans un produit à plusieurs locataires (organisations, écoles,
 * boutiques), l'admin du locataire A qui invitait « bob@… » fermait le lien que le locataire B venait d'envoyer à
 * la même personne. En invitant les adresses attendues chez un concurrent, on empêchait ses recrues d'entrer, sans
 * aucun droit sur ce locataire, et sans trace chez lui.
 *
 * L'essai monte les invitations comme une application (Express 5, vraies requêtes HTTP, magasin en mémoire du pack,
 * puis un vrai magasin SQLite).
 *
 * Rejouer : pnpm --filter @astratra/entitlements exec jest __tests__/attaque-invitations-locataires.test.js
 */
const express = require('express');
const { DatabaseSync } = require('node:sqlite');
const { createInvitations, createMemoryInvitationStore } = require('../src');

/* Le magasin qu'une application écrit en SQL d'après le contrat. */
function magasinSqlite() {
  const db = new DatabaseSync(':memory:');
  db.exec('CREATE TABLE invitations (id INTEGER PRIMARY KEY, email TEXT, role TEXT, tokenHash TEXT UNIQUE, status TEXT, invitedBy TEXT, tenant TEXT, expiresAt TEXT, usedAt TEXT)');
  const ligne = (r) => (r ? { ...r, id: String(r.id) } : null);
  return {
    async create(d) {
      const r = db.prepare('INSERT INTO invitations (email, role, tokenHash, status, invitedBy, tenant, expiresAt) VALUES (?, ?, ?, ?, ?, ?, ?)')
        .run(d.email, d.role, d.tokenHash, d.status, String(d.invitedBy), d.tenant, d.expiresAt.toISOString());
      return ligne(db.prepare('SELECT * FROM invitations WHERE id = ?').get(Number(r.lastInsertRowid)));
    },
    async findByTokenHash(hash) { return ligne(db.prepare('SELECT * FROM invitations WHERE tokenHash = ?').get(hash)); },
    async claim(id, depuis, patch) {
      const r = db.prepare(`UPDATE invitations SET status = ? WHERE id = ? AND status IN (${depuis.map(() => '?').join(',')}) RETURNING *`).get(patch.status, Number(id), ...depuis);
      return ligne(r);
    },
    async update(id, patch) { return ligne(db.prepare('UPDATE invitations SET status = ? WHERE id = ? RETURNING *').get(patch.status, Number(id))); },
    /* Le second argument dit dans quel locataire retirer ; sans lui (ancien contrat), toute l'adresse est retirée. */
    async retirePending(email, portee) {
      if (portee && 'tenant' in portee) db.prepare("UPDATE invitations SET status = 'expired' WHERE email = ? AND status = 'pending' AND tenant IS ?").run(email, portee.tenant);
      else db.prepare("UPDATE invitations SET status = 'expired' WHERE email = ? AND status = 'pending'").run(email);
    }
  };
}

async function monter(store) {
  const comptes = [];
  const invitations = createInvitations({
    store,
    roles: ['member'],
    createAccount: async (invitation, form) => { const compte = { email: invitation.email, tenant: invitation.tenant, name: form.name }; comptes.push(compte); return compte; }
  });
  const app = express();
  app.use(express.json());
  /* L'admin connecté : son locataire vient de sa session, jamais du corps de la requête. */
  app.use((req, _res, next) => { req.user = { id: req.get('x-admin'), tenant: req.get('x-tenant') || null }; next(); });
  app.post('/invitations', async (req, res) => {
    const { token } = await invitations.invite({ email: req.body.email, role: 'member', invitedBy: req.user.id, tenant: req.user.tenant });
    res.status(201).json({ token });
  });
  app.post('/invitations/accept', async (req, res) => {
    try {
      const { account } = await invitations.accept(req.body.token, { name: req.body.name });
      res.json(account);
    } catch (error) {
      res.status(error.statusCode || 500).json({ message: error.message });
    }
  });
  const serveur = await new Promise((resolve) => { const s = app.listen(0, '127.0.0.1', () => resolve(s)); });
  const base = `http://127.0.0.1:${serveur.address().port}`;
  const appel = async (chemin, body, entetes = {}) => {
    const r = await globalThis.fetch(base + chemin, { method: 'POST', headers: { 'content-type': 'application/json', ...entetes }, body: JSON.stringify(body) });
    return { status: r.status, body: await r.json() };
  };
  const inviter = async (locataire, email) => (await appel('/invitations', { email }, { 'x-admin': `admin-${locataire}`, ...(locataire ? { 'x-tenant': locataire } : {}) })).body.token;
  const accepter = (token) => appel('/invitations/accept', { token, name: 'Bob' });
  return { inviter, accepter, comptes, fermer: () => new Promise((resolve) => serveur.close(resolve)) };
}

describe.each([['magasin en mémoire du pack', createMemoryInvitationStore], ['magasin SQLite', magasinSqlite]])('%s', (_nom, magasin) => {
  test('inviter une adresse dans un locataire ne ferme pas l’invitation d’un autre locataire', async () => {
    const s = await monter(magasin());
    try {
      const lienB = await s.inviter('boutique-b', 'bob@example.test');
      /* L'admin du locataire A, qui n'a aucun droit sur B, invite la même adresse chez lui. */
      await s.inviter('boutique-a', 'Bob@Example.test');
      const entree = await s.accepter(lienB);
      expect([entree.status, entree.body.message]).toEqual([200, undefined]);
      expect(s.comptes).toEqual([{ email: 'bob@example.test', tenant: 'boutique-b', name: 'Bob' }]);
    } finally {
      await s.fermer();
    }
  });

  test('négatifs : dans le même locataire, une nouvelle invitation ferme l’ancienne ; sans locataire aussi ; un lien ne sert qu’une fois', async () => {
    const s = await monter(magasin());
    try {
      const ancien = await s.inviter('boutique-a', 'bob@example.test');
      const nouveau = await s.inviter('boutique-a', 'bob@example.test');
      expect((await s.accepter(ancien)).status).toBe(400);
      expect((await s.accepter(nouveau)).status).toBe(200);
      expect((await s.accepter(nouveau)).status).toBe(400);

      const sansLocataire1 = await s.inviter('', 'carol@example.test');
      const sansLocataire2 = await s.inviter('', 'carol@example.test');
      expect((await s.accepter(sansLocataire1)).status).toBe(400);
      expect((await s.accepter(sansLocataire2)).status).toBe(200);
    } finally {
      await s.fermer();
    }
  });
});
