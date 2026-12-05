const crypto = require('crypto');

const DEFAULT_CSRF_COOKIE_NAME = 'astratra_csrf';
const DEFAULT_CSRF_HEADER_NAME = 'x-csrf-token';
const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);

/*
 * Les jetons sont tirés d'une réserve de 4 Ko d'octets du générateur sûr (comme le fait randomUUID de Node), au
 * lieu d'un appel à randomBytes par jeton : un seul tirage sert 128 jetons. Chaque octet sert une seule fois et
 * il est effacé aussitôt lu. La réserve se remplit au premier jeton : chaque processus a la sienne.
 */
const TOKEN_BYTES = 32;
const POOL_BYTES = 4096;
let pool = null;
let poolOffset = POOL_BYTES;

const randomToken = () => {
  if (poolOffset + TOKEN_BYTES > POOL_BYTES) {
    pool = crypto.randomFillSync(pool || Buffer.alloc(POOL_BYTES));
    poolOffset = 0;
  }
  const token = pool.toString('hex', poolOffset, poolOffset + TOKEN_BYTES);
  pool.fill(0, poolOffset, poolOffset + TOKEN_BYTES);
  poolOffset += TOKEN_BYTES;
  return token;
};

const sameSiteValue = (sameSite) => {
  const value = sameSite || 'lax';
  const normalized = String(value).toLowerCase();
  if (normalized === 'strict') return 'Strict';
  if (normalized === 'none') return 'None';
  return 'Lax';
};

const secureValue = (options = {}) => {
  if (options.secure !== undefined) return Boolean(options.secure);
  return process.env.NODE_ENV !== 'development';
};

const appendSetCookie = (res, cookie) => {
  const current = typeof res.getHeader === 'function' ? res.getHeader('Set-Cookie') : undefined;
  if (!current) {
    return res.setHeader('Set-Cookie', cookie);
  }
  if (Array.isArray(current)) {
    return res.setHeader('Set-Cookie', [...current, cookie]);
  }
  return res.setHeader('Set-Cookie', [current, cookie]);
};

const parseCookieHeader = (header) => {
  if (!header) return {};
  return String(header).split(';').reduce((cookies, part) => {
    const index = part.indexOf('=');
    if (index === -1) return cookies;
    const name = part.slice(0, index).trim();
    const value = part.slice(index + 1).trim();
    if (name) cookies[name] = value;
    return cookies;
  }, {});
};

const cookieValue = (req, name) => {
  if (req.cookies && req.cookies[name]) return req.cookies[name];
  const headers = req.headers || {};
  const parsed = parseCookieHeader(headers.cookie || headers.Cookie);
  return parsed[name];
};

// A Set-Cookie queued earlier in the SAME response (e.g. by
// createCsrfCookiePrimer running ahead of a route's own createCsrfMiddleware)
// never shows up in req.cookies — that only reflects cookies the client sent
// on THIS request. Without this check, two CSRF-aware middlewares on one
// request/response pair would each mint and queue their own token.
const queuedCookieValue = (res, name) => {
  if (typeof res.getHeader !== 'function') return undefined;
  const current = res.getHeader('Set-Cookie');
  if (!current) return undefined;
  const cookies = Array.isArray(current) ? current : [current];
  for (const cookie of cookies) {
    const [pair] = String(cookie).split(';');
    const index = pair.indexOf('=');
    if (index !== -1 && pair.slice(0, index).trim() === name) {
      return pair.slice(index + 1).trim();
    }
  }
  return undefined;
};

const headerValue = (req, name) => {
  if (typeof req.get === 'function') return req.get(name);
  const headers = req.headers || {};
  return headers[name.toLowerCase()] || headers[name];
};

/**
 * Compares the submitted header with the cookie token in constant time, so
 * response timing never reveals how many leading characters were right.
 * Anything but a non-empty string (a missing or repeated header) is refused.
 */
const tokensMatch = (received, expected) => {
  if (typeof received !== 'string' || typeof expected !== 'string' || expected.length === 0) return false;
  const a = Buffer.from(received, 'utf8');
  const b = Buffer.from(expected, 'utf8');
  return a.length === b.length && crypto.timingSafeEqual(a, b);
};

const setCsrfCookie = (res, token, options = {}) => {
  const parts = [
    `${options.name || DEFAULT_CSRF_COOKIE_NAME}=${token}`,
    `Path=${options.path || '/'}`
  ];
  if (options.domain) {
    parts.push(`Domain=${options.domain}`);
  }
  if (secureValue(options)) {
    parts.push('Secure');
  }
  parts.push(`SameSite=${sameSiteValue(options.sameSite)}`);
  appendSetCookie(res, parts.join('; '));
};

const createCsrfMiddleware = (options = {}) => {
  const cookieName = options.name || DEFAULT_CSRF_COOKIE_NAME;
  const headerName = options.headerName || DEFAULT_CSRF_HEADER_NAME;

  return (req, res, next) => {
    if (options.skip && options.skip(req)) {
      return next();
    }

    let token = cookieValue(req, cookieName) || queuedCookieValue(res, cookieName);
    if (!token) {
      token = randomToken();
      setCsrfCookie(res, token, { ...options, name: cookieName });
    }

    const method = String(req.method || 'GET').toUpperCase();
    if (SAFE_METHODS.has(method)) {
      return next();
    }

    if (!tokensMatch(headerValue(req, headerName), token)) {
      return res.status(403).json({ success: false, message: 'Invalid CSRF token.' });
    }

    return next();
  };
};

/**
 * Issues the CSRF cookie on any safe request (GET/HEAD/OPTIONS) without
 * ever validating a token. Meant to be mounted once, globally, ahead of
 * all routes — so the double-submit cookie exists by the time a client
 * makes its first mutating request, regardless of which routes happen to
 * mount `createCsrfMiddleware` themselves.
 *
 * Without this, a route that only wires `createCsrfMiddleware` on its
 * mutating handlers (POST/PATCH/DELETE) issues the cookie in the SAME
 * response as the request that needed it validated — the client can never
 * have read it in time, so the very first mutating request always fails
 * with "Invalid CSRF token."
 */
const createCsrfCookiePrimer = (options = {}) => {
  const cookieName = options.name || DEFAULT_CSRF_COOKIE_NAME;

  return (req, res, next) => {
    const method = String(req.method || 'GET').toUpperCase();
    if (!SAFE_METHODS.has(method)) {
      return next();
    }
    if (options.skip && options.skip(req)) {
      return next();
    }
    if (!cookieValue(req, cookieName) && !queuedCookieValue(res, cookieName)) {
      const token = randomToken();
      setCsrfCookie(res, token, { ...options, name: cookieName });
    }
    return next();
  };
};

/**
 * Tire un jeton CSRF neuf et le pose, qu'il y en ait déjà un ou non. À appeler quand une session s'ouvre : un jeton
 * posé dans le navigateur avant la connexion (par un sous-domaine voisin, sur un poste partagé) ne doit pas devenir
 * celui de la session. Un cookie du même nom déjà en attente dans cette réponse est remplacé. Rend le jeton.
 */
const rotateCsrfCookie = (res, options = {}) => {
  const cookieName = options.name || DEFAULT_CSRF_COOKIE_NAME;
  const current = typeof res.getHeader === 'function' ? res.getHeader('Set-Cookie') : undefined;
  if (current) {
    const kept = (Array.isArray(current) ? current : [current]).filter((cookie) => {
      const [pair] = String(cookie).split(';');
      const index = pair.indexOf('=');
      return index === -1 || pair.slice(0, index).trim() !== cookieName;
    });
    if (kept.length > 0) res.setHeader('Set-Cookie', kept);
    else if (typeof res.removeHeader === 'function') res.removeHeader('Set-Cookie');
  }
  const token = randomToken();
  setCsrfCookie(res, token, { ...options, name: cookieName });
  return token;
};

module.exports = {
  DEFAULT_CSRF_COOKIE_NAME,
  rotateCsrfCookie,
  createCsrfMiddleware,
  createCsrfCookiePrimer
};
