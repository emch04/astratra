const express = require('express');
const {
  errorMiddleware,
  notFoundMiddleware,
  requestIdMiddleware
} = require('@astratra/core');
const {
  authorizeRoles,
  cookieParserMiddleware,
  createApiLimiter,
  createAuthMiddleware,
  createCorsMiddleware,
  createCspMiddleware,
  createCsrfCookiePrimer,
  createCsrfMiddleware,
  createLoginLimiter,
  createMemoryRefreshTokenStore,
  createMemoryRevocationStore,
  createRefreshTokenService,
  createMongoSanitizeMiddleware,
  createSecurityAuditLogger,
  createSecurityHeadersMiddleware,
  createWafMiddleware,
  DEFAULT_SESSION_COOKIE_NAME,
  createServerSessions,
  isServerSessionId
} = require('@astratra/security');
const createAuthRoutes = require('./modules/auth');
const createDashboardRoutes = require('./modules/dashboard');
const createNotificationsRoutes = require('./modules/notifications');
const createSettingsRoutes = require('./modules/settings');
const createUsersRoutes = require('./modules/users');
const createMemorySettingsStore = require('./stores/memorySettingsStore');
const createMemoryUsersStore = require('./stores/memoryUsersStore');
const createMemoryPasswordResetStore = require('./stores/memoryPasswordResetStore');
const createMemoryDevicesStore = require('./stores/memoryDevicesStore');
const { DEFAULT_PUBLIC_USER_FIELDS, assertAdapter } = require('./utils');

const DEFAULT_JWT_SECRET = 'saas-kit-dev-secret';
const DEFAULT_ROLES = {
  adminRoles: ['owner', 'admin'],
  /* Only these roles may grant an admin role or manage another admin (see modules/users.js). */
  ownerRoles: ['owner']
};

/* Twelve hours: a working day, then the person signs in again. */
const DEFAULT_SESSION_MAX_MS = 12 * 60 * 60 * 1000;

function normalizeOptions(options = {}) {
  const jwtSecret = options.jwtSecret || process.env.JWT_SECRET || DEFAULT_JWT_SECRET;
  if (process.env.NODE_ENV === 'production' && jwtSecret === DEFAULT_JWT_SECRET) {
    throw new Error('createSaasApp requires options.jwtSecret or JWT_SECRET in production.');
  }

  const jwtAlgorithms = options.jwtAlgorithms || ['HS256'];
  /* Post-quantique (ML-DSA-65, ML-DSA-65-ES256) : un tel jeton (3 à 5 ko de signature) ne tient pas dans un cookie
     (4 096 octets). Il reste donc sur le serveur : serverSessions est exigé, et le navigateur ou l'application ne
     reçoivent qu'un identifiant de session court. */
  const postQuantum = jwtAlgorithms.some((alg) => alg.startsWith('ML-DSA'));
  if (postQuantum && !(options.serverSessions && options.serverSessions.store)) {
    throw new Error('createSaasApp: ' + jwtAlgorithms.join(', ') + ' tokens do not fit in a cookie; give options.serverSessions ({ store }) so the token stays on the server.');
  }
  const serverSessions = options.serverSessions && options.serverSessions.store ? createServerSessions({ store: options.serverSessions.store }) : null;
  /* "kid" in every access token: which key signed it, so a key can rotate
     (or be revoked) without guessing. Letters, digits, "-" and "_" only. */
  if (options.jwtKeyId !== undefined && (typeof options.jwtKeyId !== 'string' || !/^[A-Za-z0-9_-]{1,64}$/.test(options.jwtKeyId))) {
    throw new Error('createSaasApp: options.jwtKeyId must be 1 to 64 letters, digits, "-" or "_".');
  }
  const usersStore = options.usersStore || createMemoryUsersStore();
  const settingsStore = options.settingsStore || createMemorySettingsStore();
  const revocationStore = options.revocationStore || createMemoryRevocationStore();
  const devicesStore = options.devicesStore || createMemoryDevicesStore();

  /* Off unless asked for. A refresh token is a long-lived credential: it is
     handed out because a product needs it, never because a default said so. */
  const refreshConfig = options.refreshTokens || {};
  const refreshTokenService = refreshConfig.enabled
    ? (refreshConfig.service || createRefreshTokenService({
      store: refreshConfig.store || createMemoryRefreshTokenStore(),
      ttlMs: refreshConfig.ttlMs
    }))
    : null;

  /* A browser session that lasts as long as someone uses it: POST /auth/renew, off unless asked for. The access token
     stays short, so an abandoned session still dies by itself; maxMs counts from the sign-in and is never pushed back. */
  const renewalConfig = options.sessionRenewal || {};
  const sessionRenewal = renewalConfig.enabled ? { maxMs: renewalConfig.maxMs === undefined ? DEFAULT_SESSION_MAX_MS : renewalConfig.maxMs } : null;
  if (sessionRenewal && !(typeof sessionRenewal.maxMs === 'number' && Number.isFinite(sessionRenewal.maxMs) && sessionRenewal.maxMs > 0)) {
    throw new Error('createSaasApp: options.sessionRenewal.maxMs must be a positive number of milliseconds.');
  }

  /* The reset routes exist only when there is a way to deliver the link.
     Mounting them without a sender would accept requests that go nowhere and
     report success — the worst of both. */
  const passwordReset = options.passwordReset;
  const hashPassword = options.hashPassword;
  if (passwordReset && typeof passwordReset.send === 'function' && typeof hashPassword !== 'function') {
    throw new Error('createSaasApp requires options.hashPassword when options.passwordReset.send is provided.');
  }
  const passwordResetStore = (passwordReset && passwordReset.store) || createMemoryPasswordResetStore();
  const notify = options.notify;
  const verifyPassword = options.verifyPassword;
  const roles = { ...DEFAULT_ROLES, ...(options.roles || {}) };
  const publicUserFields = options.publicUserFields || DEFAULT_PUBLIC_USER_FIELDS;

  assertAdapter(usersStore, ['findByEmail', 'findById', 'create', 'list', 'update'], 'options.usersStore');
  assertAdapter(settingsStore, ['get', 'set', 'getAll'], 'options.settingsStore');
  if (typeof notify !== 'function') {
    throw new Error('createSaasApp requires options.notify to be a function.');
  }
  if (typeof verifyPassword !== 'function') {
    throw new Error('createSaasApp requires options.verifyPassword to be a function.');
  }

  return {
    ...options,
    jwtSecret,
    jwtAlgorithms,
    serverSessions,
    jwtIssuer: options.jwtIssuer,
    jwtAudience: options.jwtAudience,
    usersStore,
    settingsStore,
    revocationStore,
    devicesStore,
    refreshTokenService,
    sessionRenewal,
    passwordReset,
    passwordResetStore,
    hashPassword,
    notify,
    verifyPassword,
    roles,
    writableUserFields: Array.isArray(options.writableUserFields) ? options.writableUserFields : null,
    publicUserFields
  };
}

function createSaasApp(options = {}) {
  const normalized = normalizeOptions(options);
  const app = express();
  // Express announces itself by default; behind no proxy, everyone would see it.
  app.disable('x-powered-by');

  // Off by default — whether an app sits behind a reverse proxy (nginx,
  // an ALB...) is a deployment detail Astratra can't guess, and trusting
  // X-Forwarded-For blindly when there's no proxy in front lets a client
  // spoof its own IP straight past the rate limiters below. Found on a real
  // consumer app deployed behind nginx: without this, every visitor shared
  // the same rate-limit bucket (nginx's own loopback IP), because Express
  // never trusted the header carrying the real client IP.
  // `1` = trust exactly one hop (nginx as the sole proxy); see Express's
  // `trust proxy` docs for other topologies (multiple proxies, IP ranges).
  if (normalized.trustProxy !== undefined) {
    app.set('trust proxy', normalized.trustProxy);
  }

  // Astratra imposes no fixed CORS policy — which origins to allow is
  // project-specific — but leaves the primitive available so consumers
  // don't reinvent it. Mounted FIRST, ahead of everything else: CORS
  // headers (including on the OPTIONS preflight response) must be set
  // before any other middleware can short-circuit the request. Omit
  // options.cors and this is a no-op, unchanged from before.
  if (normalized.cors) {
    app.use(createCorsMiddleware(normalized.cors === true ? {} : normalized.cors));
  }

  app.use(requestIdMiddleware);
  // Every request that ends in 401/403/429 (failed auth, CSRF/WAF block,
  // rate limit) gets a structured log line — none of those layers logged
  // anything anywhere before this, so an attack attempt was invisible
  // until it succeeded. Mounted early so req.id is already set; observes
  // the response rather than hooking each layer individually, so where
  // exactly it sits in the stack otherwise doesn't matter. Pass
  // options.securityAudit: false to disable.
  if (normalized.securityAudit !== false) {
    app.use(createSecurityAuditLogger(normalized.securityAudit === true ? {} : normalized.securityAudit));
  }
  app.use(cookieParserMiddleware());
  // Seeds the CSRF cookie on every safe request (GET/HEAD/OPTIONS), globally,
  // before any route — including custom routes mounted via extendRoutes.
  // Without this, a route wiring createCsrfMiddleware only on its mutating
  // handlers issues the cookie in the SAME response that needed it
  // validated, so the client's first mutating request always fails.
  app.use(createCsrfCookiePrimer(normalized.csrf));
  app.use(createCspMiddleware(normalized.csp));
  // Every option here has a safe universal default (unlike CORS, nothing
  // needs a project-specific decision), so this is unconditional like CSP.
  app.use(createSecurityHeadersMiddleware(normalized.securityHeaders));
  app.use(express.json());
  // Every option here has a safe universal default (no legitimate client
  // ever sends a `$`-prefixed or dotted JSON key), so unconditional like
  // CSP/securityHeaders — pass `mongoSanitize: false` to disable.
  if (normalized.mongoSanitize !== false) {
    app.use(createMongoSanitizeMiddleware(normalized.mongoSanitize === true ? {} : normalized.mongoSanitize));
  }
  app.use(createWafMiddleware(normalized.waf));
  app.use(createApiLimiter(normalized.apiRateLimit));

  const sessionCookieName = (normalized.cookie && normalized.cookie.name) || DEFAULT_SESSION_COOKIE_NAME;
  const presented = (req) => {
    const cookieToken = req.cookies && req.cookies[sessionCookieName];
    if (cookieToken) return cookieToken;
    const authorization = req.headers && req.headers.authorization;
    if (authorization && authorization.startsWith('Bearer ')) {
      return authorization.slice('Bearer '.length);
    }
    return null;
  };
  /* Une session côté serveur : le cookie (ou le Bearer d'une application) porte l'identifiant ; le jeton est relu
     sur le serveur, puis vérifié comme tout jeton. Un identifiant inconnu ne donne rien (401). */
  const extractToken = normalized.extractToken || (normalized.serverSessions
    ? async (req) => {
      const value = presented(req);
      if (!value || !isServerSessionId(value)) return value;
      req.astratraSessionId = value;
      return normalized.serverSessions.resolve(value);
    }
    : presented);

  /* A renewed session leaves earlier tokens of the same sign-in that have not expired yet. They all carry its "sid":
     signing out revokes that id, so that no copy, older or newer, outlives the session. */
  const verifySession = normalized.sessionRenewal
    ? async (decoded) => !(decoded && decoded.sid && await normalized.revocationStore.isRevoked(decoded.sid))
      && (normalized.verifySession ? Boolean(await normalized.verifySession(decoded)) : true)
    : normalized.verifySession;

  const authMiddleware = createAuthMiddleware({
    // La vérification : un jeu de clés publiques (rotation sans coupure) s'il est donné, sinon la clé des jetons.
    secret: normalized.jwtVerificationKeys || normalized.jwtSecret,
    legacySecret: normalized.legacyJwtSecret,
    revokedKeyIds: normalized.jwtRevokedKeyIds,
    algorithms: normalized.jwtAlgorithms,
    issuer: normalized.jwtIssuer,
    audience: normalized.jwtAudience,
    verifySession,
    revocationStore: normalized.revocationStore,
    extractToken
  });
  const authorizeAdmin = authorizeRoles(...normalized.roles.adminRoles);

  // Bearer-authenticated clients (mobile/API) aren't vulnerable to CSRF: a browser
  // never auto-attaches an Authorization header cross-site the way it does a cookie.
  const isBearerAuthenticated = (req) => {
    const authorization = req.headers && req.headers.authorization;
    return Boolean(authorization && authorization.startsWith('Bearer '));
  };
  const csrfMiddleware = createCsrfMiddleware({
    ...normalized.csrf,
    skip: (req) => isBearerAuthenticated(req) || (normalized.csrf && normalized.csrf.skip && normalized.csrf.skip(req))
  });

  /*
   * Le limiteur de connexion ne compte que les routes où l'on devine un secret :
   * la connexion et la réinitialisation du mot de passe. Monté sur tout /auth, il
   * comptait aussi /auth/me et /auth/refresh, qu'une app appelle à chaque lancement :
   * après une dizaine d'ouvertures, l'app restait bloquée (« Too many login attempts »).
   *
   * Il est posé sur ces routes elles-mêmes (dans createAuthRoutes), pas choisi d'après le
   * chemin écrit : Express sert aussi « /auth/LOGIN » et « /auth/login/ », qu'une comparaison
   * du chemin ne reconnaissait pas, et ces écritures n'étaient limitées par rien.
   */
  const loginLimiter = createLoginLimiter({ ...normalized.loginRateLimit });

  /* Les réponses des routes du kit portent un compte, des jetons, la liste des comptes ou les réglages : aucun cache
     (du navigateur, d'un proxy, d'un CDN) ne doit les garder ni les rendre à quelqu'un d'autre. */
  const noStore = (req, res, next) => {
    res.setHeader('Cache-Control', 'no-store');
    next();
  };

  /*
   * Every token of an account: said before AND after the refresh chain is cut. Before, so that whoever is on the way in
   * and saves a chain the cut did not see finds the mark; after, so that an access token handed out meanwhile is older.
   */
  const endTokens = async (userId) => {
    const mark = async () => {
      if (typeof normalized.revocationStore.revokeAllForUser === 'function') await normalized.revocationStore.revokeAllForUser(userId, Date.now());
    };
    await mark();
    if (normalized.refreshTokenService) await normalized.refreshTokenService.revokeAllForUser(String(userId));
    await mark();
  };

  const authRoutes = createAuthRoutes({
    ...normalized,
    endTokens,
    authMiddleware,
    csrfMiddleware,
    loginLimiter
  });
  app.use('/auth', noStore, authRoutes);
  /* Opens the same session as /auth/login for an identity the product proved
     itself (Google, Apple, an invitation): one issuer, never a second one. */
  const issueSession = authRoutes.issueSession;

  /* Ferme toutes les sessions d'un compte : jetons d'accès, chaîne de renouvellement, sessions côté serveur. */
  const endSessions = async (userId) => {
    await endTokens(userId);
    if (normalized.serverSessions) await normalized.serverSessions.closeAllForUser(String(userId));
  };

  app.use('/users', noStore, authMiddleware, csrfMiddleware, createUsersRoutes({
    endSessions,
    usersStore: normalized.usersStore,
    authorizeAdmin,
    publicUserFields: normalized.publicUserFields,
    adminRoles: normalized.roles.adminRoles,
    ownerRoles: normalized.roles.ownerRoles,
    ...(normalized.writableUserFields ? { writableUserFields: normalized.writableUserFields } : {})
  }));
  app.use('/settings', noStore, authMiddleware, csrfMiddleware, createSettingsRoutes({
    settingsStore: normalized.settingsStore,
    authorizeAdmin
  }));
  app.use('/notifications', noStore, authMiddleware, csrfMiddleware, createNotificationsRoutes({
    notify: normalized.notify,
    authorizeAdmin,
    devicesStore: normalized.devicesStore
  }));
  /* Le résumé des comptes (leur nombre, par rôle) est réservé aux admins. `dashboard: false` ne monte pas la route ;
     `dashboard: { access: 'authenticated' }` la rend à tout compte connecté, comme avant la 2.3.0. */
  if (normalized.dashboard !== false) {
    app.use('/dashboard', noStore, authMiddleware, csrfMiddleware, createDashboardRoutes({
      usersStore: normalized.usersStore,
      authorizeAdmin,
      access: normalized.dashboard && normalized.dashboard.access
    }));
  }

  // Exposed so a consumer can reuse the exact same auth/CSRF instances
  // instead of rebuilding duplicates with (easy to get out of sync)
  // options — e.g. `app.use('/api', app.authMiddleware, app.csrfMiddleware)`.
  app.authMiddleware = authMiddleware;
  app.csrfMiddleware = csrfMiddleware;
  app.authorizeAdmin = authorizeAdmin;
  app.issueSession = issueSession;

  // createSaasApp() already terminates its own middleware stack with a
  // catch-all 404 + error handler below. Any route registered on `app`
  // AFTER createSaasApp() returns is therefore unreachable — Express
  // evaluates middleware in registration order, and notFoundMiddleware
  // matches every path unconditionally. `extendRoutes` is the supported
  // way to add your own routes: it runs here, before that catch-all.
  //
  //   createSaasApp({
  //     ...,
  //     extendRoutes: (app, { authMiddleware, csrfMiddleware }) => {
  //       app.get('/api/products', authMiddleware, asyncHandler(...));
  //       app.post('/api/products', authMiddleware, csrfMiddleware, asyncHandler(...));
  //     }
  //   });
  if (typeof normalized.extendRoutes === 'function') {
    normalized.extendRoutes(app, { authMiddleware, csrfMiddleware, authorizeAdmin, authorizeRoles, issueSession });
  }

  app.use(notFoundMiddleware);
  app.use(errorMiddleware);

  return app;
}

module.exports = {
  createSaasApp
};
