// Revue 4.1.0 : une session de l'ancienne norme (2025-11-25) appartient à la personne qui l'a ouverte. Avec un jeton
// valable mais d'une autre personne, on ne s'en sert pas et on ne la ferme pas. Vrai serveur sur 127.0.0.1.
const mcp = require('../src');
const { ecouter, fermer } = require('./helpers/serveurReel');

afterEach(fermer);

const jetons = { 'jeton-alice': { subject: 'alice' }, 'jeton-bob': { subject: 'bob' }, 'jeton-alice-2': { sub: 'alice' } };

async function monter() {
  const vus = [];
  const handler = mcp.createStreamableHttpHandler({
    createServer: () => {
      const serveur = mcp.createMcpServer({ name: 'essai', version: '1' });
      serveur.tool({ name: 'qui', description: 'Dit qui appelle', inputSchema: { type: 'object' } }, async (_args, { auth }) => {
        vus.push(auth.subject ?? auth.sub);
        return 'fait';
      });
      return serveur;
    },
    auth: { resource: 'http://127.0.0.1/mcp', authorizationServers: ['https://auth.example.test'], verifyToken: async (jeton) => jetons[jeton] ?? null }
  });
  const { base } = await ecouter(handler);
  const envoyer = (methode, jeton, corps, session) => globalThis.fetch(base + '/mcp', {
    method: methode,
    headers: {
      authorization: 'Bearer ' + jeton, 'content-type': 'application/json', accept: 'application/json, text/event-stream',
      ...(session ? { 'mcp-session-id': session, 'mcp-protocol-version': '2025-11-25' } : {})
    },
    ...(corps ? { body: JSON.stringify(corps) } : {})
  });
  const ouvrir = async (jeton) => {
    const reponse = await envoyer('POST', jeton, { jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-11-25', capabilities: {}, clientInfo: { name: 'c', version: '1' } } });
    const session = reponse.headers.get('mcp-session-id');
    await envoyer('POST', jeton, { jsonrpc: '2.0', method: 'notifications/initialized' }, session);
    return session;
  };
  const appel = { jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'qui', arguments: {} } };
  return { vus, envoyer, ouvrir, appel };
}

test('Bob ne se sert pas de la session d’Alice et ne la ferme pas', async () => {
  const s = await monter();
  const session = await s.ouvrir('jeton-alice');
  const parBob = await s.envoyer('POST', 'jeton-bob', s.appel, session);
  expect(parBob.status).toBe(404);
  expect(s.vus).toEqual([]);
  expect((await s.envoyer('DELETE', 'jeton-bob', null, session)).status).toBe(404);
  // La session d'Alice vit encore.
  expect((await s.envoyer('POST', 'jeton-alice', s.appel, session)).status).toBe(200);
  expect(s.vus).toEqual(['alice']);
});

test('la même personne garde sa session avec un jeton renouvelé, et la ferme elle-même', async () => {
  const s = await monter();
  const session = await s.ouvrir('jeton-alice');
  expect((await s.envoyer('POST', 'jeton-alice-2', s.appel, session)).status).toBe(200);
  expect((await s.envoyer('DELETE', 'jeton-alice', null, session)).status).toBe(200);
  expect((await s.envoyer('POST', 'jeton-alice', s.appel, session)).status).toBe(404);
});

test('sans autorisation réglée, une session reste utilisable par qui la connaît (comportement inchangé)', async () => {
  const handler = mcp.createStreamableHttpHandler({ createServer: () => mcp.createMcpServer({ name: 'essai', version: '1' }) });
  const { base } = await ecouter(handler);
  const entetes = { 'content-type': 'application/json', accept: 'application/json, text/event-stream' };
  const ouverture = await globalThis.fetch(base + '/mcp', { method: 'POST', headers: entetes, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-11-25', capabilities: {}, clientInfo: { name: 'c', version: '1' } } }) });
  const session = ouverture.headers.get('mcp-session-id');
  const ping = await globalThis.fetch(base + '/mcp', { method: 'POST', headers: { ...entetes, 'mcp-session-id': session, 'mcp-protocol-version': '2025-11-25' }, body: JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'ping' }) });
  expect(ping.status).toBe(200);
});
