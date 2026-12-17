const test = require('node:test');
const assert = require('node:assert/strict');
const { performance } = require('node:perf_hooks');
const { hashPassword, verifyPasswordHash } = require('@astratra/security');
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

// ─── Credentials are texts ──────────────────────────────────────────────────

test('ATTACK: an address or a password sent as an array or an object is refused, and verifyPassword never sees it', async () => {
  const seen = [];
  const { base, close } = await serve({
    verifyPassword: async (user, password) => {
      seen.push([user.email, password]);
      return verifyTestPassword(user, password);
    }
  });
  try {
    const owner = 'owner@example.test';
    for (const [name, body] of Object.entries({
      emailArray: { email: [owner], password: TEST_PASSWORD },
      passwordArray: { email: owner, password: [TEST_PASSWORD] },
      bothArrays: { email: [owner], password: [TEST_PASSWORD] },
      nestedArray: { email: [[owner]], password: TEST_PASSWORD },
      twoAddresses: { email: [owner, owner], password: TEST_PASSWORD },
      object: { email: { toString: owner }, password: TEST_PASSWORD },
      number: { email: owner, password: 12345678 },
      boolean: { email: true, password: TEST_PASSWORD }
    })) {
      const response = await post(base, '/auth/login', body);
      const answer = await response.json();
      assert.equal(response.status, 400, name);
      assert.equal(answer.data && answer.data.token, undefined, name);
    }
    // A key given twice in the raw body: the last one counts, and it is an array.
    const raw = await post(base, '/auth/login', `{"email":"${owner}","password":"${TEST_PASSWORD}","email":["${owner}"]}`);
    assert.equal(raw.status, 400);
    assert.deepEqual(seen, []);
    // The plain login still works.
    assert.equal((await post(base, '/auth/login', { email: owner, password: TEST_PASSWORD })).status, 200);
  } finally {
    await close();
  }
});

test('ATTACK: forgot-password and reset-password refuse arrays as well', async () => {
  const sent = [];
  const { base, close } = await serve({
    hashPassword,
    passwordReset: { send: async (payload) => { sent.push(payload); } },
    passwordResetStore: createMemoryPasswordResetStore()
  });
  try {
    assert.equal((await post(base, '/auth/forgot-password', { email: ['owner@example.test'] })).status, 400);
    assert.deepEqual(sent, []);
    await post(base, '/auth/forgot-password', { email: 'owner@example.test' });
    const { token } = sent[0];
    assert.equal((await post(base, '/auth/reset-password', { token: [token], password: 'Un-Autre-Secret-9!' })).status, 400);
    assert.equal((await post(base, '/auth/reset-password', { token, password: ['Un-Autre-Secret-9!'] })).status, 400);
    // Neither attempt used the link up: the real one still works.
    assert.equal((await post(base, '/auth/reset-password', { token, password: 'Un-Autre-Secret-9!' })).status, 200);
  } finally {
    await close();
  }
});

// ─── Response times ─────────────────────────────────────────────────────────

test('ATTACK: a refused login takes the same time whether the address has an account or not', async () => {
  // A verifyPassword that costs 40 ms, like a real password hash.
  const calls = [];
  const { base, close } = await serve({
    hashPassword,
    verifyPassword: async (user, password) => {
      calls.push(user);
      await new Promise((done) => setTimeout(done, 40));
      return verifyTestPassword(user, password);
    }
  });
  try {
    const known = [];
    const unknown = [];
    for (let i = 0; i < 7; i += 1) {
      known.push(await timed(() => post(base, '/auth/login', { email: 'owner@example.test', password: 'faux' })));
      unknown.push(await timed(() => post(base, '/auth/login', { email: `ghost${i}@example.test`, password: 'faux' })));
    }
    assert.ok(Math.abs(median(known) - median(unknown)) < 20, `known ${median(known).toFixed(1)} ms, unknown ${median(unknown).toFixed(1)} ms`);
    // The unknown addresses went through verifyPassword with a decoy account, which carries a hash to compare with.
    const decoys = calls.filter((user) => user.decoy === true);
    assert.equal(decoys.length, 7);
    assert.match(String(decoys[0].passwordHash), /^scrypt\$/);
    assert.equal(decoys[0].email, 'ghost0@example.test');
  } finally {
    await close();
  }
});

test('ATTACK: a verifyPassword that says yes to the decoy account opens nothing', async () => {
  const { base, close } = await serve({ hashPassword, verifyPassword: async () => true });
  try {
    const response = await post(base, '/auth/login', { email: 'ghost@example.test', password: 'whatever' });
    assert.equal(response.status, 401);
    assert.equal(response.headers.get('set-cookie'), null);
  } finally {
    await close();
  }
});

/* Known and unknown addresses, one after the other, after a first login that lets the server learn what one costs. */
async function compareTimes(options, others) {
  const { base, close } = await serve(options);
  try {
    await post(base, '/auth/login', { email: 'owner@example.test', password: 'faux' });
    const known = [];
    const compared = [];
    for (let i = 0; i < 7; i += 1) {
      known.push(await timed(() => post(base, '/auth/login', { email: 'owner@example.test', password: 'faux' })));
      compared.push(await timed(() => post(base, '/auth/login', { email: others(i), password: 'faux' })));
    }
    const [a, b] = [median(known), median(compared)];
    assert.ok(Math.abs(a - b) < Math.max(12, a * 0.35), `known ${a.toFixed(1)} ms, other ${b.toFixed(1)} ms`);
  } finally {
    await close();
  }
}
const ghost = (i) => `ghost${i}@example.test`;

test('ATTACK: without hashPassword, an ordinary verifyPasswordHash does not tell which addresses have an account', async () => {
  const passwordHash = await hashPassword(TEST_PASSWORD);
  await compareTimes({
    usersStore: createMemoryUsersStore({ users: [{ id: '1', email: 'owner@example.test', role: 'owner', passwordHash }] }),
    verifyPassword: (user, password) => (user.passwordHash ? verifyPasswordHash(password, user.passwordHash) : false)
  }, ghost);
});

test('ATTACK: another hash, whose check gives up at once on a hash it does not know, tells nothing either', async () => {
  await compareTimes({
    verifyPassword: async (user, password) => {
      if (user.decoy) return false;
      await new Promise((done) => setTimeout(done, 60));
      return verifyTestPassword(user, password);
    }
  }, ghost);
});

test('ATTACK: an account without a password (Google, Apple) is not told apart by its quick refusal', async () => {
  await compareTimes({
    usersStore: createMemoryUsersStore({ users: [...testUsers(), { id: 'sans', email: 'google@example.test', role: 'member' }] }),
    verifyPassword: async (user, password) => {
      if (user.id === 'sans') return false;
      await new Promise((done) => setTimeout(done, 60));
      return verifyTestPassword(user, password);
    }
  }, () => 'google@example.test');
});

test('a good password never waits for the others: only refusals are evened out', async () => {
  let slow = true;
  const { base, close } = await serve({
    verifyPassword: async (user, password) => {
      if (slow) await new Promise((done) => setTimeout(done, 400));
      return verifyTestPassword(user, password);
    }
  });
  try {
    await post(base, '/auth/login', { email: 'owner@example.test', password: 'faux' });
    slow = false;
    const spent = await timed(() => post(base, '/auth/login', { email: 'owner@example.test', password: TEST_PASSWORD }));
    assert.ok(spent < 250, `${spent.toFixed(1)} ms`);
  } finally {
    await close();
  }
});

test('a verifyPassword that throws on the decoy account still answers 401, and the decoy has a hash even without hashPassword', async () => {
  const calls = [];
  const { base, close } = await serve({
    verifyPassword: async (user) => {
      calls.push(user);
      throw new Error('no hash on this account');
    }
  });
  try {
    assert.equal((await post(base, '/auth/login', { email: 'ghost@example.test', password: 'whatever' })).status, 401);
    assert.equal(calls.length, 1);
    assert.equal(calls[0].decoy, true);
    assert.match(String(calls[0].passwordHash), /^scrypt\$/);
  } finally {
    await close();
  }
});

test('ATTACK: forgot-password answers without waiting for the mail (a slow transport tells nothing)', async () => {
  let delivered = 0;
  const { base, close } = await serve({
    hashPassword,
    passwordReset: { send: async () => { await new Promise((done) => setTimeout(done, 300)); delivered += 1; } },
    passwordResetStore: createMemoryPasswordResetStore()
  });
  try {
    const known = await timed(() => post(base, '/auth/forgot-password', { email: 'owner@example.test' }));
    const unknown = await timed(() => post(base, '/auth/forgot-password', { email: 'ghost@example.test' }));
    assert.ok(known < 150, `known address answered in ${known.toFixed(1)} ms`);
    assert.ok(Math.abs(known - unknown) < 100, `known ${known.toFixed(1)} ms, unknown ${unknown.toFixed(1)} ms`);
    // The mail still leaves.
    await new Promise((done) => setTimeout(done, 400));
    assert.equal(delivered, 1);
  } finally {
    await close();
  }
});

test('a mail transport that fails, at once or later, changes neither the answer nor the process', async () => {
  for (const send of [() => { throw new Error('down'); }, async () => { throw new Error('down'); }]) {
    const { base, close } = await serve({ hashPassword, passwordReset: { send }, passwordResetStore: createMemoryPasswordResetStore() });
    try {
      assert.equal((await post(base, '/auth/forgot-password', { email: 'owner@example.test' })).status, 200);
      await new Promise((done) => setTimeout(done, 20));
    } finally {
      await close();
    }
  }
});

// ─── The accounts summary ───────────────────────────────────────────────────

const signIn = async (base, email) => (await (await post(base, '/auth/login', { email, password: TEST_PASSWORD })).json()).data.token;
const summary = (base, token) => fetch(base + '/dashboard/summary', { headers: token ? { authorization: `Bearer ${token}` } : {} });

test('ATTACK: an ordinary account does not read the number of accounts by role', async () => {
  const { base, close } = await serve();
  try {
    const member = await summary(base, await signIn(base, 'member@example.test'));
    assert.equal(member.status, 403);
    assert.equal(JSON.stringify(await member.json()).includes('roleBreakdown'), false);
    assert.equal((await summary(base)).status, 401);
    const owner = await summary(base, await signIn(base, 'owner@example.test'));
    assert.equal(owner.status, 200);
    assert.deepEqual((await owner.json()).data.roleBreakdown, { owner: 1, member: 1 });
  } finally {
    await close();
  }
});

test('dashboard: false does not mount the route; access "authenticated" opens it to every signed-in account', async () => {
  const off = await serve({ dashboard: false });
  try {
    assert.equal((await summary(off.base, await signIn(off.base, 'owner@example.test'))).status, 404);
  } finally {
    await off.close();
  }
  const open = await serve({ dashboard: { access: 'authenticated' } });
  try {
    assert.equal((await summary(open.base, await signIn(open.base, 'member@example.test'))).status, 200);
    assert.equal((await summary(open.base)).status, 401);
  } finally {
    await open.close();
  }
});
