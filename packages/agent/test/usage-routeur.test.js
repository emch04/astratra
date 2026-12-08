'use strict';
// Le compte exact des jetons, du service jusqu'au budget de l'agent : un fournisseur `detailed` de @astratra/ai rend
// `usage`, le routeur le transmet, `usageOf` le prend au lieu de son estimation ; un compte mal formé ou géant ne
// fausse jamais le budget.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { createOpenAICompatibleProvider, createAnthropicProvider, createProviderRouter } = require('@astratra/ai');
const { createAgent, usageOf } = require('../src');
const { tool, call } = require('./helpers');

/* Un faux service : chaque appel rend le corps suivant de la liste (format OpenAI ou Anthropic). */
function fakeFetch(bodies) {
  const queue = [...bodies];
  return async () => new globalThis.Response(JSON.stringify(queue.shift()), { status: 200, headers: { 'content-type': 'application/json' } });
}
const openai = (content, usage, toolCalls) => ({ choices: [{ message: { role: 'assistant', content, ...(toolCalls ? { tool_calls: toolCalls } : {}) }, finish_reason: toolCalls ? 'tool_calls' : 'stop' }], ...(usage ? { usage } : {}) });
const lookupCall = (id) => [{ id, type: 'function', function: { name: 'lookup', arguments: '{}' } }];
function routed(provider) {
  const router = createProviderRouter({ providers: [provider] });
  const turn = async (request) => router.ask({ system: request.system, messages: request.messages, tools: request.tools }, {}, { signal: request.signal });
  return { router, turn };
}
const toRequest = (request) => request;

test('du service au budget : l’usage exact du routeur détaillé, jamais estimé', async () => {
  const fetch = fakeFetch([openai(null, { prompt_tokens: 1200, completion_tokens: 30 }, lookupCall('c1')), openai('Fini.', { prompt_tokens: 1260, completion_tokens: 8 })]);
  const { router, turn } = routed(createOpenAICompatibleProvider({ id: 'local', url: 'http://local.test/v1/chat/completions', fetch, detailed: true, toRequest, models: [{ id: 'm' }] }));
  try {
    const task = await createAgent({ guards: false, tools: [tool('lookup')], turn, pricing: { inputPerMillion: 1, outputPerMillion: 2 } }).run({ question: 'Cherche.' });
    assert.equal(task.state, 'completed');
    assert.deepEqual(task.usageHistory.map((u) => [u.inputTokens, u.outputTokens, u.estimated]), [[1200, 30, false], [1260, 8, false]]);
    assert.deepEqual({ ...task.usage }, { inputTokens: 2460, outputTokens: 38, cost: (2460 * 1 + 38 * 2) / 1000000 });
  } finally { router.stop(); }
});

test('un plafond en euros s’arrête au jeton près, d’après le compte annoncé (format Messages, cache compris)', async () => {
  const message = (content, usage) => ({ id: 'msg', type: 'message', role: 'assistant', model: 'm', content, stop_reason: content[0].type === 'tool_use' ? 'tool_use' : 'end_turn', usage });
  const useTool = (id) => [{ type: 'tool_use', id, name: 'lookup', input: {} }];
  const fetch = fakeFetch([
    message(useTool('a'), { input_tokens: 100, cache_read_input_tokens: 400000, output_tokens: 50 }),
    message(useTool('b'), { input_tokens: 100, cache_read_input_tokens: 600000, output_tokens: 50 }),
    message([{ type: 'text', text: 'Bilan.' }], { input_tokens: 10, output_tokens: 5 })
  ]);
  const { router, turn } = routed(createAnthropicProvider({ url: 'http://local.test/v1/messages', fetch, detailed: true, toRequest, models: [{ id: 'm' }] }));
  try {
    // 1 € par million d'entrées : 0,4001 € après le premier tour, 1,0002 € après le deuxième → arrêt avant un troisième outil.
    const task = await createAgent({ guards: false, tools: [tool('lookup')], turn, budget: { maxCost: 1 }, pricing: { inputPerMillion: 1, outputPerMillion: 0 } }).run({ question: 'Cherche.' });
    assert.equal(task.stopReason, 'cost');
    assert.equal(task.usageHistory.filter((u) => u.phase === 'execution').length, 2);
    assert.ok(task.usageHistory.every((u) => u.estimated === false));
    assert.equal(task.usage.inputTokens, 1000210);
  } finally { router.stop(); }
});

test('un service sans usage : l’estimation, comme avant', async () => {
  const fetch = fakeFetch([openai('Fini.')]);
  const { router, turn } = routed(createOpenAICompatibleProvider({ id: 'local', url: 'http://local.test/v1/chat/completions', fetch, detailed: true, toRequest, models: [{ id: 'm' }] }));
  try {
    const task = await createAgent({ guards: false, turn }).run({ question: 'Salut.' });
    assert.equal(task.usageHistory[0].estimated, true);
    assert.ok(task.usage.inputTokens > 0);
  } finally { router.stop(); }
});

test('usageOf : un compte fractionnaire, géant ou non fini est estimé ; un coût hors bornes est recalculé, borné', () => {
  for (const bad of [1.5, 1e308, 2 ** 53, Infinity, -1, '12', null]) {
    const usage = usageOf('12345678', { text: 'abcd', usage: { inputTokens: bad, outputTokens: 3 } });
    assert.equal(usage.estimated, true, String(bad));
    assert.ok(Number.isSafeInteger(usage.inputTokens), String(bad));
    assert.equal(usage.outputTokens, 3);
  }
  assert.equal(usageOf('', { usage: { inputTokens: 10, outputTokens: 0, cost: 1e308 } }, { inputPerMillion: 100000 }).cost, 1);
  assert.equal(usageOf('', { usage: { inputTokens: Number.MAX_SAFE_INTEGER, outputTokens: 0 } }, { inputPerMillion: 1e300 }).cost, Number.MAX_SAFE_INTEGER);
  assert.deepEqual(usageOf('', { usage: { inputTokens: 0, outputTokens: 0, cost: 0 } }), { inputTokens: 0, outputTokens: 0, estimated: false, cost: 0 });
});

test('un service qui annonce des comptes absurdes ne casse ni le total ni le budget', async () => {
  let turns = 0;
  const task = await createAgent({ guards: false, tools: [tool('lookup')], budget: { maxTokens: 1000000 }, turn: () => (++turns <= 3 ? { toolCalls: [call('lookup', `c${turns}`)], usage: { inputTokens: 1e308, outputTokens: 1e308, cost: 1e308 } } : { text: 'Fini.', usage: { inputTokens: 1e308, outputTokens: 1e308 } }) }).run({ question: 'Travaille.' });
  for (const field of ['inputTokens', 'outputTokens', 'cost']) assert.ok(Number.isFinite(task.usage[field]), field);
  assert.ok(task.usageHistory.every((u) => u.estimated === true));
  assert.equal(JSON.parse(JSON.stringify(task)).usage.inputTokens, task.usage.inputTokens, 'le total survit à l’enregistrement');
});
