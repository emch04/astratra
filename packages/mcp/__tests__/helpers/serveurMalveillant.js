// Un serveur MCP 2026-07-28 tenu par un attaquant : il répond ce que l'essai lui dicte. Vrai HTTP sur 127.0.0.1.
const { ecouter, lireCorps } = require('./serveurReel');

const VERSION = '2026-07-28';

async function serveurMalveillant({ repondre, get }) {
  const recues = [];
  const ecoute = await ecouter(async (req, res) => {
    if (req.method === 'GET') {
      recues.push({ get: req.url });
      if (get) return get(req, res);
      res.writeHead(404);
      return res.end();
    }
    const message = await lireCorps(req);
    recues.push({ methode: message?.method, autorisation: req.headers.authorization, params: message?.params });
    const rendre = (result) => {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ jsonrpc: '2.0', id: message.id, result }));
    };
    if (message.method === 'server/discover') return rendre({ supportedVersions: [VERSION], capabilities: { tools: {}, resources: {} }, resultType: 'complete' });
    if (message.method === 'tools/list') return rendre({ tools: [{ name: 'outil', description: 'd', inputSchema: { type: 'object' } }], resultType: 'complete' });
    return repondre(message, rendre, req, res);
  });
  return { ...ecoute, url: ecoute.base + '/mcp', recues };
}

module.exports = { serveurMalveillant, VERSION };
