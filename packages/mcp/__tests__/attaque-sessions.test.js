/*
 * Attaque : un seul client prend toutes les sessions du serveur MCP, les autres sont refusés pendant trente minutes.
 *
 * Le serveur HTTP garde au plus « maxSessions » sessions, fermées après trente minutes sans requête. Ouvrir une
 * session ne coûte qu'une petite requête « initialize », sans rien prouver : un seul client en ouvrait autant que la
 * limite, puis tout nouveau client recevait 503 « Too many sessions » ; il suffisait de recommencer toutes les trente
 * minutes pour tenir le serveur fermé.
 *
 * L'essai monte le serveur comme le dit le README (node:http, vraies requêtes). L'attaquant arrive par 127.0.0.1, la
 * victime par ::1 : deux adresses différentes pour le serveur.
 *
 * Rejouer : pnpm --filter @astratra/mcp exec jest __tests__/attaque-sessions.test.js
 */
const http = require('node:http');
const { createMcpServer, createStreamableHttpHandler } = require('../src');

const ACCEPT = 'application/json, text/event-stream';
const INIT = { jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-11-25', capabilities: {}, clientInfo: { name: 'essai', version: '1' } } };

function serveurMcp() {
  return createMcpServer({ name: 'essai', version: '1' }).tool(
    { name: 'echo', description: 'rend le texte', inputSchema: { type: 'object', properties: { t: { type: 'string' } }, required: ['t'] } },
    async ({ t }) => t
  );
}

async function monter(options = {}) {
  const handler = createStreamableHttpHandler({ createServer: serveurMcp, ...options });
  const serveur = http.createServer(handler);
  await new Promise((resolve) => serveur.listen(0, '::', resolve));
  const port = serveur.address().port;
  const client = (hote) => {
    const url = `http://${hote}:${port}/mcp`;
    const envoyer = (message, entetes = {}) => globalThis.fetch(url, {
      method: 'POST', headers: { 'content-type': 'application/json', accept: ACCEPT, ...entetes }, body: JSON.stringify(message)
    });
    return {
      async ouvrir(entetes) {
        const r = await envoyer(INIT, entetes);
        await r.text();
        return { status: r.status, session: r.headers.get('mcp-session-id') };
      },
      async appeler(session, entetes = {}) {
        const r = await envoyer({ jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'echo', arguments: { t: 'bonjour' } } }, { 'mcp-session-id': session, ...entetes });
        return { status: r.status, body: await r.json().catch(() => null) };
      }
    };
  };
  const fermer = async () => {
    await handler.closeAll();
    await new Promise((resolve) => serveur.close(resolve));
  };
  return { handler, attaquant: client('127.0.0.1'), victime: client('[::1]'), fermer };
}

test('un client qui ouvre des sessions sans fin ne ferme pas le serveur aux autres', async () => {
  const s = await monter({ maxSessions: 50 });
  try {
    for (let i = 0; i < 200; i += 1) await s.attaquant.ouvrir();
    const victime = await s.victime.ouvrir();
    expect(victime.status).toBe(200);
    expect((await s.victime.appeler(victime.session)).body.result.content[0].text).toBe('bonjour');
    /* L'attaquant ne tient qu'une part des sessions du serveur. */
    expect(s.handler.sessionCount).toBeLessThanOrEqual(6);
  } finally {
    await s.fermer();
  }
});

test('la part d’un client se règle, et la clé qui distingue les clients aussi (derrière un proxy)', async () => {
  const s = await monter({ maxSessions: 10, maxSessionsPerClient: 2, clientKey: (req) => req.headers['x-client'] });
  try {
    const a = [];
    for (let i = 0; i < 5; i += 1) a.push(await s.attaquant.ouvrir({ 'x-client': 'a' }));
    expect(a.map((r) => r.status)).toEqual([200, 200, 200, 200, 200]);
    expect(s.handler.sessionCount).toBe(2);
    /* Ses sessions les plus anciennes ont été fermées pour faire place aux nouvelles ; les deux dernières vivent. */
    expect((await s.attaquant.appeler(a[0].session, { 'x-client': 'a' })).status).toBe(404);
    expect((await s.attaquant.appeler(a[4].session, { 'x-client': 'a' })).status).toBe(200);
    /* Un autre client, par la même adresse, garde sa part. */
    const b = await s.attaquant.ouvrir({ 'x-client': 'b' });
    expect(b.status).toBe(200);
    expect((await s.attaquant.appeler(b.session, { 'x-client': 'b' })).status).toBe(200);
    expect(s.handler.sessionCount).toBe(3);
  } finally {
    await s.fermer();
  }
});

test('négatifs : un client ordinaire ouvre plusieurs sessions et s’en sert ; la limite du serveur tient toujours', async () => {
  const s = await monter({ maxSessions: 4, maxSessionsPerClient: 3 });
  try {
    const sessions = [];
    for (let i = 0; i < 3; i += 1) sessions.push(await s.attaquant.ouvrir());
    for (const session of sessions) expect((await s.attaquant.appeler(session.session)).status).toBe(200);
    expect((await s.victime.ouvrir()).status).toBe(200);
    expect(s.handler.sessionCount).toBe(4);
    /* Le serveur est plein : la limite d'ensemble refuse toujours une session de plus. */
    expect((await s.victime.ouvrir()).status).toBe(503);
    expect(() => createStreamableHttpHandler({ createServer: serveurMcp, maxSessionsPerClient: 0 })).toThrow();
  } finally {
    await s.fermer();
  }
});
