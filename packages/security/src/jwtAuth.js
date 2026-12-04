const { verifyJwt } = require('./jwt');
const { DEFAULT_SESSION_COOKIE_NAME } = require('./cookies');

const DEFAULT_UNAUTHORIZED = {
  success: false,
  message: 'Unauthorized.'
};

const DEFAULT_FORBIDDEN = {
  success: false,
  message: 'Forbidden.'
};

const DEFAULT_ALGORITHMS = ['HS256'];

/**
 * Thrown by the default token extractor when `req.cookies` is `undefined` —
 * meaning `cookieParserMiddleware()` was never mounted ahead of this
 * middleware. That misconfiguration must never be swallowed into a plain
 * 401 (indistinguishable from "no valid session"): it is a wiring bug, not
 * an authentication failure, and otherwise stays silent until someone
 * traces a session that never sticks. See docs/guides/custom-routes-wiring.md.
 */
class AuthConfigurationError extends Error {
  constructor(message) {
    super(message);
    this.name = 'AuthConfigurationError';
  }
}

const defaultExtractToken = (req) => {
  const cookies = req.cookies;
  if (cookies !== undefined) {
    const cookieToken = cookies[DEFAULT_SESSION_COOKIE_NAME] || cookies.token;
    if (cookieToken) return cookieToken;
  }

  const authorization = req.headers && req.headers.authorization;
  if (authorization && authorization.startsWith('Bearer ')) {
    return authorization.slice('Bearer '.length);
  }

  // Only now, having found no token by any means, does an unparsed
  // req.cookies become suspicious rather than merely "no cookie sent" —
  // a mounted parser always leaves at least `{}` behind (see cookies.js),
  // so `undefined` here can only mean the middleware never ran.
  if (cookies === undefined) {
    throw new AuthConfigurationError(
      'createAuthMiddleware: req.cookies is undefined. Mount cookieParserMiddleware() ' +
      '(from @astratra/security) before this middleware so cookie-based sessions can be read — ' +
      'see the "Cookies" section of the @astratra/security README, or pass a custom ' +
      'options.extractToken if this app never authenticates via cookie.'
    );
  }

  return null;
};

const verificationOptionsFrom = (options = {}) => ({
  algorithms: options.algorithms || DEFAULT_ALGORITHMS,
  ...(options.issuer ? { issuer: options.issuer } : {}),
  ...(options.audience ? { audience: options.audience } : {}),
  ...(options.clockTolerance !== undefined ? { clockTolerance: options.clockTolerance } : {}),
  ...(options.maxAge ? { maxAge: options.maxAge } : {}),
  ...(options.revokedKeyIds ? { revokedKeyIds: options.revokedKeyIds } : {}),
  ...(options.compositeRevisions ? { compositeRevisions: options.compositeRevisions } : {})
});

/* Un jeton émis « dans le futur » (iat après maintenant) échappait à « déconnecter partout », qui révoque ce qui a été
   émis AVANT la déconnexion : un serveur à l'horloge en avance en produit, et jsonwebtoken ne le vérifie pas. Au-delà
   de la tolérance d'horloge (clockTolerance, une minute par défaut), il est refusé ; un iat qui n'est pas un nombre
   aussi (trouvé par les jetons piégés de @astratra/testkit/security). */
const DEFAULT_FUTURE_IAT_TOLERANCE_SECONDS = 60;

const assertIssuedAt = (decoded, verificationOptions) => {
  if (!decoded || typeof decoded !== 'object' || decoded.iat === undefined) return decoded;
  if (typeof decoded.iat !== 'number' || !Number.isFinite(decoded.iat)) {
    throw Object.assign(new Error('jwt iat must be a number'), { name: 'JsonWebTokenError' });
  }
  const tolerance = verificationOptions.clockTolerance !== undefined ? verificationOptions.clockTolerance : DEFAULT_FUTURE_IAT_TOLERANCE_SECONDS;
  if (decoded.iat > Math.floor(Date.now() / 1000) + tolerance) {
    throw Object.assign(new Error('jwt issued in the future'), { name: 'JsonWebTokenError' });
  }
  return decoded;
};

const verifyWithRotation = (token, secret, legacySecret, verificationOptions) => {
  try {
    return assertIssuedAt(verifyJwt(token, secret, verificationOptions), verificationOptions);
  } catch (error) {
    if (legacySecret && error.name === 'JsonWebTokenError') {
      return assertIssuedAt(verifyJwt(token, legacySecret, verificationOptions), verificationOptions);
    }
    throw error;
  }
};

const createAuthMiddleware = (options = {}) => {
  if (!options.secret) {
    throw new Error('createAuthMiddleware requires options.secret.');
  }

  const extractToken = options.extractToken || defaultExtractToken;
  const unauthorizedMessage = options.message || DEFAULT_UNAUTHORIZED;
  const verificationOptions = verificationOptionsFrom(options);
  /* Le magasin de révocation est toujours lu quand il est donné, PUIS la vérification de l'application. Avant, une
     `verifySession` donnée remplaçait le magasin : il n'était plus jamais lu, et la déconnexion, « déconnecter
     partout » ou un changement de mot de passe répondaient « succès » sans fermer le jeton volé. */
  const verifyRevocation = options.revocationStore
    ? async (decoded) => {
        const revokedByToken = await options.revocationStore.isRevoked(decoded && decoded.jti);
        if (revokedByToken) return false;

        if (
          decoded &&
          decoded.id !== undefined &&
          // Même sans iat : un jeton sans date ne doit pas échapper à « déconnecter partout ».
          typeof options.revocationStore.isRevokedForUser === 'function'
        ) {
          const revokedByUser = await options.revocationStore.isRevokedForUser(decoded.id, decoded.iat);
          if (revokedByUser) return false;
        }

        return true;
      }
    : undefined;
  const verifySession = verifyRevocation && options.verifySession
    ? async (decoded) => (await verifyRevocation(decoded)) && Boolean(await options.verifySession(decoded))
    : verifyRevocation || options.verifySession;

  return async (req, res, next) => {
    try {
      // Peut être asynchrone : une session côté serveur redonne le jeton à partir de l'identifiant du cookie.
      const token = await extractToken(req);
      if (!token) {
        return res.status(401).json(unauthorizedMessage);
      }

      const decoded = verifyWithRotation(token, options.secret, options.legacySecret, verificationOptions);

      if (verifySession) {
        const isActive = await verifySession(decoded);
        if (!isActive) {
          return res.status(401).json(unauthorizedMessage);
        }
      }

      req.user = decoded;
      return next();
    } catch (error) {
      if (error instanceof AuthConfigurationError) {
        return next(error);
      }
      return res.status(401).json(unauthorizedMessage);
    }
  };
};

const authorizeRoles = (...allowedRoles) => (req, res, next) => {
  if (!req.user || !allowedRoles.includes(req.user.role)) {
    return res.status(403).json(DEFAULT_FORBIDDEN);
  }

  return next();
};

module.exports = {
  createAuthMiddleware,
  authorizeRoles,
  AuthConfigurationError
};
