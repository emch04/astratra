/*
 * Vérifié : une adresse de destinataire ne fait pas partir le courriel vers une seconde boîte.
 *
 * L'adresse d'un destinataire vient souvent d'un formulaire. Le pack accepte dans une adresse des caractères qu'une
 * bibliothèque de courriel lit comme de la structure (« < », « > », la virgule, le point-virgule). La question : une
 * personne peut-elle, par l'adresse qu'elle donne, faire envoyer le message à quelqu'un d'autre en plus, ou ajouter un
 * en-tête ? Non : une adresse acceptée ne contient ni espace, ni saut de ligne, ni second « @ ». Quelle que soit la
 * lecture qu'en fait le service d'envoi, il n'y a qu'un « @ », donc au plus une boîte, et elle est choisie par la
 * personne qui a donné l'adresse — ce qu'elle pouvait déjà faire en donnant cette boîte directement.
 *
 * Cet essai passe avant comme après la revue. Le pack est monté comme dans une application (createMailer) ; un faux
 * service d'envoi local (un vrai service HTTP) reçoit ce que le canal lui poste.
 *
 * Rejouer : pnpm --filter @astratra/notify exec jest __tests__/verifie-adresses.test.js
 */
const http = require('http');
const { createMailer, sanitizeAddress } = require('../src');

let service;
let adresseService;
const recus = [];

beforeAll(async () => {
  service = http.createServer((req, res) => {
    let corps = '';
    req.on('data', (morceau) => { corps += morceau; });
    req.on('end', () => { recus.push(JSON.parse(corps)); res.writeHead(200, { 'content-type': 'application/json' }); res.end('{"accepte":true}'); });
  });
  await new Promise((resolve) => { service.listen(0, '127.0.0.1', resolve); });
  adresseService = `http://127.0.0.1:${service.address().port}/messages`;
});
afterAll(() => new Promise((resolve) => { service.close(resolve); }));
beforeEach(() => { recus.length = 0; });

const mailer = () => createMailer({ channels: { compte: { from: 'contact@example.com', send: async (message) => {
  const reponse = await globalThis.fetch(adresseService, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(message) });
  return reponse.json();
} } } });

const DEUX_BOITES = [
  'victime@example.org,pirate@example.net', 'victime@example.org;pirate@example.net', 'victime@example.org pirate@example.net',
  'victime@example.org\r\nBcc: pirate@example.net', 'victime@example.org\nCc: pirate@example.net', `victime@example.org${String.fromCharCode(0x2028)}Bcc: pirate@example.net`,
  '<victime@example.org>,<pirate@example.net>', '"a" <victime@example.org>, pirate@example.net', 'victime@example.org%0d%0aBcc:pirate@example.net@x.example',
  'victime@example.org\0pirate@example.net', 'victime@example.org\tpirate@example.net'
];

test.each(DEUX_BOITES)('une adresse qui en cache une seconde est refusée : %j', async (adresse) => {
  expect(sanitizeAddress(adresse)).toBeNull();
  for (const champ of ['to', 'cc', 'bcc', 'replyTo']) {
    const message = { to: 'cliente@example.org', subject: 'Bonjour', text: 'Bonjour.', [champ]: adresse };
    const resultat = await mailer().send(message);
    const envoye = recus.pop();
    if (champ === 'to') { expect(resultat).toMatchObject({ sent: false, reason: 'no-recipient' }); expect(envoye).toBeUndefined(); continue; }
    expect(JSON.stringify(envoye)).not.toContain('pirate');
  }
});

test('une adresse acceptée n’a jamais plus d’un « @ », ni espace, ni saut de ligne', () => {
  const ETRANGES = ['a,b@x.example', '<a@x.example>', 'a<b@x.example>', '"a"@x.example', 'a;b@x.example', "o'neil@x.example", 'a+b@x.example'];
  for (const adresse of ETRANGES) {
    const gardee = sanitizeAddress(adresse);
    expect(gardee).toBe(adresse);
    expect(gardee.split('@')).toHaveLength(2);
    expect(gardee).not.toMatch(/[\s\0]/);
  }
});

test('un destinataire refusé n’empêche pas les autres de recevoir', async () => {
  const resultat = await mailer().send({ to: ['cliente@example.org', 'a@b@c.example', 'autre@example.org'], subject: 'Bonjour', text: 'Bonjour.' });
  expect(resultat.sent).toBe(true);
  expect(recus[0].to).toEqual(['cliente@example.org', 'autre@example.org']);
});
