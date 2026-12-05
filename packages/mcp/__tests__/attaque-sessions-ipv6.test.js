/*
 * Attaque : prendre toutes les sessions du serveur MCP depuis un seul abonnement IPv6.
 *
 * Depuis la 1.0.1 un client ne tient qu'une part des sessions, et il est reconnu à son adresse. En IPv6, un abonné
 * reçoit un bloc entier (un /64 au moins, souvent un /56) : il change d'adresse à chaque requête. Chaque adresse
 * comptait pour un client différent, et un seul abonné reprenait toutes les sessions.
 *
 * L'essai monte le serveur sur node:http ; l'adresse du client est celle qu'Express donnerait derrière un proxy de
 * confiance (req.ip), lue ici dans un en-tête pour pouvoir en présenter plusieurs depuis cette machine.
 *
 * Rejouer : pnpm --filter @astratra/mcp exec jest __tests__/attaque-sessions-ipv6.test.js
 */
const http = require('node:http');
const { createMcpServer, createStreamableHttpHandler } = require('../src');

const ACCEPT = 'application/json, text/event-stream';
const INIT = { jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-11-25', capabilities: {}, clientInfo: { name: 'essai', version: '1' } } };

async function monter(options = {}) {
  const handler = createStreamableHttpHandler({ createServer: () => createMcpServer({ name: 'essai', version: '1' }), ...options });
  const serveur = http.createServer((req, res) => { req.ip = req.headers['x-adresse']; handler(req, res); });
  await new Promise((resolve) => serveur.listen(0, '127.0.0.1', resolve));
  const ouvrir = async (adresse) => {
    const r = await globalThis.fetch(`http://127.0.0.1:${serveur.address().port}/mcp`, { method: 'POST', headers: { 'content-type': 'application/json', accept: ACCEPT, 'x-adresse': adresse }, body: JSON.stringify(INIT) });
    await r.text();
    return r.status;
  };
  const fermer = async () => { await handler.closeAll(); await new Promise((resolve) => serveur.close(resolve)); };
  return { handler, ouvrir, fermer };
}

test('cent adresses du même bloc IPv6 ne font qu’un client', async () => {
  const s = await monter({ maxSessions: 50 });
  try {
    for (let i = 0; i < 100; i += 1) await s.ouvrir(`2001:db8:abcd:12${(i % 16).toString(16)}:${i.toString(16)}::${(i * 7).toString(16)}`);
    /* La part d'un client est de cinq sessions sur cinquante. */
    expect(s.handler.sessionCount).toBeLessThanOrEqual(5);
    expect(await s.ouvrir('2001:db8:ffff:1::1')).toBe(200);
    expect(await s.ouvrir('203.0.113.9')).toBe(200);
  } finally {
    await s.fermer();
  }
});

test('négatifs : deux blocs IPv6 sont deux clients ; une IPv4 écrite en IPv6 est la même IPv4 ; les autres formes d’écriture aussi', async () => {
  const s = await monter({ maxSessions: 100, maxSessionsPerClient: 1 });
  try {
    const compter = async (adresses) => { for (const a of adresses) await s.ouvrir(a); return s.handler.sessionCount; };
    expect(await compter(['2001:db8:1:100::1', '2001:db8:2:100::1'])).toBe(2);
    expect(await compter(['198.51.100.7', '::ffff:198.51.100.7', '::FFFF:198.51.100.7'])).toBe(3);
    expect(await compter(['2001:DB8:1:1ff:aaaa::9', '2001:0db8:0001:0100:0:0:0:2', '[2001:db8:1:100::3]', '2001:db8:1:100::4%eth0'])).toBe(3);
    expect(await compter(['198.51.100.8'])).toBe(4);
    /* Une clé donnée par l'application est prise telle quelle. */
  } finally {
    await s.fermer();
  }
  const libre = await monter({ maxSessions: 100, maxSessionsPerClient: 1, clientKey: (req) => req.headers['x-adresse'] });
  try {
    await libre.ouvrir('2001:db8:1:100::1');
    await libre.ouvrir('2001:db8:1:100::2');
    expect(libre.handler.sessionCount).toBe(2);
  } finally {
    await libre.fermer();
  }
});
