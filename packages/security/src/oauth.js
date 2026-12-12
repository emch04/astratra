const { URLSearchParams } = require('node:url');
const { createHash, createHmac, randomBytes, timingSafeEqual } = require('node:crypto');
const { signJwt, verifyJwt } = require('./jwt');
const { createRateLimit, ipKey, requestIp } = require('./rateLimit');
const { createOAuthClientMetadataReader } = require('./oauthClientMetadata');
const { parseOAuthUrl, isLoopbackOAuthUrl, isRedirectUri, metadataUrl, displayName } = require('./oauthUrls');

const ID = /^[A-Za-z0-9_-]{43}$/;
const VERIFIER = /^[A-Za-z0-9._~-]{43,128}$/;
const CHALLENGE = /^[A-Za-z0-9_-]{42}[AEIMQUYcgkosw048]$/;
const SCOPE = /^[\x21\x23-\x5b\x5d-\x7e]{1,128}$/;
// RFC 6749, annexe A.5 : state = 1*VSCHAR. Rien d'autre n'entre dans le magasin ni dans l'adresse de retour.
const STATE = /^[\x20-\x7e]+$/;
const nonce = () => randomBytes(32).toString('base64url');
const digest = (value) => createHash('sha256').update(value, 'utf8').digest('base64url');

function equal(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string') return false;
  const left = Buffer.from(a);
  const right = Buffer.from(b);
  return left.length === right.length && timingSafeEqual(left, right);
}

function param(object, key, max = 2048) {
  const value = Object.hasOwn(object, key) ? object[key] : undefined;
  return typeof value === 'string' && value.length && value.length <= max ? value : '';
}

function uniqueParameters(values) {
  const result = Object.create(null);
  for (const [key, value] of values) {
    if (Object.hasOwn(result, key)) return null;
    result[key] = value;
  }
  return result;
}

const noStore = (res) => res.set({
  'Cache-Control': 'no-store', Pragma: 'no-cache', 'Referrer-Policy': 'no-referrer',
  'X-Frame-Options': 'DENY'
});
const fail = (res, error, status = 400) => noStore(res).status(status).json({ error });

function redirect(res, row, fields) {
  // On conserve les octets du retour enregistré, y compris les paramètres de l'application.
  const separator = row.redirectUri.includes('?') ? '&' : '?';
  const query = new URLSearchParams({ ...fields, state: row.state, iss: row.issuer });
  return noStore(res).status(303).set('Location', row.redirectUri + separator + query).end();
}

function createOAuthAuthorizationServer({
  issuer, resources, store, secret, identify, renderConsent, readClient = createOAuthClientMetadataReader(),
  revocationStore, rateLimitStore, rateLimit = 60, now = Date.now,
  consentTtl = 300, codeTtl = 120, accessTtl = 300, grantTtl = 30 * 86_400, maxGrantsPerSubject = 50
} = {}) {
  const issuerUrl = parseOAuthUrl(issuer);
  if (!issuerUrl || issuer.includes('?') || (issuerUrl.protocol !== 'https:' && !isLoopbackOAuthUrl(issuerUrl))
    || !/^(?:\/[A-Za-z0-9._~-]+)*\/?$/.test(issuerUrl.pathname)
    || (issuerUrl.href !== issuer && issuerUrl.href !== issuer + '/')
    || /(?:^|\/)\.{1,2}(?:\/|$)/.test(issuer)) throw new TypeError('Émetteur OAuth invalide.');
  if (!Buffer.isBuffer(secret) || secret.length < 32) throw new TypeError('Le secret OAuth doit contenir au moins 32 octets.');
  if (!['insert', 'read', 'replace', 'listActive'].every((name) => typeof store?.[name] === 'function')
    || typeof identify !== 'function' || typeof renderConsent !== 'function' || typeof readClient !== 'function') {
    throw new TypeError('Magasin, identification, rendu et lecture de client OAuth requis.');
  }
  for (const [value, max] of [[consentTtl, 900], [codeTtl, 600], [accessTtl, 3600], [grantTtl, 90 * 86_400], [rateLimit, 10_000], [maxGrantsPerSubject, 1000]]) {
    if (!Number.isSafeInteger(value) || value < 1 || value > max) throw new RangeError('Durée ou limite OAuth invalide.');
  }
  const audiences = new Map(Object.entries(resources || {}));
  if (audiences.size < 1) throw new TypeError('Une ressource OAuth au moins est requise.');
  for (const [audience, scopes] of audiences) {
    const url = parseOAuthUrl(audience);
    if (!url || (url.protocol !== 'https:' && !isLoopbackOAuthUrl(url))
      || !Array.isArray(scopes) || scopes.some((scope) => typeof scope !== 'string' || !SCOPE.test(scope))) {
      throw new TypeError('Ressource ou portée OAuth invalide.');
    }
    audiences.set(audience, [...new Set(scopes)]);
  }

  const prefix = issuerUrl.pathname.replace(/\/$/, '');
  const endpoint = (suffix) => prefix + suffix;
  const metadataPath = '/.well-known/oauth-authorization-server' + prefix;
  const metadata = {
    issuer,
    authorization_endpoint: issuerUrl.origin + endpoint('/authorize'),
    token_endpoint: issuerUrl.origin + endpoint('/token'),
    revocation_endpoint: issuerUrl.origin + endpoint('/revoke'),
    response_types_supported: ['code'],
    response_modes_supported: ['query'],
    grant_types_supported: ['authorization_code', 'refresh_token'],
    token_endpoint_auth_methods_supported: ['none'],
    revocation_endpoint_auth_methods_supported: ['none'],
    code_challenge_methods_supported: ['S256'],
    authorization_response_iss_parameter_supported: true,
    client_id_metadata_document_supported: true,
    scopes_supported: [...new Set([...audiences.values()].flat())]
  };

  // Les clés d'usage sont dérivées par HMAC avec des domaines distincts et propres à l'émetteur.
  const key = (purpose) => createHmac('sha256', secret).update(JSON.stringify(['oauth', issuer, purpose])).digest();
  const accessKey = key('access');
  const refreshKey = key('refresh');
  const browserKey = key('browser');
  const browserMac = (...values) => createHmac('sha256', browserKey).update(JSON.stringify(values)).digest('base64url');
  const bindingOf = (user) => browserMac('session', user.subject, user.sessionId);
  const grantCsrf = (user, slot) => browserMac('grants', user.subject, user.sessionId, slot);

  // Une autorisation retirée ne sert plus à rien : elle expire aussitôt, la purge du magasin lui reprend sa place.
  const revoked = (time) => ({ stage: 'revoked', expiresAt: time });

  const validClientId = (id) => Boolean(metadataUrl(id)) && id !== issuer && !audiences.has(id);

  async function identity(req) {
    const user = await identify(req);
    return user && param(user, 'subject', 512) && param(user, 'sessionId', 512)
      ? { subject: user.subject, sessionId: user.sessionId } : null;
  }

  async function transition(id, action) {
    if (!ID.test(id)) return null;
    for (let attempt = 0; attempt < 12; attempt += 1) {
      const row = await store.read(id);
      const time = now();
      if (!row || row.issuer !== issuer || row.expiresAt <= time) return null;
      const change = action(row, time);
      if (!change) return null;
      if (!change.update) return change.value;
      const next = { ...row, ...change.update, version: row.version + 1 };
      if (await store.replace(next, row.version)) return change.value ?? true;
    }
    throw new Error('Trop de transitions OAuth concurrentes.');
  }

  function buildTokens(row, time, generation, expiresAt, scopes) {
    const iat = Math.floor(time / 1000);
    const exp = Math.min(iat + accessTtl, Math.floor(expiresAt / 1000));
    const claims = { iss: issuer, sub: row.subject, aud: row.resource, client_id: row.clientId, gid: row.id, iat };
    return {
      access_token: signJwt({ ...claims, exp, scope: scopes.join(' '), jti: nonce() }, accessKey, { header: { typ: 'at+jwt' } }),
      refresh_token: signJwt({ ...claims, exp: Math.floor(expiresAt / 1000), generation }, refreshKey, { header: { typ: 'rt+jwt' } }),
      token_type: 'Bearer',
      expires_in: exp - iat,
      scope: scopes.join(' ')
    };
  }

  function readJwt(token, keyMaterial, typ, audience) {
    try {
      const { header, payload } = verifyJwt(token, keyMaterial, {
        algorithms: ['HS256'], issuer, audience, complete: true, clockTimestamp: Math.floor(now() / 1000)
      });
      if (header.typ !== typ || !Number.isSafeInteger(payload.exp) || !Number.isSafeInteger(payload.iat)
        || !ID.test(payload.gid) || !audiences.has(payload.aud)) return null;
      return payload;
    } catch {
      return null;
    }
  }

  function verifyToken(audience, { requiredScopes = [] } = {}) {
    if (!audiences.has(audience) || !Array.isArray(requiredScopes)
      || requiredScopes.some((scope) => !audiences.get(audience).includes(scope))) throw new TypeError('Audience ou portée OAuth inconnue.');
    const required = [...requiredScopes];
    return async (token) => {
      const claims = readJwt(token, accessKey, 'at+jwt', audience);
      if (!claims || typeof claims.scope !== 'string' || !ID.test(claims.jti)) return null;
      const scopes = claims.scope ? claims.scope.split(' ') : [];
      if (!required.every((scope) => scopes.includes(scope))) return null;
      const row = await store.read(claims.gid);
      if (!row || row.issuer !== issuer || row.stage !== 'active' || row.expiresAt <= now()
        || row.resource !== audience || row.subject !== claims.sub || row.clientId !== claims.client_id
        || !scopes.every((scope) => row.scopes.includes(scope))) return null;
      if (revocationStore && (await revocationStore.isRevoked(claims.jti)
        || await revocationStore.isRevokedForUser?.(claims.sub, claims.iat))) return null;
      return { subject: claims.sub, issuer, audience, exp: claims.exp, scopes, clientId: claims.client_id };
    };
  }

  async function authorize(req, res) {
    const user = await identity(req);
    if (!user) return fail(res, 'login_required', 401);
    const input = uniqueParameters(new URLSearchParams(req.originalUrl.split('?').slice(1).join('?')));
    if (!input) return fail(res, 'invalid_request');
    const clientId = param(input, 'client_id');
    const redirectUri = param(input, 'redirect_uri');
    const state = param(input, 'state', 1024);
    if (!validClientId(clientId) || !STATE.test(state) || !isRedirectUri(redirectUri)) return fail(res, 'invalid_request');
    let client;
    try {
      client = await readClient(clientId);
    } catch {
      return fail(res, 'invalid_client');
    }
    if (client?.clientId !== clientId || !Array.isArray(client.redirectUris) || !client.redirectUris.includes(redirectUri)) return fail(res, 'invalid_request');
    const reply = (error) => redirect(res, { issuer, redirectUri, state }, { error });
    if (param(input, 'response_type') !== 'code') return reply('unsupported_response_type');
    const challenge = param(input, 'code_challenge', 43);
    if (param(input, 'code_challenge_method') !== 'S256' || !CHALLENGE.test(challenge)) return reply('invalid_request');
    const resource = param(input, 'resource');
    if (!audiences.has(resource)) return reply('invalid_target');
    const scope = param(input, 'scope');
    if (Object.hasOwn(input, 'scope') && !scope) return reply('invalid_scope');
    const scopes = scope ? [...new Set(scope.split(' '))] : [];
    if (!scopes.every((item) => audiences.get(resource).includes(item))) return reply('invalid_scope');
    const id = nonce();
    const csrfToken = nonce();
    const row = {
      id, version: 0, issuer, subject: user.subject, clientId, redirectUri, challenge, resource, scopes,
      stage: 'pending', state, binding: bindingOf(user), csrfHash: digest(csrfToken), expiresAt: now() + consentTtl * 1000
    };
    if (!await store.insert(row)) throw new Error('Identifiant OAuth déjà réservé.');
    noStore(res);
    return renderConsent(req, res, {
      requestId: id, csrfToken, action: endpoint('/authorize'), clientId, clientHostname: new URL(clientId).hostname,
      clientName: displayName(client.clientName), resource, scopes: [...scopes]
    });
  }

  /**
   * Au plus maxGrantsPerSubject autorisations en cours par personne : au-delà, les plus anciennes sont retirées (jamais
   * celle qui vient d'être accordée). Sans ce plafond, un seul compte remplit le magasin et prive les autres d'OAuth.
   */
  async function keepNewestGrants(subject, justGranted) {
    const rows = await store.listActive(issuer, subject, now());
    const excess = rows.length - maxGrantsPerSubject;
    if (excess <= 0) return;
    const oldest = rows.filter((row) => row.id !== justGranted)
      .sort((a, b) => (a.grantedAt ?? 0) - (b.grantedAt ?? 0)).slice(0, excess);
    for (const row of oldest) {
      await transition(row.id, (current, time) => current.subject === subject && ['code', 'active'].includes(current.stage)
        ? { update: revoked(time) } : null);
    }
  }

  async function consent(req, res, input) {
    const user = await identity(req);
    if (!user) return fail(res, 'login_required', 401);
    const id = param(input, 'request_id', 43);
    const csrfToken = param(input, 'csrf_token', 43);
    const decision = param(input, 'decision', 5);
    if (!ID.test(csrfToken) || !['allow', 'deny'].includes(decision)) return fail(res, 'invalid_request');
    const result = await transition(id, (row, time) => {
      if (row.stage !== 'pending') return null;
      if (row.subject !== user.subject || !equal(row.binding, bindingOf(user)) || !equal(row.csrfHash, digest(csrfToken))) return null;
      const update = { binding: null, csrfHash: null, state: null };
      if (decision === 'deny') return { update: { ...update, stage: 'denied' }, value: { row, fields: { error: 'access_denied' } } };
      const codeSecret = nonce();
      return {
        update: { ...update, stage: 'code', grantedAt: time, codeHash: digest(codeSecret), expiresAt: time + codeTtl * 1000 },
        value: { row, fields: { code: row.id + '.' + codeSecret } }
      };
    });
    if (result) {
      if (decision === 'allow') await keepNewestGrants(user.subject, id);
      return redirect(res, result.row, result.fields);
    }
    const row = ID.test(id) ? await store.read(id) : null;
    return row?.issuer === issuer && row.stage === 'pending' && row.expiresAt > now()
      ? fail(res, 'access_denied', 403) : fail(res, 'invalid_request');
  }

  async function exchangeCode(input, clientId, resource) {
    const [id, codeSecret, extra] = param(input, 'code', 87).split('.');
    const verifier = param(input, 'code_verifier', 128);
    const uri = param(input, 'redirect_uri');
    if (extra !== undefined || !ID.test(codeSecret || '') || !VERIFIER.test(verifier) || !uri) return null;
    return transition(id, (row, time) => {
      if (row.clientId !== clientId || row.resource !== resource || row.redirectUri !== uri
        || !equal(row.codeHash, digest(codeSecret)) || !equal(row.challenge, digest(verifier))) return null;
      if (row.stage === 'active') return { update: revoked(time), value: { replay: true } };
      if (row.stage !== 'code') return null;
      const expiresAt = time + grantTtl * 1000;
      const tokens = buildTokens(row, time, 0, expiresAt, row.scopes);
      return { update: { stage: 'active', generation: 0, expiresAt }, value: { tokens } };
    });
  }

  async function rotate(input, clientId, resource) {
    const claims = readJwt(param(input, 'refresh_token', 16_384), refreshKey, 'rt+jwt', resource);
    if (!claims || claims.client_id !== clientId || !Number.isSafeInteger(claims.generation) || claims.generation < 0) return null;
    const requested = Object.hasOwn(input, 'scope') ? param(input, 'scope').split(' ') : null;
    return transition(claims.gid, (row, time) => {
      if (row.stage !== 'active' || row.resource !== resource || row.clientId !== clientId || row.subject !== claims.sub
        || claims.generation > row.generation) return null;
      if (claims.generation < row.generation) return { update: revoked(time), value: { replay: true } };
      const scopes = requested ? [...new Set(requested)] : row.scopes;
      if (!scopes.every((scope) => row.scopes.includes(scope))) return { value: { error: 'invalid_scope' } };
      const generation = row.generation + 1;
      const tokens = buildTokens(row, time, generation, row.expiresAt, scopes);
      return { update: { generation }, value: { tokens } };
    });
  }

  async function token(_req, res, input) {
    const type = param(input, 'grant_type');
    if (!type) return fail(res, 'invalid_request');
    if (type !== 'authorization_code' && type !== 'refresh_token') return fail(res, 'unsupported_grant_type');
    const clientId = param(input, 'client_id');
    if (!validClientId(clientId) || Object.hasOwn(input, 'client_secret') || Object.hasOwn(input, 'client_assertion')) {
      return fail(res, 'invalid_client');
    }
    const resource = param(input, 'resource');
    if (!audiences.has(resource)) return fail(res, 'invalid_target');
    const result = type === 'authorization_code' ? await exchangeCode(input, clientId, resource) : await rotate(input, clientId, resource);
    return result?.tokens ? noStore(res).json(result.tokens) : fail(res, result?.error || 'invalid_grant');
  }

  async function revoke(_req, res, input) {
    const clientId = param(input, 'client_id');
    const presented = param(input, 'token', 16_384);
    if (!validClientId(clientId) || Object.hasOwn(input, 'client_secret') || Object.hasOwn(input, 'client_assertion')) return fail(res, 'invalid_client');
    if (!presented) return fail(res, 'invalid_request');
    const claims = readJwt(presented, refreshKey, 'rt+jwt') || readJwt(presented, accessKey, 'at+jwt');
    if (claims?.client_id === clientId) {
      await transition(claims.gid, (row, time) => row.stage === 'active' && row.clientId === clientId
        && row.subject === claims.sub && row.resource === claims.aud ? { update: revoked(time) } : null);
    }
    return noStore(res).status(200).end();
  }

  async function listGrants(req, res) {
    const user = await identity(req);
    if (!user) return fail(res, 'login_required', 401);
    const grants = await store.listActive(issuer, user.subject, now());
    return noStore(res).json({
      csrfToken: grantCsrf(user, Math.floor(now() / 300_000)),
      grants: grants.map(({ id, clientId, resource, scopes, grantedAt, expiresAt }) => ({ id, clientId, resource, scopes, grantedAt, expiresAt }))
    });
  }

  async function removeGrant(req, res, input) {
    const user = await identity(req);
    if (!user) return fail(res, 'login_required', 401);
    const csrf = param(input, 'csrf_token', 43);
    const slot = Math.floor(now() / 300_000);
    if (!equal(csrf, grantCsrf(user, slot)) && !equal(csrf, grantCsrf(user, slot - 1))) return fail(res, 'access_denied', 403);
    const id = param(input, 'grant_id', 43);
    const result = await transition(id, (row, time) => row.subject === user.subject && ['code', 'active'].includes(row.stage)
      ? { update: revoked(time) } : null);
    return result ? noStore(res).status(204).end() : fail(res, 'invalid_request', 404);
  }

  /**
   * Retire toutes les autorisations d'une personne pour cet émetteur (toutes ses sessions, codes pas encore échangés
   * compris) : à appeler quand elle se déconnecte partout ou supprime son compte. Rend le nombre d'autorisations
   * retirées ; chaque retrait passe par la version de la ligne, comme une révocation.
   */
  async function revokeSubject(subject) {
    if (typeof subject !== 'string' || subject.length === 0 || subject.length > 512) throw new TypeError('Sujet OAuth invalide.');
    const rows = await store.listActive(issuer, subject, now());
    let count = 0;
    for (const row of rows) {
      const done = await transition(row.id, (current, time) => current.subject === subject && ['code', 'active'].includes(current.stage)
        ? { update: revoked(time) } : null);
      if (done) count += 1;
    }
    return count;
  }

  function mount(app, express) {
    const limiter = createRateLimit({
      limit: rateLimit, store: rateLimitStore, message: { error: 'too_many_requests' },
      keyGenerator: (req) => issuer + ':oauth:' + ipKey(requestIp(req))
    });
    const bounded = (req, res, next) => {
      noStore(res);
      if (req.originalUrl.length > 8192) return fail(res, 'invalid_request', 414);
      return limiter(req, res, next);
    };
    const parser = express.text({ type: 'application/x-www-form-urlencoded', limit: '24kb', inflate: false });
    const handle = (action) => (req, res, next) => Promise.resolve().then(() => action(req, res)).catch(next);
    const form = (action, { publicClient = false } = {}) => (req, res, next) => {
      if (!req.is('application/x-www-form-urlencoded')) return fail(res, 'invalid_request', 415);
      if (publicClient && req.headers.authorization) {
        res.set('WWW-Authenticate', 'Basic realm="oauth"');
        return fail(res, 'invalid_client', 401);
      }
      return parser(req, res, (error) => {
        if (error) return fail(res, 'invalid_request', error.status === 413 ? 413 : 400);
        const input = typeof req.body === 'string' && uniqueParameters(new URLSearchParams(req.body));
        if (!input) return fail(res, 'invalid_request');
        return Promise.resolve().then(() => action(req, res, input)).catch(next);
      });
    };
    app.get(metadataPath, (_req, res) => res.json(metadata));
    app.get(endpoint('/authorize'), bounded, handle(authorize));
    app.post(endpoint('/authorize'), bounded, form(consent));
    app.post(endpoint('/token'), bounded, form(token, { publicClient: true }));
    app.post(endpoint('/revoke'), bounded, form(revoke, { publicClient: true }));
    app.get(endpoint('/grants'), bounded, handle(listGrants));
    app.post(endpoint('/grants'), bounded, form(removeGrant));
  }
  return { mount, verifyToken, revokeSubject };
}

module.exports = { createOAuthAuthorizationServer };
