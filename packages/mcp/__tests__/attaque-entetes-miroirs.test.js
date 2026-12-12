// Revue 4.1.0 : les en-têtes miroirs (Mcp-Param-*) servent à une passerelle pour filtrer sans lire le corps. Le
// serveur doit donc refuser tout en-tête qui ne dit pas exactement la valeur du corps. Vrai serveur sur 127.0.0.1.
const mcp = require('../src');
const { ecouter, fermer, postBrut } = require('./helpers/serveurReel');

const VERSION = '2026-07-28';
const meta = { 'io.modelcontextprotocol/protocolVersion': VERSION, 'io.modelcontextprotocol/clientCapabilities': {} };

afterEach(fermer);

async function monter() {
  const appels = [];
  const handler = mcp.createStreamableHttpHandler({
    legacy: false,
    createServer: () => {
      const serveur = mcp.createMcpServer({ name: 'essai', version: '1' }, { legacy: false });
      serveur.tool({
        name: 'compte', description: 'Lit un compte',
        inputSchema: {
          type: 'object',
          properties: {
            numero: { type: 'integer', 'x-mcp-header': 'Numero' },
            proprietaire: { type: 'string', 'x-mcp-header': 'Proprietaire' },
            archive: { type: 'boolean', 'x-mcp-header': 'Archive' }
          }
        }
      }, async (args) => { appels.push(args); return 'lu'; });
      return serveur;
    }
  });
  const { port } = await ecouter(handler);
  const appeler = (args, entetes) => postBrut(port, '/mcp', [
    'MCP-Protocol-Version: ' + VERSION, 'Mcp-Method: tools/call', 'Mcp-Name: compte', ...entetes
  ], JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'compte', arguments: args, _meta: meta } }));
  return { appels, appeler };
}

const refuse = (reponse) => {
  expect(reponse.status).toBe(400);
  expect(reponse.json.error.code).toBe(mcp.ErrorCode.HeaderMismatch);
};

test('témoin : l’en-tête exact passe, valeur encodée en base64 comprise', async () => {
  const s = await monter();
  expect((await s.appeler({ numero: 16, proprietaire: 'alice', archive: true }, [
    'Mcp-Param-Numero: 16', 'Mcp-Param-Proprietaire: alice', 'Mcp-Param-Archive: true'
  ])).status).toBe(200);
  expect((await s.appeler({ proprietaire: 'Zoé' }, ['Mcp-Param-Proprietaire: ' + mcp.encodeHeaderValue('Zoé')])).status).toBe(200);
  expect((await s.appeler({ numero: -3 }, ['Mcp-Param-Numero: -3'])).status).toBe(200);
  expect((await s.appeler({ numero: 0 }, ['Mcp-Param-Numero: 0'])).status).toBe(200);
  expect(s.appels).toHaveLength(4);
});

test.each(['0x10', '16.0', '1.6e1', '+16', '016', '0b10000', '0o20', '16e0'])(
  'un entier écrit %s dans l’en-tête ne vaut pas le 16 du corps', async (forme) => {
    const s = await monter();
    refuse(await s.appeler({ numero: 16 }, ['Mcp-Param-Numero: ' + forme]));
    refuse(await s.appeler({ numero: 16 }, ['Mcp-Param-Numero: =?base64?' + Buffer.from(forme).toString('base64') + '?=']));
    expect(s.appels).toEqual([]);
  }
);

test('deux lignes du même en-tête ne se recollent pas en une valeur', async () => {
  const s = await monter();
  refuse(await s.appeler({ proprietaire: 'alice, bob' }, ['Mcp-Param-Proprietaire: alice', 'Mcp-Param-Proprietaire: bob']));
  refuse(await s.appeler({ numero: 16 }, ['Mcp-Param-Numero: 16', 'Mcp-Param-Numero: 16']));
  expect(s.appels).toEqual([]);
  // Une virgule dans la valeur elle-même reste permise, sur une seule ligne.
  expect((await s.appeler({ proprietaire: 'alice, bob' }, ['Mcp-Param-Proprietaire: alice, bob'])).status).toBe(200);
});

test('un en-tête sans l’argument dans le corps est refusé', async () => {
  const s = await monter();
  refuse(await s.appeler({ numero: 16 }, ['Mcp-Param-Numero: 16', 'Mcp-Param-Proprietaire: alice']));
  refuse(await s.appeler({ numero: 16, proprietaire: null }, ['Mcp-Param-Numero: 16', 'Mcp-Param-Proprietaire: alice']));
  expect(s.appels).toEqual([]);
});

test('une valeur du corps d’un autre type que le schéma ne se compare pas à l’en-tête', async () => {
  const s = await monter();
  refuse(await s.appeler({ proprietaire: ['alice'] }, ['Mcp-Param-Proprietaire: alice']));
  refuse(await s.appeler({ proprietaire: 5 }, ['Mcp-Param-Proprietaire: 5']));
  refuse(await s.appeler({ numero: 16.5 }, ['Mcp-Param-Numero: 16.5']));
  refuse(await s.appeler({ archive: 'true' }, ['Mcp-Param-Archive: true']));
  refuse(await s.appeler({ archive: true }, ['Mcp-Param-Archive: TRUE']));
  expect(s.appels).toEqual([]);
});

test('Mcp-Method, Mcp-Name et MCP-Protocol-Version en double sont refusés', async () => {
  const handler = mcp.createStreamableHttpHandler({
    legacy: false,
    createServer: () => {
      const serveur = mcp.createMcpServer({ name: 'essai', version: '1' }, { legacy: false });
      return serveur;
    }
  });
  const { port } = await ecouter(handler);
  const corps = JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'server/discover', params: { _meta: meta } });
  for (const lignes of [
    ['MCP-Protocol-Version: ' + VERSION, 'Mcp-Method: server/discover', 'Mcp-Method: server/discover'],
    ['MCP-Protocol-Version: ' + VERSION, 'MCP-Protocol-Version: ' + VERSION, 'Mcp-Method: server/discover'],
    ['MCP-Protocol-Version: ' + VERSION, 'Mcp-Method: server/discover', 'Mcp-Name: x', 'Mcp-Name: x']
  ]) refuse(await postBrut(port, '/mcp', lignes, corps));
  expect((await postBrut(port, '/mcp', ['MCP-Protocol-Version: ' + VERSION, 'Mcp-Method: server/discover'], corps)).status).toBe(200);
});
