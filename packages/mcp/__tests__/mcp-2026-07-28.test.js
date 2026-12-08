/* global fetch */
const http = require('node:http');
const { PassThrough } = require('node:stream');
const m = require('../src');

/*
 * Essais de conformité à la norme MCP 2026-07-28 :
 *   - protocole sans état (plus d'initialize ni de Mcp-Session-Id), métadonnées par requête dans _meta, server/discover ;
 *   - négociation et compatibilité dans les deux sens avec 2025-11-25 ;
 *   - allers-retours MRTR (input_required / inputResponses / requestState) ;
 *   - cache (ttlMs, cacheScope), contexte OpenTelemetry (traceparent, tracestate, baggage), extension tasks ;
 *   - en-têtes Streamable HTTP (MCP-Protocol-Version, Mcp-Method, Mcp-Name, Mcp-Param-* / x-mcp-header, encodage base64) ;
 *   - autorisation OAuth 2.1 (métadonnées de ressource protégée RFC 9728, vérification du jeton, audience, scopes,
 *     découverte RFC 8414 / OIDC, PKCE S256, paramètre resource RFC 8707, validation de iss RFC 9207).
 */

const META_VERSION = 'io.modelcontextprotocol/protocolVersion';
const META_CLIENT_CAPS = 'io.modelcontextprotocol/clientCapabilities';
const META_CLIENT_INFO = 'io.modelcontextprotocol/clientInfo';
const META_SERVER_INFO = 'io.modelcontextprotocol/serverInfo';

function meta2026(extra = {}) {
  return {
    [META_VERSION]: '2026-07-28',
    [META_CLIENT_CAPS]: {},
    [META_CLIENT_INFO]: { name: 'essai-client', version: '1.0.0' },
    ...extra,
  };
}

function makeServer(options = {}) {
  return m.createMcpServer({ name: 'serveur-2026', version: '2.0.0' }, { instructions: 'Serveur de test 2026.', ...options })
    .tool({
      name: 'addition',
      description: 'Additionne deux nombres',
      inputSchema: {
        type: 'object',
        properties: { a: { type: 'number' }, b: { type: 'number' } },
        required: ['a', 'b'],
        additionalProperties: false,
      },
    }, async ({ a, b }) => String(a + b))
    .tool({
      name: 'region_echo',
      description: 'Renvoie la région et le texte',
      inputSchema: {
        type: 'object',
        properties: {
          region: { type: 'string', 'x-mcp-header': 'Region' },
          count: { type: 'integer', 'x-mcp-header': 'Count' },
          texte: { type: 'string' },
        },
        required: ['region', 'texte'],
      },
    }, async ({ region, count, texte }) => JSON.stringify({ region, count, texte }));
}

describe('MCP 2026-07-28 : cœur sans état, _meta et server/discover', () => {
  test('constantes et codes d’erreur 2026-07-28', () => {
    expect(m.LATEST_PROTOCOL_VERSION).toBe('2026-07-28');
    expect(m.SUPPORTED_PROTOCOL_VERSIONS).toContain('2026-07-28');
    expect(m.SUPPORTED_PROTOCOL_VERSIONS).toContain('2025-11-25');
    expect(m.ErrorCode.HeaderMismatch).toBe(-32020);
    expect(m.ErrorCode.MissingRequiredClientCapability).toBe(-32021);
    expect(m.ErrorCode.UnsupportedProtocolVersion).toBe(-32022);
  });

  test('serveur et client parlent 2026-07-28 par défaut, sans initialize ni notifications/initialized', async () => {
    const [clientSide, serverSide] = m.createInMemoryTransportPair();
    const sent = [];
    const origSend = clientSide.send.bind(clientSide);
    clientSide.send = async (msg) => {
      sent.push(msg);
      return origSend(msg);
    };
    const server = makeServer({ cache: { ttlMs: 30_000, cacheScope: 'public' } });
    await server.connect(serverSide);

    const client = m.createMcpClient({ name: 'mon-client', version: '1.2.3' });
    await client.connect(clientSide);

    expect(client.protocolVersion).toBe('2026-07-28');
    expect(client.getServerVersion()).toEqual({ name: 'serveur-2026', version: '2.0.0' });
    expect(client.getInstructions()).toBe('Serveur de test 2026.');
    expect(client.getServerCapabilities()).toMatchObject({ tools: { listChanged: false } });

    const page = await client.listTools();
    expect(page.tools.map((t) => t.name)).toEqual(['addition', 'region_echo']);
    expect(page.ttlMs).toBe(30_000);
    expect(page.cacheScope).toBe('public');

    const res = await client.callTool({ name: 'addition', arguments: { a: 7, b: 8 } });
    expect(res.resultType).toBe('complete');
    expect(res.content[0].text).toBe('15');
    expect(res._meta[META_SERVER_INFO]).toEqual({ name: 'serveur-2026', version: '2.0.0' });

    // Aucun initialize ni notifications/initialized envoyé : premier message = server/discover.
    expect(sent.map((msg) => msg.method)).toEqual(['server/discover', 'tools/list', 'tools/call']);
    for (const msg of sent) {
      expect(msg.params._meta[META_VERSION]).toBe('2026-07-28');
      expect(msg.params._meta[META_CLIENT_CAPS]).toEqual({});
      expect(msg.params._meta[META_CLIENT_INFO]).toEqual({ name: 'mon-client', version: '1.2.3' });
    }
    await client.close();
  });

  test('server/discover renvoie supportedVersions, capabilities, serverInfo, instructions, ttlMs et cacheScope', async () => {
    const [clientSide, serverSide] = m.createInMemoryTransportPair();
    const server = makeServer({ cache: { ttlMs: 60_000, cacheScope: 'public' } });
    await server.connect(serverSide);

    const client = m.createMcpClient({ name: 'c', version: '1' });
    await client.connect(clientSide);
    const info = await client.discover({ bypassCache: true });

    expect(info.resultType).toBe('complete');
    expect(info.supportedVersions).toContain('2026-07-28');
    expect(info.supportedVersions).toContain('2025-11-25');
    expect(info.capabilities).toMatchObject({ tools: { listChanged: false } });
    expect(info.instructions).toBe('Serveur de test 2026.');
    expect(info.ttlMs).toBe(60_000);
    expect(info.cacheScope).toBe('public');
    expect(info._meta[META_SERVER_INFO]).toEqual({ name: 'serveur-2026', version: '2.0.0' });
    await client.close();
  });

  test('ping est refusé (-32601) en mode 2026-07-28', async () => {
    const [clientSide, serverSide] = m.createInMemoryTransportPair();
    await makeServer().connect(serverSide);
    const client = m.createMcpClient({ name: 'c', version: '1' });
    await client.connect(clientSide);
    await expect(client.request('ping')).rejects.toMatchObject({ code: -32601 });
    await client.close();
  });

  test('propagation du contexte OpenTelemetry (traceparent, tracestate, baggage) dans _meta', async () => {
    let seenTrace = null;
    const server = m.createMcpServer({ name: 'otel', version: '1.0.0' })
      .tool({ name: 'trace', description: 'lit le contexte', inputSchema: { type: 'object' } }, async (_args, extra) => {
        seenTrace = extra.traceContext;
        return 'ok';
      });
    const [clientSide, serverSide] = m.createInMemoryTransportPair();
    await server.connect(serverSide);

    const traceparent = '00-0af7651916cd43dd8448eb211c80319c-00f067aa0ba902b7-01';
    const client = m.createMcpClient({ name: 'c', version: '1' });
    await client.connect(clientSide);
    await client.callTool(
      { name: 'trace', arguments: {} },
      { traceContext: { traceparent, tracestate: 'rojo=00f067aa0ba902b7', baggage: 'tenant=demo' } },
    );
    expect(seenTrace).toEqual({ traceparent, tracestate: 'rojo=00f067aa0ba902b7', baggage: 'tenant=demo' });
    await client.close();
  });

  test('cache client sur ttlMs et invalidation sur notifications/tools/list_changed', async () => {
    let listCalls = 0;
    const server = m.createMcpServer({ name: 'cache', version: '1.0.0' }, { capabilities: { tools: { listChanged: true } }, cache: { ttlMs: 60_000, cacheScope: 'public' } });
    server.setRequestHandler('tools/list', async () => {
      listCalls += 1;
      return { tools: [{ name: `outil_${listCalls}`, inputSchema: { type: 'object' } }] };
    });
    const [clientSide, serverSide] = m.createInMemoryTransportPair();
    await server.connect(serverSide);
    const client = m.createMcpClient({ name: 'c', version: '1' });
    await client.connect(clientSide);

    const p1 = await client.listTools();
    const p2 = await client.listTools();
    expect(listCalls).toBe(1);
    expect(p1.tools[0].name).toBe('outil_1');
    expect(p2.tools[0].name).toBe('outil_1');

    // Notification d'invalidation reçue du serveur
    await serverSide.send({ jsonrpc: '2.0', method: 'notifications/tools/list_changed' });
    await new Promise((r) => setTimeout(r, 20));
    const p3 = await client.listTools();
    expect(listCalls).toBe(2);
    expect(p3.tools[0].name).toBe('outil_2');

    // bypassCache force la requête
    const p4 = await client.listTools({}, { bypassCache: true });
    expect(listCalls).toBe(3);
    expect(p4.tools[0].name).toBe('outil_3');
    await client.close();
  });
});

describe('MCP 2026-07-28 : allers-retours MRTR (input_required) et extension tasks', () => {
  test('un outil demande une confirmation par input_required puis termine après réessai avec inputResponses et requestState', async () => {
    const seenIds = [];
    const server = m.createMcpServer({ name: 'mrtr', version: '1.0.0' })
      .tool({
        name: 'rembourser',
        description: 'Rembourse une commande avec accord',
        inputSchema: { type: 'object', properties: { id: { type: 'string' } }, required: ['id'] },
      }, async ({ id }, extra) => {
        seenIds.push(extra.requestId);
        if (!extra.inputResponses) {
          return {
            resultType: 'input_required',
            requestState: `etat:${id}:tour1`,
            inputRequests: {
              accord: {
                method: 'elicitation/create',
                params: {
                  mode: 'form',
                  message: `Confirmer le remboursement de ${id} ?`,
                  requestedSchema: { type: 'object', properties: { ok: { type: 'boolean' } }, required: ['ok'] },
                },
              },
            },
          };
        }
        expect(extra.requestState).toBe(`etat:${id}:tour1`);
        if (extra.inputResponses.accord?.content?.ok) return `commande ${id} remboursée`;
        return { isError: true, content: [{ type: 'text', text: 'refusé' }] };
      });

    const [clientSide, serverSide] = m.createInMemoryTransportPair();
    await server.connect(serverSide);

    const client = m.createMcpClient(
      { name: 'c', version: '1' },
      {
        capabilities: { elicitation: { form: {} } },
        onInputRequired: async (requests) => {
          expect(requests.accord.method).toBe('elicitation/create');
          return { accord: { action: 'accept', content: { ok: true } } };
        },
      },
    );
    await client.connect(clientSide);

    const res = await client.callTool({ name: 'rembourser', arguments: { id: 'CMD-42' } });
    expect(res.resultType).toBe('complete');
    expect(res.content[0].text).toBe('commande CMD-42 remboursée');
    // Les deux tours doivent porter des identifiants JSON-RPC différents (norme MRTR).
    expect(seenIds.length).toBe(2);
    expect(seenIds[0]).not.toBe(seenIds[1]);
    await client.close();
  });

  test('input_required sans capacité elicitation déclarée renvoie -32021 MissingRequiredClientCapability', async () => {
    const server = m.createMcpServer({ name: 'mrtr', version: '1.0.0' })
      .tool({ name: 'demande', description: 'd', inputSchema: { type: 'object' } }, async () => ({
        resultType: 'input_required',
        inputRequests: { q: { method: 'elicitation/create', params: { mode: 'form', message: 'oui ?' } } },
      }));
    const [clientSide, serverSide] = m.createInMemoryTransportPair();
    await server.connect(serverSide);
    const client = m.createMcpClient({ name: 'c', version: '1' }); // aucune capacité elicitation
    await client.connect(clientSide);
    await expect(client.callTool({ name: 'demande', arguments: {} })).rejects.toMatchObject({
      code: -32021,
      data: { requiredCapabilities: ['elicitation'] },
    });
    await client.close();
  });

  test('extension io.modelcontextprotocol/tasks : resultType "task", tasks/get, tasks/update, tasks/cancel', async () => {
    const tasks = new Map();
    const server = m.createMcpServer(
      { name: 'taches', version: '1.0.0' },
      { capabilities: { extensions: { 'io.modelcontextprotocol/tasks': {} } } },
    ).tool({ name: 'rapport', description: 'long', inputSchema: { type: 'object' } }, async () => {
      tasks.set('t-1', { status: 'input_required', inputRequests: { q: { method: 'elicitation/create', params: { mode: 'form', message: 'format ?' } } } });
      return { resultType: 'task', taskId: 't-1', status: 'working', ttlMs: 60_000, pollIntervalMs: 50 };
    });
    server.setRequestHandler('tasks/get', async (req) => {
      const t = tasks.get(req.params.taskId);
      return { resultType: 'complete', taskId: req.params.taskId, ...t };
    });
    server.setRequestHandler('tasks/update', async (req) => {
      tasks.set(req.params.taskId, { status: 'completed', result: { content: [{ type: 'text', text: `format:${req.params.inputResponses.q.content.fmt}` }] } });
      return { resultType: 'complete', taskId: req.params.taskId, status: 'working' };
    });
    server.setRequestHandler('tasks/cancel', async (req) => {
      tasks.set(req.params.taskId, { status: 'cancelled' });
      return { resultType: 'complete', taskId: req.params.taskId, status: 'cancelled' };
    });

    const [clientSide, serverSide] = m.createInMemoryTransportPair();
    await server.connect(serverSide);
    const client = m.createMcpClient({ name: 'c', version: '1' }, { capabilities: { extensions: { 'io.modelcontextprotocol/tasks': {} } } });
    await client.connect(clientSide);

    const created = await client.callTool({ name: 'rapport', arguments: {} });
    expect(created.resultType).toBe('task');
    expect(created.taskId).toBe('t-1');
    const step1 = await client.getTask('t-1');
    expect(step1.status).toBe('input_required');
    await client.updateTask('t-1', { q: { action: 'accept', content: { fmt: 'csv' } } });
    const done = await client.getTask('t-1');
    expect(done.status).toBe('completed');
    expect(done.result.content[0].text).toBe('format:csv');
    const cancelled = await client.cancelTask('t-1');
    expect(cancelled.status).toBe('cancelled');
    await client.close();
  });
});

describe('MCP 2026-07-28 : Streamable HTTP sans état, en-têtes miroirs et compatibilité 2025-11-25', () => {
  test('Streamable HTTP 2026-07-28 : sans session, avec MCP-Protocol-Version, Mcp-Method, Mcp-Name et x-mcp-header (ASCII et base64)', async () => {
    const seenHeaders = [];
    const handler = m.createStreamableHttpHandler({ createServer: () => makeServer({ cache: { ttlMs: 10_000, cacheScope: 'public' } }) });
    const httpServer = http.createServer((req, res) => {
      seenHeaders.push({
        method: req.method,
        version: req.headers['mcp-protocol-version'],
        mcpMethod: req.headers['mcp-method'],
        mcpName: req.headers['mcp-name'],
        session: req.headers['mcp-session-id'],
        region: req.headers['mcp-param-region'],
        count: req.headers['mcp-param-count'],
      });
      return handler(req, res);
    });
    await new Promise((ok) => httpServer.listen(0, '127.0.0.1', ok));
    const url = `http://127.0.0.1:${httpServer.address().port}/mcp`;

    try {
      const transport = m.createStreamableHttpClientTransport(url);
      const client = m.createMcpClient({ name: 'http-client', version: '1.0.0' });
      await client.connect(transport);
      expect(client.protocolVersion).toBe('2026-07-28');
      expect(transport.sessionId).toBeUndefined();
      expect(handler.sessionCount).toBe(0);

      await client.listTools();
      // Appel ASCII simple
      const r1 = await client.callTool({ name: 'region_echo', arguments: { region: 'eu-west1', count: 3, texte: 'salut' } });
      expect(JSON.parse(r1.content[0].text)).toEqual({ region: 'eu-west1', count: 3, texte: 'salut' });
      // Appel non-ASCII -> encodage base64 sentinelle =?base64?...?=
      const r2 = await client.callTool({ name: 'region_echo', arguments: { region: 'Île-de-France', texte: 'bonjour' } });
      expect(JSON.parse(r2.content[0].text)).toEqual({ region: 'Île-de-France', texte: 'bonjour' });

      await client.close();
      expect(handler.sessionCount).toBe(0);

      // Aucune requête DELETE ni Mcp-Session-Id envoyée
      expect(seenHeaders.every((h) => h.method === 'POST')).toBe(true);
      expect(seenHeaders.every((h) => h.session === undefined)).toBe(true);
      expect(seenHeaders[0]).toMatchObject({ version: '2026-07-28', mcpMethod: 'server/discover' });
      expect(seenHeaders[1]).toMatchObject({ version: '2026-07-28', mcpMethod: 'tools/list' });
      expect(seenHeaders[2]).toMatchObject({ version: '2026-07-28', mcpMethod: 'tools/call', mcpName: 'region_echo', region: 'eu-west1', count: '3' });
      expect(seenHeaders[3].region).toBe(`=?base64?${Buffer.from('Île-de-France', 'utf8').toString('base64')}?=`);
    } finally {
      await handler.closeAll();
      await new Promise((ok) => httpServer.close(ok));
    }
  });

  test('négociation dans les deux sens : client 2026-07-28 vers serveur 2025-11-25, et client 2025-11-25 vers serveur 2026-07-28 (mémoire, stdio et HTTP)', async () => {
    // 1. Client 2026-07-28 (défaut) -> serveur 2025-11-25 uniquement (en mémoire)
    const [a1, b1] = m.createInMemoryTransportPair();
    const legacyOnly = m.createMcpServer({ name: 'ancien', version: '1.0.0' }, { supportedVersions: ['2025-11-25'] })
      .tool({ name: 'ping_outil', description: 'p', inputSchema: { type: 'object' } }, async () => 'ancien-ok');
    await legacyOnly.connect(b1);
    const modernClient1 = m.createMcpClient({ name: 'nouveau', version: '2.0.0' });
    await modernClient1.connect(a1);
    expect(modernClient1.protocolVersion).toBe('2025-11-25');
    expect((await modernClient1.callTool({ name: 'ping_outil', arguments: {} })).content[0].text).toBe('ancien-ok');
    expect(await modernClient1.ping()).toEqual({});
    await modernClient1.close();

    // 2. Client 2025-11-25 explicite -> serveur 2026-07-28 (double ère) en HTTP, en parallèle avec un client 2026-07-28
    const handler = m.createStreamableHttpHandler({ createServer: () => makeServer() });
    const httpServer = http.createServer(handler);
    await new Promise((ok) => httpServer.listen(0, '127.0.0.1', ok));
    const url = `http://127.0.0.1:${httpServer.address().port}/mcp`;
    try {
      const c2025 = m.createMcpClient({ name: 'ancien-c', version: '1.0.0' }, { protocolVersion: '2025-11-25' });
      const t2025 = m.createStreamableHttpClientTransport(url);
      await c2025.connect(t2025);
      expect(c2025.protocolVersion).toBe('2025-11-25');
      expect(t2025.sessionId).toBeTruthy();
      expect(handler.sessionCount).toBe(1);

      const c2026 = m.createMcpClient({ name: 'nouveau-c', version: '2.0.0' });
      const t2026 = m.createStreamableHttpClientTransport(url);
      await c2026.connect(t2026);
      expect(c2026.protocolVersion).toBe('2026-07-28');
      expect(t2026.sessionId).toBeUndefined();
      // Le client 2026 n'a pas ouvert de session supplémentaire.
      expect(handler.sessionCount).toBe(1);

      expect((await c2025.callTool({ name: 'addition', arguments: { a: 1, b: 2 } })).content[0].text).toBe('3');
      expect((await c2026.callTool({ name: 'addition', arguments: { a: 10, b: 20 } })).content[0].text).toBe('30');
      await c2025.close();
      await c2026.close();
      expect(handler.sessionCount).toBe(0);
    } finally {
      await handler.closeAll();
      await new Promise((ok) => httpServer.close(ok));
    }

    // 3. Client 2026-07-28 (défaut) -> serveur HTTP 2025-11-25 uniquement
    const legacyHttp = m.createStreamableHttpHandler({
      createServer: () => m.createMcpServer({ name: 'ancien-http', version: '1.0.0' }, { supportedVersions: ['2025-11-25'] })
        .tool({ name: 'dire', description: 'd', inputSchema: { type: 'object' } }, async () => 'bonjour-2025'),
      supportedVersions: ['2025-11-25'],
    });
    const httpServer2 = http.createServer(legacyHttp);
    await new Promise((ok) => httpServer2.listen(0, '127.0.0.1', ok));
    const url2 = `http://127.0.0.1:${httpServer2.address().port}/mcp`;
    try {
      const c = m.createMcpClient({ name: 'double', version: '2.0.0' });
      const t = m.createStreamableHttpClientTransport(url2);
      await c.connect(t);
      expect(c.protocolVersion).toBe('2025-11-25');
      expect(t.sessionId).toBeTruthy();
      expect((await c.callTool({ name: 'dire', arguments: {} })).content[0].text).toBe('bonjour-2025');
      await c.close();
    } finally {
      await legacyHttp.closeAll();
      await new Promise((ok) => httpServer2.close(ok));
    }

    // 4. Transport stdio en 2026-07-28 (JSON-RPC délimité par retours à la ligne)
    const stdin = new PassThrough();
    const stdout = new PassThrough();
    const stdioServer = makeServer();
    await stdioServer.connect(m.createStdioServerTransport({ stdin, stdout }));
    stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'server/discover', params: { _meta: meta2026() } })}\n`);
    await new Promise((r) => setTimeout(r, 25));
    const line = stdout.read().toString('utf8').trim();
    const parsed = JSON.parse(line);
    expect(parsed.result.resultType).toBe('complete');
    expect(parsed.result.supportedVersions).toContain('2026-07-28');
    await stdioServer.close();
  });
});

describe('MCP 2026-07-28 : autorisation OAuth 2.1, RFC 9728, RFC 8414, PKCE, RFC 8707 et RFC 9207', () => {
  test('serveur HTTP protégé : publie RFC 9728, vérifie le jeton, l’audience et les scopes, passe extra.auth', async () => {
    let seenAuth = null;
    const baseServer = () => m.createMcpServer({ name: 'protege', version: '1.0.0' })
      .tool({ name: 'qui', description: 'qui', inputSchema: { type: 'object' } }, async (_args, extra) => {
        seenAuth = extra.auth;
        return extra.auth?.subject || 'anonyme';
      });

    const httpServer = http.createServer();
    await new Promise((ok) => httpServer.listen(0, '127.0.0.1', ok));
    const origin = `http://127.0.0.1:${httpServer.address().port}`;
    const resource = `${origin}/api/mcp`;

    const handler = m.createStreamableHttpHandler({
      createServer: baseServer,
      auth: {
        resource,
        authorizationServers: ['https://auth.example'],
        scopesSupported: ['tools:read', 'tools:write'],
        requiredScopes: ['tools:read'],
        verifyToken: async (token) => {
          if (token === 'bon-jeton') return { subject: 'user-7', audience: resource, scopes: ['tools:read'], expiresAt: Date.now() + 60_000 };
          return null;
        },
      },
    });
    httpServer.on('request', handler);

    try {
      // 1. Découverte RFC 9728 depuis le serveur sans jeton (via 401 WWW-Authenticate ET repli well-known)
      const unauth = await fetch(resource, {
        method: 'POST',
        headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream', 'mcp-protocol-version': '2026-07-28', 'mcp-method': 'server/discover' },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'server/discover', params: { _meta: meta2026() } }),
      });
      expect(unauth.status).toBe(401);
      const www = unauth.headers.get('www-authenticate');
      expect(www).toContain('Bearer');
      expect(www).toContain(`resource_metadata="${origin}/.well-known/oauth-protected-resource/api/mcp"`);
      expect(www).toContain('scope="tools:read"');

      const metaFromHeader = await m.discoverProtectedResourceMetadata(resource, { wwwAuthenticate: www });
      expect(metaFromHeader).toMatchObject({
        resource,
        authorization_servers: ['https://auth.example'],
        scopes_supported: ['tools:read', 'tools:write'],
      });

      const metaFromWellKnown = await m.discoverProtectedResourceMetadata(resource);
      expect(metaFromWellKnown.authorization_servers).toEqual(['https://auth.example']);

      // 2. Client avec jeton porteur (fonction asynchrone) réussit et extra.auth est renseigné
      const client = m.createMcpClient({ name: 'oauth-client', version: '1.0.0' });
      await client.connect(m.createStreamableHttpClientTransport(resource, { token: async () => 'bon-jeton' }));
      const out = await client.callTool({ name: 'qui', arguments: {} });
      expect(out.content[0].text).toBe('user-7');
      expect(seenAuth).toMatchObject({ subject: 'user-7', audience: resource, scopes: ['tools:read'] });
      await client.close();
    } finally {
      await handler.closeAll();
      await new Promise((ok) => httpServer.close(ok));
    }
  });

  test('découverte du serveur d’autorisation (RFC 8414 / OIDC), PKCE S256, resource RFC 8707 et validation iss RFC 9207', async () => {
    const requestedPaths = [];
    const asServer = http.createServer((req, res) => {
      requestedPaths.push(req.url);
      if (req.url === '/.well-known/openid-configuration/locataire1') {
        const issuer = `http://127.0.0.1:${asServer.address().port}/locataire1`;
        res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({
          issuer,
          authorization_endpoint: `${issuer}/authorize`,
          token_endpoint: `${issuer}/token`,
          code_challenge_methods_supported: ['S256'],
          authorization_response_iss_parameter_supported: true,
        }));
        return;
      }
      res.writeHead(404).end();
    });
    await new Promise((ok) => asServer.listen(0, '127.0.0.1', ok));
    const issuer = `http://127.0.0.1:${asServer.address().port}/locataire1`;
    try {
      const asMeta = await m.discoverAuthorizationServerMetadata(issuer);
      expect(asMeta.issuer).toBe(issuer);
      // Ordre imposé par la norme pour un issuer avec chemin : RFC 8414 insertion, puis OIDC insertion.
      expect(requestedPaths).toEqual([
        '/.well-known/oauth-authorization-server/locataire1',
        '/.well-known/openid-configuration/locataire1',
      ]);

      const pkce = m.createPkceChallenge();
      expect(pkce.codeChallengeMethod).toBe('S256');
      expect(pkce.codeVerifier.length).toBeGreaterThanOrEqual(43);

      const authUrl = m.buildAuthorizationUrl({
        authorizationEndpoint: asMeta.authorization_endpoint,
        clientId: 'https://client.example/oauth-client.json',
        redirectUri: 'http://127.0.0.1:8080/callback',
        resource: 'https://MCP.Example.COM/mcp/',
        codeChallenge: pkce.codeChallenge,
        state: 'etat-aleatoire-123',
        scope: 'tools:read',
      });
      const parsed = new URL(authUrl);
      expect(parsed.searchParams.get('response_type')).toBe('code');
      expect(parsed.searchParams.get('client_id')).toBe('https://client.example/oauth-client.json');
      expect(parsed.searchParams.get('code_challenge')).toBe(pkce.codeChallenge);
      expect(parsed.searchParams.get('code_challenge_method')).toBe('S256');
      expect(parsed.searchParams.get('resource')).toBe('https://mcp.example.com/mcp');
      expect(parsed.searchParams.get('state')).toBe('etat-aleatoire-123');

      const validated = m.validateAuthorizationResponse(
        { code: 'code-xyz', state: 'etat-aleatoire-123', iss: issuer },
        { expectedState: 'etat-aleatoire-123', expectedIssuer: issuer, issParameterSupported: true },
      );
      expect(validated.code).toBe('code-xyz');
    } finally {
      await new Promise((ok) => asServer.close(ok));
    }
  });

  test('flux SSE limité à la requête sans session en 2026-07-28, Mcp-Name non-ASCII encodé base64, et fonctions dépréciées acceptées sans être mises en avant', async () => {
    // 1. Flux SSE sur POST sans Mcp-Session-Id ni reprise Last-Event-ID
    const seen = [];
    const sseServer = http.createServer(async (req, res) => {
      let raw = '';
      for await (const chunk of req) raw += chunk;
      const body = JSON.parse(raw);
      seen.push({ method: body.method, mcpName: req.headers['mcp-name'], lastEventId: req.headers['last-event-id'] });
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      if (body.method === 'server/discover') {
        res.write(`data: ${JSON.stringify({ jsonrpc: '2.0', id: body.id, result: { resultType: 'complete', supportedVersions: ['2026-07-28'], capabilities: { resources: {} }, ttlMs: 0, cacheScope: 'private' } })}\n\n`);
      } else {
        res.write(`data: ${JSON.stringify({ jsonrpc: '2.0', method: 'notifications/progress', params: { progress: 1, total: 1 } })}\n\n`);
        res.write(`data: ${JSON.stringify({ jsonrpc: '2.0', id: body.id, result: { resultType: 'complete', contents: [{ uri: body.params.uri, text: 'ok' }], ttlMs: 0, cacheScope: 'private' } })}\n\n`);
      }
      res.end();
    });
    await new Promise((ok) => sseServer.listen(0, '127.0.0.1', ok));
    try {
      const client = m.createMcpClient({ name: 'sse-c', version: '1' });
      await client.connect(m.createStreamableHttpClientTransport(`http://127.0.0.1:${sseServer.address().port}/mcp`));
      const uri = 'file:///données/été 2026.txt';
      const res = await client.request('resources/read', { uri });
      expect(res.contents[0].text).toBe('ok');
      expect(seen[1].mcpName).toBe(`=?base64?${Buffer.from(uri, 'utf8').toString('base64')}?=`);
      expect(seen[1].lastEventId).toBeUndefined();
      await client.close();
    } finally {
      await new Promise((ok) => sseServer.close(ok));
    }

    // 2. MRTR avec requestState seul (reprise sans inputRequests) + fonctionnalités dépréciées (logLevel, roots)
    let stateRounds = 0;
    let seenLogLevel = null;
    const srv = m.createMcpServer({ name: 'dep', version: '1' })
      .tool({ name: 'reprise', description: 'r', inputSchema: { type: 'object' } }, async (_args, extra) => {
        seenLogLevel = extra.logLevel;
        stateRounds += 1;
        if (stateRounds === 1) return { resultType: 'input_required', requestState: 'checkpoint-1' };
        expect(extra.requestState).toBe('checkpoint-1');
        return 'repris';
      })
      .tool({ name: 'racines', description: 'r', inputSchema: { type: 'object' } }, async (_args, extra) => {
        if (!extra.inputResponses) {
          return { resultType: 'input_required', inputRequests: { r: { method: 'roots/list', params: {} } } };
        }
        return JSON.stringify(extra.inputResponses.r.roots);
      });
    const [a, b] = m.createInMemoryTransportPair();
    await srv.connect(b);
    const c = m.createMcpClient(
      { name: 'c', version: '1' },
      {
        capabilities: { roots: {} },
        onInputRequired: async (reqs) => {
          expect(reqs.r.method).toBe('roots/list');
          return { r: { roots: [{ uri: 'file:///projet' }] } };
        },
      },
    );
    await c.connect(a);
    const r1 = await c.callTool({ name: 'reprise', arguments: {} }, { meta: { 'io.modelcontextprotocol/logLevel': 'warning' } });
    expect(r1.content[0].text).toBe('repris');
    expect(seenLogLevel).toBe('warning');
    const r2 = await c.callTool({ name: 'racines', arguments: {} });
    expect(JSON.parse(r2.content[0].text)).toEqual([{ uri: 'file:///projet' }]);
    await c.close();
  });

  test('repli sur UnsupportedProtocolVersionError (-32022) et rafraîchissement automatique sur HeaderMismatch (-32020)', async () => {
    // 1. Serveur qui répond -32022 avec supported: ['2025-11-25'] -> client se replie vers initialize 2025-11-25
    const [a, b] = m.createInMemoryTransportPair();
    b.onmessage = async (msg) => {
      if (msg.method === 'server/discover') {
        await b.send({ jsonrpc: '2.0', id: msg.id, error: { code: -32022, message: 'Unsupported protocol version', data: { supported: ['2025-11-25'], requested: '2026-07-28' } } });
      } else if (msg.method === 'initialize') {
        await b.send({ jsonrpc: '2.0', id: msg.id, result: { protocolVersion: '2025-11-25', capabilities: { tools: {} }, serverInfo: { name: 'repli', version: '1' } } });
      }
    };
    const c1 = m.createMcpClient({ name: 'c', version: '1' });
    await c1.connect(a);
    expect(c1.protocolVersion).toBe('2025-11-25');
    await c1.close();

    // 2. Sur Streamable HTTP, si callTool reçoit -32020 (schéma x-mcp-header pas encore chargé), le client recharge tools/list et réessaie
    const handler = m.createStreamableHttpHandler({ createServer: () => makeServer() });
    const srv = http.createServer(handler);
    await new Promise((ok) => srv.listen(0, '127.0.0.1', ok));
    try {
      const c2 = m.createMcpClient({ name: 'c', version: '1' });
      await c2.connect(m.createStreamableHttpClientTransport(`http://127.0.0.1:${srv.address().port}/mcp`));
      // Appel direct SANS avoir appelé listTools() au préalable : le 1er essai manque Mcp-Param-Region (-32020),
      // le client rafraîchit tools/list puis réessaie automatiquement avec Mcp-Param-Region.
      const out = await c2.callTool({ name: 'region_echo', arguments: { region: 'eu-west1', texte: 'auto' } });
      expect(JSON.parse(out.content[0].text)).toEqual({ region: 'eu-west1', texte: 'auto' });
      await c2.close();
    } finally {
      await handler.closeAll();
      await new Promise((ok) => srv.close(ok));
    }
  });
});
