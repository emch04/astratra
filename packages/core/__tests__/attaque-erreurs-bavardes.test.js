/*
 * Attaque : faire parler le serveur par ses réponses d'erreur.
 *
 * Le middleware d'erreur ne cachait le message d'une panne (500) et la pile d'appels que si NODE_ENV valait exactement
 * « production ». Un serveur lancé sans NODE_ENV (le cas de « node server.js », d'un conteneur ou d'un service dont
 * la variable a été oubliée), ou avec « staging », « prod », « preprod », rendait à n'importe quel visiteur le message
 * interne de chaque panne (requête SQL, adresse de la base avec son mot de passe) et la pile d'appels de TOUTE erreur,
 * 404 et 401 compris : les chemins des fichiers du serveur, ses dépendances et leurs versions.
 *
 * L'essai monte une application Express 5 avec le middleware du pack et lit les réponses par de vraies requêtes HTTP.
 *
 * Rejouer : pnpm --filter @astratra/core exec jest __tests__/attaque-erreurs-bavardes.test.js
 */
const express = require('express');
const { AppError, asyncHandler, errorMiddleware, notFoundMiddleware } = require('../src');

const SECRET = 'postgres://app:mot-de-passe-de-la-base@db.interne:5432/prod';

async function monter() {
  const app = express();
  app.get('/panne', asyncHandler(async () => { throw new Error(`connect ECONNREFUSED ${SECRET}`); }));
  app.get('/refus', asyncHandler(async () => { throw new AppError('Invalid credentials.', 401); }));
  app.use(notFoundMiddleware);
  app.use(errorMiddleware);
  const serveur = await new Promise((resolve) => { const s = app.listen(0, '127.0.0.1', () => resolve(s)); });
  const lire = async (chemin) => {
    const r = await globalThis.fetch(`http://127.0.0.1:${serveur.address().port}${chemin}`);
    return { status: r.status, texte: await r.text() };
  };
  return { lire, fermer: () => new Promise((resolve) => serveur.close(resolve)) };
}

describe('réponses d’erreur', () => {
  const avant = process.env.NODE_ENV;
  let erreursEcrites;
  beforeEach(() => { erreursEcrites = jest.spyOn(console, 'error').mockImplementation(() => {}); });
  afterEach(() => {
    erreursEcrites.mockRestore();
    if (avant === undefined) delete process.env.NODE_ENV;
    else process.env.NODE_ENV = avant;
  });

  test.each([[undefined], ['staging'], ['prod'], ['preprod'], ['Production'], ['']])('NODE_ENV=%p : ni message interne, ni pile d’appels, ni chemin de fichier dans les réponses', async (valeur) => {
    if (valeur === undefined) delete process.env.NODE_ENV;
    else process.env.NODE_ENV = valeur;
    const s = await monter();
    try {
      const panne = await s.lire('/panne');
      expect(panne.status).toBe(500);
      expect(panne.texte).not.toContain('mot-de-passe-de-la-base');
      expect(panne.texte).not.toContain('db.interne');
      expect(JSON.parse(panne.texte)).toMatchObject({ success: false, message: 'Internal server error', error: 'Internal server error', data: null });

      for (const chemin of ['/refus', '/introuvable']) {
        const r = await s.lire(chemin);
        expect(r.texte).not.toContain(__dirname);
        expect(r.texte).not.toContain('node_modules');
        expect(r.texte).not.toContain('stack');
      }
      /* La panne reste écrite dans le journal du serveur, pour celui qui l'exploite. */
      expect(erreursEcrites.mock.calls.flat().map(String).join(' ')).toContain('ECONNREFUSED');
    } finally {
      await s.fermer();
    }
  });

  test('négatifs : le message d’un refus (401, 404) reste rendu ; en développement et en essai, la pile aide encore', async () => {
    delete process.env.NODE_ENV;
    const s = await monter();
    try {
      expect(JSON.parse((await s.lire('/refus')).texte)).toMatchObject({ success: false, message: 'Invalid credentials.', data: null });
      expect((await s.lire('/introuvable')).status).toBe(404);
      for (const valeur of ['development', 'test']) {
        process.env.NODE_ENV = valeur;
        const panne = JSON.parse((await s.lire('/panne')).texte);
        expect(panne.message).toContain('ECONNREFUSED');
        expect(panne.data.stack).toContain('Error: connect ECONNREFUSED');
      }
    } finally {
      await s.fermer();
    }
  });
});
