/*
 * Attaque : rejouer un vieil événement « colis livré » une fois le journal purgé.
 *
 * Le webhook du transporteur reconnaît un renvoi à l'empreinte du corps reçu, gardée dans le journal des événements.
 * Ce journal est purgé (90 jours par défaut). La signature d'un événement ne porte pas de date limite : un corps
 * signé, capté une fois (un journal de proxy, une sauvegarde, un poste compromis), se rejoue dès que le journal l'a
 * oublié, et l'application traite une seconde fois « colis livré » ou « incident ».
 *
 * L'essai monte le webhook sur un vrai serveur HTTP (corps brut), avec un journal SQLite en mémoire qui sait purger.
 * Le pack n'a pas Express : la route est écrite sur node:http, comme le ferait une application.
 *
 * Rejouer : pnpm --filter @astratra/shipping exec jest __tests__/attaque-rejeu-apres-purge.test.js
 */
const crypto = require('node:crypto');
const http = require('node:http');
const { DatabaseSync } = require('node:sqlite');
const { createCarrierWebhook, createSendcloudCarrier } = require('../src');

const SECRET = 'secret-du-webhook-des-essais';
const JOUR = 24 * 3600_000;

function journalSqlite(horloge) {
  const db = new DatabaseSync(':memory:');
  db.exec("CREATE TABLE evenements (id TEXT PRIMARY KEY, status TEXT NOT NULL, at INTEGER NOT NULL)");
  return {
    async claim(id) { return db.prepare("INSERT INTO evenements (id, status, at) VALUES (?, 'pending', ?) ON CONFLICT (id) DO NOTHING").run(id, horloge()).changes === 1; },
    async release(id) { db.prepare("DELETE FROM evenements WHERE id = ? AND status = 'pending'").run(id); },
    async record(id) { db.prepare("UPDATE evenements SET status = 'handled', at = ? WHERE id = ?").run(horloge(), id); },
    async prune(plusVieuxQue) { return db.prepare("DELETE FROM evenements WHERE status = 'handled' AND at < ?").run(horloge() - plusVieuxQue).changes; },
    taille: () => db.prepare('SELECT count(*) AS n FROM evenements').get().n
  };
}

async function monter(options = {}) {
  let maintenant = Date.parse('2026-06-01T10:00:00Z');
  const horloge = () => maintenant;
  const livres = [];
  const journal = journalSqlite(horloge);
  const webhook = createCarrierWebhook({
    carrier: createSendcloudCarrier({ publicKey: 'cle-publique', secretKey: 'cle-secrete', webhookSecret: SECRET, fetch: async () => { throw new Error('aucun appel sortant dans cet essai'); } }),
    eventLog: journal, now: horloge, onDelivered: async (colis) => { livres.push(colis.parcelId); }, ...options
  });
  const serveur = http.createServer((req, res) => {
    const morceaux = [];
    req.on('data', (m) => morceaux.push(m));
    req.on('end', async () => {
      const reponse = await webhook.receive({ payload: Buffer.concat(morceaux), headers: req.headers });
      await webhook.settled();
      res.writeHead(reponse.status, { 'content-type': 'application/json' });
      res.end(JSON.stringify(reponse.body));
    });
  });
  await new Promise((resolve) => serveur.listen(0, '127.0.0.1', resolve));
  const corpsDe = (colis, date) => JSON.stringify({ action: 'parcel_status_changed', timestamp: date, parcel: { id: colis, tracking_number: `T${colis}`, status: { id: 11, message: 'Delivered' } } });
  const envoyer = async (corps) => {
    const r = await globalThis.fetch(`http://127.0.0.1:${serveur.address().port}/webhook`, { method: 'POST', headers: { 'content-type': 'application/json', 'sendcloud-signature': crypto.createHmac('sha256', SECRET).update(corps).digest('hex') }, body: corps });
    return { status: r.status, body: await r.json() };
  };
  return { envoyer, corpsDe, livres, journal, horloge, avancer: (ms) => { maintenant += ms; }, fermer: () => new Promise((resolve) => serveur.close(resolve)) };
}

test('un événement signé rejoué après la purge du journal n’est pas traité une seconde fois', async () => {
  const s = await monter();
  try {
    const capte = s.corpsDe(101, s.horloge());
    expect((await s.envoyer(capte)).body.status).toBe('handled');
    expect((await s.envoyer(capte)).body.status).toBe('duplicate');

    /* Quatre-vingt-onze jours plus tard, un autre colis fait tourner la purge : le journal a oublié le premier. */
    s.avancer(91 * JOUR);
    expect((await s.envoyer(s.corpsDe(202, s.horloge()))).body.status).toBe('handled');
    expect(s.journal.taille()).toBe(1);

    const rejeu = await s.envoyer(capte);
    expect(rejeu.status).toBe(200);
    expect(rejeu.body.status).not.toBe('handled');
    expect(s.livres).toEqual([101, 202]);
  } finally {
    await s.fermer();
  }
});

test('négatifs : un événement en retard mais plus jeune que la mémoire du journal est traité ; sans purge, rien n’est écarté pour son âge', async () => {
  const s = await monter();
  try {
    /* Un événement daté d'il y a 60 jours, jamais vu : il est traité (les webhooks arrivent parfois très en retard). */
    expect((await s.envoyer(s.corpsDe(303, s.horloge() - 60 * JOUR))).body.status).toBe('handled');
    /* Sans date lisible, on ne peut rien dire de son âge : traité, comme avant. */
    expect((await s.envoyer(s.corpsDe(404, 'pas une date'))).body.status).toBe('handled');
    expect(s.livres).toEqual([303, 404]);
  } finally {
    await s.fermer();
  }
  const sansPurge = await monter({ pruneOlderThanMs: false });
  try {
    expect((await sansPurge.envoyer(sansPurge.corpsDe(505, sansPurge.horloge() - 400 * JOUR))).body.status).toBe('handled');
    expect((await sansPurge.envoyer(sansPurge.corpsDe(505, sansPurge.horloge() - 400 * JOUR))).body.status).toBe('duplicate');
  } finally {
    await sansPurge.fermer();
  }
});
