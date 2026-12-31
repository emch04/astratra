const test = require('node:test');
const assert = require('node:assert/strict');
const { IncomingMessage } = require('node:http');
const { PassThrough, Writable } = require('node:stream');
// Les jetons des essais passent par le module de @astratra/security (jsonwebtoken retiré).
const { signJwt, verifyJwt, decodeJwt } = require('@astratra/security');
const jwt = { sign: signJwt, verify: (token, key, options = {}) => verifyJwt(token, key, { algorithms: ['HS256'], ...options }), decode: decodeJwt };
const {
  createSaasApp,
  createMemorySettingsStore,
  createMemoryUsersStore
} = require('../src');
const { TEST_PASSWORD_HASH, testUsers, verifyTestPassword } = require('./fixtures');

const TEST_SECRET = 'saas-kit-test-secret';

function createTestApp(options = {}) {
  const notifications = [];
  const app = createSaasApp({
    jwtSecret: TEST_SECRET,
    notify: async (userId, notification) => {
      notifications.push({ userId, notification });
      return { queued: true };
    },
    usersStore: createMemoryUsersStore({ users: testUsers() }),
    verifyPassword: verifyTestPassword,
    loginRateLimit: { max: 100 },
    apiRateLimit: { max: 100 },
    ...options
  });

  return { app, notifications };
}

async function login(app, email, password = 'password') {
  const response = await request(app, 'POST', '/auth/login', {
    body: { email, password }
  });

  assert.equal(response.status, 200);
  return response.body.data.token;
}

function request(app, method, url, options = {}) {
  const body = options.body === undefined ? undefined : JSON.stringify(options.body);
  const headers = {
    host: 'localhost',
    ...(body ? {
      'content-type': 'application/json',
      'content-length': Buffer.byteLength(body)
    } : {}),
    ...(options.headers || {})
  };

  // La vraie classe de Node : Express donne son prototype à la requête, et Node 24.24 compte sur ce que pose son constructeur.
  const socket = new PassThrough();
  socket.remoteAddress = '127.0.0.1';
  const req = new IncomingMessage(socket);
  if (body) req.push(body);
  req.push(null);
  req.method = method;
  req.url = url;
  req.originalUrl = url;
  req.headers = headers;

  return new Promise((resolve, reject) => {
    const chunks = [];
    const responseHeaders = {};
    const res = new Writable({
      write(chunk, encoding, callback) {
        chunks.push(Buffer.from(chunk));
        callback();
      }
    });

    res.statusCode = 200;
    res.setHeader = (key, value) => {
      responseHeaders[key.toLowerCase()] = value;
    };
    res.getHeader = (key) => responseHeaders[key.toLowerCase()];
    res.getHeaders = () => responseHeaders;
    res.removeHeader = (key) => {
      delete responseHeaders[key.toLowerCase()];
    };
    res.end = (chunk) => {
      if (chunk) {
        chunks.push(Buffer.from(chunk));
      }
      const rawBody = Buffer.concat(chunks).toString('utf8');
      let parsedBody = rawBody;
      if (rawBody) {
        try {
          parsedBody = JSON.parse(rawBody);
        } catch (_error) {
          parsedBody = rawBody;
        }
      }
      // A real http.ServerResponse emits 'finish' once the response is sent —
      // this override replaces res.end() entirely, so it has to emit it too,
      // or anything listening for 'finish' (createSecurityAuditLogger) never fires.
      res.emit('finish');
      resolve({ status: res.statusCode, headers: responseHeaders, body: parsedBody });
    };

    app.handle(req, res, reject);
  });
}

test('login returns a JWT and public user data for a valid user', async () => {
  const { app } = createTestApp();

  const response = await request(app, 'POST', '/auth/login', {
    body: { email: 'owner@example.test', password: 'password' }
  });

  assert.equal(response.status, 200);
  assert.equal(response.body.success, true);
  assert.equal(response.body.message, 'Login successful');
  assert.equal(typeof response.body.data.token, 'string');
  assert.equal(typeof jwt.decode(response.body.data.token).jti, 'string');
  /* La connexion pose le cookie de session, puis un jeton CSRF neuf. */
  assert.match(response.headers['set-cookie'][0], /^astratra_session=.*Max-Age=3600/);
  assert.match(response.headers['set-cookie'][1], /^astratra_csrf=[0-9a-f]{64};/);
  assert.deepEqual(response.body.data.user, {
    id: 'user-owner',
    email: 'owner@example.test',
    role: 'owner'
  });
});

test('login sets a session cookie and logout clears it', async () => {
  const { app } = createTestApp({
    jwtExpiresIn: '1h',
    cookie: {
      name: 'test_session',
      secure: false,
      sameSite: 'strict',
      path: '/auth'
    }
  });

  const loginResponse = await request(app, 'POST', '/auth/login', {
    body: { email: 'owner@example.test', password: 'password' }
  });
  const token = loginResponse.body.data.token;

  assert.equal(loginResponse.status, 200);
  assert.equal(
    loginResponse.headers['set-cookie'][0],
    'test_session=' + token + '; Max-Age=3600; Path=/auth; HttpOnly; SameSite=Strict'
  );

  const meViaCookie = await request(app, 'GET', '/auth/me', {
    headers: { cookie: 'test_session=' + token }
  });
  assert.equal(meViaCookie.status, 200, 'the session cookie set at login must authenticate /auth/me on its own, without an Authorization header');

  const logoutResponse = await request(app, 'POST', '/auth/logout', {
    headers: { authorization: `Bearer ${token}` }
  });

  assert.equal(logoutResponse.status, 200);
  assert.equal(logoutResponse.body.success, true);
  assert.equal(logoutResponse.body.data, undefined);
  assert.equal(
    logoutResponse.headers['set-cookie'],
    'test_session=; Max-Age=0; Expires=Thu, 01 Jan 1970 00:00:00 GMT; Path=/auth; HttpOnly; SameSite=Strict'
  );
});

test('logout revokes the current JWT so replaying the same token is rejected', async () => {
  const { app } = createTestApp();
  const token = await login(app, 'owner@example.test');

  const beforeLogout = await request(app, 'GET', '/auth/me', {
    headers: { authorization: `Bearer ${token}` }
  });
  assert.equal(beforeLogout.status, 200);

  const logoutResponse = await request(app, 'POST', '/auth/logout', {
    headers: { authorization: `Bearer ${token}` }
  });
  assert.equal(logoutResponse.status, 200);

  const replay = await request(app, 'GET', '/auth/me', {
    headers: { authorization: `Bearer ${token}` }
  });
  assert.equal(replay.status, 401);
});

test('logout-all revokes all existing JWTs for the user and allows a new login', async () => {
  const { app } = createTestApp();
  const tokenA = await login(app, 'owner@example.test');
  await new Promise((resolve) => setTimeout(resolve, 1100));
  const tokenB = await login(app, 'owner@example.test');

  assert.notEqual(tokenA, tokenB);

  const beforeLogoutAll = await request(app, 'GET', '/auth/me', {
    headers: { authorization: `Bearer ${tokenB}` }
  });
  assert.equal(beforeLogoutAll.status, 200);

  const logoutAllResponse = await request(app, 'POST', '/auth/logout-all', {
    headers: { authorization: `Bearer ${tokenA}` }
  });
  assert.equal(logoutAllResponse.status, 200);
  assert.equal(logoutAllResponse.body.success, true);

  const replayA = await request(app, 'GET', '/auth/me', {
    headers: { authorization: `Bearer ${tokenA}` }
  });
  assert.equal(replayA.status, 401);

  const replayB = await request(app, 'GET', '/auth/me', {
    headers: { authorization: `Bearer ${tokenB}` }
  });
  assert.equal(replayB.status, 401);

  await new Promise((resolve) => setTimeout(resolve, 1100));
  const tokenC = await login(app, 'owner@example.test');
  const afterLogin = await request(app, 'GET', '/auth/me', {
    headers: { authorization: `Bearer ${tokenC}` }
  });
  assert.equal(afterLogin.status, 200);
});

test('default session cookie name authenticates protected routes without an Authorization header', async () => {
  const { app } = createTestApp();

  const token = await login(app, 'owner@example.test');

  const response = await request(app, 'GET', '/auth/me', {
    headers: { cookie: `astratra_session=${token}` }
  });

  assert.equal(response.status, 200);
  assert.equal(response.body.data.email, 'owner@example.test');
});

test('CSRF: a cookie-authenticated mutating request without a CSRF token is rejected', async () => {
  const { app } = createTestApp();
  const token = await login(app, 'owner@example.test');
  const cookie = `astratra_session=${token}`;

  const withoutCsrfToken = await request(app, 'POST', '/notifications/send', {
    headers: { cookie },
    body: { userId: 'user-member', title: 'Hi', message: 'Hello' }
  });
  assert.equal(withoutCsrfToken.status, 403);

  const seed = await request(app, 'GET', '/dashboard', { headers: { cookie } });
  const csrfCookiePair = seed.headers['set-cookie'].split(';')[0];
  const csrfToken = csrfCookiePair.split('=')[1];

  const withCsrfToken = await request(app, 'POST', '/notifications/send', {
    headers: {
      cookie: `${cookie}; ${csrfCookiePair}`,
      'x-csrf-token': csrfToken
    },
    body: { userId: 'user-member', title: 'Hi', message: 'Hello' }
  });
  assert.equal(withCsrfToken.status, 200);
});

test('CSRF: Bearer-authenticated mutating requests bypass the CSRF check', async () => {
  const { app } = createTestApp();
  const token = await login(app, 'owner@example.test');

  const response = await request(app, 'POST', '/notifications/send', {
    headers: { authorization: `Bearer ${token}` },
    body: { userId: 'user-member', title: 'Hi', message: 'Hello' }
  });
  assert.equal(response.status, 200);
});

test('protected routes reject missing tokens and non-admin roles', async () => {
  const { app } = createTestApp();

  const missingToken = await request(app, 'GET', '/users');
  assert.equal(missingToken.status, 401);
  assert.equal(missingToken.body.success, false);

  const memberToken = await login(app, 'member@example.test');
  const forbidden = await request(app, 'GET', '/users', {
    headers: { authorization: `Bearer ${memberToken}` }
  });

  assert.equal(forbidden.status, 403);
  assert.equal(forbidden.body.success, false);
});

test('login tokens work with configured JWT issuer and audience', async () => {
  const { app } = createTestApp({
    jwtAlgorithms: ['HS256'],
    jwtIssuer: 'astratra-test',
    jwtAudience: 'astratra-api'
  });

  const token = await login(app, 'owner@example.test');
  const decoded = jwt.verify(token, TEST_SECRET, {
    algorithms: ['HS256'],
    issuer: 'astratra-test',
    audience: 'astratra-api'
  });
  const response = await request(app, 'GET', '/dashboard/summary', {
    headers: { authorization: `Bearer ${token}` }
  });

  assert.equal(decoded.iss, 'astratra-test');
  assert.equal(decoded.aud, 'astratra-api');
  assert.equal(response.status, 200);
  assert.equal(response.body.success, true);
});

test('jwtKeyId : chaque jeton d\'accès nomme sa clé (kid), et un kid mal formé est refusé à la création', async () => {
  const { app } = createTestApp({ jwtKeyId: 'cle-2026-12' });
  const token = await login(app, 'owner@example.test');
  assert.equal(jwt.decode(token, { complete: true }).header.kid, 'cle-2026-12');
  const response = await request(app, 'GET', '/dashboard/summary', { headers: { authorization: `Bearer ${token}` } });
  assert.equal(response.status, 200);
  for (const jwtKeyId of ['', 'a.b', 42, 'x'.repeat(65)]) {
    assert.throws(() => createTestApp({ jwtKeyId }), /jwtKeyId/);
  }
  const sans = await login(createTestApp().app, 'owner@example.test');
  assert.equal(jwt.decode(sans, { complete: true }).header.kid, undefined);
});

test('production mode requires an explicit JWT secret', () => {
  const previousNodeEnv = process.env.NODE_ENV;
  const previousJwtSecret = process.env.JWT_SECRET;
  process.env.NODE_ENV = 'production';
  delete process.env.JWT_SECRET;

  try {
    assert.throws(
      () => createSaasApp({
        notify: async () => ({ queued: true }),
        verifyPassword: async () => true
      }),
      /JWT_SECRET/
    );
  } finally {
    if (previousNodeEnv === undefined) delete process.env.NODE_ENV;
    else process.env.NODE_ENV = previousNodeEnv;
    if (previousJwtSecret === undefined) delete process.env.JWT_SECRET;
    else process.env.JWT_SECRET = previousJwtSecret;
  }
});

test('users routes support basic admin CRUD through the users store', async () => {
  const { app } = createTestApp();
  const token = await login(app, 'owner@example.test');

  const created = await request(app, 'POST', '/users', {
    headers: { authorization: `Bearer ${token}` },
    body: {
      email: 'new@example.test',
      role: 'member',
      name: 'New User',
      password: 'secret',
      refreshToken: 'private-refresh-token'
    }
  });

  assert.equal(created.status, 201);
  assert.equal(created.body.data.email, 'new@example.test');
  assert.equal(created.body.data.role, 'member');
  assert.equal(created.body.data.password, undefined);
  assert.equal(created.body.data.refreshToken, undefined);

  const listed = await request(app, 'GET', '/users?role=member&limit=10&offset=0', {
    headers: { authorization: `Bearer ${token}` }
  });

  assert.equal(listed.status, 200);
  assert.equal(listed.body.data.items.some((user) => user.email === 'new@example.test'), true);

  const fetched = await request(app, 'GET', `/users/${created.body.data.id}`, {
    headers: { authorization: `Bearer ${token}` }
  });

  assert.equal(fetched.status, 200);
  assert.equal(fetched.body.data.name, undefined);

  const updated = await request(app, 'PATCH', `/users/${created.body.data.id}`, {
    headers: { authorization: `Bearer ${token}` },
    body: { name: 'Renamed User' }
  });

  assert.equal(updated.status, 200);
  assert.equal(updated.body.data.name, undefined);
});

test('settings routes read and write generic key/value settings', async () => {
  const { app } = createTestApp();
  const token = await login(app, 'owner@example.test');

  const patched = await request(app, 'PATCH', '/settings/theme', {
    headers: { authorization: `Bearer ${token}` },
    body: { value: 'light' }
  });

  assert.equal(patched.status, 200);
  assert.deepEqual(patched.body.data, { key: 'theme', value: 'light' });

  const listed = await request(app, 'GET', '/settings', {
    headers: { authorization: `Bearer ${token}` }
  });

  assert.equal(listed.status, 200);
  assert.equal(listed.body.data.theme, 'light');
});

test('notifications route delegates delivery to the injected notify adapter', async () => {
  const { app, notifications } = createTestApp();
  const token = await login(app, 'owner@example.test');

  const response = await request(app, 'POST', '/notifications/send', {
    headers: { authorization: `Bearer ${token}` },
    body: {
      userId: 'user-member',
      title: 'Hello',
      message: 'A generic notification',
      channel: 'email'
    }
  });

  assert.equal(response.status, 200);
  assert.equal(notifications.length, 1);
  assert.deepEqual(notifications[0], {
    userId: 'user-member',
    notification: {
      title: 'Hello',
      message: 'A generic notification',
      channel: 'email'
    }
  });
});

test('dashboard summary reports generic user count and role breakdown', async () => {
  const { app } = createTestApp();
  const token = await login(app, 'owner@example.test');

  const response = await request(app, 'GET', '/dashboard/summary', {
    headers: { authorization: `Bearer ${token}` }
  });

  assert.equal(response.status, 200);
  assert.equal(response.body.data.userCount, 2);
  assert.deepEqual(response.body.data.roleBreakdown, {
    member: 1,
    owner: 1
  });
});

test('dashboard summary uses aggregate store methods when available', async () => {
  const usersStore = createMemoryUsersStore({ users: testUsers() });
  usersStore.count = async () => 2;
  usersStore.countByRole = async () => ({ owner: 1, member: 1 });
  usersStore.list = async () => {
    throw new Error('dashboard should not list all users when aggregate methods exist');
  };
  const settingsStore = createMemorySettingsStore();
  const { app } = createTestApp({ usersStore, settingsStore });
  const token = jwt.sign({ id: 'user-owner', email: 'owner@example.test', role: 'owner' }, TEST_SECRET);

  const response = await request(app, 'GET', '/dashboard/summary', {
    headers: { authorization: `Bearer ${token}` }
  });

  assert.equal(response.status, 200);
  assert.equal(response.body.data.userCount, 2);
  assert.deepEqual(response.body.data.roleBreakdown, { owner: 1, member: 1 });
});

test('custom admin roles are honored without imposing fixed roles', async () => {
  const usersStore = createMemoryUsersStore({
    users: [
      { id: 'u1', email: 'lead@example.test', role: 'lead', passwordHash: TEST_PASSWORD_HASH },
      { id: 'u2', email: 'regular@example.test', role: 'regular', passwordHash: TEST_PASSWORD_HASH }
    ]
  });
  const settingsStore = createMemorySettingsStore();
  const { app } = createTestApp({
    usersStore,
    settingsStore,
    roles: { adminRoles: ['lead'] }
  });

  const leadToken = await login(app, 'lead@example.test');
  const allowed = await request(app, 'GET', '/settings', {
    headers: { authorization: `Bearer ${leadToken}` }
  });
  assert.equal(allowed.status, 200);

  const regularToken = await login(app, 'regular@example.test');
  const forbidden = await request(app, 'GET', '/settings', {
    headers: { authorization: `Bearer ${regularToken}` }
  });
  assert.equal(forbidden.status, 403);
});

test('webauthn routes are mounted only when a webauthn store is provided', async () => {
  const withoutStore = createTestApp();
  const missing = await request(withoutStore.app, 'POST', '/auth/webauthn/register/options');
  assert.equal(missing.status, 404);

  const withStore = createTestApp({ webauthnStore: {} });
  const mounted = await request(withStore.app, 'POST', '/auth/webauthn/register/options');
  assert.equal(mounted.status, 401);
});

test('every response carries a restrictive default Content-Security-Policy header', async () => {
  const { app } = createTestApp();

  const response = await request(app, 'POST', '/auth/login', {
    body: { email: 'owner@example.test', password: 'password' }
  });

  assert.equal(response.headers['content-security-policy'], "default-src 'none'; frame-ancestors 'none'; base-uri 'none'");
});

test('login rejects a malformed email with a 400 before touching the users store', async () => {
  const { app } = createTestApp();

  const response = await request(app, 'POST', '/auth/login', {
    body: { email: 'not-an-email', password: 'password' }
  });

  assert.equal(response.status, 400);
  assert.equal(response.body.success, false);
});

test('login rejects a missing password with a 400', async () => {
  const { app } = createTestApp();

  const response = await request(app, 'POST', '/auth/login', {
    body: { email: 'owner@example.test' }
  });

  assert.equal(response.status, 400);
});

test('creating a user with an invalid email is rejected with a 400', async () => {
  const usersStore = createMemoryUsersStore({ users: testUsers() });
  const settingsStore = createMemorySettingsStore();
  const { app } = createTestApp({ usersStore, settingsStore });
  const token = await login(app, 'owner@example.test');

  const response = await request(app, 'POST', '/users', {
    headers: { authorization: `Bearer ${token}` },
    body: { email: 'not-an-email', role: 'member' }
  });

  assert.equal(response.status, 400);
});

test('updating a setting without a value is rejected with a 400', async () => {
  const { app } = createTestApp();
  const token = await login(app, 'owner@example.test');

  const response = await request(app, 'PATCH', '/settings/theme', {
    headers: { authorization: `Bearer ${token}` },
    body: {}
  });

  assert.equal(response.status, 400);
});

test('sending a notification without a message is rejected with a 400', async () => {
  const { app } = createTestApp();
  const token = await login(app, 'owner@example.test');

  const response = await request(app, 'POST', '/notifications/send', {
    headers: { authorization: `Bearer ${token}` },
    body: { userId: 'user-member', title: 'Hello' }
  });

  assert.equal(response.status, 400);
});

test('extendRoutes registers custom routes that are actually reachable', async () => {
  // Regression test: createSaasApp() used to terminate its own middleware
  // stack with a catch-all notFoundMiddleware before returning the app, so
  // ANY route a consumer added afterward (app.get(...) on the returned app)
  // was silently unreachable. extendRoutes runs before that catch-all.
  const { app } = createTestApp({
    extendRoutes: (extendedApp, { authMiddleware }) => {
      extendedApp.get('/api/ping', authMiddleware, (req, res) => {
        res.status(200).json({ success: true, data: 'pong' });
      });
    }
  });
  const token = await login(app, 'owner@example.test');

  const response = await request(app, 'GET', '/api/ping', {
    headers: { authorization: `Bearer ${token}` }
  });

  assert.equal(response.status, 200);
  assert.equal(response.body.data, 'pong');
});

test('extendRoutes routes still 404 through the built-in notFoundMiddleware for unknown paths', async () => {
  const { app } = createTestApp({
    extendRoutes: (extendedApp) => {
      extendedApp.get('/api/ping', (req, res) => res.status(200).json({ success: true }));
    }
  });

  const response = await request(app, 'GET', '/api/does-not-exist');

  assert.equal(response.status, 404);
});

test('the CSRF cookie is seeded on GET /auth/me, before any mutating request', async () => {
  // Regression test: only /auth/logout and /auth/logout-all mounted
  // csrfMiddleware among the built-in auth routes, so a client whose first
  // authenticated call is GET /auth/me (the natural session bootstrap,
  // e.g. via @astratra/react's getSession) never received a CSRF cookie —
  // the first mutating request would then always fail, since it would be
  // the very request that mints the cookie it also needs to validate.
  const { app } = createTestApp();
  const token = await login(app, 'owner@example.test');

  const response = await request(app, 'GET', '/auth/me', {
    headers: { cookie: `astratra_session=${token}` }
  });

  assert.equal(response.status, 200);
  const setCookie = [].concat(response.headers['set-cookie'] || []);
  assert.ok(setCookie.some((c) => c.startsWith('astratra_csrf=')), 'expected astratra_csrf to be set on GET /auth/me');
});

test('options.cors is a no-op when omitted (default, unchanged behavior)', async () => {
  const { app } = createTestApp();

  const response = await request(app, 'GET', '/auth/me', {
    headers: { origin: 'http://127.0.0.1:5273' }
  });

  assert.equal(response.headers['access-control-allow-origin'], undefined);
});

test('options.cors mounts CORS ahead of everything, including the built-in /auth routes', async () => {
  const { app } = createTestApp({
    cors: { allowedOrigins: ['http://127.0.0.1:5273'] }
  });

  const response = await request(app, 'POST', '/auth/login', {
    headers: { origin: 'http://127.0.0.1:5273' },
    body: { email: 'owner@example.test', password: 'password' }
  });

  assert.equal(response.status, 200);
  assert.equal(response.headers['access-control-allow-origin'], 'http://127.0.0.1:5273');
  assert.equal(response.headers['access-control-allow-credentials'], 'true');
});

test('options.cors handles the OPTIONS preflight before any other middleware runs', async () => {
  const { app } = createTestApp({
    cors: { allowedOrigins: ['http://127.0.0.1:5273'] }
  });

  const response = await request(app, 'OPTIONS', '/api/anything', {
    headers: { origin: 'http://127.0.0.1:5273' }
  });

  assert.equal(response.status, 204);
  assert.equal(response.headers['access-control-allow-origin'], 'http://127.0.0.1:5273');
});

test('options.cors also applies to routes registered via extendRoutes', async () => {
  const { app } = createTestApp({
    cors: { allowedOrigins: ['http://127.0.0.1:5273'] },
    extendRoutes: (extendedApp, { authMiddleware }) => {
      extendedApp.get('/api/ping', authMiddleware, (req, res) => res.status(200).json({ success: true, data: 'pong' }));
    }
  });
  const token = await login(app, 'owner@example.test');

  const response = await request(app, 'GET', '/api/ping', {
    headers: { authorization: `Bearer ${token}`, origin: 'http://127.0.0.1:5273' }
  });

  assert.equal(response.status, 200);
  assert.equal(response.headers['access-control-allow-origin'], 'http://127.0.0.1:5273');
});

test('standard security headers are set by default (X-Frame-Options, X-Content-Type-Options, Referrer-Policy, Permissions-Policy)', async () => {
  const { app } = createTestApp();

  const response = await request(app, 'GET', '/auth/me', { headers: {} });

  assert.equal(response.headers['x-frame-options'], 'DENY');
  assert.equal(response.headers['x-content-type-options'], 'nosniff');
  assert.equal(response.headers['referrer-policy'], 'strict-origin-when-cross-origin');
  assert.match(response.headers['permissions-policy'], /geolocation=\(\)/);
});

test('options.securityHeaders can be customized', async () => {
  const { app } = createTestApp({ securityHeaders: { frameOptions: 'SAMEORIGIN' } });

  const response = await request(app, 'GET', '/auth/me', { headers: {} });

  assert.equal(response.headers['x-frame-options'], 'SAMEORIGIN');
});

test('security audit logging is on by default: a rejected request (missing token) logs a security_event', async () => {
  const events = [];
  const { app } = createTestApp({ securityAudit: { log: (message, event) => events.push({ message, event }) } });

  const response = await request(app, 'GET', '/users', { headers: {} });

  assert.equal(response.status, 401);
  assert.equal(events.length, 1);
  assert.equal(events[0].message, 'security_event');
  assert.equal(events[0].event.status, 401);
  assert.equal(events[0].event.path, '/users');
});

test('security audit logging does not fire for a successful request', async () => {
  const events = [];
  const { app } = createTestApp({ securityAudit: { log: (message, event) => events.push({ message, event }) } });
  const token = await login(app, 'owner@example.test');

  await request(app, 'GET', '/auth/me', { headers: { authorization: `Bearer ${token}` } });

  assert.equal(events.length, 0);
});

test('options.securityAudit: false disables audit logging entirely', async () => {
  const events = [];
  const originalLog = console.warn;
  console.warn = () => events.push('called');
  try {
    const { app } = createTestApp({ securityAudit: false });
    await request(app, 'GET', '/users', { headers: {} });
  } finally {
    console.warn = originalLog;
  }

  assert.equal(events.length, 0);
});

test('trustProxy unset (default): req.ip ignores X-Forwarded-For, stays the socket address', async () => {
  const { app } = createTestApp({
    extendRoutes: (extendedApp) => {
      extendedApp.get('/api/whoami', (req, res) => res.status(200).json({ success: true, data: req.ip }));
    }
  });

  const response = await request(app, 'GET', '/api/whoami', {
    headers: { 'x-forwarded-for': '203.0.113.7' }
  });

  assert.equal(response.body.data, '127.0.0.1');
});

test('trustProxy: 1 makes req.ip trust one proxy hop (X-Forwarded-For)', async () => {
  // Regression test: a real consumer app deployed behind nginx without this
  // had every visitor share nginx's own loopback IP in the rate limiter's
  // eyes — one bucket for the whole site instead of one per real client.
  const { app } = createTestApp({
    trustProxy: 1,
    extendRoutes: (extendedApp) => {
      extendedApp.get('/api/whoami', (req, res) => res.status(200).json({ success: true, data: req.ip }));
    }
  });

  const response = await request(app, 'GET', '/api/whoami', {
    headers: { 'x-forwarded-for': '203.0.113.7' }
  });

  assert.equal(response.body.data, '203.0.113.7');
});

test('mongoSanitize is on by default: strips a $ operator from req.body reaching a custom route', async () => {
  const { app } = createTestApp({
    extendRoutes: (extendedApp) => {
      extendedApp.post('/api/echo', (req, res) => res.status(200).json({ success: true, data: req.body }));
    }
  });

  const response = await request(app, 'POST', '/api/echo', {
    body: { date: { $gt: '' }, nom: 'Jo' }
  });

  assert.deepEqual(response.body.data, { date: {}, nom: 'Jo' });
});

test('mongoSanitize is on by default: strips a $ operator from req.query (bracket-notation injection)', async () => {
  const { app } = createTestApp({
    extendRoutes: (extendedApp) => {
      extendedApp.get('/api/echo', (req, res) => res.status(200).json({ success: true, data: req.query }));
    }
  });

  const response = await request(app, 'GET', '/api/echo?date[$gt]=x&nom=Jo&a.b=1');

  /* Express 4 lit « date[$gt] » comme un objet ({ date: { $gt } }), que le
     nettoyeur vide ; Express 5 en fait par défaut une clé plate, inoffensive.
     Dans les deux cas, aucun opérateur $ ni clé à point n'atteint la route. */
  const extended = Number(require('express/package.json').version.split('.')[0]) < 5;
  assert.deepEqual(response.body.data, extended ? { date: {}, nom: 'Jo' } : { 'date[$gt]': 'x', nom: 'Jo' });
  assert.doesNotMatch(JSON.stringify(response.body.data), /"\$|"a\.b"/);
});

test('options.mongoSanitize: false disables the sanitizer entirely', async () => {
  const { app } = createTestApp({
    mongoSanitize: false,
    extendRoutes: (extendedApp) => {
      extendedApp.post('/api/echo', (req, res) => res.status(200).json({ success: true, data: req.body }));
    }
  });

  const response = await request(app, 'POST', '/api/echo', {
    body: { date: { $gt: '' } }
  });

  assert.deepEqual(response.body.data, { date: { $gt: '' } });
});

test('users routes write only allowed fields: id, password and hashes in the body are dropped', async () => {
  const usersStore = createMemoryUsersStore({ users: testUsers() });
  const { app } = createTestApp({ usersStore });
  const token = await login(app, 'owner@example.test');

  const created = await request(app, 'POST', '/users', {
    headers: { authorization: `Bearer ${token}` },
    body: { email: 'mass@example.test', role: 'member', id: 'user-owner', password: 'chosen', passwordHash: 'scrypt$forged', isVerified: true }
  });
  assert.equal(created.status, 201);
  assert.notEqual(created.body.data.id, 'user-owner', 'an id in the body never overwrites an account');
  const stored = await usersStore.findById(created.body.data.id);
  assert.equal(stored.password, undefined);
  assert.equal(stored.passwordHash, undefined);
  assert.equal(stored.isVerified, undefined);
  assert.equal((await usersStore.findById('user-owner')).email, 'owner@example.test');

  const patched = await request(app, 'PATCH', `/users/${created.body.data.id}`, {
    headers: { authorization: `Bearer ${token}` },
    body: { name: 'Renamed', password: 'changed', passwordHash: 'scrypt$forged' }
  });
  assert.equal(patched.status, 200);
  const after = await usersStore.findById(created.body.data.id);
  assert.equal(after.name, 'Renamed');
  assert.equal(after.password, undefined);
  assert.equal(after.passwordHash, undefined);
});

test('an admin cannot grant an admin role nor touch another admin; an owner can', async () => {
  const usersStore = createMemoryUsersStore({
    users: [
      { id: 'user-owner', email: 'owner@example.test', role: 'owner', passwordHash: TEST_PASSWORD_HASH },
      { id: 'user-admin', email: 'admin@example.test', role: 'admin', passwordHash: TEST_PASSWORD_HASH },
      { id: 'user-admin-2', email: 'admin2@example.test', role: 'admin', passwordHash: TEST_PASSWORD_HASH },
      { id: 'user-member', email: 'member@example.test', role: 'member', passwordHash: TEST_PASSWORD_HASH }
    ]
  });
  const { app } = createTestApp({ usersStore });
  const admin = await login(app, 'admin@example.test');
  const owner = await login(app, 'owner@example.test');
  const as = (token) => ({ authorization: `Bearer ${token}` });

  assert.equal((await request(app, 'POST', '/users', { headers: as(admin), body: { email: 'boss@example.test', role: 'owner' } })).status, 403);
  assert.equal((await request(app, 'POST', '/users', { headers: as(admin), body: { email: 'adm@example.test', role: 'admin' } })).status, 403);
  assert.equal((await request(app, 'PATCH', '/users/user-member', { headers: as(admin), body: { role: 'owner' } })).status, 403);
  assert.equal((await request(app, 'PATCH', '/users/user-admin', { headers: as(admin), body: { role: 'owner' } })).status, 403, 'no self-promotion');
  assert.equal((await request(app, 'PATCH', '/users/user-admin-2', { headers: as(admin), body: { name: 'x' } })).status, 403);
  assert.equal((await request(app, 'PATCH', '/users/user-owner', { headers: as(admin), body: { email: 'mine@example.test' } })).status, 403);
  assert.equal((await usersStore.findById('user-member')).role, 'member');

  assert.equal((await request(app, 'POST', '/users', { headers: as(admin), body: { email: 'staff@example.test', role: 'member' } })).status, 201);
  assert.equal((await request(app, 'PATCH', '/users/user-member', { headers: as(admin), body: { name: 'Member' } })).status, 200);
  assert.equal((await request(app, 'PATCH', '/users/user-admin', { headers: as(admin), body: { name: 'Me' } })).status, 200, 'an admin edits their own name');

  assert.equal((await request(app, 'PATCH', '/users/user-member', { headers: as(owner), body: { role: 'admin' } })).status, 200);
  assert.equal((await usersStore.findById('user-member')).role, 'admin');
});

test('a demoted admin loses the right at once (role read from the store, not the token)', async () => {
  const usersStore = createMemoryUsersStore({
    users: [
      { id: 'user-owner', email: 'owner@example.test', role: 'owner', passwordHash: TEST_PASSWORD_HASH },
      { id: 'user-admin', email: 'admin@example.test', role: 'admin', passwordHash: TEST_PASSWORD_HASH }
    ]
  });
  const { app } = createTestApp({ usersStore });
  const admin = await login(app, 'admin@example.test');
  await usersStore.update('user-admin', { role: 'member' });
  const r = await request(app, 'POST', '/users', { headers: { authorization: `Bearer ${admin}` }, body: { email: 'late@example.test', role: 'member' } });
  assert.equal(r.status, 403);
});

test('the default in-memory accounts carry no credentials: nobody signs in with them', async () => {
  const usersStore = createMemoryUsersStore();
  const owner = await usersStore.findByEmail('owner@example.test');
  assert.equal(owner.password, undefined);
  assert.equal(owner.passwordHash, undefined);
  const { app } = createTestApp({ usersStore });
  const response = await request(app, 'POST', '/auth/login', { body: { email: 'owner@example.test', password: 'password' } });
  assert.equal(response.status, 401);
});
