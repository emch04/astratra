/*
 * Le compte exact des jetons (`usage`) dans le résultat détaillé (`detailed: true`) : format OpenAI (et llama.cpp,
 * qui le parle), Anthropic Messages, OpenAI Responses, Gemini ; en flux comme sans flux ; absent quand le service ne
 * le donne pas ou le donne mal formé (négatif, texte, fraction, géant). Les corps suivent la documentation de chaque
 * service (décembre 2026).
 *
 * Rejouer : pnpm --filter @astratra/ai exec jest __tests__/usage-jetons.test.js
 */
const {
  askChatModel, askAnthropicModel, createOpenAICompatibleProvider, createAnthropicProvider, createResponsesProvider,
  createGeminiProvider, createProviderRouter, createReversibleMasker
} = require('../src');
const { httpFixture, streamBack, sendJson, sse, anthropicMessage, anthropicStream, responsesBody, outputMessage, responsesStream } = require('./formatServers');

const KEY = ['test', 'usage', 'cle', 'jamais', 'montree'].join('-');
const servers = [];
const routers = [];
async function server(handle) { const fixture = await httpFixture(handle); servers.push(fixture); return fixture; }
afterEach(async () => {
  routers.splice(0).forEach((router) => router.stop());
  await Promise.all(servers.splice(0).map((fixture) => fixture.close()));
});
const sendRaw = (res, text) => { res.writeHead(200, { 'Content-Type': 'application/json' }); res.end(text); };
const streamed = { onText: () => {} };

const providers = {
  openai: (url, extra = {}) => createOpenAICompatibleProvider({ id: 'oa', url: `${url}/v1/chat/completions`, getKey: () => KEY, fetch: globalThis.fetch, detailed: true, models: [{ id: 'm' }], ...extra }),
  anthropic: (url, extra = {}) => createAnthropicProvider({ url: `${url}/v1/messages`, getKey: () => KEY, fetch: globalThis.fetch, detailed: true, models: [{ id: 'm' }], ...extra }),
  responses: (url, extra = {}) => createResponsesProvider({ id: 'resp', url: `${url}/v1/responses`, getKey: () => KEY, fetch: globalThis.fetch, detailed: true, models: [{ id: 'm' }], ...extra }),
  gemini: (url, extra = {}) => createGeminiProvider({ endpoint: `${url}/v1beta/models`, getKey: () => KEY, fetch: globalThis.fetch, detailed: true, models: [{ id: 'm' }], ...extra })
};
const call = (provider, ctx = {}) => provider.call('Salut', ctx, { id: 'm' });

/* ─── Corps des services ─── */
const openaiBody = (usage, content = 'Bonjour') => ({ id: 'chatcmpl-1', object: 'chat.completion', choices: [{ index: 0, message: { role: 'assistant', content }, finish_reason: 'stop' }], ...(usage === undefined ? {} : { usage }) });
const openaiChunks = (usageChunk) => sse([
  [null, { id: 'c', object: 'chat.completion.chunk', choices: [{ index: 0, delta: { role: 'assistant', content: 'Bon' } }] }],
  [null, { id: 'c', object: 'chat.completion.chunk', choices: [{ index: 0, delta: { content: 'jour' }, finish_reason: 'stop' }] }],
  ...(usageChunk ? [[null, usageChunk]] : []),
  [null, '[DONE]']
]);
const geminiBody = (usageMetadata, text = 'Bonjour') => ({ candidates: [{ content: { role: 'model', parts: [{ text }] }, finishReason: 'STOP' }], ...(usageMetadata === undefined ? {} : { usageMetadata }) });

describe('format OpenAI (et llama.cpp)', () => {
  test('sans flux : prompt_tokens et completion_tokens', async () => {
    const fake = await server(({ res }) => sendJson(res, openaiBody({ prompt_tokens: 13, completion_tokens: 18, total_tokens: 31, prompt_tokens_details: { cached_tokens: 4 }, completion_tokens_details: { reasoning_tokens: 6 } })));
    expect(await call(providers.openai(fake.url))).toEqual({ text: 'Bonjour', toolCalls: [], cut: false, usage: { inputTokens: 13, outputTokens: 18 } });
  });

  test('llama-server : usage et timings, sans flux puis en flux (dernier morceau, avec ou sans choix)', async () => {
    const usage = { completion_tokens: 48, prompt_tokens: 44, total_tokens: 92, prompt_tokens_details: { cached_tokens: 0 } };
    const timings = { cache_n: 0, prompt_n: 44, prompt_ms: 30.9, predicted_n: 48, predicted_ms: 661.1 };
    const fake = await server(({ body, res, requests }) => {
      if (!body.stream) return sendJson(res, { ...openaiBody(usage), timings });
      const separate = requests.length === 2;
      return streamBack(res, separate
        ? openaiChunks({ id: 'c', object: 'chat.completion.chunk', choices: [], usage, timings })
        : sse([[null, { choices: [{ delta: { content: 'Bonjour' } }] }], [null, { choices: [{ delta: {}, finish_reason: 'stop' }], usage, timings }], [null, '[DONE]']]));
    });
    const provider = providers.openai(fake.url, { getKey: undefined, streamUsage: true });
    expect((await call(provider)).usage).toEqual({ inputTokens: 44, outputTokens: 48 });
    expect((await call(provider, streamed)).usage).toEqual({ inputTokens: 44, outputTokens: 48 });
    expect((await call(provider, streamed)).usage).toEqual({ inputTokens: 44, outputTokens: 48 });
  });

  test('en flux : `streamUsage` demande l’usage (stream_options.include_usage) et le lit dans le morceau sans choix', async () => {
    const fake = await server(({ body, res }) => (body.stream
      ? streamBack(res, openaiChunks(body.stream_options?.include_usage ? { id: 'c', object: 'chat.completion.chunk', choices: [], usage: { prompt_tokens: 9, completion_tokens: 2, total_tokens: 11 } } : null))
      : sendJson(res, openaiBody({ prompt_tokens: 9, completion_tokens: 2 }))));
    const answer = await call(providers.openai(fake.url, { streamUsage: true }), streamed);
    expect(answer).toEqual({ text: 'Bonjour', toolCalls: [], cut: false, usage: { inputTokens: 9, outputTokens: 2 } });
    expect(fake.requests[0].body.stream_options).toEqual({ include_usage: true });
    await call(providers.openai(fake.url, { streamUsage: true }));
    expect(fake.requests[1].body).not.toHaveProperty('stream_options');
  });

  test('par défaut, rien de nouveau ne part ; un usage envoyé quand même dans le flux est lu, sinon il est absent', async () => {
    const fake = await server(({ res, requests }) => streamBack(res, openaiChunks(requests.length === 1 ? null : { choices: [], usage: { prompt_tokens: 3, completion_tokens: 1 } })));
    const provider = providers.openai(fake.url);
    const first = await call(provider, streamed);
    expect(first).toEqual({ text: 'Bonjour', toolCalls: [], cut: false });
    expect(fake.requests[0].body).not.toHaveProperty('stream_options');
    expect((await call(provider, streamed)).usage).toEqual({ inputTokens: 3, outputTokens: 1 });
  });

  test('appel d’outil : l’usage l’accompagne', async () => {
    const fake = await server(({ res }) => sendJson(res, { choices: [{ message: { role: 'assistant', content: null, tool_calls: [{ id: 't1', type: 'function', function: { name: 'chercher', arguments: '{"q":"x"}' } }] }, finish_reason: 'tool_calls' }], usage: { prompt_tokens: 50, completion_tokens: 12 } }));
    const answer = await call(providers.openai(fake.url, { toRequest: () => ({ messages: [{ role: 'user', text: 'a' }], tools: [{ name: 'chercher', parameters: { type: 'object' } }] }) }));
    expect(answer.toolCalls).toHaveLength(1);
    expect(answer.usage).toEqual({ inputTokens: 50, outputTokens: 12 });
  });

  test('sans `detailed`, le résultat ne change pas ; askChatModel ne rend l’usage que sur demande (io.usage)', async () => {
    const fake = await server(({ res }) => sendJson(res, openaiBody({ prompt_tokens: 13, completion_tokens: 18 })));
    expect(await call(providers.openai(fake.url, { detailed: undefined }))).toBe('Bonjour');
    const target = { url: `${fake.url}/v1/chat/completions`, key: KEY, model: 'm' };
    const request = { messages: [{ role: 'user', text: 'a' }] };
    expect(await askChatModel(target, request, { fetch: globalThis.fetch })).toEqual({ status: 200, text: 'Bonjour', cut: false });
    expect(await askChatModel(target, request, { fetch: globalThis.fetch, usage: true })).toEqual({ status: 200, text: 'Bonjour', cut: false, usage: { inputTokens: 13, outputTokens: 18 } });
  });
});

describe('Anthropic Messages', () => {
  test('sans flux : input_tokens et output_tokens', async () => {
    const fake = await server(({ res }) => sendJson(res, anthropicMessage([{ type: 'text', text: 'Bonjour' }])));
    expect(await call(providers.anthropic(fake.url))).toEqual({ text: 'Bonjour', toolCalls: [], cut: false, usage: { inputTokens: 12, outputTokens: 6 } });
  });

  test('cache : l’entrée totale compte les jetons écrits et lus dans le cache', async () => {
    const fake = await server(({ res }) => sendJson(res, { ...anthropicMessage([{ type: 'text', text: 'ok' }]), usage: { input_tokens: 5, cache_creation_input_tokens: 100, cache_read_input_tokens: 1000, output_tokens: 7 } }));
    expect((await call(providers.anthropic(fake.url))).usage).toEqual({ inputTokens: 1105, outputTokens: 7 });
  });

  test('en flux : l’entrée de message_start, la sortie cumulée de message_delta', async () => {
    const fake = await server(({ res }) => streamBack(res, anthropicStream([{ type: 'text', pieces: ['Bon', 'jour'] }])));
    expect(await call(providers.anthropic(fake.url), streamed)).toEqual({ text: 'Bonjour', toolCalls: [], cut: false, usage: { inputTokens: 25, outputTokens: 15 } });
  });

  test('en flux : un message_delta qui porte l’entrée cumulée (et le cache) la remplace ; null garde celle du début', async () => {
    const withInput = anthropicStream([{ type: 'text', pieces: ['ok'] }]).replace('"usage":{"output_tokens":15}', '"usage":{"input_tokens":30,"cache_read_input_tokens":70,"output_tokens":15}');
    const withNull = anthropicStream([{ type: 'text', pieces: ['ok'] }]).replace('"usage":{"output_tokens":15}', '"usage":{"input_tokens":null,"output_tokens":15}');
    const fake = await server(({ res, requests }) => streamBack(res, requests.length === 1 ? withInput : withNull));
    expect((await call(providers.anthropic(fake.url), streamed)).usage).toEqual({ inputTokens: 100, outputTokens: 15 });
    expect((await call(providers.anthropic(fake.url), streamed)).usage).toEqual({ inputTokens: 25, outputTokens: 15 });
  });

  test('askAnthropicModel ne change pas sans io.usage', async () => {
    const fake = await server(({ res }) => sendJson(res, anthropicMessage([{ type: 'text', text: 'Bonjour' }])));
    const ask = (io) => askAnthropicModel({ url: `${fake.url}/v1/messages`, key: KEY, model: 'm' }, { messages: [{ role: 'user', text: 'a' }] }, { fetch: globalThis.fetch, ...io });
    expect(await ask({})).toEqual({ status: 200, text: 'Bonjour', cut: false });
    expect((await ask({ usage: true })).usage).toEqual({ inputTokens: 12, outputTokens: 6 });
  });
});

describe('OpenAI Responses', () => {
  test('sans flux puis en flux (événement final)', async () => {
    const fake = await server(({ body, res }) => (body.stream
      ? streamBack(res, responsesStream([{ type: 'message', pieces: ['Bon', 'jour'] }]))
      : sendJson(res, { ...responsesBody([outputMessage('Bonjour')]), usage: { input_tokens: 37, input_tokens_details: { cached_tokens: 0 }, output_tokens: 11, output_tokens_details: { reasoning_tokens: 0 }, total_tokens: 48 } })));
    expect(await call(providers.responses(fake.url))).toEqual({ text: 'Bonjour', toolCalls: [], cut: false, usage: { inputTokens: 37, outputTokens: 11 } });
    expect((await call(providers.responses(fake.url), streamed)).usage).toEqual({ inputTokens: 10, outputTokens: 5 });
  });
});

describe('Gemini', () => {
  test('sans flux : la réflexion compte en sortie, les invites d’outils en entrée', async () => {
    const fake = await server(({ res }) => sendJson(res, geminiBody({ promptTokenCount: 11, candidatesTokenCount: 73, thoughtsTokenCount: 20, toolUsePromptTokenCount: 3, cachedContentTokenCount: 5, totalTokenCount: 107 })));
    expect(await call(providers.gemini(fake.url))).toEqual({ text: 'Bonjour', toolCalls: [], cut: false, usage: { inputTokens: 14, outputTokens: 93 } });
  });

  test('sans réflexion ni sortie annoncée (champ nul omis) : zéro', async () => {
    const fake = await server(({ res }) => sendJson(res, geminiBody({ promptTokenCount: 8, totalTokenCount: 8 })));
    expect((await call(providers.gemini(fake.url))).usage).toEqual({ inputTokens: 8, outputTokens: 0 });
  });

  test('en flux : le dernier usageMetadata (cumulé) fait foi', async () => {
    const chunk = (text, usageMetadata, finishReason) => [null, { candidates: [{ content: { role: 'model', parts: [{ text }] }, ...(finishReason ? { finishReason } : {}) }], usageMetadata }];
    const fake = await server(({ res }) => streamBack(res, sse([
      chunk('Bon', { promptTokenCount: 9, candidatesTokenCount: 1, totalTokenCount: 10 }),
      chunk('jour', { promptTokenCount: 9, candidatesTokenCount: 4, thoughtsTokenCount: 2, totalTokenCount: 15 }, 'STOP')
    ])));
    expect(await call(providers.gemini(fake.url), streamed)).toEqual({ text: 'Bonjour', toolCalls: [], cut: false, usage: { inputTokens: 9, outputTokens: 6 } });
  });
});

describe('usage absent ou mal formé : jamais inventé', () => {
  const bad = [-1, '12', 1.5, null, true, {}, [], 1e300, 2 ** 53, -0.5];
  const cases = {
    openai: (v) => openaiBody({ prompt_tokens: v, completion_tokens: 3 }),
    anthropic: (v) => ({ ...anthropicMessage([{ type: 'text', text: 'Bonjour' }]), usage: { input_tokens: 4, output_tokens: v } }),
    responses: (v) => ({ ...responsesBody([outputMessage('Bonjour')]), usage: { input_tokens: v, output_tokens: 2 } }),
    gemini: (v) => geminiBody({ promptTokenCount: v, candidatesTokenCount: 2 })
  };
  for (const [format, body] of Object.entries(cases)) {
    test(`${format} : valeurs négatives, texte, fractions, géantes, absentes`, async () => {
      const queue = [...bad.map(body), { ...body(1), usage: undefined, usageMetadata: undefined }];
      const fake = await server(({ res }) => sendJson(res, queue.shift()));
      for (const value of [...bad, 'absent']) {
        const answer = await call(providers[format](fake.url));
        expect([value, answer.text, answer.usage]).toEqual([value, 'Bonjour', undefined]);
        expect(answer).not.toHaveProperty('usage');
      }
    });
  }

  test('un champ manquant, une somme qui dépasse les entiers sûrs, un nombre hors JSON (1e400), une partie facultative mal formée : absent', async () => {
    const bodies = [
      () => sendJson(fakeRes, openaiBody({ prompt_tokens: 5 })),
      () => sendJson(fakeRes, { ...anthropicMessage([{ type: 'text', text: 'Bonjour' }]), usage: { input_tokens: Number.MAX_SAFE_INTEGER, cache_read_input_tokens: 1, output_tokens: 1 } }),
      () => sendRaw(fakeRes, '{"choices":[{"message":{"content":"Bonjour"},"finish_reason":"stop"}],"usage":{"prompt_tokens":1e400,"completion_tokens":1}}'),
      () => sendJson(fakeRes, geminiBody({ promptTokenCount: Number.MAX_SAFE_INTEGER, toolUsePromptTokenCount: 5, candidatesTokenCount: 1 })),
      () => sendJson(fakeRes, { ...anthropicMessage([{ type: 'text', text: 'Bonjour' }]), usage: { input_tokens: 4, cache_read_input_tokens: -5, output_tokens: 1 } }),
      () => sendJson(fakeRes, geminiBody({ promptTokenCount: 4, candidatesTokenCount: 1, thoughtsTokenCount: '7' }))
    ];
    let fakeRes;
    const fake = await server(({ res }) => { fakeRes = res; return bodies.shift()(); });
    expect(await call(providers.openai(fake.url))).not.toHaveProperty('usage');
    expect(await call(providers.anthropic(fake.url))).not.toHaveProperty('usage');
    expect(await call(providers.openai(fake.url))).not.toHaveProperty('usage');
    expect(await call(providers.gemini(fake.url))).not.toHaveProperty('usage');
    expect(await call(providers.anthropic(fake.url))).not.toHaveProperty('usage');
    expect(await call(providers.gemini(fake.url))).not.toHaveProperty('usage');
  });

  test('un usage géant mais sûr passe tel quel (le budget s’arrêtera) ; zéro est un vrai compte', async () => {
    const fake = await server(({ res, requests }) => sendJson(res, openaiBody(requests.length === 1 ? { prompt_tokens: Number.MAX_SAFE_INTEGER, completion_tokens: Number.MAX_SAFE_INTEGER } : { prompt_tokens: 0, completion_tokens: 0 })));
    expect((await call(providers.openai(fake.url))).usage).toEqual({ inputTokens: Number.MAX_SAFE_INTEGER, outputTokens: Number.MAX_SAFE_INTEGER });
    expect((await call(providers.openai(fake.url))).usage).toEqual({ inputTokens: 0, outputTokens: 0 });
  });
});

describe('routeur', () => {
  test('le résultat détaillé du routeur porte l’usage du modèle qui a répondu (secours compris), masqueur ou non', async () => {
    const down = await server(({ res }) => { res.writeHead(503); res.end(); });
    const up = await server(({ res }) => sendJson(res, anthropicMessage([{ type: 'text', text: 'Bonjour' }])));
    const router = createProviderRouter({ providers: [{ ...providers.openai(down.url), id: 'panne' }, providers.anthropic(up.url)] });
    routers.push(router);
    const answer = await router.route('Salut', {}, {});
    expect(answer.provider).toBe('anthropic');
    expect(answer.value.usage).toEqual({ inputTokens: 12, outputTokens: 6 });
    const masked = await router.ask('Salut', {}, { masker: createReversibleMasker({ names: ['Zorglub'] }) });
    expect(masked.usage).toEqual({ inputTokens: 12, outputTokens: 6 });
  });
});
