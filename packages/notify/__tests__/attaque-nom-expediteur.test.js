/*
 * Attaque : un nom d'expéditeur qui finit par « \ » sort de ses guillemets.
 *
 * Le pack écrit l'expéditeur d'un courriel sous la forme "Nom" <adresse>. Le nom vient souvent d'une personne
 * (« Marie vous invite », le nom d'une boutique saisi dans un formulaire). Pour qu'il reste inerte, le pack retirait
 * les guillemets du nom — mais pas la barre oblique inverse. Or, entre guillemets, « \ » protège le caractère qui suit
 * (RFC 5322) : un nom qui finit par « \ » protège le guillemet fermant. Le nom ne se ferme plus, et l'adresse de
 * l'application n'est plus lue comme une adresse.
 *
 * Deux effets, selon le service d'envoi : celui qui lit l'en-tête à la lettre refuse le message (une personne peut
 * donc faire échouer tous les courriels envoyés en son nom) ; celui qui cherche « quelque chose qui ressemble à une
 * adresse » prend la première venue, et le nom en contenait une : l'expéditeur affiché est celui de l'attaquant.
 *
 * Ici un faux service d'envoi local (un vrai service HTTP) reçoit le message du pack et lit l'en-tête From comme le
 * veut la RFC 5322. Le pack est monté comme dans une application : createMailer et un canal qui poste au service.
 *
 * Rejouer : pnpm --filter @astratra/notify exec jest __tests__/attaque-nom-expediteur.test.js
 */
const http = require('http');
const { createMailer, formatSender } = require('../src');

/* Lecture d'un en-tête From : dans un texte entre guillemets, « \ » protège le caractère suivant (RFC 5322, 3.2.4). */
function lireExpediteur(valeur) {
  let i = 0;
  let nom = '';
  if (valeur[0] === '"') {
    i = 1;
    for (;;) {
      if (i >= valeur.length) return { erreur: 'guillemets jamais fermés', nom };
      const c = valeur[i];
      if (c === '\\') { nom += valeur[i + 1] ?? ''; i += 2; continue; }
      i += 1;
      if (c === '"') break;
      nom += c;
    }
  }
  const reste = valeur.slice(i).trim();
  /* Sans nom, l'adresse peut être écrite seule. */
  const adresse = /^<([^<>\s"]+@[^<>\s"]+)>$/.exec(reste) || (i === 0 ? /^([^<>\s"]+@[^<>\s"]+)$/.exec(reste) : null);
  return adresse ? { nom, adresse: adresse[1] } : { erreur: 'aucune adresse après le nom', nom };
}

let service;
let adresseService;
let recus = [];
let tolerant = false;

beforeAll(async () => {
  service = http.createServer((req, res) => {
    let corps = '';
    req.on('data', (morceau) => { corps += morceau; });
    req.on('end', () => {
      const message = JSON.parse(corps);
      let lu = lireExpediteur(message.from);
      /* Le service tolérant : faute d'adresse lisible, il prend la première chose qui ressemble à une adresse. */
      if (lu.erreur && tolerant) {
        const devinee = /[^\s<>"@]+@[^\s<>"@]+/.exec(message.from);
        if (devinee) lu = { nom: '', adresse: devinee[0], devinee: true };
      }
      if (lu.erreur) { res.writeHead(400, { 'content-type': 'application/json' }); res.end(JSON.stringify({ refus: lu.erreur })); return; }
      recus.push({ ...lu, to: message.to });
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ accepte: true }));
    });
  });
  await new Promise((resolve) => { service.listen(0, '127.0.0.1', resolve); });
  adresseService = `http://127.0.0.1:${service.address().port}/messages`;
});

afterAll(() => new Promise((resolve) => { service.close(resolve); }));
beforeEach(() => { recus = []; tolerant = false; });

function monter() {
  return createMailer({
    channels: {
      invitations: {
        from: 'contact@example.com',
        send: async (message) => {
          const reponse = await globalThis.fetch(adresseService, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(message) });
          if (!reponse.ok) throw new Error(`service d'envoi : ${reponse.status}`);
          return reponse.json();
        }
      }
    }
  });
}

const inviter = (nom) => monter().send({ to: 'invite@example.org', subject: 'Invitation', text: 'Bonjour.', fromName: `${nom} vous invite` });

test.each(['Marie\\', 'Marie \\', '\\', 'a\\\\\\'])('le nom %j ne fait pas refuser le courriel par un service qui lit la RFC à la lettre', async (nom) => {
  const resultat = await monter().send({ to: 'invite@example.org', subject: 'Invitation', text: 'Bonjour.', fromName: nom });
  expect(resultat.sent).toBe(true);
  expect(recus).toHaveLength(1);
  expect(recus[0].adresse).toBe('contact@example.com');
});

test("un nom qui porte une adresse ne devient pas l'expéditeur chez un service tolérant", async () => {
  tolerant = true;
  const resultat = await monter().send({ to: 'invite@example.org', subject: 'Invitation', text: 'Bonjour.', fromName: 'direction@banque.example \\' });
  expect(resultat.sent).toBe(true);
  expect(recus[0].adresse).toBe('contact@example.com');
  expect(recus[0].devinee).toBeUndefined();
});

test('le nom reste entier entre ses guillemets, sans guillemet ni barre oblique inverse', () => {
  for (const nom of ['Marie\\', 'a\\"b', '\\"<x@y.example>', 'fin\\\\', '"\\"\\']) {
    const lu = lireExpediteur(formatSender('contact@example.com', nom));
    expect(lu.erreur).toBeUndefined();
    expect(lu.adresse).toBe('contact@example.com');
    expect(lu.nom).not.toMatch(/["\\]/);
  }
});

/* Essais négatifs : les noms ordinaires ne changent pas. */
test('un nom ordinaire arrive tel quel', async () => {
  expect((await inviter('Une Cliente')).sent).toBe(true);
  expect(recus[0]).toMatchObject({ nom: 'Une Cliente vous invite', adresse: 'contact@example.com' });
  expect(formatSender('contact@example.com', 'Jean "le" Bon')).toBe('"Jean le Bon" <contact@example.com>');
  expect(formatSender('contact@example.com', "L'Atelier & Cie, SARL")).toBe('"L\'Atelier & Cie, SARL" <contact@example.com>');
  expect(formatSender('contact@example.com', '')).toBe('contact@example.com');
  expect(formatSender('pas une adresse', 'Marie')).toBeNull();
});
