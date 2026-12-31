const { createModelsClient } = require('../src');

const clientFor = (entities) => createModelsClient({ fetch: async () => new globalThis.Response(JSON.stringify({ entities, model: 'm' })), breaker: false });

test('les places des noms trouvés suivent le texte, même après un emoji', async () => {
  const text = '👋👋 Bonjour Alice et Alice';
  const result = await clientFor([
    { text: 'Alice', label: 'person', start: 11, end: 16, score: 0.9 },
    { text: 'Alice', label: 'person', start: 20, end: 25, score: 0.9 }
  ]).entities(text, ['person']);
  expect(result.ok).toBe(true);
  expect(result.entities.map((e) => text.slice(e.start, e.end))).toEqual(['Alice', 'Alice']);
  expect(new Set(result.entities.map((e) => e.start)).size).toBe(2);
});

test('sans emoji, rien ne change', async () => {
  const result = await clientFor([{ text: 'Zoé', label: 'person', start: 6, end: 9, score: 0.9 }]).entities('Salut Zoé', ['person']);
  expect(result.entities[0]).toMatchObject({ start: 6, end: 9 });
});
