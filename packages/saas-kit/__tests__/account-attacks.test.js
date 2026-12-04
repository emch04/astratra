const test = require('node:test');
const assert = require('node:assert/strict');
const { performance } = require('node:perf_hooks');
const { hashPassword } = require('@astratra/security');
const { createSaasApp, createMemoryUsersStore, createMemoryPasswordResetStore } = require('../src');
const { TEST_PASSWORD, testUsers, verifyTestPassword } = require('./fixtures');

/*
 * Attack tests for the account routes, each written from an attack that worked against a real application built
 * on this package (security review, December 2026): the login limiter skipped by another spelling of the route, an
 * address sent as an array, response times that told which addresses have an account, and the accounts summary
 * read by any signed-in account.
 */
const SECRET = 'saas-kit-test-secret';

async function serve(options = {}) {
  const app = createSaasApp({
    jwtSecret: SECRET,
    notify: async () => ({ queued: true }),
    usersStore: createMemoryUsersStore({ users: testUsers() }),
    verifyPassword: verifyTestPassword,
    apiRateLimit: { max: 100000 },
    loginRateLimit: { max: 100000 },
    ...options
  });
  const server = await new Promise((ok) => { const s = app.listen(0, '127.0.0.1', () => ok(s)); });
  const base = `http://127.0.0.1:${server.address().port}`;
  return { base, close: () => new Promise((ok) => { server.close(ok); server.closeAllConnections(); }) };
}

const post = (base, path, body, token) => fetch(base + path, {
  method: 'POST',
  headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) },
  body: typeof body === 'string' ? body : JSON.stringify(body)
});
const statuses = async (count, send) => {
  const all = [];
  for (let i = 0; i < count; i += 1) all.push((await send(i)).status);
  return all;
};
const median = (times) => [...times].sort((a, b) => a - b)[Math.floor(times.length / 2)];
const timed = async (send) => {
  const start = performance.now();
  await send();
  return performance.now() - start;
};

// ─── The login limiter and the spellings of a route ─────────────────────────

test('ATTACK: the login limiter counts "/auth/LOGIN" and "/auth/login/" like "/auth/login"', async () => {
  const wrong = { email: 'owner@example.test', password: 'faux' };
  for (const path of ['/auth/LOGIN', '/auth/login/', '/AUTH/Login/', '/auth/Login']) {
    const { base, close } = await serve({ loginRateLimit: { max: 3 } });
    try {
      const seen = await statuses(8, () => post(base, path, wrong));
      assert.deepEqual(seen, [401, 401, 401, 429, 429, 429, 429, 429], path);
      // The right password does not get in once the limit is reached, by any spelling.
      assert.equal((await post(base, path, { email: 'owner@example.test', password: TEST_PASSWORD })).status, 429, path);
      assert.equal((await post(base, '/auth/login', { email: 'owner@example.test', password: TEST_PASSWORD })).status, 429, path);
    } finally {
      await close();
    }
  }
});

test('ATTACK: the spellings share one count with the plain route (no fresh allowance per spelling)', async () => {
  const { base, close } = await serve({ loginRateLimit: { max: 3 } });
  try {
    const wrong = { email: 'owner@example.test', password: 'faux' };
    const seen = [];
    for (const path of ['/auth/login', '/auth/LOGIN', '/auth/login/', '/AUTH/LOGIN/', '/auth/Login', '/auth/login']) seen.push((await post(base, path, wrong)).status);
    assert.deepEqual(seen, [401, 401, 401, 429, 429, 429]);
  } finally {
    await close();
  }
});

test('ATTACK: forgot-password and reset-password are limited under every spelling too', async () => {
  for (const [path, body] of [
    ['/auth/Forgot-Password', { email: 'ghost@example.test' }],
    ['/auth/forgot-password/', { email: 'ghost@example.test' }],
    ['/auth/Reset-Password', { token: 'a'.repeat(64), password: 'Un-Autre-Secret-9!' }],
    ['/auth/reset-password/', { token: 'a'.repeat(64), password: 'Un-Autre-Secret-9!' }]
  ]) {
    const { base, close } = await serve({
      loginRateLimit: { max: 2 },
      hashPassword,
      passwordReset: { send: async () => {} },
      passwordResetStore: createMemoryPasswordResetStore()
    });
    try {
      const seen = await statuses(5, () => post(base, path, body));
      assert.notEqual(seen[0], 429, path);
      assert.deepEqual(seen.slice(2), [429, 429, 429], path);
    } finally {
      await close();
    }
  }
});

test('the limiter still honours the skip given by the application, under every spelling', async () => {
  const { base, close } = await serve({ loginRateLimit: { max: 1, skip: () => true } });
  try {
    const seen = await statuses(4, () => post(base, '/auth/LOGIN', { email: 'owner@example.test', password: 'faux' }));
    assert.deepEqual(seen, [401, 401, 401, 401]);
  } finally {
    await close();
  }
});

