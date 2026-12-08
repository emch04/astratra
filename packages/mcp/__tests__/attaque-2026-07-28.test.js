/* global fetch */
const fs = require('node:fs');
const path = require('node:path');
const http = require('node:http');
const { assertSafeRegex, extractRegexLiterals } = require('@astratra/testkit/security');
const m = require('../src');

/*
 * Essais d'attaque et négatifs pour MCP 2026-07-28 :
 *   - version inconnue (-32022) ;
 *   - _meta absent ou mal formé (-32602, HTTP 400) ;
 *   - désaccord d'en-têtes Streamable HTTP (-32020) et lot JSON-RPC refusé ;
 *   - requête géante (413), délai dépassé (504), Origin étranger (403) sur les nouvelles méthodes ;
 *   - jeton absent, mal formé, rejeté, d'une autre audience, expiré (401), scopes insuffisants (403) ;
 *   - attaques OAuth (confusion d'issuer RFC 8414 / RFC 9207, absence de PKCE S256, redirection/HTTP non sûr) ;
 *   - réponse input_required sans fin, resultType inconnu, x-mcp-header malveillant ;
 *   - outil inconnu et arguments hors schéma en 2026-07-28 ;
 *   - sûreté de toutes les expressions régulières du paquet.
 */

const ACCEPT = 'application/json, text/event-stream';
const META_VERSION = 'io.modelcontextprotocol/protocolVersion';
const META_CLIENT_CAPS = 'io.modelcontextprotocol/clientCapabilities';

function validMeta(extra = {}) {
  return { [META_VERSION]: '2026-07-28', [META_CLIENT_CAPS]: {}, ...extra };
}

function modernPost(url, message, extraHeaders = {}) {
  const headers = {
    'content-type': 'application/json',
    accept: ACCEPT,
    'mcp-protocol-version': '2026-07-28',
    ...(message && typeof message === 'object' && message.method ? { 'mcp-method': message.method } : {}),
    ...extraHeaders,
  };
  return fetch(url, {
    method: 'POST',
    headers,
    body: typeof message === 'string' ? message : JSON.stringify(message),
  });
}

describe('attaques et négatifs : protocole MCP 2026-07-28', () => {
  let httpServer;
  let url;
  let handler;

  beforeAll(async () => {
    handler = m.createStreamableHttpHandler({
      createServer: () => m.createMcpServer({ name: 'strict', version: '1.0.0' }, { supportedVersions: ['2026-07-28'] })
        .tool({
          name: 'compte',
          description: 'c',
          inputSchema: {
            type: 'object',
            properties: {
              cle: { type: 'string', 'x-mcp-header': 'Key' },
              n: { type: 'integer' },
            },
            required: ['cle'],
            additionalProperties: false,
          },
        }, async (args) => JSON.stringify(args))
        .tool({ name: 'lent', description: 'l', inputSchema: { type: 'object' } }, () => new Promise(() => {})),
      allowedOrigins: ['https://app.example'],
      maxBodyBytes: 8_000,
      requestTimeoutMs: 400,
      supportedVersions: ['2026-07-28'],
    });
    httpServer = http.createServer(handler);
    await new Promise((ok) => httpServer.listen(0, '127.0.0.1', ok));
    url = `http://127.0.0.1:${httpServer.address().port}/mcp`;
  });

  afterAll(async () => {
    await handler.closeAll();
    httpServer.closeAllConnections();
    await new Promise((ok) => httpServer.close(ok));
  });

  test('version inconnue -> HTTP 400 + UnsupportedProtocolVersion (-32022) avec supported et requested', async () => {
    const r = await modernPost(
      url,
      { jsonrpc: '2.0', id: 1, method: 'server/discover', params: { _meta: validMeta({ [META_VERSION]: '1900-01-01' }) } },
      { 'mcp-protocol-version': '1900-01-01' },
    );
    expect(r.status).toBe(400);
    const body = await r.json();
    expect(body.error.code).toBe(-32022);
    expect(body.error.data).toEqual({ supported: ['2026-07-28'], requested: '1900-01-01' });

    // La version HTTP inconnue est rejetée avant même de créer un serveur (couche transport).
    let created = 0;
    const h2 = m.createStreamableHttpHandler({
      createServer: () => { created += 1; return m.createMcpServer({ name: 'x', version: '1' }); },
    });
    const s2 = http.createServer(h2);
    await new Promise((ok) => s2.listen(0, '127.0.0.1', ok));
    try {
      const r2 = await modernPost(
        `http://127.0.0.1:${s2.address().port}/mcp`,
        { jsonrpc: '2.0', id: 1, method: 'server/discover', params: { _meta: validMeta({ [META_VERSION]: '1900-01-01' }) } },
        { 'mcp-protocol-version': '1900-01-01' },
      );
      expect(r2.status).toBe(400);
      expect((await r2.json()).error.code).toBe(-32022);
      expect(created).toBe(0);
    } finally {
      await h2.closeAll();
      await new Promise((ok) => s2.close(ok));
    }

    // Sur transport mémoire (hors HTTP), le serveur vérifie aussi la version moderne.
    const [a, b] = m.createInMemoryTransportPair();
    const srv = m.createMcpServer({ name: 's', version: '1' });
    await srv.connect(b);
    const replies = [];
    a.onmessage = (msg) => replies.push(msg);
    await a.send({ jsonrpc: '2.0', id: 9, method: 'server/discover', params: { _meta: validMeta({ [META_VERSION]: '1900-01-01' }) } });
    await new Promise((ok) => setTimeout(ok, 20));
    expect(replies[0].error.code).toBe(-32022);
    await a.close();
  });

  test('_meta absent ou mal formé -> HTTP 400 + InvalidParams (-32602)', async () => {
    const badMessages = [
      { jsonrpc: '2.0', id: 1, method: 'server/discover' },
      { jsonrpc: '2.0', id: 2, method: 'server/discover', params: {} },
      { jsonrpc: '2.0', id: 3, method: 'server/discover', params: { _meta: null } },
      { jsonrpc: '2.0', id: 4, method: 'server/discover', params: { _meta: [] } },
      { jsonrpc: '2.0', id: 5, method: 'server/discover', params: { _meta: { [META_VERSION]: '2026-07-28' } } },
      { jsonrpc: '2.0', id: 6, method: 'server/discover', params: { _meta: { [META_CLIENT_CAPS]: {} } } },
      { jsonrpc: '2.0', id: 7, method: 'server/discover', params: { _meta: { [META_VERSION]: 2026, [META_CLIENT_CAPS]: {} } } },
      { jsonrpc: '2.0', id: 8, method: 'server/discover', params: { _meta: { [META_VERSION]: '2026-07-28', [META_CLIENT_CAPS]: 'non' } } },
      { jsonrpc: '2.0', id: 9, method: 'server/discover', params: { _meta: validMeta({ traceparent: 'pas-un-traceparent' }) } },
      { jsonrpc: '2.0', id: 10, method: 'server/discover', params: { _meta: validMeta({ tracestate: 'a=1\r\nEvil: 1' }) } },
    ];
    for (const msg of badMessages) {
      const r = await modernPost(url, msg);
      expect(r.status).toBe(400);
      const body = await r.json();
      expect(body.error.code).toBe(-32602);
    }
  });

  test('désaccord d’en-têtes Streamable HTTP (Mcp-Method, Mcp-Name, MCP-Protocol-Version, Mcp-Param-*) -> HTTP 400 + -32020', async () => {
    // Mcp-Method différent du corps
    const r1 = await modernPost(url, { jsonrpc: '2.0', id: 1, method: 'tools/list', params: { _meta: validMeta() } }, { 'mcp-method': 'server/discover' });
    expect(r1.status).toBe(400);
    expect((await r1.json()).error.code).toBe(-32020);

    // Mcp-Name manquant sur tools/call
    const r2 = await modernPost(url, { jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'compte', arguments: { cle: 'abc' }, _meta: validMeta() } }, { 'mcp-param-key': 'abc' });
    expect(r2.status).toBe(400);
    expect((await r2.json()).error.code).toBe(-32020);

    // Mcp-Name différent du corps
    const r3 = await modernPost(url, { jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'compte', arguments: { cle: 'abc' }, _meta: validMeta() } }, { 'mcp-name': 'autre', 'mcp-param-key': 'abc' });
    expect(r3.status).toBe(400);
    expect((await r3.json()).error.code).toBe(-32020);

    // MCP-Protocol-Version en-tête différent de _meta
    const r4 = await modernPost(url, { jsonrpc: '2.0', id: 4, method: 'tools/list', params: { _meta: validMeta({ [META_VERSION]: '2025-11-25' }) } }, { 'mcp-protocol-version': '2026-07-28' });
    expect(r4.status).toBe(400);
    expect((await r4.json()).error.code).toBe(-32020);

    // Mcp-Param-Key manquant ou falsifié
    const r5 = await modernPost(url, { jsonrpc: '2.0', id: 5, method: 'tools/call', params: { name: 'compte', arguments: { cle: 'abc' }, _meta: validMeta() } }, { 'mcp-name': 'compte', 'mcp-param-key': 'falsifie' });
    expect(r5.status).toBe(400);
    expect((await r5.json()).error.code).toBe(-32020);

    // Lot JSON-RPC refusé en 2026-07-28
    const r6 = await modernPost(url, [
      { jsonrpc: '2.0', id: 6, method: 'server/discover', params: { _meta: validMeta() } },
    ], { 'mcp-method': 'server/discover' });
    expect(r6.status).toBe(400);
  });

  test('Origin étranger, requête géante, délai dépassé, GET/DELETE sur serveur 2026-07-28 seul', async () => {
    const rOrigin = await modernPost(url, { jsonrpc: '2.0', id: 1, method: 'server/discover', params: { _meta: validMeta() } }, { origin: 'https://attaquant.example' });
    expect(rOrigin.status).toBe(403);

    const rBig = await modernPost(url, JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'server/discover', params: { _meta: validMeta({ extra: 'x'.repeat(12_000) }) } }), { 'mcp-method': 'server/discover' });
    expect(rBig.status).toBe(413);

    const rSlow = await modernPost(url, { jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'lent', arguments: {}, _meta: validMeta() } }, { 'mcp-name': 'lent' });
    expect(rSlow.status).toBe(504);

    // Serveur moderne uniquement : GET et DELETE -> 405, méthode inconnue -> 404 + -32601
    expect((await fetch(url, { method: 'GET' })).status).toBe(405);
    expect((await fetch(url, { method: 'DELETE' })).status).toBe(405);
    const rUnknown = await modernPost(url, { jsonrpc: '2.0', id: 4, method: 'inconnue/test', params: { _meta: validMeta() } });
    expect(rUnknown.status).toBe(404);
    expect((await rUnknown.json()).error.code).toBe(-32601);
  });

  test('outil inconnu et arguments hors schéma en 2026-07-28', async () => {
    const rUnknown = await modernPost(url, { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'introuvable', arguments: {}, _meta: validMeta() } }, { 'mcp-name': 'introuvable' });
    expect(rUnknown.status).toBe(200);
    const b1 = await rUnknown.json();
    expect(b1.result.resultType).toBe('complete');
    expect(b1.result.isError).toBe(true);

    // Argument hors schéma (additionalProperties: false) retiré avant l'outil
    const rExtra = await modernPost(url, { jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'compte', arguments: { cle: 'k', role: 'admin' }, _meta: validMeta() } }, { 'mcp-name': 'compte', 'mcp-param-key': 'k' });
    expect(rExtra.status).toBe(200);
    const b2 = await rExtra.json();
    expect(b2.result.content[0].text).toBe('{"cle":"k"}');

    // Mauvais type d'argument -> isError: true
    const rBadType = await modernPost(url, { jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'compte', arguments: { cle: 'k', n: 'trois' }, _meta: validMeta() } }, { 'mcp-name': 'compte', 'mcp-param-key': 'k' });
    expect(rBadType.status).toBe(200);
    expect((await rBadType.json()).result.isError).toBe(true);
  });
});

describe('attaques et négatifs : autorisation OAuth 2.1, input_required sans fin et x-mcp-header piégé', () => {
  test('jeton absent, mal formé, rejeté, d’une autre audience, expiré, ou sans scope suffisant', async () => {
    const httpServer = http.createServer();
    await new Promise((ok) => httpServer.listen(0, '127.0.0.1', ok));
    const origin = `http://127.0.0.1:${httpServer.address().port}`;
    const resource = `${origin}/mcp`;

    const handler = m.createStreamableHttpHandler({
      createServer: () => m.createMcpServer({ name: 'sec', version: '1.0.0' }).tool({ name: 'ok', description: 'ok', inputSchema: { type: 'object' } }, async () => 'ok'),
      allowedOrigins: ['https://app.example'],
      auth: {
        resource,
        audience: resource,
        authorizationServers: ['https://auth.example'],
        requiredScopes: ['admin:write'],
        verifyToken: async (token) => {
          if (token === 'erreur-interne') throw new Error('SECRET_DB_PASSWORD=xyz');
          if (token === 'autre-audience') return { subject: 'u', audience: 'https://autre-serveur.example/mcp', scopes: ['admin:write'] };
          if (token === 'sans-audience') return { subject: 'u', scopes: ['admin:write'] };
          if (token === 'expire') return { subject: 'u', audience: resource, scopes: ['admin:write'], exp: Math.floor(Date.now() / 1000) - 10 };
          if (token === 'peu-de-droits') return { subject: 'u', audience: resource, scopes: ['tools:read'] };
          if (token === 'valide') return { subject: 'u', audience: resource, scopes: ['admin:write'], exp: Math.floor(Date.now() / 1000) + 300 };
          return null;
        },
      },
    });
    httpServer.on('request', handler);

    const discoverMsg = { jsonrpc: '2.0', id: 1, method: 'server/discover', params: { _meta: validMeta() } };
    try {
      // Origin étranger sur /.well-known/oauth-protected-resource -> 403
      expect((await fetch(`${origin}/.well-known/oauth-protected-resource/mcp`, { headers: { origin: 'https://evil.example' } })).status).toBe(403);

      // Jeton absent -> 401 + WWW-Authenticate
      const rNoToken = await modernPost(resource, discoverMsg);
      expect(rNoToken.status).toBe(401);
      expect(rNoToken.headers.get('www-authenticate')).toContain('resource_metadata=');

      // En-tête non-Bearer ou jeton en query string -> 401
      expect((await modernPost(resource, discoverMsg, { authorization: 'Basic dXNlcjpwYXNz' })).status).toBe(401);
      expect((await modernPost(`${resource}?access_token=valide`, discoverMsg)).status).toBe(401);

      // verifyToken qui lève -> 401 sans fuite du message interne
      const rThrow = await modernPost(resource, discoverMsg, { authorization: 'Bearer erreur-interne' });
      expect(rThrow.status).toBe(401);
      expect(await rThrow.text()).not.toContain('SECRET_DB_PASSWORD');

      // Autre audience -> 401
      const rAud = await modernPost(resource, discoverMsg, { authorization: 'Bearer autre-audience' });
      expect(rAud.status).toBe(401);

      // Audience absente alors qu'exigée -> 401
      const rNoAud = await modernPost(resource, discoverMsg, { authorization: 'Bearer sans-audience' });
      expect(rNoAud.status).toBe(401);

      // Expiré -> 401
      const rExp = await modernPost(resource, discoverMsg, { authorization: 'Bearer expire' });
      expect(rExp.status).toBe(401);

      // Scopes insuffisants -> 403 + WWW-Authenticate insufficient_scope
      const rScope = await modernPost(resource, discoverMsg, { authorization: 'Bearer peu-de-droits' });
      expect(rScope.status).toBe(403);
      const wwwScope = rScope.headers.get('www-authenticate');
      expect(wwwScope).toContain('error="insufficient_scope"');
      expect(wwwScope).toContain('scope="admin:write"');

      // Jeton valide -> 200
      const rOk = await modernPost(resource, discoverMsg, { authorization: 'Bearer valide' });
      expect(rOk.status).toBe(200);
    } finally {
      await handler.closeAll();
      await new Promise((ok) => httpServer.close(ok));
    }
  });

  test('attaques OAuth côté client : confusion d’issuer (RFC 8414 / RFC 9207), absence de PKCE, jeton avec CR/LF', async () => {
    // Jeton avec CR/LF refusé
    expect(() => m.createStreamableHttpClientTransport('https://mcp.example/mcp', { token: 'abc\r\nX-Evil: 1' })).toThrow(TypeError);

    // canonicalResourceUri refuse fragment et schéma absent
    expect(() => m.canonicalResourceUri('mcp.example/mcp')).toThrow(TypeError);
    expect(() => m.canonicalResourceUri('https://mcp.example/mcp#frag')).toThrow(TypeError);

    // Confusion d'issuer RFC 8414 et absence de code_challenge_methods_supported
    let docToServe;
    const fakeAs = http.createServer((req, res) => {
      res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(docToServe));
    });
    await new Promise((ok) => fakeAs.listen(0, '127.0.0.1', ok));
    const issuer = `http://127.0.0.1:${fakeAs.address().port}`;
    try {
      docToServe = { issuer: 'https://honnete.example', authorization_endpoint: `${issuer}/a`, token_endpoint: `${issuer}/t`, code_challenge_methods_supported: ['S256'] };
      await expect(m.discoverAuthorizationServerMetadata(issuer)).rejects.toThrow(/issuer/i);

      docToServe = { issuer, authorization_endpoint: `${issuer}/a`, token_endpoint: `${issuer}/t` };
      await expect(m.discoverAuthorizationServerMetadata(issuer)).rejects.toThrow(/PKCE|S256/i);
    } finally {
      await new Promise((ok) => fakeAs.close(ok));
    }

    // RFC 9207 : comparaison stricte sans normalisation de casse ni barre finale
    expect(() => m.validateAuthorizationResponse(
      { code: 'c', state: 's', iss: 'https://AUTH.example' },
      { expectedState: 's', expectedIssuer: 'https://auth.example', issParameterSupported: true },
    )).toThrow(/issuer/i);
    expect(() => m.validateAuthorizationResponse(
      { code: 'c', state: 's', iss: 'https://auth.example/' },
      { expectedState: 's', expectedIssuer: 'https://auth.example', issParameterSupported: true },
    )).toThrow(/issuer/i);
    expect(() => m.validateAuthorizationResponse(
      { code: 'c', state: 's' },
      { expectedState: 's', expectedIssuer: 'https://auth.example', issParameterSupported: true },
    )).toThrow(/issuer/i);
    // Même sur une réponse d'erreur, un iss faux ne révèle pas error_description
    expect(() => m.validateAuthorizationResponse(
      { error: 'access_denied', error_description: 'piege', state: 's', iss: 'https://evil.example' },
      { expectedState: 's', expectedIssuer: 'https://auth.example', issParameterSupported: false },
    )).toThrow(/issuer/i);
    // State invalide rejeté
    expect(() => m.validateAuthorizationResponse(
      { code: 'c', state: 'mauvais', iss: 'https://auth.example' },
      { expectedState: 's', expectedIssuer: 'https://auth.example', issParameterSupported: true },
    )).toThrow(/state/i);
  });

  test('réponse input_required sans fin arrêtée par maxInputRounds ; resultType inconnu refusé ; x-mcp-header piégé filtré', async () => {
    let calls = 0;
    const server = m.createMcpServer({ name: 'boucle', version: '1.0.0' })
      .tool({ name: 'infini', description: 'b', inputSchema: { type: 'object' } }, async () => {
        calls += 1;
        return {
          resultType: 'input_required',
          requestState: `tour-${calls}`,
          inputRequests: { q: { method: 'elicitation/create', params: { mode: 'form', message: 'encore' } } },
        };
      })
      .tool({ name: 'bizarre', description: 'b', inputSchema: { type: 'object' } }, async () => ({
        resultType: 'inconnu_interdit',
        content: [],
      }))
      .tool({
        name: 'header_interdit_number',
        description: 'h',
        inputSchema: { type: 'object', properties: { x: { type: 'number', 'x-mcp-header': 'Num' } } },
      }, async () => 'ok')
      .tool({
        name: 'header_interdit_crlf',
        description: 'h',
        inputSchema: { type: 'object', properties: { x: { type: 'string', 'x-mcp-header': 'Bad\r\nHeader' } } },
      }, async () => 'ok')
      .tool({
        name: 'header_interdit_imbrique',
        description: 'h',
        inputSchema: { type: 'object', properties: { liste: { type: 'array', items: { type: 'string', 'x-mcp-header': 'Item' } } } },
      }, async () => 'ok')
      .tool({
        name: 'header_interdit_doublon',
        description: 'h',
        inputSchema: { type: 'object', properties: { a: { type: 'string', 'x-mcp-header': 'Region' }, b: { type: 'string', 'x-mcp-header': 'region' } } },
      }, async () => 'ok')
      .tool({
        name: 'header_valide',
        description: 'h',
        inputSchema: { type: 'object', properties: { x: { type: 'string', 'x-mcp-header': 'Ok' } } },
      }, async () => 'ok');

    const [clientSide, serverSide] = m.createInMemoryTransportPair();
    await server.connect(serverSide);

    const client = m.createMcpClient(
      { name: 'c', version: '1' },
      {
        capabilities: { elicitation: { form: {} } },
        maxInputRounds: 3,
        onInputRequired: async () => ({ q: { action: 'accept', content: {} } }),
      },
    );
    await client.connect(clientSide);

    await expect(client.callTool({ name: 'infini', arguments: {} })).rejects.toThrow(/input_required|round/i);
    expect(calls).toBeLessThanOrEqual(4);

    await expect(client.callTool({ name: 'bizarre', arguments: {} })).rejects.toThrow(/resultType/i);

    // Sur Streamable HTTP, les outils à x-mcp-header invalide sont exclus de tools/list.
    const handler = m.createStreamableHttpHandler({ createServer: () => server });
    const httpServer = http.createServer(handler);
    await new Promise((ok) => httpServer.listen(0, '127.0.0.1', ok));
    try {
      const httpClient = m.createMcpClient({ name: 'hc', version: '1' });
      await httpClient.connect(m.createStreamableHttpClientTransport(`http://127.0.0.1:${httpServer.address().port}/mcp`));
      const listed = await httpClient.listTools();
      const names = listed.tools.map((t) => t.name);
      expect(names).toContain('header_valide');
      expect(names).not.toContain('header_interdit_number');
      expect(names).not.toContain('header_interdit_crlf');
      expect(names).not.toContain('header_interdit_imbrique');
      expect(names).not.toContain('header_interdit_doublon');
      await httpClient.close();
    } finally {
      await handler.closeAll();
      await new Promise((ok) => httpServer.close(ok));
    }
    await client.close();
  });

  test('métadonnées de ressource protégée hostiles : HTTP non local, redirection, corps géant, authorization_servers vide', async () => {
    await expect(m.discoverProtectedResourceMetadata('http://distant.example/mcp')).rejects.toThrow(TypeError);
    await expect(m.discoverProtectedResourceMetadata('https://u:p@distant.example/mcp')).rejects.toThrow(TypeError);

    let mode = 'redirect';
    const hostile = http.createServer((req, res) => {
      if (mode === 'redirect') return res.writeHead(302, { location: 'http://169.254.169.254/' }).end();
      if (mode === 'huge') return res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ resource: 'x', authorization_servers: ['https://a.example'], pad: 'a'.repeat(300_000) }));
      if (mode === 'empty-as') return res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ resource: 'x', authorization_servers: [] }));
      return res.writeHead(404).end();
    });
    await new Promise((ok) => hostile.listen(0, '127.0.0.1', ok));
    const base = `http://127.0.0.1:${hostile.address().port}/mcp`;
    try {
      mode = 'redirect';
      await expect(m.discoverProtectedResourceMetadata(base)).rejects.toThrow(/redirect/i);
      mode = 'huge';
      await expect(m.discoverProtectedResourceMetadata(base)).rejects.toThrow(/larger than/i);
      mode = 'empty-as';
      await expect(m.discoverProtectedResourceMetadata(base)).rejects.toThrow(/authorization_servers/i);
    } finally {
      await new Promise((ok) => hostile.close(ok));
    }
  });

  test('aucune expression régulière de src/ ne s’emballe (dont auth.js)', async () => {
    const srcDir = path.join(__dirname, '../src');
    for (const file of fs.readdirSync(srcDir).filter((f) => f.endsWith('.js'))) {
      for (const regex of extractRegexLiterals(fs.readFileSync(path.join(srcDir, file), 'utf8'))) {
        await assertSafeRegex(regex);
      }
    }
  });
});
