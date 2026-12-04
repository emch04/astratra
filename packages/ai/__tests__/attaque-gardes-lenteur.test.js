/*
 * Attaque : bloquer le serveur avec un seul message.
 *
 * Les gardes d'IA cherchent les données personnelles dans chaque message reçu (et dans chaque réponse). La recherche
 * des adresses de courriel repartait de chaque caractère et relisait la suite jusqu'au bout : son temps croissait
 * comme le carré de la longueur. Un message de 120 000 caractères sans la moindre adresse (une suite de « a », de
 * chiffres, de points) occupait le processus une dizaine de secondes, pendant lesquelles il ne répondait à personne ;
 * à 1 Mo, c'est plus d'un quart d'heure. Quelques requêtes suffisaient à éteindre le service.
 *
 * L'essai monte une route comme une application (Express 5, vraies requêtes HTTP) : un message est passé aux gardes,
 * pendant qu'un autre client demande l'état du service.
 *
 * Rejouer : pnpm --filter @astratra/ai exec jest __tests__/attaque-gardes-lenteur.test.js
 */
/* Express est une dépendance de @astratra/core, dont ce pack dépend : on prend le sien. */
const express = require(require.resolve('express', { paths: [require.resolve('@astratra/core')] }));
const { findPersonalData } = require('../src/guards');
const { createMockGuards } = require('../src/guards/testing');

jest.setTimeout(120000);

async function monter() {
  const { guards } = createMockGuards({});
  const app = express();
  app.use(express.json({ limit: '2mb' }));
  app.post('/ask', async (req, res) => {
    const run = guards.newRun();
    const entree = await guards.input(String(req.body.text), run);
    res.json({ decision: entree.decision, masques: entree.masked });
  });
  app.get('/sante', (req, res) => res.json({ ok: true }));
  const serveur = await new Promise((resolve) => { const s = app.listen(0, '127.0.0.1', () => resolve(s)); });
  const base = `http://127.0.0.1:${serveur.address().port}`;
  const demander = async (text) => {
    const debut = Date.now();
    const r = await globalThis.fetch(`${base}/ask`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ text }) });
    return { status: r.status, body: await r.json(), ms: Date.now() - debut };
  };
  const sante = async () => {
    const debut = Date.now();
    await (await globalThis.fetch(`${base}/sante`)).json();
    return Date.now() - debut;
  };
  return { demander, sante, fermer: () => new Promise((resolve) => serveur.close(resolve)) };
}

const N = 120000;
const HOSTILES = {
  'une suite de lettres': 'a'.repeat(N),
  'une suite de chiffres': '7'.repeat(N),
  'des points': 'a.'.repeat(N / 2),
  'un début d’adresse sans fin': `x@${'a.'.repeat(N / 2)}`,
  'des tirets': '-'.repeat(N)
};

test.each(Object.entries(HOSTILES))('un message de 120 000 caractères (%s) ne bloque pas le serveur', async (_nom, texte) => {
  const s = await monter();
  try {
    const [reponse, attente] = await Promise.all([
      s.demander(texte),
      new Promise((resolve) => setTimeout(resolve, 30)).then(() => s.sante())
    ]);
    expect(reponse.status).toBe(200);
    expect(reponse.ms).toBeLessThan(1500);
    /* Pendant ce temps, un autre client est servi tout de suite. */
    expect(attente).toBeLessThan(1500);
  } finally {
    await s.fermer();
  }
});

test('des dizaines de milliers de données personnelles dans un message : le temps reste proportionnel', () => {
  const texte = 'ada@example.test 192.0.2.7 '.repeat(15000);
  const debut = Date.now();
  const trouvees = findPersonalData(texte);
  expect(trouvees).toHaveLength(30000);
  expect(Date.now() - debut).toBeLessThan(1500);
});

test('un méga-octet d’en-têtes de clé privée sans pied : pas de relecture pour chacun', () => {
  const texte = '-----BEGIN PRIVATE KEY-----'.repeat(40000);
  const debut = Date.now();
  expect(findPersonalData(texte, ['privateKey'])).toEqual([]);
  expect(Date.now() - debut).toBeLessThan(1000);
});

test('négatif : une clé privée entière est trouvée, d’un en-tête à son premier pied', () => {
  const cle = '-----BEGIN EC PRIVATE KEY-----\nMHcCAQEE\n-----END EC PRIVATE KEY-----';
  const texte = `avant -----BEGIN PRIVATE KEY----- ${cle} milieu ${cle} -----END PRIVATE KEY----- après`;
  const trouvees = findPersonalData(texte, ['privateKey']);
  expect(trouvees.map((t) => t.value)).toEqual([`-----BEGIN PRIVATE KEY----- ${cle}`, cle]);
  for (const t of trouvees) expect(texte.slice(t.start, t.end)).toBe(t.value);
});

test('négatifs : les mêmes adresses sont trouvées qu’avant, aux mêmes endroits', () => {
  const cas = {
    'Écris à ada@example.test, merci.': ['ada@example.test'],
    'a@b.co.x@y.zz': ['a@b.co', '.x@y.zz'],
    'a@b@c.de': ['b@c.de'],
    'prenom.nom+liste%x_y-z@sous-domaine.example.co.uk.': ['prenom.nom+liste%x_y-z@sous-domaine.example.co.uk'],
    '<ada@example.test>;bob@example.test': ['ada@example.test', 'bob@example.test'],
    '@example.test et ada@ et ada@example et ada@example.t': [],
    'ada@example.test@example.org': ['ada@example.test'],
    'x@1.2.3.4 y@exemple.fr': ['y@exemple.fr']
  };
  for (const [texte, attendu] of Object.entries(cas)) {
    const trouvees = findPersonalData(texte, ['email']);
    expect([texte, trouvees.map((t) => t.value)]).toEqual([texte, attendu]);
    for (const t of trouvees) expect(texte.slice(t.start, t.end)).toBe(t.value);
  }
  /* Une adresse reste masquée dans un message ordinaire, et les autres détecteurs passent d'abord. */
  const mixte = findPersonalData('Clé sk_live_0123456789abcdefghij, IP 192.0.2.7, courriel ada@example.test, tél. +33 6 12 34 56 78');
  expect(mixte.map((t) => t.type)).toEqual(['apiKey', 'ip', 'email', 'phone']);
});
