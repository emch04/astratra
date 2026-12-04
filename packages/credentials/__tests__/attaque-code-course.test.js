/*
 * Attaque : deviner le code de déverrouillage du coffre en envoyant tous les essais en même temps.
 *
 * Changer une clé (de paiement, d'IA) demande un code à six chiffres envoyé au propriétaire, et cinq essais au plus.
 * Le compteur d'essais était lu, puis réécrit, en deux requêtes au magasin : des essais envoyés ENSEMBLE lisaient tous
 * « 0 essai » avant que le premier n'écrive « 1 ». Celui qui tient une session volée (c'est le cas que le code
 * protège) envoyait des dizaines ou des centaines d’essais d’un coup, tous comparés au code ; la limite de cinq ne comptait plus, et
 * quelques milliers de requêtes par code suffisaient à ouvrir le coffre.
 *
 * L'essai monte les routes comme une application (Express 5, vraies requêtes HTTP) sur un vrai magasin SQLite en
 * mémoire, qui laisse la main avant chaque requête comme un vrai pilote de base.
 *
 * Rejouer : pnpm --filter @astratra/credentials exec jest __tests__/attaque-code-course.test.js
 */
const express = require('express');
const { DatabaseSync } = require('node:sqlite');
const { errorMiddleware } = require('@astratra/core');
const { createFieldCipher, generateFieldEncryptionKey } = require('@astratra/security');
const {
  createCredentialCatalog,
  createCredentialVault,
  createCredentialsRoutes,
  createMemoryCredentialStore,
  createUnlockChallenge
} = require('../src');

const tour = () => new Promise((resolve) => setTimeout(resolve, 2));

/* Le magasin du défi qu'une application écrit d'après le contrat : find et save, une ligne par personne. */
function magasinSqlite(db, { atomique = false } = {}) {
  db.exec('CREATE TABLE IF NOT EXISTS defis (subject TEXT PRIMARY KEY, record TEXT NOT NULL, attempts INTEGER NOT NULL DEFAULT 0)');
  const magasin = {
    async find(subjectId) {
      await tour();
      const ligne = db.prepare('SELECT record, attempts FROM defis WHERE subject = ?').get(String(subjectId));
      return ligne ? { ...JSON.parse(ligne.record), attempts: ligne.attempts } : null;
    },
    async save(subjectId, record) {
      await tour();
      const { attempts = 0, ...reste } = record;
      db.prepare('INSERT INTO defis (subject, record, attempts) VALUES (?, ?, ?) ON CONFLICT (subject) DO UPDATE SET record = excluded.record, attempts = excluded.attempts')
        .run(String(subjectId), JSON.stringify(reste), attempts);
    }
  };
  /* Le compteur augmenté d'un seul geste, pour plusieurs processus sur la même base. */
  if (atomique) {
    magasin.spendAttempt = async (subjectId) => {
      await tour();
      const ligne = db.prepare('UPDATE defis SET attempts = attempts + 1 WHERE subject = ? RETURNING attempts').get(String(subjectId));
      return ligne ? ligne.attempts : null;
    };
  }
  return magasin;
}

const catalog = createCredentialCatalog({
  spaces: [{ id: 'paiement', label: 'Paiement', keys: [{ key: 'PAYMENT_SECRET_KEY', label: 'Clé de paiement' }] }]
});

async function serveur(store, etat) {
  const vault = createCredentialVault({ store: etat.cles, catalog, cipher: etat.cipher, env: {}, cacheMs: 0 });
  const challenge = createUnlockChallenge({ store, resendDelayMs: 0, deliverCode: async ({ code }) => { etat.code = code; } });
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => { req.user = { id: 'proprietaire', role: 'owner' }; next(); });
  app.use('/api/credentials', createCredentialsRoutes({ vault, challenge, authorize: (req, res, next) => next() }));
  app.use(errorMiddleware);
  const ecoute = await new Promise((resolve) => { const s = app.listen(0, '127.0.0.1', () => resolve(s)); });
  const base = `http://127.0.0.1:${ecoute.address().port}/api/credentials`;
  const appel = (method, chemin, body) => globalThis.fetch(base + chemin, {
    method, headers: { 'content-type': 'application/json' }, body: body ? JSON.stringify(body) : undefined
  }).then((r) => r.status);
  return { appel, fermer: () => new Promise((resolve) => ecoute.close(resolve)) };
}

const nouvelEtat = () => ({ cles: createMemoryCredentialStore(), cipher: createFieldCipher({ key: generateFieldEncryptionKey() }), code: null });

/* Des codes tous différents, le bon en vingtième place : envoyés un par un, le sixième et les suivants sont refusés,
   le bon n'est donc jamais comparé. Envoyés ensemble, les vingt premiers passaient avant que le compteur ne bouge. */
function essais(bon, nombre) {
  const codes = [];
  for (let i = 0; codes.length < nombre - 1; i += 1) {
    const code = String(i).padStart(6, '0');
    if (code !== bon) codes.push(code);
  }
  return [...codes.slice(0, 19), bon, ...codes.slice(19)];
}

test('quatre-vingts essais envoyés ensemble : cinq sont comparés au code, le sixième le tue, le coffre reste fermé', async () => {
  const etat = nouvelEtat();
  const s = await serveur(magasinSqlite(new DatabaseSync(':memory:')), etat);
  try {
    expect(await s.appel('POST', '/challenge')).toBe(200);
    const statuts = await Promise.all(essais(etat.code, 80).map((code) => s.appel('POST', '/unlock', { code })));
    /* Cinq essais sont comparés (400), le sixième tue le code (429), les suivants trouvent un code mort (400). */
    expect(statuts.filter((statut) => statut === 200)).toHaveLength(0);
    expect(statuts.slice(0, 6)).toEqual([400, 400, 400, 400, 400, 429]);
    expect(statuts.every((statut) => statut === 400 || statut === 429)).toBe(true);
    /* La clé de paiement n'a pas pu être remplacée. */
    expect(await s.appel('PUT', '/PAYMENT_SECRET_KEY', { value: 'cle-de-l-attaquant' })).toBe(403);
  } finally {
    await s.fermer();
  }
});

test('deux serveurs sur la même base (compteur augmenté d’un seul geste) : le code meurt, aucun essai n’ouvre', async () => {
  const db = new DatabaseSync(':memory:');
  const etat = nouvelEtat();
  const a = await serveur(magasinSqlite(db, { atomique: true }), etat);
  const b = await serveur(magasinSqlite(db, { atomique: true }), etat);
  try {
    expect(await a.appel('POST', '/challenge')).toBe(200);
    const statuts = await Promise.all(essais(etat.code, 80).map((code, i) => (i % 2 ? a : b).appel('POST', '/unlock', { code })));
    /* Le code meurt au sixième essai compté : les suivants trouvent un code mort (400 ou 429), aucun n'ouvre. */
    expect(statuts.filter((statut) => statut === 200)).toHaveLength(0);
    expect(statuts.every((statut) => statut === 400 || statut === 429)).toBe(true);
    expect(db.prepare('SELECT record FROM defis').get().record).toContain('"codeHash":null');
    expect(await a.appel('PUT', '/PAYMENT_SECRET_KEY', { value: 'cle-de-l-attaquant' })).toBe(403);
  } finally {
    await a.fermer();
    await b.fermer();
  }
});

test.each([['magasin find/save', false], ['magasin au compteur d’un seul geste', true]])('négatifs (%s) : le bon code ouvre, quatre erreurs puis le bon code aussi, cinq erreurs le tuent', async (_nom, atomique) => {
  const etat = nouvelEtat();
  const s = await serveur(magasinSqlite(new DatabaseSync(':memory:'), { atomique }), etat);
  try {
    expect(await s.appel('PUT', '/PAYMENT_SECRET_KEY', { value: 'sans-code' })).toBe(403);
    expect(await s.appel('POST', '/challenge')).toBe(200);
    expect(await s.appel('POST', '/unlock', { code: etat.code })).toBe(200);
    expect(await s.appel('PUT', '/PAYMENT_SECRET_KEY', { value: 'cle-du-proprietaire' })).toBe(200);
    /* Le code a servi : il ne sert plus. */
    expect(await s.appel('POST', '/unlock', { code: etat.code })).toBe(400);

    expect(await s.appel('POST', '/challenge')).toBe(200);
    const faux = essais(etat.code, 30).filter((code) => code !== etat.code).slice(0, 5);
    for (const code of faux.slice(0, 4)) expect(await s.appel('POST', '/unlock', { code })).toBe(400);
    expect(await s.appel('POST', '/unlock', { code: etat.code })).toBe(200);

    expect(await s.appel('POST', '/challenge')).toBe(200);
    for (const code of faux) expect(await s.appel('POST', '/unlock', { code })).toBe(400);
    expect(await s.appel('POST', '/unlock', { code: etat.code })).toBe(429);
    expect(await s.appel('POST', '/unlock', { code: etat.code })).toBe(400);
    expect(await s.appel('PUT', '/PAYMENT_SECRET_KEY', { value: 'apres-cinq-erreurs' })).toBe(403);
  } finally {
    await s.fermer();
  }
});
