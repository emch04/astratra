/** Two people, one phone: a request the first one left behind never leaves with the second one's token. */
const { createApiClient, createSecureSession, createMemoryKeystore } = require('../src');

test("a request refused after its author signed out is neither renewed nor replayed with the next person's token", async () => {
  const session = createSecureSession({ keystore: createMemoryKeystore() });
  await session.save({ accessToken: 'alice', refreshToken: 'ra' });
  let open;
  const slow = new Promise((ok) => { open = ok; });
  const sent = [];
  let refreshes = 0;
  let expired = 0;
  const api = createApiClient({
    baseUrl: 'https://x.test/api',
    session,
    fetch: async (_url, init) => {
      const token = init.headers.get('Authorization');
      sent.push(`${init.body} with ${token}`);
      if (token === 'Bearer alice') { await slow; return new Response('{}', { status: 401 }); }
      return new Response('{"data":"done"}');
    },
    refresh: async () => { refreshes += 1; },
    onSessionExpired: () => { expired += 1; }
  });
  const call = api.request('/pay', { method: 'POST', body: 'from alice' });
  await new Promise((ok) => setImmediate(ok));
  await session.clear();
  await session.save({ accessToken: 'bob', refreshToken: 'rb' });
  open();
  await expect(call).rejects.toThrow();
  expect(sent).toEqual(['from alice with Bearer alice']);
  expect({ refreshes, expired }).toEqual({ refreshes: 0, expired: 0 });
  expect(await session.getAccessToken()).toBe('bob');
});
