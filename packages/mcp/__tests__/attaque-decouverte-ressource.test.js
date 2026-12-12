// Revue 4.1.0 : la découverte RFC 9728 est dictée par le serveur MCP, qui peut être malveillant. Il ne fait pas lire
// au client une adresse d'une autre origine, et ne lui fait pas demander un jeton pour une autre ressource que lui.
const mcp = require('../src');
const { ecouter, fermer } = require('./helpers/serveurReel');

afterEach(fermer);

const json = (res, corps) => { res.writeHead(200, { 'content-type': 'application/json' }); res.end(JSON.stringify(corps)); };

test('resource_metadata d’une autre origine n’est pas lu', async () => {
  const lus = [];
  const interne = await ecouter((req, res) => { lus.push(req.url); json(res, { resource: 'x', authorization_servers: ['https://auth.example.test'] }); });
  const mcpMalveillant = await ecouter((_req, res) => { res.writeHead(404); res.end(); });
  const enTete = 'Bearer resource_metadata="' + interne.base + '/admin/interne"';
  await expect(mcp.discoverProtectedResourceMetadata(mcpMalveillant.base + '/mcp', { wwwAuthenticate: enTete })).rejects.toThrow(/origin/);
  expect(lus).toEqual([]);
});

test('resource_metadata de la même origine est lu, et l’adresse donnée par l’application reste libre', async () => {
  const autre = await ecouter((_req, res) => json(res, { authorization_servers: ['https://auth.example.test'] }));
  const serveur = await ecouter((req, res) => (req.url === '/meta'
    ? json(res, { resource: serveur.base + '/mcp', authorization_servers: ['https://auth.example.test'] })
    : (res.writeHead(404), res.end())));
  const enTete = 'Bearer resource_metadata="' + serveur.base + '/meta"';
  expect((await mcp.discoverProtectedResourceMetadata(serveur.base + '/mcp', { wwwAuthenticate: enTete })).resource).toBe(serveur.base + '/mcp');
  expect((await mcp.discoverProtectedResourceMetadata(serveur.base + '/mcp', { resourceMetadataUrl: autre.base + '/ailleurs' })).authorization_servers).toEqual(['https://auth.example.test']);
});

test.each([
  ['une autre origine', () => 'https://api.victime.example.test/mcp'],
  ['un autre chemin de la même origine', (base) => base + '/autre'],
  ['un chemin plus long que celui du serveur', (base) => base + '/mcp/prive'],
  ['un chemin qui commence pareil', (base) => base + '/mcp-admin']
])('un document qui nomme %s est refusé', async (_nom, ressource) => {
  const serveur = await ecouter((_req, res) => json(res, { resource: ressource(serveur.base), authorization_servers: ['https://auth.example.test'] }));
  await expect(mcp.discoverProtectedResourceMetadata(serveur.base + '/mcp')).rejects.toThrow(/does not match/);
});

test.each([
  ['le serveur lui-même', (base) => base + '/mcp'],
  ['le serveur avec une barre finale', (base) => base + '/mcp/'],
  ['l’origine entière', (base) => base],
  ['un chemin parent', (base) => base + '/api']
])('un document qui nomme %s est accepté', async (_nom, ressource) => {
  const serveur = await ecouter((_req, res) => json(res, { resource: ressource(serveur.base), authorization_servers: ['https://auth.example.test'] }));
  const chemin = ressource('').startsWith('/api') ? '/api/mcp' : '/mcp';
  expect((await mcp.discoverProtectedResourceMetadata(serveur.base + chemin)).authorization_servers).toEqual(['https://auth.example.test']);
});

test('le message d’un émetteur différent ne recopie pas ce que le serveur d’autorisation a répondu', async () => {
  const interne = await ecouter((_req, res) => json(res, { issuer: 'valeur-interne-secrete', code_challenge_methods_supported: ['S256'] }));
  const erreur = await mcp.discoverAuthorizationServerMetadata(interne.base).catch((e) => e);
  expect(erreur.message).toMatch(/issuer mismatch/);
  expect(erreur.message).not.toContain('valeur-interne-secrete');
});
