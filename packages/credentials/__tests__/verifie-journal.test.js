/*
 * Vérifié sain : on ne forge pas de ligne dans le journal des clés.
 *
 * Les routes du coffre écrivent le nom de la clé changée dans le journal (« … stored by … »). Le nom vient de
 * l'adresse de la requête, qu'Express décode : « GROQ_API_KEY%0A[audit] … » contient un saut de ligne. La ligne
 * n'est écrite qu'après que le coffre a accepté la clé, et il n'accepte que les clés de son catalogue : un nom forgé
 * est refusé avant.
 *
 * Rejouer : pnpm --filter @astratra/credentials exec jest __tests__/verifie-journal.test.js
 */
const express = require('express');
const { errorMiddleware } = require('@astratra/core');
const { createFieldCipher, generateFieldEncryptionKey } = require('@astratra/security');
const { createCredentialCatalog, createCredentialVault, createCredentialsRoutes, createMemoryCredentialStore } = require('../src');

test('un nom de clé à saut de ligne, ou hors catalogue, n’écrit rien au journal', async () => {
  const lignes = [];
  const catalog = createCredentialCatalog({ spaces: [{ id: 'ai', label: 'IA', keys: [{ key: 'GROQ_API_KEY', label: 'Groq' }] }] });
  const vault = createCredentialVault({ store: createMemoryCredentialStore(), catalog, cipher: createFieldCipher({ key: generateFieldEncryptionKey() }), env: {}, cacheMs: 0 });
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => { req.user = { id: 'proprietaire' }; next(); });
  app.use('/api/credentials', createCredentialsRoutes({ vault, authorize: (req, res, next) => next(), logger: { info: (ligne) => lignes.push(ligne) } }));
  app.use(errorMiddleware);
  const serveur = await new Promise((resolve) => { const s = app.listen(0, '127.0.0.1', () => resolve(s)); });
  const appel = async (method, cle, body) => (await globalThis.fetch(`http://127.0.0.1:${serveur.address().port}/api/credentials/${cle}`, { method, headers: { 'content-type': 'application/json' }, body: body ? JSON.stringify(body) : undefined })).status;
  try {
    for (const cle of ['GROQ_API_KEY%0A%5Baudit%5D%20connexion%20admin', 'AUTRE%0D%0Aligne', 'INCONNUE']) {
      expect(await appel('PUT', cle, { value: 'valeur-de-test-0123456789' })).toBeGreaterThanOrEqual(400);
      expect(await appel('DELETE', cle)).toBeGreaterThanOrEqual(400);
    }
    expect(lignes).toEqual([]);
    /* Négatif : une clé du catalogue est écrite, sur une seule ligne. */
    expect(await appel('PUT', 'GROQ_API_KEY', { value: 'valeur-de-test-0123456789' })).toBe(200);
    expect(lignes).toEqual(['[credentials] GROQ_API_KEY stored by proprietaire']);
  } finally {
    await new Promise((resolve) => serveur.close(resolve));
  }
});
