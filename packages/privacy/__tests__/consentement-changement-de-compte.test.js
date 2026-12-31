/* Un changement de compte pendant une lecture lente : le « oui » de la première personne ne s'enregistre pas chez la seconde. */
const { createConsentClient } = require('../src/consentClient');
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

test.each([[true], [false]])('le compte change pendant la lecture (session connue du client : %s)', async (known) => {
  let account = 'A';
  const server = { A: null, B: null };
  const local = new Map([['consent.ai.A', JSON.stringify({ granted: true, version: 1, decidedAt: '2026-01-01T00:00:00Z' })]]);
  const client = createConsentClient({
    version: 1,
    ...(known ? { currentSubject: () => account } : {}),
    local: { get: async (key) => local.get(key), set: async (key, value) => local.set(key, value) },
    remote: { get: async () => { await wait(30); return server[account]; }, put: async (decision) => { server[account] = decision; } }
  });
  const first = client.load('A');
  await wait(5);
  account = 'B';
  const second = known ? wait(60) : client.load('B');
  await Promise.all([first, second]);
  await wait(10);
  expect(server.B).toBeNull();
  if (!known) expect(client.state().subject).toBe('B');
  expect(local.has('consent.ai.B')).toBe(false);
});
