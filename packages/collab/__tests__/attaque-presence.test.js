/*
 * Attaque : usurper la présence d'une autre personne dans un document (nom affiché, curseur), ou l'effacer.
 *
 * La présence (« awareness » de Yjs) est rangée par identifiant de client, et chaque client annonce son état avec un
 * compteur. Le serveur relayait tout état reçu, quel que soit le client qu'il disait décrire : une connexion, même en
 * lecture seule, envoyait un état au nom de l'identifiant d'Alice (compteur + 1), et tout le monde voyait le curseur
 * d'Alice porter le nom choisi par l'attaquant ; un état vide la faisait disparaître de la liste des présents.
 *
 * Rejouer : pnpm --filter @astratra/collab exec jest __tests__/attaque-presence.test.js
 */
const { demarrerServeur, attendre, pause, client } = require('../test/helpers');

beforeAll(() => jest.spyOn(console, 'error').mockImplementation(() => {}));
afterAll(() => console.error.mockRestore());

const ouverts = [];
const clients = [];
afterEach(async () => {
  for (const c of clients.splice(0)) c.provider.destroy();
  for (const s of ouverts.splice(0)) await s.destroy();
});

async function serveur() {
  const resultat = await demarrerServeur();
  ouverts.push(resultat.collab);
  return resultat;
}
async function connecter(url, nom, jeton) {
  const c = await client(url, nom, jeton);
  clients.push(c);
  return c;
}

/* Une mise à jour de présence écrite à la main (format de y-protocols) : pour chaque client, son identifiant, son
   compteur et son état en JSON (null pour « parti »). */
function miseAJourPresence(entrees) {
  const octets = [];
  const entier = (n) => {
    while (n > 0x7f) {
      octets.push((n & 0x7f) | 0x80);
      n = Math.floor(n / 128);
    }
    octets.push(n);
  };
  entier(entrees.length);
  for (const { clientID, clock, state } of entrees) {
    entier(clientID);
    entier(clock);
    const texte = Buffer.from(JSON.stringify(state));
    entier(texte.length);
    octets.push(...texte);
  }
  return new Uint8Array(octets);
}

/* L'attaquant fait relayer par son propre fournisseur un état au nom d'un autre client. */
function envoyerAuNomDe(attaquant, victime, state) {
  const { applyAwarenessUpdate } = require('y-protocols/awareness');
  const clientID = victime.document.clientID;
  const clock = (victime.provider.awareness.meta.get(clientID)?.clock ?? 0) + 1;
  applyAwarenessUpdate(attaquant.provider.awareness, miseAJourPresence([{ clientID, clock, state }]), 'attaque');
}

const vuPar = (observateur, cible) => observateur.provider.awareness.getStates().get(cible.document.clientID);

test('une connexion ne peut pas changer le nom affiché sur la présence d’une autre personne', async () => {
  const { url } = await serveur();
  const alice = await connecter(url, 'doc', 'jeton-ecriture');
  const carol = await connecter(url, 'doc', 'jeton-ecriture-2');
  const mallory = await connecter(url, 'doc', 'jeton-lecture');
  alice.provider.setAwarenessField('user', { name: 'Alice' });
  await attendre(() => vuPar(carol, alice)?.user?.name === 'Alice');

  envoyerAuNomDe(mallory, alice, { user: { name: 'Mallory se fait passer pour Alice' } });
  /* Un état légitime de Mallory, envoyé après : quand Carol le voit, le serveur a traité le message précédent. */
  mallory.provider.setAwarenessField('user', { name: 'Mallory' });
  await attendre(() => vuPar(carol, mallory)?.user?.name === 'Mallory');
  await pause(50);

  expect(vuPar(carol, alice)?.user?.name).toBe('Alice');
});

test('une connexion ne peut pas faire disparaître la présence d’une autre personne', async () => {
  const { url } = await serveur();
  const alice = await connecter(url, 'doc', 'jeton-ecriture');
  const carol = await connecter(url, 'doc', 'jeton-ecriture-2');
  const mallory = await connecter(url, 'doc', 'jeton-ecriture');
  alice.provider.setAwarenessField('user', { name: 'Alice' });
  await attendre(() => vuPar(carol, alice)?.user?.name === 'Alice');

  envoyerAuNomDe(mallory, alice, null);
  mallory.provider.setAwarenessField('user', { name: 'Mallory' });
  await attendre(() => vuPar(carol, mallory)?.user?.name === 'Mallory');
  await pause(50);

  expect(vuPar(carol, alice)?.user?.name).toBe('Alice');
});

test('négatifs : chacun met à jour sa propre présence ; après une reconnexion, le même client la reprend ; un départ l’efface', async () => {
  const { url } = await serveur();
  const alice = await connecter(url, 'doc', 'jeton-ecriture');
  const carol = await connecter(url, 'doc', 'jeton-ecriture-2');
  alice.provider.setAwarenessField('user', { name: 'Alice' });
  await attendre(() => vuPar(carol, alice)?.user?.name === 'Alice');
  alice.provider.setAwarenessField('user', { name: 'Alice (pause)' });
  await attendre(() => vuPar(carol, alice)?.user?.name === 'Alice (pause)');

  /* Reconnexion : même document Yjs, donc même identifiant de client, sur une nouvelle connexion. */
  alice.provider.disconnect();
  await attendre(() => vuPar(carol, alice) === undefined);
  alice.provider.connect();
  await attendre(() => alice.provider.isSynced);
  alice.provider.setAwarenessField('user', { name: 'Alice revenue' });
  await attendre(() => vuPar(carol, alice)?.user?.name === 'Alice revenue');

  /* Départ volontaire : son propre état vide l'efface chez les autres. */
  alice.provider.awareness.setLocalState(null);
  await attendre(() => vuPar(carol, alice) === undefined);
});
