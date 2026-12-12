const http = require('node:http');
const { URLSearchParams } = require('node:url');
const { Duplex } = require('node:stream');
const { randomBytes } = require('node:crypto');
const express = require('../../saas-kit/node_modules/express');
const { newDb } = require('../../store-postgres/node_modules/pg-mem');
const mcp = require('../../mcp/src');
const {
  createOAuthAuthorizationServer, createMemoryOAuthStore, createPostgresOAuthStore, postgresOAuthSchema
} = require('../src');

const issuer = 'https://auth.example.test/agents';
const clientId = 'https://client.example.test/oauth.json';
const redirectUri = 'http://127.0.0.1:41230/retour';
const resource = 'https://service.example.test/mcp';
const other = 'https://autre.example.test/mcp';
const state = 'correlation';
const identities = {
  titulaire: { subject: 'utilisateur-1', sessionId: 'session-1' },
  autre: { subject: 'utilisateur-2', sessionId: 'session-2' },
  nouvelle: { subject: 'utilisateur-1', sessionId: 'session-3' }
};

// Les vraies requêtes et réponses Node traversent Express, sans port réseau.
function appelEnMemoire(app, url, init = {}) {
  const target = new URL(url, issuer);
  const headers = new globalThis.Headers(init.headers);
  headers.set('host', target.host);
  headers.set('connection', 'close');
  if (init.body) headers.set('content-length', String(Buffer.byteLength(init.body)));
  const lines = [`${init.method || 'GET'} ${target.pathname + target.search} HTTP/1.0`];
  for (const [name, value] of headers) lines.push(`${name}: ${value}`);
  const request = lines.join('\r\n') + '\r\n\r\n' + (init.body || '');
  const received = [];
  const server = http.createServer(app);
  const socket = new Duplex({
    read() {},
    write(chunk, _encoding, done) { received.push(Buffer.from(chunk)); done(); }
  });
  return new Promise((resolve, reject) => {
    socket.once('error', reject);
    socket.once('finish', () => {
      const response = Buffer.concat(received).toString();
      const separator = response.indexOf('\r\n\r\n');
      const [statusLine, ...responseLines] = response.slice(0, separator).split('\r\n');
      const status = Number(statusLine.split(' ')[1]);
      const responseHeaders = new globalThis.Headers();
      for (const line of responseLines) {
        const colon = line.indexOf(':');
        responseHeaders.append(line.slice(0, colon), line.slice(colon + 1).trim());
      }
      resolve(new globalThis.Response([204, 304].includes(status) ? null : response.slice(separator + 4), {
        status, headers: responseHeaders
      }));
      socket.destroy();
    });
    server.emit('connection', socket);
    socket.push(Buffer.from(request));
  });
}

function installer(store = createMemoryOAuthStore(), options = {}) {
  const app = express();
  const pkce = mcp.createPkceChallenge();
  const readClient = jest.fn(async () => ({ clientId, redirectUris: [redirectUri] }));
  const oauth = createOAuthAuthorizationServer({
    issuer, resources: { [resource]: ['outils:lire'], [other]: ['outils:lire'] },
    secret: randomBytes(32), store, readClient,
    identify: (req) => identities[req.get('x-session')],
    renderConsent: (_req, res, view) => res.json(view),
    ...options
  });
  oauth.mount(app, express);
  const mcpHandler = mcp.createStreamableHttpHandler({
    createServer: () => {
      const server = mcp.createMcpServer({ name: 'essai', version: '1' });
      server.tool({
        name: 'identite',
        description: 'Identité vérifiée de la personne',
        inputSchema: { type: 'object' }
      }, async (_args, { auth }) => auth.subject);
      return server;
    },
    auth: { resource, authorizationServers: [issuer], requiredScopes: ['outils:lire'], verifyToken: oauth.verifyToken(resource) }
  });
  app.use(mcpHandler);
  const get = (url, session = 'titulaire') => appelEnMemoire(app, url, { headers: { 'x-session': session } });
  const post = (url, fields, session = 'titulaire') => appelEnMemoire(app, url, {
    method: 'POST', headers: { 'x-session': session, 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams(fields).toString()
  });
  const authUrl = (muter = () => {}) => {
    const url = new URL(mcp.buildAuthorizationUrl({
      authorizationEndpoint: issuer + '/authorize', clientId, redirectUri, resource,
      codeChallenge: pkce.codeChallenge, state, scope: ['outils:lire']
    }));
    muter(url.searchParams);
    return url;
  };
  const decision = (view, changes = {}, session) => post(issuer + '/authorize', {
    request_id: view.requestId, csrf_token: view.csrfToken, decision: 'allow', ...changes
  }, session);
  const code = async () => {
    const view = await (await get(authUrl())).json();
    const response = await decision(view);
    return mcp.validateAuthorizationResponse(response.headers.get('location'), {
      expectedState: state, expectedIssuer: issuer, issParameterSupported: true
    }).code;
  };
  const exchange = (authorizationCode, changes = {}) => post(issuer + '/token', {
    grant_type: 'authorization_code', client_id: clientId, code: authorizationCode, redirect_uri: redirectUri,
    code_verifier: pkce.codeVerifier, resource, ...changes
  });
  const refresh = (refreshToken, changes = {}) => post(issuer + '/token', {
    grant_type: 'refresh_token', client_id: clientId, refresh_token: refreshToken, resource, ...changes
  });
  return { app, oauth, readClient, pkce, get, post, authUrl, decision, code, exchange, refresh };
}

test('métadonnées RFC 8414 et parcours Express vers le serveur MCP réel', async () => {
  const s = installer();
  const fetchLocal = (url, init) => appelEnMemoire(s.app, url, init);
  const protectedMetadata = await mcp.discoverProtectedResourceMetadata(resource, { fetch: fetchLocal });
  expect(protectedMetadata).toMatchObject({ resource, authorization_servers: [issuer] });
  const discovery = await mcp.discoverAuthorizationServerMetadata(protectedMetadata.authorization_servers[0], { fetch: fetchLocal });
  expect(discovery).toMatchObject({
    issuer, authorization_endpoint: issuer + '/authorize', token_endpoint: issuer + '/token', code_challenge_methods_supported: ['S256'], client_id_metadata_document_supported: true,
    authorization_response_iss_parameter_supported: true, token_endpoint_auth_methods_supported: ['none']
  });
  const token = await (await s.exchange(await s.code())).json();
  expect(token).toMatchObject({ token_type: 'Bearer', scope: 'outils:lire' });
  const mcpClient = mcp.createMcpClient({ name: 'essai', version: '1' });
  await mcpClient.connect(mcp.createStreamableHttpClientTransport(resource, {
    token: token.access_token, fetch: fetchLocal
  }));
  expect(await mcpClient.listTools()).toMatchObject({ tools: [{ name: 'identite' }] });
  expect(await mcpClient.callTool({ name: 'identite', arguments: {} })).toMatchObject({
    content: [{ type: 'text', text: identities.titulaire.subject }]
  });
  await mcpClient.close();
});

test.each([
  ['PKCE absent', 'code_challenge', null], ['PKCE plain', 'code_challenge_method', 'plain'],
  ['state absent', 'state', null], ['resource inconnue', 'resource', 'https://inconnue.example.test/mcp'],
  ['URI différente', 'redirect_uri', redirectUri + '?autre=1'],
  ['redirection ouverte', 'redirect_uri', 'https://tiers.example.test/'],
  ['type implicite', 'response_type', 'token'], ['portée inconnue', 'scope', 'ecrire']
])('refuse la demande avec %s', async (_label, key, value) => {
  const s = installer();
  const response = await s.get(s.authUrl((p) => value === null ? p.delete(key) : p.set(key, value)));
  if (['redirect_uri', 'state'].includes(key)) {
    expect(response.status).toBe(400);
    expect(response.headers.get('location')).toBeNull();
  } else {
    expect(response.status).toBe(303);
    expect(Object.fromEntries(new URL(response.headers.get('location')).searchParams)).toMatchObject({
      state, iss: issuer, error: expect.any(String)
    });
  }
});

test('exige une identité avant la lecture du document', async () => {
  const s = installer();
  expect((await s.get(s.authUrl(), 'inconnue')).status).toBe(401);
  expect(s.readClient).not.toHaveBeenCalled();
});

test('la décision exige le CSRF et la même session, et ne peut être rendue deux fois', async () => {
  const s = installer();
  const view = await (await s.get(s.authUrl())).json();
  expect((await s.decision(view, { csrf_token: '' })).status).toBe(400);
  expect((await s.decision(view, { csrf_token: randomBytes(32).toString('base64url') })).status).toBe(403);
  expect((await s.decision(view, {}, 'autre')).status).toBe(403);
  expect((await s.decision(view, {}, 'nouvelle')).status).toBe(403);
  expect((await s.decision(view, {}, 'inconnue')).status).toBe(401);
  expect((await s.decision(view)).status).toBe(303);
  expect((await s.decision(view)).status).toBe(400);
});

test('un refus authentifié retourne access_denied, iss et state', async () => {
  const s = installer();
  const view = await (await s.get(s.authUrl())).json();
  const result = await s.decision(view, { decision: 'deny' });
  expect(Object.fromEntries(new URL(result.headers.get('location')).searchParams)).toEqual({ error: 'access_denied', iss: issuer, state });
});

test.each([
  ['PKCE faux', { code_verifier: 'x'.repeat(43) }],
  ['PKCE absent', { code_verifier: '' }],
  ['URI différente', { redirect_uri: redirectUri + '/autre' }],
  ['autre client', { client_id: 'https://autre.example.test/client' }],
  ['autre ressource', { resource: other }]
])('le jeton refuse %s et le bon échange reste possible', async (_label, changes) => {
  const s = installer();
  const code = await s.code();
  expect((await s.exchange(code, changes)).status).toBe(400);
  expect((await s.exchange(code)).status).toBe(200);
});

test('un code réutilisé invalide les accès et rafraîchissements donnés', async () => {
  const s = installer();
  const code = await s.code();
  const result = await s.exchange(code);
  expect(result.headers.get('cache-control')).toBe('no-store');
  const tokens = await result.json();
  expect(await s.oauth.verifyToken(resource)(tokens.access_token)).toMatchObject({ audience: resource, scopes: ['outils:lire'] });
  expect(await s.oauth.verifyToken(other)(tokens.access_token)).toBeNull();
  expect((await s.exchange(code)).status).toBe(400);
  expect(await s.oauth.verifyToken(resource)(tokens.access_token)).toBeNull();
  expect((await s.refresh(tokens.refresh_token)).status).toBe(400);
});

test('rotation et réutilisation concurrente du rafraîchissement', async () => {
  const s = installer();
  const tokens = await (await s.exchange(await s.code())).json();
  const results = await Promise.all([s.refresh(tokens.refresh_token), s.refresh(tokens.refresh_token)]);
  expect(results.map((r) => r.status).sort()).toEqual([200, 400]);
  const suivant = await results.find((r) => r.ok).json();
  expect(suivant.refresh_token).not.toBe(tokens.refresh_token);
  expect(await s.oauth.verifyToken(resource)(suivant.access_token)).toBeNull();
  expect((await s.refresh(suivant.refresh_token)).status).toBe(400);
});

test('expiration du code et du jeton avec une horloge contrôlée', async () => {
  let now = Date.now();
  const s = installer(undefined, { now: () => now });
  const expiredCode = await s.code();
  now += 121_000;
  expect((await s.exchange(expiredCode)).status).toBe(400);
  const tokens = await (await s.exchange(await s.code())).json();
  now += 301_000;
  expect(await s.oauth.verifyToken(resource)(tokens.access_token)).toBeNull();
});

test('révocation RFC 7009 et liste des accords limitée à la personne', async () => {
  const s = installer();
  const tokens = await (await s.exchange(await s.code())).json();
  const grantList = issuer + '/grants';
  const liste = await (await s.get(grantList)).json();
  expect(liste.grants).toHaveLength(1);
  expect((await (await s.get(grantList, 'autre')).json()).grants).toEqual([]);
  expect((await s.post(grantList, { grant_id: liste.grants[0].id })).status).toBe(403);
  expect((await s.post(grantList, { grant_id: liste.grants[0].id, csrf_token: liste.csrfToken })).status).toBe(204);
  expect(await s.oauth.verifyToken(resource)(tokens.access_token)).toBeNull();
  const tokens2 = await (await s.exchange(await s.code())).json();
  const revoke = (id, token) => s.post(issuer + '/revoke', { client_id: id, token });
  expect((await revoke('https://autre.example.test/client', tokens2.refresh_token)).status).toBe(200);
  expect(await s.oauth.verifyToken(resource)(tokens2.access_token)).not.toBeNull();
  expect((await revoke(clientId, tokens2.refresh_token)).status).toBe(200);
  expect((await revoke(clientId, tokens2.refresh_token)).status).toBe(200);
  expect(await s.oauth.verifyToken(resource)(tokens2.access_token)).toBeNull();
});

test('le magasin PostgreSQL partage les transitions entre adaptateurs et purge les accords expirés', async () => {
  const { Pool } = newDb().adapters.createPg();
  const pool = new Pool();
  await pool.query(postgresOAuthSchema());
  const store = createPostgresOAuthStore(pool);
  const second = createPostgresOAuthStore(pool);
  const s = installer(store);
  const code = await s.code();
  const resultats = await Promise.all([s.exchange(code), s.exchange(code)]);
  expect(resultats.map((r) => r.status).sort()).toEqual([200, 400]);
  expect(await s.oauth.verifyToken(resource)((await resultats.find((r) => r.ok).json()).access_token)).toBeNull();
  const another = await s.code();
  expect(await second.read(another.split('.')[0])).toMatchObject({ clientId, issuer, version: 1 });
  // Deux lignes : le code encore valable (expiré dans trois minutes) et l'autorisation révoquée par le code rejoué,
  // qui a expiré à sa révocation.
  expect(await second.purgeExpired(Date.now() + 180_000)).toBe(2);
  expect(await store.read(another.split('.')[0])).toBeNull();
  await pool.end();
});

test('le jeton sans portée est refusé pour un outil qui en exige une', async () => {
  const s = installer();
  const view = await (await s.get(s.authUrl((p) => p.delete('scope')))).json();
  const redirect = await s.decision(view);
  const authorizationCode = new URL(redirect.headers.get('location')).searchParams.get('code');
  const tokens = await (await s.exchange(authorizationCode)).json();
  expect(await s.oauth.verifyToken(resource, { requiredScopes: ['outils:lire'] })(tokens.access_token)).toBeNull();
  const client = mcp.createMcpClient({ name: 'essai', version: '1' }, { legacy: false });
  await expect(client.connect(mcp.createStreamableHttpClientTransport(resource, {
    token: tokens.access_token, fetch: (url, init) => appelEnMemoire(s.app, url, init)
  }))).rejects.toMatchObject({ status: 403 });
  const denied = await s.refresh(tokens.refresh_token, { scope: 'outils:lire' });
  expect(await denied.json()).toEqual({ error: 'invalid_scope' });
});

test('un accord visible avant échange peut être retiré et les doublons sont refusés', async () => {
  const s = installer();
  const authorizationCode = await s.code();
  const { grants, csrfToken } = await (await s.get(issuer + '/grants')).json();
  expect(grants).toHaveLength(1);
  const request = new URLSearchParams([['grant_id', grants[0].id], ['csrf_token', csrfToken], ['grant_id', grants[0].id]]);
  expect((await s.post(issuer + '/grants', request)).status).toBe(400);
  expect((await s.post(issuer + '/grants', { grant_id: grants[0].id, csrf_token: csrfToken }, 'autre')).status).toBe(403);
  expect((await s.post(issuer + '/grants', { grant_id: grants[0].id, csrf_token: csrfToken })).status).toBe(204);
  expect((await s.exchange(authorizationCode)).status).toBe(400);
});

test('le vérificateur isole l’émetteur, le type et les révocations de l’application', async () => {
  const store = createMemoryOAuthStore();
  const secret = randomBytes(32);
  const revocationStore = { isRevoked: jest.fn(async () => false), isRevokedForUser: jest.fn(async () => true) };
  const s = installer(store, { secret });
  const t = await (await s.exchange(await s.code())).json();
  const otherIssuer = installer(store, { secret, issuer: 'https://auth.example.test/autre' });
  expect(await otherIssuer.oauth.verifyToken(resource)(t.access_token)).toBeNull();
  expect(await s.oauth.verifyToken(resource)(t.refresh_token)).toBeNull();
  expect(await installer(store, { secret, revocationStore }).oauth.verifyToken(resource)(t.access_token)).toBeNull();
  expect(revocationStore.isRevokedForUser).toHaveBeenCalledWith(identities.titulaire.subject, expect.any(Number));
});

test('la limitation réseau est appliquée avant la lecture des métadonnées', async () => {
  const s = installer(undefined, { rateLimit: 1 });
  expect((await s.get(s.authUrl())).status).toBe(200);
  expect((await s.get(s.authUrl())).status).toBe(429);
  expect(s.readClient).toHaveBeenCalledTimes(1);
});

test('le magasin mémoire copie les lignes, protège la version et libère la capacité expirée', async () => {
  let now = 0;
  const store = createMemoryOAuthStore({ maxEntries: 1, now: () => now });
  const row = { id: 'a', version: 0, expiresAt: 10, scopes: ['outils:lire'] };
  expect(await store.insert(row)).toBe(true);
  row.scopes.push('ecrire');
  expect((await store.read('a')).scopes).toEqual(['outils:lire']);
  expect(await store.replace({ ...row, version: 99 }, 2)).toBe(false);
  await expect(store.insert({ ...row, id: 'b' })).rejects.toThrow('plein');
  now = 10;
  expect(await store.insert({ ...row, id: 'b', expiresAt: 20 })).toBe(true);
  expect(await store.read('a')).toBeNull();
  expect(() => postgresOAuthSchema({ table: 'nom;invalide' })).toThrow();
});

const testTcp = process.env.OAUTH_TEST_TCP === '1' ? test : test.skip;
testTcp('parcours TCP local sur demande', async () => {
  const s = installer();
  const server = http.createServer(s.app);
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  try {
    const fetchLocal = (url, init) => {
      const { pathname, search } = new URL(url, issuer);
      return globalThis.fetch('http://127.0.0.1:' + server.address().port + pathname + search, { redirect: 'manual', ...init });
    };
    const view = await (await fetchLocal(s.authUrl(), { headers: { 'x-session': 'titulaire' } })).json();
    const post = (url, params) => fetchLocal(url, {
      method: 'POST', headers: { 'x-session': 'titulaire' }, body: new URLSearchParams(params)
    });
    const answer = await post(issuer + '/authorize', { request_id: view.requestId, csrf_token: view.csrfToken, decision: 'allow' });
    const { code } = mcp.validateAuthorizationResponse(answer.headers.get('location'), {
      expectedState: state, expectedIssuer: issuer, issParameterSupported: true
    });
    const pkce = mcp.createPkceChallenge();
    // L'échange négatif TCP précède l'échange avec la paire conservée par le client.
    expect((await post(issuer + '/token', {
      grant_type: 'authorization_code', client_id: clientId, redirect_uri: redirectUri, code, code_verifier: pkce.codeVerifier, resource
    })).status).toBe(400);
    const exchanged = await post(issuer + '/token', {
      grant_type: 'authorization_code', client_id: clientId, redirect_uri: redirectUri, code,
      code_verifier: s.pkce.codeVerifier, resource
    });
    expect(exchanged.status).toBe(200);
    const tokens = await exchanged.json();
    const client = mcp.createMcpClient({ name: 'essai', version: '1' });
    await client.connect(mcp.createStreamableHttpClientTransport(resource, { token: tokens.access_token, fetch: fetchLocal }));
    expect(await client.listTools()).toMatchObject({ tools: [{ name: 'identite' }] });
    await client.close();
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});

// « Se déconnecter partout » ou supprimer son compte : l'application retire d'un coup toutes les autorisations de la
// personne (toutes ses sessions, codes pas encore échangés compris), sans toucher à celles des autres.
const pgReel = process.env.SECURITY_TEST_DATABASE_URL;
const pgReelSur = typeof pgReel === 'string' && /_test(\?|$)/.test(new URL(pgReel).pathname + (new URL(pgReel).search ? '?' : ''));
const magasinsRetrait = [
  ['mémoire', async () => ({ store: createMemoryOAuthStore(), fin: async () => {} })],
  ['PostgreSQL (pg-mem)', async () => {
    const { Pool } = newDb().adapters.createPg();
    const pool = new Pool();
    await pool.query(postgresOAuthSchema());
    return { store: createPostgresOAuthStore(pool), fin: () => pool.end() };
  }],
  ...(pgReelSur ? [['vrai PostgreSQL', async () => {
    const { Pool } = require('../../store-postgres/node_modules/pg');
    const pool = new Pool({ connectionString: pgReel, max: 4 });
    const table = 'oauth_retrait_' + randomBytes(6).toString('hex');
    await pool.query(postgresOAuthSchema({ table }));
    return { store: createPostgresOAuthStore(pool, { table }), fin: async () => { await pool.query('DROP TABLE IF EXISTS "' + table + '"'); await pool.end(); } };
  }]] : [])
];

test.each(magasinsRetrait)('revokeSubject retire toutes les autorisations d’une personne, et seulement les siennes (%s)', async (_nom, ouvrir) => {
  const { store, fin } = await ouvrir();
  try {
    const s = installer(store);
    const codePour = async (session) => {
      const view = await (await s.get(s.authUrl(), session)).json();
      const redirect = await s.decision(view, {}, session);
      return new URL(redirect.headers.get('location')).searchParams.get('code');
    };
    const verifier = s.oauth.verifyToken(resource);
    const premiere = await (await s.exchange(await codePour('titulaire'))).json();
    const autreSession = await (await s.exchange(await codePour('nouvelle'))).json();
    const codeEnAttente = await codePour('titulaire');
    const deBob = await (await s.exchange(await codePour('autre'))).json();
    expect(await verifier(premiere.access_token)).not.toBeNull();
    expect(await verifier(autreSession.access_token)).not.toBeNull();

    expect(await s.oauth.revokeSubject('utilisateur-1')).toBe(3);
    expect(await verifier(premiere.access_token)).toBeNull();
    expect(await verifier(autreSession.access_token)).toBeNull();
    expect((await s.refresh(premiere.refresh_token)).status).toBe(400);
    expect((await s.refresh(autreSession.refresh_token)).status).toBe(400);
    expect((await s.exchange(codeEnAttente)).status).toBe(400);
    expect(await store.listActive(issuer, 'utilisateur-1', Date.now())).toEqual([]);
    expect((await (await s.get(issuer + '/grants')).json()).grants).toEqual([]);

    // Les autorisations d'une autre personne restent, et se rafraîchissent encore.
    expect(await verifier(deBob.access_token)).toMatchObject({ subject: 'utilisateur-2' });
    expect((await s.refresh(deBob.refresh_token)).status).toBe(200);

    // Une seconde fois : rien à retirer. Un sujet invalide est refusé avant tout accès au magasin.
    expect(await s.oauth.revokeSubject('utilisateur-1')).toBe(0);
    expect(await s.oauth.revokeSubject('inconnu')).toBe(0);
    for (const invalide of ['', 42, null, undefined, 'x'.repeat(513)]) {
      await expect(s.oauth.revokeSubject(invalide)).rejects.toThrow(TypeError);
    }
  } finally {
    await fin();
  }
});
