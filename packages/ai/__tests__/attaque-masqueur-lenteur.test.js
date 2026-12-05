/*
 * Attaque : bloquer le serveur avec un message plein de valeurs à masquer.
 *
 * Le masqueur remplace chaque valeur connue (nom, adresse, numéro) par un jeton avant d'envoyer un texte à un modèle,
 * et fait l'inverse au retour. Il parcourait le texte entier une fois par valeur connue : un message de moins de
 * 100 Ko fait de 5 000 adresses différentes coûtait donc 5 000 lectures du message à l'aller, autant au retour, soit
 * plusieurs secondes pendant lesquelles le processus ne répondait à personne ; et la boucle d'agent masque l'invite
 * entière à chaque tour.
 *
 * L'essai monte une route comme une application (Express 5, vraies requêtes HTTP) : les gardes lisent le message
 * (ce qui apprend ses adresses au masqueur), puis le texte part et revient comme pour un appel de modèle.
 *
 * Rejouer : pnpm --filter @astratra/ai exec jest __tests__/attaque-masqueur-lenteur.test.js
 */
/* Express est une dépendance de @astratra/core, dont ce pack dépend : on prend le sien. */
const express = require(require.resolve('express', { paths: [require.resolve('@astratra/core')] }));
const { createReversibleMasker } = require('../src');
const { createMockGuards } = require('../src/guards/testing');

jest.setTimeout(120000);

async function monter() {
  const { guards } = createMockGuards({});
  const app = express();
  app.use(express.json({ limit: '100kb' }));
  app.post('/ask', async (req, res) => {
    const run = guards.newRun();
    const entree = await guards.input(String(req.body.text), run);
    /* Ce que fait chaque tour d'une boucle d'agent : le texte part masqué, la réponse revient démasquée. */
    const parti = run.masker.mask(String(req.body.text));
    const revenu = run.masker.unmask(parti);
    res.json({ masques: entree.masked, fidele: revenu === req.body.text, visible: parti.includes('@example.test') });
  });
  app.get('/sante', (req, res) => res.json({ ok: true }));
  const serveur = await new Promise((resolve) => { const s = app.listen(0, '127.0.0.1', () => resolve(s)); });
  const base = `http://127.0.0.1:${serveur.address().port}`;
  const chrono = async (travail) => { const debut = Date.now(); const valeur = await travail(); return { valeur, ms: Date.now() - debut }; };
  return {
    demander: (text) => chrono(async () => (await globalThis.fetch(`${base}/ask`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ text }) })).json()),
    sante: () => chrono(async () => (await globalThis.fetch(`${base}/sante`)).json()),
    fermer: () => new Promise((resolve) => serveur.close(resolve))
  };
}

const adresses = (n) => Array.from({ length: n }, (_, i) => `u${i}@example.test`);

test('un message de 95 Ko fait de 4 500 adresses différentes ne bloque pas le serveur', async () => {
  const s = await monter();
  try {
    const texte = adresses(4500).join(' ');
    expect(texte.length).toBeLessThan(95000);
    const [reponse, attente] = await Promise.all([s.demander(texte), new Promise((resolve) => setTimeout(resolve, 30)).then(() => s.sante())]);
    expect(reponse.valeur).toEqual({ masques: 4500, fidele: true, visible: false });
    expect(reponse.ms).toBeLessThan(1500);
    expect(attente.ms).toBeLessThan(1500);
  } finally {
    await s.fermer();
  }
});

test('seize mille valeurs connues : masquer, démasquer et suivre une réponse en flux restent rapides', async () => {
  const valeurs = adresses(16000);
  const masker = createReversibleMasker({ names: valeurs });
  const texte = valeurs.join(' ');
  let debut = Date.now();
  const masque = masker.mask(texte);
  expect(Date.now() - debut).toBeLessThan(1500);
  expect(masque).not.toContain('@example.test');
  debut = Date.now();
  expect(masker.unmask(masque)).toBe(texte);
  expect(Date.now() - debut).toBeLessThan(1500);

  /* Une réponse de modèle en flux, par petits morceaux, qui cite deux cents jetons. */
  const reponse = masque.split(' ').slice(0, 200).join(', ');
  async function* morceaux() { for (let i = 0; i < reponse.length; i += 5) yield reponse.slice(i, i + 5); }
  debut = Date.now();
  let rendu = '';
  for await (const morceau of masker.unmaskStream(morceaux())) rendu += morceau;
  expect(rendu).toBe(valeurs.slice(0, 200).join(', '));
  expect(Date.now() - debut).toBeLessThan(1500);
});

/* L'ancienne méthode, gardée ici comme référence : le texte relu une fois par valeur, la plus longue d'abord. */
const LEXICAL = '\\p{L}\\p{N}\\p{M}_';
const echappe = (texte) => String(texte).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
function reference(texte, valeurs, insensibles) {
  const ordre = [...valeurs].sort((x, y) => y.length - x.length);
  let out = texte;
  ordre.forEach((valeur, rang) => {
    const regex = new RegExp(`(^|[^${LEXICAL}])(${echappe(valeur)})(?=$|[^${LEXICAL}])`, insensibles.has(valeur) ? 'giu' : 'gu');
    /* Un repère opaque, comme le jeton d'origine : une valeur déjà remplacée n'est pas relue. */
    out = out.replace(regex, (_tout, avant) => `${avant}⟪${rang}⟫`);
  });
  return out.replace(/⟪(\d+)⟫/g, (_tout, rang) => `⟦${ordre[Number(rang)]}⟧`);
}

test('négatif : au-delà du seuil, mêmes remplacements que l’ancienne méthode sur des textes tirés au hasard', () => {
  let graine = 20261205;
  const hasard = (n) => { graine = (graine * 1103515245 + 12345) % 2147483648; return graine % n; };
  /* Cent vingt valeurs d'un seul mot (noms, adresses, numéros), dont des accents et des majuscules. */
  const noms = Array.from({ length: 80 }, (_, i) => ['Zoé', 'Ada', 'Émile', 'Noël', 'Li', 'O’Neil', 'Müller', 'Ève'][i % 8] + String.fromCharCode(65 + (i % 26)) + i);
  const courriels = Array.from({ length: 40 }, (_, i) => `Prenom.Nom${i}@Example.test`);
  const valeurs = [...noms, ...courriels];
  /* Pas de « # » : un jeton précédé d'un « # » n'est pas rendu, avant comme après (limite connue du masqueur). */
  const entre = [' ', ' ', ', ', '.', '\n', ' — ', '(', ')', '"', '’', '-', '_', 'x', 'é', '9', '😀', ' et ', ':'];
  for (let tour = 0; tour < 400; tour += 1) {
    const masker = createReversibleMasker({ names: noms, patterns: [{ type: 'EMAIL', pattern: /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g }] });
    let texte = '';
    for (let i = hasard(40) + 5; i > 0; i -= 1) {
      const valeur = valeurs[hasard(valeurs.length)];
      texte += (hasard(4) === 0 ? valeur.toUpperCase() : hasard(5) === 0 ? valeur.toLowerCase() : valeur) + entre[hasard(entre.length)];
    }
    /* Les adresses sont apprises par le motif, sans tenir compte de la casse ; les noms tels quels. */
    const masque = masker.mask(texte);
    const connues = masker.snapshot().tokens.map(([, valeur]) => valeur);
    const insensibles = new Set(masker.snapshot().loose);
    /* On remet chaque jeton sous la forme ⟦valeur⟧ pour comparer sans dépendre des numéros de jeton. */
    const lisible = masker.snapshot().tokens.reduce((t, [jeton, valeur]) => t.split(jeton).join(`⟦${valeur}⟧`), masque);
    const attendu = reference(texte, [...new Set([...noms, ...connues])], insensibles);
    expect([texte, lisible.toLowerCase()]).toEqual([texte, attendu.toLowerCase()]);
    /* L'aller-retour rend le texte ; une adresse écrite dans une autre casse revient sous sa première forme. */
    expect(masker.unmask(masque).toLowerCase()).toBe(texte.toLowerCase());
  }
});

test('négatif : en dessous du seuil rien ne change, numéros de jeton compris', () => {
  const masker = createReversibleMasker({ names: ['Marie Kabongo', 'Marie', 'Kabongo Dupont'] });
  expect(masker.mask('Marie Kabongo Dupont et Marie.')).toBe('#PERSON_0002 #PERSON_0001 et #PERSON_0002.');
  expect(masker.unmask('Bonjour #PERSON_0002, PERSON_0001 est là.')).toBe('Bonjour Marie, Kabongo Dupont est là.');
});
