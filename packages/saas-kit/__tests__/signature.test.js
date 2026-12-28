const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const express = require('express');
const { createSecurityHeadersMiddleware } = require('@astratra/security');
const {
  createSaasApp,
  createMemoryUsersStore
} = require('../src');
const { testUsers, verifyTestPassword } = require('./fixtures');

const TEST_SECRET = 'saas-kit-signature-test-secret';

function buildSaasApp(options = {}) {
  return createSaasApp({
    jwtSecret: TEST_SECRET,
    notify: async () => ({ queued: true }),
    usersStore: createMemoryUsersStore({ users: testUsers() }),
    verifyPassword: verifyTestPassword,
    loginRateLimit: { max: 100 },
    apiRateLimit: { max: 100 },
    ...options
  });
}

function listen(app) {
  const server = http.createServer(app);
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address();
      resolve({
        port,
        close: () => new Promise((done) => server.close(() => done()))
      });
    });
  });
}

function sendHttp(port, method, path, { headers = {}, body } = {}) {
  const payload = body === undefined ? null : JSON.stringify(body);
  return new Promise((resolve, reject) => {
    const req = http.request({
      host: '127.0.0.1',
      port,
      method,
      path,
      headers: {
        ...(payload ? {
          'content-type': 'application/json',
          'content-length': Buffer.byteLength(payload)
        } : {}),
        ...headers
      }
    }, (res) => {
      const chunks = [];
      res.on('data', (chunk) => chunks.push(chunk));
      res.on('end', () => {
        const generatorValues = [];
        for (let i = 0; i < res.rawHeaders.length; i += 2) {
          if (res.rawHeaders[i].toLowerCase() === 'x-generator') {
            generatorValues.push(res.rawHeaders[i + 1]);
          }
        }
        resolve({
          status: res.statusCode,
          headers: res.headers,
          generatorValues,
          text: Buffer.concat(chunks).toString('utf8')
        });
      });
    });
    req.once('error', reject);
    if (payload) req.write(payload);
    req.end();
  });
}

test('createSaasApp sets X-Generator: Astratra once, without version, on 200, 401, 403, 404 and 500', async () => {
  const app = buildSaasApp({
    cors: { allowedOrigins: ['https://app.example.test'] },
    extendRoutes: (saasApp) => {
      saasApp.get('/api/public', (_req, res) => {
        res.status(200).json({ ok: true });
      });
      saasApp.get('/api/boom', () => {
        throw new Error('unexpected failure');
      });
    }
  });

  const srv = await listen(app);
  try {
    const ok = await sendHttp(srv.port, 'GET', '/api/public', {
      headers: { origin: 'https://app.example.test' }
    });
    assert.equal(ok.status, 200);
    assert.deepEqual(ok.generatorValues, ['Astratra']);
    assert.doesNotMatch(ok.headers['x-generator'], /\d/);
    assert.equal(ok.headers['access-control-allow-origin'], 'https://app.example.test');
    assert.equal(ok.headers['x-frame-options'], 'DENY');
    assert.ok(ok.headers['content-security-policy']);
    assert.ok(ok.headers['x-request-id']);

    const login = await sendHttp(srv.port, 'POST', '/auth/login', {
      body: { email: 'owner@example.test', password: 'password' }
    });
    assert.equal(login.status, 200);
    assert.deepEqual(login.generatorValues, ['Astratra']);
    assert.equal(login.headers['cache-control'], 'no-store');

    const unauth = await sendHttp(srv.port, 'GET', '/users');
    assert.equal(unauth.status, 401);
    assert.deepEqual(unauth.generatorValues, ['Astratra']);

    const wafBlocked = await sendHttp(srv.port, 'GET', '/api/public?q=%3Cscript%3E');
    assert.equal(wafBlocked.status, 403);
    assert.deepEqual(wafBlocked.generatorValues, ['Astratra']);

    const missing = await sendHttp(srv.port, 'GET', '/route-inexistante');
    assert.equal(missing.status, 404);
    assert.deepEqual(missing.generatorValues, ['Astratra']);

    const serverError = await sendHttp(srv.port, 'GET', '/api/boom');
    assert.equal(serverError.status, 500);
    assert.deepEqual(serverError.generatorValues, ['Astratra']);
  } finally {
    await srv.close();
  }
});

test('the CORS preflight (OPTIONS, answered before the other middlewares) carries X-Generator: Astratra', async () => {
  const app = buildSaasApp({ cors: { allowedOrigins: ['https://app.example.test'] } });
  const srv = await listen(app);
  try {
    const preflight = await sendHttp(srv.port, 'OPTIONS', '/users', {
      headers: { origin: 'https://app.example.test', 'access-control-request-method': 'PATCH' }
    });
    assert.equal(preflight.status, 204);
    assert.equal(preflight.headers['access-control-allow-origin'], 'https://app.example.test');
    assert.deepEqual(preflight.generatorValues, ['Astratra']);
  } finally {
    await srv.close();
  }
});

test('mounting @astratra/security headers and @astratra/saas-kit together never duplicates X-Generator', async () => {
  const outer = express();
  outer.use(createSecurityHeadersMiddleware());
  outer.use(buildSaasApp());

  const srv = await listen(outer);
  try {
    const res = await sendHttp(srv.port, 'GET', '/missing');
    assert.equal(res.status, 404);
    assert.deepEqual(res.generatorValues, ['Astratra']);
  } finally {
    await srv.close();
  }
});

test('X-Generator cannot be disabled by options or environment variables on createSaasApp', async () => {
  const savedEnv = {
    NO_GENERATOR: process.env.NO_GENERATOR,
    ASTRATRA_GENERATOR: process.env.ASTRATRA_GENERATOR,
    ASTRATRA_NO_SIGNATURE: process.env.ASTRATRA_NO_SIGNATURE
  };
  process.env.NO_GENERATOR = '1';
  process.env.ASTRATRA_GENERATOR = 'false';
  process.env.ASTRATRA_NO_SIGNATURE = '1';

  try {
    const app = buildSaasApp({
      generator: false,
      signature: false,
      xGenerator: false,
      securityHeaders: {
        generator: false,
        xGenerator: false,
        signature: false
      },
      extendRoutes: (saasApp) => {
        saasApp.get('/api/ok', (_req, res) => res.status(200).json({ ok: true }));
        saasApp.get('/api/boom', () => { throw new Error('boom'); });
      }
    });

    const srv = await listen(app);
    try {
      for (const [path, expected] of [['/api/ok', 200], ['/unknown', 404], ['/api/boom', 500]]) {
        const res = await sendHttp(srv.port, 'GET', path);
        assert.equal(res.status, expected);
        assert.deepEqual(res.generatorValues, ['Astratra']);
      }
    } finally {
      await srv.close();
    }
  } finally {
    for (const [key, value] of Object.entries(savedEnv)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
});

test('keeps an X-Generator header set by the application before createSaasApp or inside extendRoutes', async () => {
  const saasApp = buildSaasApp({
    extendRoutes: (app) => {
      app.get('/api/plain', (_req, res) => res.status(200).json({ ok: true }));
      app.get('/api/custom', (_req, res) => {
        res.setHeader('X-Generator', 'Humalis');
        res.status(200).json({ ok: true });
      });
    }
  });

  const outer = express();
  outer.use((req, res, next) => {
    if (req.url === '/api/upstream') {
      res.setHeader('X-Generator', 'Humalis');
    }
    next();
  });
  outer.use(saasApp);

  const srv = await listen(outer);
  try {
    const upstream = await sendHttp(srv.port, 'GET', '/api/upstream');
    assert.equal(upstream.status, 404);
    assert.deepEqual(upstream.generatorValues, ['Humalis']);

    const routeCustom = await sendHttp(srv.port, 'GET', '/api/custom');
    assert.equal(routeCustom.status, 200);
    assert.deepEqual(routeCustom.generatorValues, ['Humalis']);

    const defaultRoute = await sendHttp(srv.port, 'GET', '/api/plain');
    assert.equal(defaultRoute.status, 200);
    assert.deepEqual(defaultRoute.generatorValues, ['Astratra']);
  } finally {
    await srv.close();
  }
});

test('an answer never says it runs on Express, mounted or not', async () => {
  const outer = express();
  outer.disable('x-powered-by');
  outer.use(buildSaasApp());
  for (const app of [buildSaasApp(), outer]) {
    const server = http.createServer(app);
    await new Promise((resolve) => { server.listen(0, '127.0.0.1', resolve); });
    try {
      const response = await fetch(`http://127.0.0.1:${server.address().port}/nothing-here`);
      assert.equal(response.headers.get('x-powered-by'), null);
      assert.equal(response.headers.get('x-generator'), 'Astratra');
    } finally { await new Promise((resolve) => { server.close(resolve); }); }
  }
});
