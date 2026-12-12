/* global AbortController, URLSearchParams */
const crypto = require('node:crypto');

/*
 * Autorisation MCP 2026-07-28 (HTTP uniquement) :
 *   - serveur de ressources OAuth 2.1 : publication des métadonnées de ressource protégée (RFC 9728),
 *     refus 401 avec WWW-Authenticate (RFC 6750 / RFC 9728), contrôle d'audience (RFC 8707), d'expiration et
 *     de portée (403 insufficient_scope). La vérification cryptographique du jeton reste chez l'appelant
 *     (fonction verifyToken).
 *   - client OAuth 2.1 : lecture de WWW-Authenticate, découverte des métadonnées de ressource protégée (RFC 9728)
 *     et du serveur d'autorisation (RFC 8414 / OIDC Discovery 1.0 avec contrôle strict d'issuer et de PKCE S256),
 *     PKCE S256 (RFC 7636), URI canonique de ressource (RFC 8707), construction de l'URL d'autorisation (CIMD)
 *     et validation de iss / state sur le retour d'autorisation (RFC 9207).
 *
 * Aucune dépendance, aucune cryptographie maison (uniquement node:crypto : randomBytes, sha256, timingSafeEqual).
 */

const LOOPBACK = new Set(['127.0.0.1', '[::1]', 'localhost']);
const MAX_METADATA_BYTES = 256 * 1024;
const TOKEN_CHAR = /^[\x21-\x7e]+$/;
const hasCtl = (value) => {
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i);
    if (code <= 0x1f || code === 0x7f) return true;
  }
  return false;
};
const isPlainObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);

function checkHttpsOrLoopback(url, label = 'URL') {
  let parsed;
  try {
    parsed = new URL(url);
  } catch {
    throw new TypeError(`${label} must be a valid URL`);
  }
  if (parsed.username || parsed.password) throw new TypeError(`${label} must not contain credentials`);
  if (parsed.hash) throw new TypeError(`${label} must not contain a fragment`);
  if (parsed.protocol === 'http:' && !LOOPBACK.has(parsed.hostname)) {
    throw new TypeError(`${label} must use https:// (http:// only to loopback)`);
  }
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    throw new TypeError(`${label} must use https://`);
  }
  return parsed;
}

/** Normalise et valide l'URI canonique d'un serveur MCP selon RFC 8707 §2 / MCP 2026-07-28. */
function canonicalResourceUri(url) {
  const parsed = checkHttpsOrLoopback(url, 'MCP resource URI');
  let pathname = parsed.pathname;
  if (pathname.length > 1 && pathname.endsWith('/')) pathname = pathname.slice(0, -1);
  if (pathname === '/') pathname = '';
  return `${parsed.origin}${pathname}${parsed.search}`;
}

/** Chemin RFC 9728 des métadonnées de ressource protégée dérivé de l'URI de ressource. */
function protectedResourceMetadataPath(resourceUrl) {
  const parsed = checkHttpsOrLoopback(resourceUrl, 'MCP resource URI');
  const suffix = parsed.pathname === '/' ? '' : parsed.pathname.replace(/\/$/, '');
  return `/.well-known/oauth-protected-resource${suffix}`;
}

/** Construit le document JSON RFC 9728 de métadonnées de ressource protégée. */
function createProtectedResourceMetadata(config) {
  if (!isPlainObject(config)) throw new TypeError('auth config must be an object');
  const resource = canonicalResourceUri(config.resource);
  if (!Array.isArray(config.authorizationServers) || !config.authorizationServers.length) {
    throw new TypeError('auth.authorizationServers must be a non-empty array of URLs');
  }
  const authorizationServers = config.authorizationServers.map((as) => canonicalResourceUri(as));
  const doc = {
    resource,
    authorization_servers: authorizationServers,
    bearer_methods_supported: ['header'],
    ...(Array.isArray(config.scopesSupported) && config.scopesSupported.length ? { scopes_supported: [...config.scopesSupported] } : {}),
    ...(isPlainObject(config.metadata) ? config.metadata : {}),
  };
  return doc;
}

function escapeQuoted(value) {
  return String(value).replace(/\\/g, '\\\\').replace(/"/g, '\\"');
}

/** Formate un en-tête HTTP WWW-Authenticate Bearer conforme à RFC 6750 et RFC 9728. */
function formatWwwAuthenticate({ resourceMetadata, scope, error, errorDescription } = {}) {
  const parts = [];
  if (error && !hasCtl(error)) parts.push(`error="${escapeQuoted(error)}"`);
  if (errorDescription && !hasCtl(errorDescription)) parts.push(`error_description="${escapeQuoted(errorDescription)}"`);
  if (resourceMetadata && !hasCtl(resourceMetadata)) parts.push(`resource_metadata="${escapeQuoted(resourceMetadata)}"`);
  if (scope && !hasCtl(scope)) parts.push(`scope="${escapeQuoted(scope)}"`);
  return parts.length ? `Bearer ${parts.join(', ')}` : 'Bearer';
}

/** Parse un en-tête WWW-Authenticate (extrait le défi Bearer et ses paramètres sans regex complexe). */
function parseWwwAuthenticate(header) {
  if (typeof header !== 'string' || !header.trim()) return null;
  const text = header.trim();
  const lower = text.toLowerCase();
  let idx = -1;
  let searchFrom = 0;
  while (searchFrom < lower.length) {
    const found = lower.indexOf('bearer', searchFrom);
    if (found === -1) break;
    const beforeOk = found === 0 || text[found - 1] === ' ' || text[found - 1] === '\t' || text[found - 1] === ',';
    const after = found + 6;
    const afterOk = after === text.length || text[after] === ' ' || text[after] === '\t' || text[after] === ',';
    if (beforeOk && afterOk) {
      idx = found;
      break;
    }
    searchFrom = found + 6;
  }
  if (idx === -1) return null;
  let pos = idx + 6;
  const params = {};
  const len = text.length;
  while (pos < len) {
    while (pos < len && (text[pos] === ' ' || text[pos] === '\t' || text[pos] === ',')) pos += 1;
    if (pos >= len) break;
    const keyStart = pos;
    while (pos < len && text[pos] !== '=' && text[pos] !== ' ' && text[pos] !== '\t' && text[pos] !== ',') pos += 1;
    const key = text.slice(keyStart, pos).toLowerCase();
    while (pos < len && (text[pos] === ' ' || text[pos] === '\t')) pos += 1;
    if (pos >= len || text[pos] !== '=') break;
    pos += 1;
    while (pos < len && (text[pos] === ' ' || text[pos] === '\t')) pos += 1;
    let value = '';
    if (pos < len && text[pos] === '"') {
      pos += 1;
      while (pos < len && text[pos] !== '"') {
        if (text[pos] === '\\' && pos + 1 < len) {
          pos += 1;
          value += text[pos];
        } else {
          value += text[pos];
        }
        pos += 1;
      }
      if (pos < len && text[pos] === '"') pos += 1;
    } else {
      const valStart = pos;
      while (pos < len && text[pos] !== ',' && text[pos] !== ' ' && text[pos] !== '\t') pos += 1;
      value = text.slice(valStart, pos);
    }
    if (key) params[key] = value;
  }
  return {
    scheme: 'Bearer',
    params,
    resourceMetadata: params.resource_metadata,
    scope: params.scope,
    error: params.error,
    errorDescription: params.error_description,
  };
}

async function fetchJsonLimited(url, { fetch: fetchFn = globalThis.fetch, timeoutMs = 10_000, maxBytes = MAX_METADATA_BYTES } = {}) {
  const checked = checkHttpsOrLoopback(url, 'Metadata URL');
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  timer.unref?.();
  try {
    const response = await fetchFn(checked, {
      method: 'GET',
      headers: { accept: 'application/json' },
      redirect: 'manual',
      signal: controller.signal,
    });
    if (response.status >= 300 && response.status < 400) {
      response.body?.cancel().catch(() => {});
      throw new Error(`Metadata endpoint redirected (${response.status})`);
    }
    if (response.status === 404) {
      response.body?.cancel().catch(() => {});
      return null;
    }
    if (!response.ok) {
      response.body?.cancel().catch(() => {});
      throw new Error(`HTTP ${response.status} fetching metadata`);
    }
    const reader = response.body?.getReader();
    const chunks = [];
    let size = 0;
    if (reader) {
      try {
        for (;;) {
          const { value, done } = await reader.read();
          if (done) break;
          size += value.byteLength;
          if (size > maxBytes) throw new Error(`Metadata response larger than ${maxBytes} bytes`);
          chunks.push(value);
        }
      } finally {
        reader.cancel().catch(() => {});
      }
    }
    const text = Buffer.concat(chunks).toString('utf8');
    let parsed;
    try {
      parsed = JSON.parse(text);
    } catch {
      throw new Error('Invalid JSON in metadata response');
    }
    if (!isPlainObject(parsed)) throw new Error('Metadata document must be a JSON object');
    return parsed;
  } finally {
    clearTimeout(timer);
  }
}

/** La ressource annoncée couvre-t-elle le serveur : même origine, et son chemin est celui du serveur ou un parent. */
function resourceCovers(resource, server) {
  if (resource.origin !== server.origin || resource.search) return false;
  // Sans expression régulière : les barres finales sont retirées une à une.
  const trim = (pathname) => {
    let end = pathname.length;
    while (end > 0 && pathname[end - 1] === '/') end -= 1;
    return pathname.slice(0, end);
  };
  const base = trim(resource.pathname);
  const path = trim(server.pathname);
  return path === base || path.startsWith(`${base}/`);
}

/**
 * Découvre les métadonnées de ressource protégée d'un serveur MCP (RFC 9728 / MCP 2026-07-28) :
 * 1) URL `resource_metadata` issue de l'en-tête `WWW-Authenticate` si présent ;
 * 2) sinon sondage `/.well-known/oauth-protected-resource<chemin>` puis `/.well-known/oauth-protected-resource`.
 */
async function discoverProtectedResourceMetadata(serverUrl, options = {}) {
  const parsed = checkHttpsOrLoopback(serverUrl, 'MCP server URL');
  const candidates = [];
  if (options.resourceMetadataUrl) {
    candidates.push(options.resourceMetadataUrl);
  } else if (options.wwwAuthenticate) {
    const challenge = parseWwwAuthenticate(options.wwwAuthenticate);
    if (challenge?.resourceMetadata) {
      // Cette adresse est dictée par le serveur MCP : elle reste sur son origine (RFC 9728 §3 la forme sur l'hôte de
      // la ressource). Sinon un serveur malveillant ferait lire au client une adresse de son réseau ou de sa machine.
      const target = checkHttpsOrLoopback(challenge.resourceMetadata, 'resource_metadata');
      if (target.origin !== parsed.origin) throw new Error('resource_metadata must be on the MCP server origin');
      candidates.push(challenge.resourceMetadata);
    }
  }
  if (!candidates.length) {
    const pathSuffix = parsed.pathname === '/' ? '' : parsed.pathname.replace(/\/$/, '');
    if (pathSuffix) candidates.push(`${parsed.origin}/.well-known/oauth-protected-resource${pathSuffix}`);
    candidates.push(`${parsed.origin}/.well-known/oauth-protected-resource`);
  }
  for (const candidate of candidates) {
    const doc = await fetchJsonLimited(candidate, options);
    if (!doc) continue;
    if (!Array.isArray(doc.authorization_servers) || !doc.authorization_servers.length || !doc.authorization_servers.every((u) => typeof u === 'string')) {
      throw new Error('Protected resource metadata must include non-empty authorization_servers');
    }
    if (doc.resource !== undefined) {
      if (typeof doc.resource !== 'string') throw new Error('Protected resource metadata resource must be a string');
      // RFC 9728 §3.3 : un document qui nomme une autre ressource ne s'utilise pas. Sinon un serveur malveillant
      // ferait demander un jeton pour une autre ressource, que le client lui enverrait ensuite.
      if (!resourceCovers(checkHttpsOrLoopback(doc.resource, 'Protected resource metadata resource'), parsed)) {
        throw new Error('Protected resource metadata resource does not match the MCP server URL');
      }
    }
    for (const asUrl of doc.authorization_servers) checkHttpsOrLoopback(asUrl, 'authorization_server');
    return doc;
  }
  throw new Error('Protected resource metadata not found');
}

/**
 * Découvre les métadonnées d'un serveur d'autorisation OAuth 2.1 (RFC 8414 et OpenID Connect Discovery 1.0)
 * dans l'ordre imposé par MCP 2026-07-28. Vérifie l'égalité stricte d'`issuer` et la prise en charge de PKCE S256.
 */
async function discoverAuthorizationServerMetadata(issuerUrl, options = {}) {
  if (typeof issuerUrl !== 'string' || !issuerUrl) throw new TypeError('issuerUrl must be a string');
  const parsed = checkHttpsOrLoopback(issuerUrl, 'Authorization server issuer');
  const rawPath = parsed.pathname === '/' ? '' : parsed.pathname.replace(/\/$/, '');
  const candidates = rawPath
    ? [
        `${parsed.origin}/.well-known/oauth-authorization-server${rawPath}`,
        `${parsed.origin}/.well-known/openid-configuration${rawPath}`,
        `${parsed.origin}${rawPath}/.well-known/openid-configuration`,
      ]
    : [
        `${parsed.origin}/.well-known/oauth-authorization-server`,
        `${parsed.origin}/.well-known/openid-configuration`,
      ];
  for (const candidate of candidates) {
    const doc = await fetchJsonLimited(candidate, options);
    if (!doc) continue;
    // RFC 8414 §3.3 / OIDC §4.3 : l'issuer du document doit être strictement identique à l'issuer demandé.
    if (doc.issuer !== issuerUrl) {
      // Le message ne recopie pas la réponse reçue : elle peut venir d'un service que l'appelant ne devait pas lire.
      throw new Error(`Authorization server metadata issuer mismatch (expected "${issuerUrl}")`);
    }
    // MCP 2026-07-28 Security Considerations : refuser tout serveur qui n'annonce pas PKCE S256.
    if (!Array.isArray(doc.code_challenge_methods_supported) || !doc.code_challenge_methods_supported.includes('S256')) {
      throw new Error('Authorization server does not advertise PKCE S256 support');
    }
    return doc;
  }
  throw new Error('Authorization server metadata not found');
}

/** Génère une paire PKCE S256 (RFC 7636 / OAuth 2.1) avec node:crypto. */
function createPkceChallenge() {
  const codeVerifier = crypto.randomBytes(32).toString('base64url');
  const codeChallenge = crypto.createHash('sha256').update(codeVerifier).digest('base64url');
  return { codeVerifier, codeChallenge, codeChallengeMethod: 'S256' };
}

/** Construit l'URL de demande d'autorisation OAuth 2.1 avec PKCE S256 et le paramètre `resource` (RFC 8707). */
function buildAuthorizationUrl({ authorizationEndpoint, clientId, redirectUri, resource, codeChallenge, state, scope } = {}) {
  const authUrl = checkHttpsOrLoopback(authorizationEndpoint, 'authorizationEndpoint');
  checkHttpsOrLoopback(redirectUri, 'redirectUri');
  if (typeof clientId !== 'string' || !clientId) throw new TypeError('clientId is required');
  if (typeof codeChallenge !== 'string' || !codeChallenge) throw new TypeError('codeChallenge is required');
  if (typeof state !== 'string' || !state) throw new TypeError('state is required');
  const canonical = canonicalResourceUri(resource);
  const url = new URL(authUrl.href);
  url.searchParams.set('response_type', 'code');
  url.searchParams.set('client_id', clientId);
  url.searchParams.set('redirect_uri', redirectUri);
  url.searchParams.set('code_challenge', codeChallenge);
  url.searchParams.set('code_challenge_method', 'S256');
  url.searchParams.set('resource', canonical);
  url.searchParams.set('state', state);
  if (scope) url.searchParams.set('scope', Array.isArray(scope) ? scope.join(' ') : String(scope));
  return url.href;
}

function equalStringsConstantTime(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string') return false;
  const ba = Buffer.from(a, 'utf8');
  const bb = Buffer.from(b, 'utf8');
  if (ba.length !== bb.length) return false;
  return crypto.timingSafeEqual(ba, bb);
}

/**
 * Valide le retour d'autorisation OAuth 2.1 selon RFC 9207 §2.4 (comparaison stricte de `iss` sans normalisation)
 * et vérifie `state` en temps constant.
 */
function validateAuthorizationResponse(responseParams, { expectedState, expectedIssuer, issParameterSupported = false } = {}) {
  let params;
  if (responseParams instanceof URLSearchParams) {
    params = Object.fromEntries(responseParams.entries());
  } else if (typeof responseParams === 'string') {
    const parsed = new URL(responseParams);
    params = Object.fromEntries(parsed.searchParams.entries());
  } else if (isPlainObject(responseParams)) {
    params = responseParams;
  } else {
    throw new TypeError('responseParams must be an object, URL string, or URLSearchParams');
  }
  if (typeof expectedIssuer !== 'string' || !expectedIssuer) throw new TypeError('expectedIssuer is required');
  if (typeof expectedState !== 'string' || !expectedState) throw new TypeError('expectedState is required');

  // RFC 9207 §2.4 : contrôle d'issuer AVANT toute interprétation de `code` ou `error`.
  const hasIss = Object.hasOwn(params, 'iss') && params.iss !== undefined;
  if (issParameterSupported && !hasIss) {
    throw new Error('Missing iss parameter in authorization response (RFC 9207 issuer validation failed)');
  }
  if (hasIss && params.iss !== expectedIssuer) {
    throw new Error('Authorization response issuer mismatch (RFC 9207)');
  }
  if (!equalStringsConstantTime(params.state, expectedState)) {
    throw new Error('Authorization response state mismatch');
  }
  if (params.error) {
    throw new Error(`Authorization error: ${String(params.error).slice(0, 100)}`);
  }
  if (typeof params.code !== 'string' || !params.code) {
    throw new Error('Missing authorization code');
  }
  return { code: params.code, state: params.state, ...(hasIss ? { iss: params.iss } : {}) };
}

function normalizeAudience(value) {
  try {
    return canonicalResourceUri(value);
  } catch {
    return String(value);
  }
}

function normalizeScopes(authResult) {
  if (Array.isArray(authResult?.scopes)) return new Set(authResult.scopes.map(String));
  if (typeof authResult?.scope === 'string') return new Set(authResult.scope.split(/\s+/).filter(Boolean));
  return new Set();
}

/** Valide la configuration `auth` côté serveur HTTP et retourne un vérificateur prêt à l'emploi. */
function createHttpAuthGuard(config) {
  if (!isPlainObject(config)) throw new TypeError('auth must be an object');
  if (typeof config.verifyToken !== 'function') throw new TypeError('auth.verifyToken must be a function');
  const metadata = createProtectedResourceMetadata(config);
  const parsedResource = new URL(metadata.resource);
  const metadataPath = protectedResourceMetadataPath(metadata.resource);
  const resourceMetadataUrl = config.resourceMetadataUrl
    ? checkHttpsOrLoopback(config.resourceMetadataUrl, 'auth.resourceMetadataUrl').href
    : `${parsedResource.origin}${metadataPath}`;
  const explicitAudience = config.audience !== undefined;
  const expectedAudiences = (Array.isArray(config.audience) ? config.audience : [config.audience ?? metadata.resource]).map(normalizeAudience);
  const requiredScopes = Array.isArray(config.requiredScopes) ? config.requiredScopes.map(String) : [];

  function matchesMetadataPath(reqUrl) {
    let pathname;
    try {
      pathname = new URL(reqUrl || '/', 'http://localhost').pathname;
    } catch {
      return false;
    }
    return pathname === metadataPath || pathname === '/.well-known/oauth-protected-resource';
  }

  async function authenticate(req) {
    const scopeHint = requiredScopes.length ? requiredScopes.join(' ') : undefined;
    const reject401 = (error, errorDescription) => ({
      ok: false,
      status: 401,
      wwwAuthenticate: formatWwwAuthenticate({ resourceMetadata: resourceMetadataUrl, scope: scopeHint, error, errorDescription }),
      message: errorDescription || 'Unauthorized',
    });

    // OAuth 2.1 §5.2 : refuser un jeton passé dans la chaîne de requête.
    try {
      const parsed = new URL(req.url || '/', 'http://localhost');
      if (parsed.searchParams.has('access_token')) {
        return reject401('invalid_request', 'Access token must not be sent in query string');
      }
    } catch {
      // url invalide traitée plus bas
    }

    const header = req.headers?.authorization;
    if (typeof header !== 'string') return reject401();
    const parts = header.trim().split(' ');
    if (parts.length !== 2 || parts[0].toLowerCase() !== 'bearer' || !parts[1] || !TOKEN_CHAR.test(parts[1])) {
      return reject401('invalid_token', 'Bearer token required');
    }
    const token = parts[1];

    let result;
    try {
      result = await config.verifyToken(token, req);
    } catch {
      return reject401('invalid_token', 'Invalid access token');
    }
    if (!result || typeof result !== 'object') {
      return reject401('invalid_token', 'Invalid access token');
    }

    // Contrôle d'expiration (exp en secondes Unix ou expiresAt en ms / Date).
    const now = Date.now();
    if (result.exp !== undefined) {
      if (typeof result.exp !== 'number' || !Number.isFinite(result.exp) || result.exp * 1000 <= now) {
        return reject401('invalid_token', 'Token expired');
      }
    }
    if (result.expiresAt !== undefined) {
      const ts = result.expiresAt instanceof Date ? result.expiresAt.getTime() : Number(result.expiresAt);
      if (!Number.isFinite(ts) || ts <= now) {
        return reject401('invalid_token', 'Token expired');
      }
    }

    // Contrôle d'audience (obligatoire si auth.audience est fourni ou si le jeton porte aud / audience).
    const tokenAud = result.audience !== undefined ? result.audience : result.aud;
    if (explicitAudience || tokenAud !== undefined) {
      const list = Array.isArray(tokenAud) ? tokenAud : tokenAud !== undefined ? [tokenAud] : [];
      const matched = list.some((a) => expectedAudiences.includes(normalizeAudience(a)));
      if (!matched) {
        return reject401('invalid_token', 'Invalid token audience');
      }
    }

    // Contrôle des scopes (403 Forbidden + insufficient_scope selon RFC 6750 §3.1).
    const needed = Array.isArray(result.requiredScopes) ? result.requiredScopes.map(String) : requiredScopes;
    if (result.insufficientScope || needed.length) {
      const granted = normalizeScopes(result);
      const missing = needed.filter((s) => !granted.has(s));
      if (result.insufficientScope || missing.length) {
        return {
          ok: false,
          status: 403,
          wwwAuthenticate: formatWwwAuthenticate({
            resourceMetadata: resourceMetadataUrl,
            scope: (needed.length ? needed : missing).join(' ') || undefined,
            error: 'insufficient_scope',
            errorDescription: 'Insufficient scope',
          }),
          message: 'Forbidden: insufficient scope',
        };
      }
    }

    return { ok: true, auth: result };
  }

  return { metadata, metadataPath, resourceMetadataUrl, matchesMetadataPath, authenticate };
}

module.exports = {
  canonicalResourceUri,
  protectedResourceMetadataPath,
  createProtectedResourceMetadata,
  formatWwwAuthenticate,
  parseWwwAuthenticate,
  discoverProtectedResourceMetadata,
  discoverAuthorizationServerMetadata,
  createPkceChallenge,
  buildAuthorizationUrl,
  validateAuthorizationResponse,
  createHttpAuthGuard,
};
