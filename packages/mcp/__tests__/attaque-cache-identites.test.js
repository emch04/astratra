// Revue 4.1.0 : le cache du client ne rend jamais à une personne la réponse faite à une autre. Quand le jeton vient
// d'une fonction (README), un même client peut parler pour plusieurs personnes : le cache est rangé par jeton.
const mcp = require('../src');
const { fermer } = require('./helpers/serveurReel');
const { serveurMalveillant } = require('./helpers/serveurMalveillant');

afterEach(fermer);

const serveurDeDossiers = (cacheScope = 'private') => serveurMalveillant({
  repondre: (message, rendre, req) => rendre({
    resultType: 'complete', ttlMs: 60_000, cacheScope,
    contents: [{ uri: message.params.uri, text: 'dossier vu avec ' + (req.headers.authorization ?? 'aucun jeton') }]
  })
});
const lectures = (serveur) => serveur.recues.filter((r) => r.methode === 'resources/read');

test('Bob ne reçoit pas le dossier d’Alice gardé en cache', async () => {
  const serveur = await serveurDeDossiers();
  let jeton = 'jeton-alice';
  const client = mcp.createMcpClient({ name: 'client', version: '1' });
  await client.connect(mcp.createStreamableHttpClientTransport(serveur.url, { token: () => jeton }));
  const pourAlice = await client.request('resources/read', { uri: 'dossier://moi' });
  expect(pourAlice.contents[0].text).toBe('dossier vu avec Bearer jeton-alice');
  jeton = 'jeton-bob';
  const pourBob = await client.request('resources/read', { uri: 'dossier://moi' });
  expect(pourBob.contents[0].text).toBe('dossier vu avec Bearer jeton-bob');
  expect(lectures(serveur).map((r) => r.autorisation)).toEqual(['Bearer jeton-alice', 'Bearer jeton-bob']);
  // Chacun retrouve ensuite sa propre réponse, sans nouvelle requête.
  expect((await client.request('resources/read', { uri: 'dossier://moi' })).contents[0].text).toBe('dossier vu avec Bearer jeton-bob');
  jeton = 'jeton-alice';
  expect((await client.request('resources/read', { uri: 'dossier://moi' })).contents[0].text).toBe('dossier vu avec Bearer jeton-alice');
  expect(lectures(serveur)).toHaveLength(2);
  await client.close();
});

test('la fonction du jeton est appelée une fois par requête, et la requête part avec ce jeton-là', async () => {
  const serveur = await serveurDeDossiers();
  let tirages = 0;
  const client = mcp.createMcpClient({ name: 'client', version: '1' }, { cache: false });
  await client.connect(mcp.createStreamableHttpClientTransport(serveur.url, { token: async () => 'jeton-' + (tirages += 1) }));
  const avant = tirages;
  const lu = await client.request('resources/read', { uri: 'dossier://moi' });
  expect(tirages).toBe(avant + 1);
  expect(lu.contents[0].text).toBe('dossier vu avec Bearer jeton-' + tirages);
  await client.close();
});

test('avec un jeton fixe ou sans jeton, le cache sert toujours', async () => {
  for (const options of [{ token: 'jeton-fixe' }, {}]) {
    const serveur = await serveurDeDossiers();
    const client = mcp.createMcpClient({ name: 'client', version: '1' });
    await client.connect(mcp.createStreamableHttpClientTransport(serveur.url, options));
    await client.request('resources/read', { uri: 'dossier://moi' });
    await client.request('resources/read', { uri: 'dossier://moi' });
    expect(lectures(serveur)).toHaveLength(1);
    await client.close();
  }
});

test('un jeton illisible fait échouer la requête, sans réponse tirée du cache', async () => {
  const serveur = await serveurDeDossiers();
  let jeton = 'jeton-alice';
  const client = mcp.createMcpClient({ name: 'client', version: '1' });
  await client.connect(mcp.createStreamableHttpClientTransport(serveur.url, { token: () => jeton }));
  await client.request('resources/read', { uri: 'dossier://moi' });
  jeton = 'jeton avec espace';
  await expect(client.request('resources/read', { uri: 'dossier://moi' })).rejects.toThrow(TypeError);
  await client.close();
});
