const { askChatModel, createLocalModelsClient } = require('../src');

const stream = (calls) => new globalThis.Response(`data: ${JSON.stringify({ choices: [{ delta: { tool_calls: calls } }] })}\n\n`, { headers: { 'content-type': 'text/event-stream' } });
const call = (index, name) => ({ index, id: name, function: { name, arguments: '{}' } });
const ask = (calls) => askChatModel({ url: 'https://ia.example.test', model: 'm' }, { messages: [], tools: [{ name: 'ok' }] }, { onText() {}, fetch: async () => stream(calls) });

test('un appel d’outil à un rang démesuré ou négatif est ignoré, sans bloquer le serveur', async () => {
  const started = Date.now();
  const answer = await ask([call(0, 'ok'), call(4_000_000_000, 'loin'), call(-1, 'avant')]);
  expect(Date.now() - started).toBeLessThan(500);
  expect(answer.toolCalls.map((c) => c.name)).toEqual(['ok']);
});

test('les places des noms trouvés suivent le texte, même après un emoji', async () => {
  const texte = '👋 Bonjour Alice';
  const client = createLocalModelsClient({
    baseUrl: 'http://127.0.0.1:1',
    // Le service compte des caractères : l'emoji en vaut un, deux en JavaScript.
    fetch: async () => new globalThis.Response(JSON.stringify({ entites: [{ texte: 'Alice', type: 'personne', debut: 10, fin: 15, score: 0.9 }] }))
  });
  const [found] = await client.entites(texte, ['personne']);
  expect(texte.slice(found.debut, found.fin)).toBe('Alice');
});
