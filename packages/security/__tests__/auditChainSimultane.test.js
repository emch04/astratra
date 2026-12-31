/* Deux inscriptions en même temps lisaient la même dernière ligne : la chaîne semblait altérée alors que rien ne l'était. */
const { createAuditChain, createMemoryAuditStore } = require('../src');

const lent = (store) => ({ ...store, last: async () => { const l = await store.last(); await new Promise((ok) => { setTimeout(ok, 1); }); return l; } });

test('des inscriptions simultanées se suivent, dans l’ordre demandé', async () => {
  const store = createMemoryAuditStore();
  const chain = createAuditChain({ store: lent(store) });
  await Promise.all([1, 2, 3, 4, 5].map((i) => chain.record({ type: `t${i}` })));
  expect(store.entries.map((e) => e.type)).toEqual(['t1', 't2', 't3', 't4', 't5']);
  expect(await chain.verify()).toMatchObject({ intact: true, checked: 5 });
});

test('une inscription qui échoue ne bloque pas les suivantes', async () => {
  const store = createMemoryAuditStore();
  let once = true;
  const chain = createAuditChain({ store: { ...store, append: async (e) => { if (once) { once = false; throw new Error('coupure'); } return store.append(e); } } });
  const [first, second] = await Promise.all([chain.record({ type: 'a' }), chain.record({ type: 'b' })]);
  expect(first).toBeNull();
  expect(second.type).toBe('b');
  expect(await chain.verify()).toMatchObject({ intact: true, checked: 1 });
});
