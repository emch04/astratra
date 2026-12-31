const { nativeTools } = require('../src');
const { createToolCaller } = require('@astratra/ai');

test('chaque outil web se dit externe : ce qu’il rend oblige à confirmer la suite', async () => {
  const ws = { search: async () => ({ query: 'x', results: [], report: {} }), read: async () => ({}), hasBrowser: true };
  const tools = nativeTools(ws);
  expect(tools.map((tool) => tool.external)).toEqual([true, true, true, true]);
  const done = [];
  const send = { name: 'send', description: 'x', parameters: { type: 'object' }, kind: 'confirm', risk: 'LOW', run: async () => ({ data: 'prêt' }), perform: async () => { done.push(1); return { data: 'envoyé' }; }, undo: async () => {} };
  const call = createToolCaller({ tools: [...tools, send], confirmationPolicy: { threshold: 'MEDIUM' }, readsUntrusted: (tool) => tool.external === true });
  await call({ id: '1', name: 'web_search', args: { query: 'x' } });
  await call({ id: '2', name: 'send', args: {} });
  expect(done).toEqual([]);
});
