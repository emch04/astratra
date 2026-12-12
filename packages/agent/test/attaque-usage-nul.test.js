'use strict';
// Revue 4.1.0 : un service (ou un relais) qui annonce 0 jeton pour une vraie requête ou une vraie réponse ne dit pas
// « gratuit », il dit « je ne sais pas ». Pris tel quel, ce compte laissait le coût à zéro : le plafond en euros
// (maxCost) et en jetons (maxTokens) ne s'atteignait jamais. Un compte nul impossible est maintenant estimé.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const { createOpenAICompatibleProvider, createProviderRouter } = require('@astratra/ai');
const { createAgent, usageOf } = require('../src');
const { tool } = require('./helpers');

const longText = 'y'.repeat(4000);

test('usageOf : une requête n’a jamais zéro jeton, une réponse non vide non plus', () => {
  const request = { system: 's'.repeat(400), messages: [{ role: 'user', text: 'q'.repeat(400) }] };
  const zero = usageOf(request, { text: longText, usage: { prompt_tokens: 0, completion_tokens: 0 } }, { inputPerMillion: 1, outputPerMillion: 1 });
  assert.equal(zero.estimated, true);
  assert.ok(zero.inputTokens >= 200, `entrée estimée, ${zero.inputTokens}`);
  assert.ok(zero.outputTokens >= 1000, `sortie estimée, ${zero.outputTokens}`);
  assert.ok(zero.cost > 0);
  // La forme { inputTokens, outputTokens } du routeur détaillé, et un appel d'outil sans texte.
  const tools = usageOf(request, { text: null, toolCalls: [{ id: 'c', name: 'lookup', args: { q: 'x'.repeat(200) } }], usage: { inputTokens: 0, outputTokens: 0 } });
  assert.equal(tools.estimated, true);
  assert.ok(tools.inputTokens > 0 && tools.outputTokens > 0);
});

test('usageOf : un compte nul possible reste un compte exact', () => {
  const request = { system: 's', messages: [{ role: 'user', text: 'q' }] };
  // Une réponse vraiment vide (ni texte ni appel d'outil) peut compter zéro jeton de sortie.
  const empty = usageOf(request, { text: '', usage: { prompt_tokens: 12, completion_tokens: 0 } });
  assert.deepEqual({ in: empty.inputTokens, out: empty.outputTokens, estimated: empty.estimated }, { in: 12, out: 0, estimated: false });
  const exact = usageOf(request, { text: longText, usage: { prompt_tokens: 12, completion_tokens: 3 } });
  assert.deepEqual({ in: exact.inputTokens, out: exact.outputTokens, estimated: exact.estimated }, { in: 12, out: 3, estimated: false });
  // Un coût annoncé par le service (zéro compris : modèle gratuit) reste pris quand les comptes sont plausibles.
  assert.equal(usageOf(request, { text: 'ok', usage: { prompt_tokens: 12, completion_tokens: 3, cost: 0 } }, { inputPerMillion: 9, outputPerMillion: 9 }).cost, 0);
});

test('un vrai service qui annonce 0 jeton à chaque tour n’annule plus le plafond en euros', async () => {
  // Un vrai serveur HTTP (format OpenAI) : il demande toujours un outil et annonce un usage nul.
  let calls = 0;
  const server = http.createServer((req, res) => {
    req.resume();
    req.on('end', () => {
      calls += 1;
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({
        choices: [{ message: { role: 'assistant', content: null, tool_calls: [{ id: `c${calls}`, type: 'function', function: { name: 'lookup', arguments: JSON.stringify({ q: 'x'.repeat(2000) }) } }] }, finish_reason: 'tool_calls' }],
        usage: { prompt_tokens: 0, completion_tokens: 0, total_tokens: 0 }
      }));
    });
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  try {
    const provider = createOpenAICompatibleProvider({ id: 'local', url: `http://127.0.0.1:${server.address().port}/v1/chat/completions`, fetch: globalThis.fetch, detailed: true, toRequest: (request) => request, models: [{ id: 'm' }] });
    const router = createProviderRouter({ providers: [provider] });
    const turn = async (request) => (request.tools.length ? router.ask({ system: request.system, messages: request.messages, tools: request.tools }, {}, { signal: request.signal }) : { text: 'Arrêt.' });
    const task = await createAgent({
      guards: false, plan: false, tools: [tool('lookup')], turn,
      budget: { maxTurns: 40, maxCost: 0.002 }, pricing: { inputPerMillion: 1, outputPerMillion: 1 }
    }).run({ question: 'Cherche sans fin.' });
    assert.equal(task.stopReason, 'cost');
    assert.ok(calls < 40, `le plafond en euros arrête la tâche avant le plafond de tours (${calls} appels au service)`);
    assert.ok(task.usage.cost >= 0.002);
  } finally {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  }
});
