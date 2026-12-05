/*
 * Attaque : annuler le rendez-vous de quelqu'un d'autre sans connaître son identifiant.
 *
 * Le service passait l'identifiant reçu tel quel au magasin, et le magasin MongoDB le posait dans sa requête
 * ({ _id: id }). Un corps JSON peut porter un objet à la place d'un texte : { "id": { "$ne": null } } veut dire, pour
 * MongoDB, « n'importe quel rendez-vous ». Une route qui annule « le rendez-vous dont voici l'identifiant » annulait
 * alors le premier rendez-vous de la base, ou le reportait.
 *
 * L'essai monte le service derrière une route (node:http, vraies requêtes) sur un vrai MongoDB lancé pour l'essai.
 * Le pack n'a pas Express : la route est écrite comme le ferait une application qui lit un corps JSON.
 *
 * Rejouer : pnpm --filter @astratra/booking exec jest __tests__/attaque-identifiant-mongo.test.js
 */
const http = require('node:http');
const mongoose = require('mongoose');
const { MongoMemoryServer } = require('mongodb-memory-server');
const { createBookingService, createMongoBookingStore, createMemoryBookingStore } = require('../src');

const RESSOURCES = [{ id: 'fauteuil-1', timeZone: 'Africa/Kinshasa', weekly: { monday: [['09:00', '18:00']] } }];
const SERVICES = { coupe: { duration: 30, step: 15 } };
const MAINTENANT = '2026-06-28T12:00:00Z';

let mongo;
let connexion;
beforeAll(async () => {
  mongo = await MongoMemoryServer.create();
  connexion = await mongoose.createConnection(mongo.getUri(), { runtimeAdapters: { os: require('os') } }).asPromise();
}, 180000);
afterAll(async () => {
  await connexion?.close();
  await mongo?.stop();
});

async function monter(store) {
  const service = createBookingService({ store, resources: RESSOURCES, services: SERVICES, now: () => MAINTENANT });
  const serveur = http.createServer((req, res) => {
    const morceaux = [];
    req.on('data', (m) => morceaux.push(m));
    req.on('end', async () => {
      const corps = JSON.parse(Buffer.concat(morceaux).toString('utf8') || '{}');
      try {
        /* La route d'une application : l'identifiant vient du corps de la requête. */
        const fait = req.url === '/annuler' ? await service.cancel(corps.id) : await service.reschedule(corps.id, { start: corps.start });
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ id: fait.id, status: fait.status }));
      } catch (erreur) {
        res.writeHead(erreur.code === 'BOOKING_NOT_FOUND' ? 404 : 400, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ code: erreur.code || 'erreur' }));
      }
    });
  });
  await new Promise((resolve) => serveur.listen(0, '127.0.0.1', resolve));
  const appel = async (chemin, body) => {
    const r = await globalThis.fetch(`http://127.0.0.1:${serveur.address().port}${chemin}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
    return { status: r.status, body: await r.json() };
  };
  return { service, appel, fermer: () => new Promise((resolve) => serveur.close(resolve)) };
}

const magasins = {
  'MongoDB': async () => { await connexion.dropDatabase(); return createMongoBookingStore({ db: connexion }); },
  'mémoire': async () => createMemoryBookingStore()
};

describe.each(Object.keys(magasins))('magasin %s', (nom) => {
  test('un identifiant qui n’est pas un texte ne désigne aucun rendez-vous : ni annulation ni report', async () => {
    const s = await monter(await magasins[nom]());
    try {
      const victime = await s.service.book({ resourceIds: ['fauteuil-1'], service: 'coupe', start: '2026-06-29T09:00:00+01:00', data: { client: 'Alice' } });
      for (const id of [{ $ne: null }, { $gt: '' }, { $exists: true }, { $regex: '.' }, ['x'], null, 42, true]) {
        expect([JSON.stringify(id), (await s.appel('/annuler', { id })).status]).toEqual([JSON.stringify(id), 404]);
        expect([JSON.stringify(id), (await s.appel('/reporter', { id, start: '2026-06-29T10:00:00+01:00' })).status]).toEqual([JSON.stringify(id), 404]);
      }
      const apres = await s.service.getBooking(victime.id);
      expect({ status: apres.status, start: apres.start }).toEqual({ status: victime.status, start: victime.start });
    } finally {
      await s.fermer();
    }
  });

  test('négatifs : avec son identifiant, un rendez-vous s’annule ; un identifiant inconnu répond 404', async () => {
    const s = await monter(await magasins[nom]());
    try {
      const rdv = await s.service.book({ resourceIds: ['fauteuil-1'], service: 'coupe', start: '2026-06-29T09:00:00+01:00' });
      expect((await s.appel('/annuler', { id: 'inconnu' })).status).toBe(404);
      expect((await s.appel('/reporter', { id: rdv.id, start: '2026-06-29T10:00:00+01:00' })).status).toBe(200);
      expect((await s.appel('/annuler', { id: rdv.id })).body).toEqual({ id: rdv.id, status: 'cancelled' });
    } finally {
      await s.fermer();
    }
  });
});
