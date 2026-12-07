/*
 * Ce qui manquait au pack pour une route d'IA servie en production (relevé en l'utilisant), sur tous les formats :
 *
 *   1. un service sans clé (llama.cpp, Ollama) est pris, sans en-tête d'autorisation ;
 *   2. température et longueur laissées au service (`null` : rien n'est envoyé) ;
 *   3. un délai de première réponse distinct du délai total (`firstByteTimeoutMs`) ;
 *   4. le refus du service (`content_filter`, `refusal`, `SAFETY`) rendu par un champ commun, `refused` ;
 *   5. le routeur ne passe pas au secours après qu'un texte est parti par `onText` (`fallbackAfterText: false`) ;
 *   6. pendant le flux, les blancs de fin gardés (`keepTrailingSpace`) : on sait si le dernier mot est fini.
 *
 * Rejouer : pnpm --filter @astratra/ai exec jest __tests__/options-services.test.js
 */
const {
  askChatModel, createOpenAICompatibleProvider, askGeminiModel, createGeminiProvider, askAnthropicModel, createAnthropicProvider,
  askResponsesModel, createResponsesProvider, createProviderRouter: createRouter, visibleSoFar, withoutThinking, isProviderOutage
} = require('../src');
const { httpFixture, streamBack, sendJson, sse, anthropicMessage, anthropicStream, responsesBody, outputMessage, responsesStream } = require('./formatServers');

const KEY = ['test', 'options', 'cle'].join('-');
const openRouters = [];
const servers = [];
async function server(handle) {
  const fixture = await httpFixture(handle);
  servers.push(fixture);
  return fixture;
}
afterEach(async () => {
  openRouters.splice(0).forEach((router) => router.stop());
  await Promise.all(servers.splice(0).map((fixture) => fixture.close()));
});
const routerOf = (config) => {
  const router = createRouter(config);
  openRouters.push(router);
  return router;
};
const failure = (promise) => promise.then(() => { throw new Error('aurait dû échouer'); }, (error) => error);

/* Les réponses de chaque format, entières et en flux. */
const chatJson = (text, finish = 'stop') => ({ choices: [{ message: { content: text }, finish_reason: finish }] });
const chatStream = (pieces, finish = 'stop') => sse([
  ...pieces.map((piece) => [null, { choices: [{ delta: { content: piece } }] }]),
  [null, { choices: [{ delta: {}, finish_reason: finish }] }],
  [null, '[DONE]']
]);
const geminiJson = (text, finishReason = 'STOP') => ({ candidates: [{ content: { parts: text ? [{ text }] : [] }, finishReason }] });
const geminiStream = (pieces, finishReason = 'STOP') => sse(pieces.map((piece, i) => [null, { candidates: [{ content: { parts: [{ text: piece }] }, ...(i === pieces.length - 1 ? { finishReason } : {}) }] }]));

const FORMATS = [
  {
    name: 'format OpenAI',
    path: '/v1/chat/completions',
    create: (url, options = {}) => createOpenAICompatibleProvider({ id: 'chat', url, getKey: () => KEY, fetch: globalThis.fetch, models: [{ id: 'm' }], ...options }),
    json: (text) => chatJson(text),
    stream: (pieces) => chatStream(pieces),
    refusal: () => chatJson('', 'content_filter'),
    refusalWithText: () => chatJson('Une partie', 'content_filter')
  },
  {
    name: 'Gemini',
    path: '/models',
    create: (url, options = {}) => createGeminiProvider({ endpoint: url, getKey: () => KEY, fetch: globalThis.fetch, models: [{ id: 'gemini-x' }], ...options }),
    json: (text) => geminiJson(text),
    stream: (pieces) => geminiStream(pieces),
    refusal: () => geminiJson('', 'SAFETY'),
    refusalWithText: () => geminiJson('Une partie', 'PROHIBITED_CONTENT')
  },
  {
    name: 'Anthropic Messages',
    path: '/v1/messages',
    create: (url, options = {}) => createAnthropicProvider({ url, getKey: () => KEY, fetch: globalThis.fetch, models: [{ id: 'm' }], ...options }),
    json: (text) => anthropicMessage([{ type: 'text', text }]),
    stream: (pieces) => anthropicStream([{ type: 'text', pieces }]),
    refusal: () => anthropicMessage([], 'refusal'),
    refusalWithText: () => anthropicMessage([{ type: 'text', text: 'Une partie' }], 'refusal')
  },
  {
    name: 'OpenAI Responses',
    path: '/v1/responses',
    create: (url, options = {}) => createResponsesProvider({ id: 'resp', url, getKey: () => KEY, fetch: globalThis.fetch, models: [{ id: 'm' }], ...options }),
    json: (text) => responsesBody([outputMessage(text)]),
    stream: (pieces) => responsesStream([{ type: 'message', pieces }]),
    refusal: () => responsesBody([], 'incomplete', { reason: 'content_filter' }),
    refusalWithText: () => responsesBody([{ type: 'message', id: 'm', status: 'completed', role: 'assistant', content: [{ type: 'refusal', refusal: 'Je ne peux pas aider.' }] }])
  }
];

describe('1. un service sans clé est pris, sans en-tête d’autorisation', () => {
  test('format OpenAI : sans getKey, le fournisseur est disponible et n’envoie aucun Authorization', async () => {
    const fake = await server(({ res }) => sendJson(res, chatJson('Local.')));
    const provider = createOpenAICompatibleProvider({ id: 'local', url: `${fake.url}/v1/chat/completions`, fetch: globalThis.fetch, models: [{ id: 'm' }] });
    expect(await provider.available({})).toBe(true);
    expect(await provider.call('Bonjour', {}, { id: 'm' })).toBe('Local.');
    expect(fake.requests[0].headers.authorization).toBeUndefined();
  });

  test('format OpenAI : `optionalKey: true` prend le service quand la clé est vide (réglage laissé vide), sans en-tête', async () => {
    const fake = await server(({ res }) => sendJson(res, chatJson('Local.')));
    const provider = createOpenAICompatibleProvider({ id: 'local', url: `${fake.url}/v1/chat/completions`, getKey: () => '', optionalKey: true, fetch: globalThis.fetch, models: [{ id: 'm' }] });
    expect(await provider.available({})).toBe(true);
    const router = routerOf({ providers: [provider] });
    expect(await router.ask('Bonjour')).toBe('Local.');
    expect(fake.requests[0].headers.authorization).toBeUndefined();
  });

  test('format OpenAI : une clé vide sans `optionalKey` saute toujours le service (comme avant)', async () => {
    const provider = createOpenAICompatibleProvider({ id: 'cloud', url: 'https://api.test/v1/chat/completions', getKey: () => '', fetch: globalThis.fetch, models: [{ id: 'm' }] });
    expect(await provider.available({})).toBe(false);
  });

  test('askChatModel n’envoie plus « Bearer » vide ; une clé part toujours dans son en-tête', async () => {
    const fake = await server(({ res }) => sendJson(res, chatJson('ok')));
    await askChatModel({ url: `${fake.url}/v1/chat/completions`, key: '', model: 'm' }, { messages: [{ role: 'user', text: 'a' }] }, { fetch: globalThis.fetch });
    await askChatModel({ url: `${fake.url}/v1/chat/completions`, key: KEY, model: 'm' }, { messages: [{ role: 'user', text: 'a' }] }, { fetch: globalThis.fetch });
    expect(fake.requests[0].headers.authorization).toBeUndefined();
    expect(fake.requests[1].headers.authorization).toBe(`Bearer ${KEY}`);
  });

  test('Anthropic et Responses : `optionalKey: true` aussi', async () => {
    const fake = await server(({ req, res }) => (req.url.includes('messages') ? sendJson(res, anthropicMessage([{ type: 'text', text: 'A' }])) : sendJson(res, responsesBody([outputMessage('R')]))));
    const a = createAnthropicProvider({ url: `${fake.url}/v1/messages`, getKey: () => '', optionalKey: true, fetch: globalThis.fetch });
    const r = createResponsesProvider({ id: 'r', url: `${fake.url}/v1/responses`, getKey: () => '', optionalKey: true, fetch: globalThis.fetch });
    expect([await a.available({}), await r.available({})]).toEqual([true, true]);
    expect([await a.call('x', {}, { id: 'm' }), await r.call('x', {}, { id: 'm' })]).toEqual(['A', 'R']);
    expect(fake.requests.map((request) => request.headers['x-api-key'] || request.headers.authorization)).toEqual([undefined, undefined]);
  });
});

describe('2. température et longueur laissées au service', () => {
  test('askChatModel : `null` n’envoie ni temperature ni max_tokens ; sans rien, les valeurs d’avant restent', async () => {
    const fake = await server(({ res }) => sendJson(res, chatJson('ok')));
    const url = `${fake.url}/v1/chat/completions`;
    await askChatModel({ url, key: KEY, model: 'm' }, { messages: [{ role: 'user', text: 'a' }], temperature: null, maxTokens: null }, { fetch: globalThis.fetch });
    await askChatModel({ url, key: KEY, model: 'm' }, { messages: [{ role: 'user', text: 'a' }] }, { fetch: globalThis.fetch });
    expect(fake.requests[0].body).not.toHaveProperty('temperature');
    expect(fake.requests[0].body).not.toHaveProperty('max_tokens');
    expect(fake.requests[1].body).toMatchObject({ temperature: 0.4, max_tokens: 1200 });
  });

  test('le fournisseur : `temperature` et `maxTokens` pour tous ses modèles, `null` pour les laisser ; un modèle garde le sien', async () => {
    const fake = await server(({ res }) => sendJson(res, chatJson('ok')));
    const provider = createOpenAICompatibleProvider({ id: 'p', url: `${fake.url}/v1/chat/completions`, getKey: () => KEY, fetch: globalThis.fetch, temperature: null, maxTokens: null });
    await provider.call('a', {}, { id: 'm' });
    await provider.call('a', {}, { id: 'm', maxTokens: 300 });
    const choisi = createOpenAICompatibleProvider({ id: 'q', url: `${fake.url}/v1/chat/completions`, getKey: () => KEY, fetch: globalThis.fetch, temperature: 0.1 });
    await choisi.call('a', {}, { id: 'm' });
    expect(fake.requests[0].body).not.toHaveProperty('temperature');
    expect(fake.requests[0].body).not.toHaveProperty('max_tokens');
    expect(fake.requests[1].body.max_tokens).toBe(300);
    expect(fake.requests[2].body).toMatchObject({ temperature: 0.1, max_tokens: 1200 });
  });

  test('Gemini et Responses : `null` laisse aussi la longueur au service', async () => {
    const fake = await server(({ req, res }) => (req.url.includes('responses') ? sendJson(res, responsesBody([outputMessage('R')])) : sendJson(res, geminiJson('G'))));
    await askGeminiModel('gemini-x', { messages: [{ role: 'user', text: 'a' }], temperature: null, maxTokens: null }, { key: KEY, fetch: globalThis.fetch, endpoint: `${fake.url}/models` });
    await askResponsesModel({ url: `${fake.url}/v1/responses`, model: 'm' }, { messages: [{ role: 'user', text: 'a' }], maxTokens: null }, { fetch: globalThis.fetch });
    expect(fake.requests[0].body.generationConfig).toEqual({});
    expect(fake.requests[1].body).not.toHaveProperty('max_output_tokens');
  });
});

describe.each(FORMATS)('3. délai de première réponse — $name', (format) => {
  test('en flux : aucun premier octet dans le délai → AI_FIRST_BYTE_TIMEOUT (504, une panne), bien avant le délai total', async () => {
    const fake = await server(({ res }) => { res.writeHead(200, { 'Content-Type': 'text/event-stream' }); if (res.flushHeaders) res.flushHeaders(); });
    const started = Date.now();
    const error = await failure(format.create(`${fake.url}${format.path}`, { firstByteTimeoutMs: 200, timeoutMs: 10_000 }).call('a', { onText: () => {} }, { id: 'm' }));
    expect(error).toMatchObject({ code: 'AI_FIRST_BYTE_TIMEOUT', statusCode: 504 });
    expect(isProviderOutage(error)).toBe(true);
    expect(Date.now() - started).toBeLessThan(2000);
  });

  test('entier : pas d’en-têtes dans le délai → AI_FIRST_BYTE_TIMEOUT', async () => {
    const fake = await server(() => {});
    const error = await failure(format.create(`${fake.url}${format.path}`, { firstByteTimeoutMs: 200, timeoutMs: 10_000 }).call('a', {}, { id: 'm' }));
    expect(error.code).toBe('AI_FIRST_BYTE_TIMEOUT');
  });

  test('une réponse qui commence vite peut durer plus longtemps que le délai de première réponse', async () => {
    const fake = await server(async ({ res }) => {
      res.writeHead(200, { 'Content-Type': 'text/event-stream' });
      const text = format.stream(['Lente ', 'mais ', 'sûre.']);
      const third = Math.ceil(text.length / 3);
      for (let at = 0; at < text.length; at += third) {
        res.write(text.slice(at, at + third));
        await new Promise((resolve) => setTimeout(resolve, 250));
      }
      res.end();
    });
    const text = await format.create(`${fake.url}${format.path}`, { firstByteTimeoutMs: 200, timeoutMs: 10_000 }).call('a', { onText: () => {} }, { id: 'm' });
    expect(text).toBe('Lente mais sûre.');
  });

  test('ctx.firstByteTimeoutMs vaut pour un appel', async () => {
    const fake = await server(() => {});
    const error = await failure(format.create(`${fake.url}${format.path}`, { timeoutMs: 10_000 }).call('a', { firstByteTimeoutMs: 150 }, { id: 'm' }));
    expect(error.code).toBe('AI_FIRST_BYTE_TIMEOUT');
  });
});

describe.each(FORMATS)('4. refus du service — $name', (format) => {
  test('détaillé : `refused: true` est rendu, avec le texte s’il y en a', async () => {
    const fake = await server(({ res }) => sendJson(res, format.refusalWithText()));
    const answer = await format.create(`${fake.url}${format.path}`, { detailed: true }).call('a', {}, { id: 'm' });
    expect(answer).toMatchObject({ refused: true });
    expect(answer.text).toBeTruthy();
  });

  test('un refus sans texte lève AI_REFUSED (refused: true), pas « réponse vide »', async () => {
    const fake = await server(({ res }) => sendJson(res, format.refusal()));
    const error = await failure(format.create(`${fake.url}${format.path}`).call('a', {}, { id: 'm' }));
    expect(error).toMatchObject({ code: 'AI_REFUSED', refused: true });
  });

  test('une réponse ordinaire ne porte pas `refused`', async () => {
    const fake = await server(({ res }) => sendJson(res, format.json('Bonjour')));
    expect(await format.create(`${fake.url}${format.path}`, { detailed: true }).call('a', {}, { id: 'm' })).not.toHaveProperty('refused');
  });
});

describe('4. refus en flux', () => {
  test('format OpenAI : finish_reason content_filter dans le flux', async () => {
    const fake = await server(({ res }) => streamBack(res, chatStream(['Une ', 'partie'], 'content_filter')));
    const answer = await askChatModel({ url: `${fake.url}/v1/chat/completions`, key: KEY, model: 'm' }, { messages: [{ role: 'user', text: 'a' }] }, { fetch: globalThis.fetch, onText: () => {} });
    expect(answer).toMatchObject({ text: 'Une partie', refused: true });
  });

  test('Anthropic : stop_reason refusal dans le flux', async () => {
    const fake = await server(({ res }) => streamBack(res, anthropicStream([{ type: 'text', pieces: ['Je ', 'refuse'] }], 'refusal')));
    const answer = await askAnthropicModel({ url: `${fake.url}/v1/messages`, key: KEY, model: 'm' }, { messages: [{ role: 'user', text: 'a' }] }, { fetch: globalThis.fetch, onText: () => {} });
    expect(answer).toMatchObject({ text: 'Je refuse', refused: true });
  });
});

describe('5. pas de secours après le premier texte envoyé', () => {
  /* Le premier fournisseur écrit « Bonjour » puis tombe ; le second répondrait autre chose. */
  async function deux(config, request = {}) {
    let secours = 0;
    const fake = await server(({ res }) => { secours += 1; return sendJson(res, chatJson('Tout autre réponse')); });
    /* Le premier service envoie un morceau, puis sa connexion casse. */
    const premier = async () => new globalThis.Response(new globalThis.ReadableStream({
      start(controller) {
        controller.enqueue(new globalThis.TextEncoder().encode(`${chatStream(['Bonjour '], 'stop').split('\n\n')[0]}\n\n`));
        setTimeout(() => controller.error(new Error('connexion coupée')), 20);
      }
    }), { status: 200, headers: { 'content-type': 'text/event-stream' } });
    const router = routerOf({ ...config, providers: [
      createOpenAICompatibleProvider({ id: 'premier', url: 'https://premier.test/v1/chat/completions', getKey: () => KEY, fetch: premier, models: [{ id: 'a' }] }),
      createOpenAICompatibleProvider({ id: 'second', url: `${fake.url}/second/v1/chat/completions`, getKey: () => KEY, fetch: globalThis.fetch, models: [{ id: 'b' }] })
    ] });
    const shown = [];
    const result = await router.ask('Bonjour', request, { onText: (text) => shown.push(text) }).then((value) => ({ value }), (error) => ({ error }));
    return { ...result, shown, secours: () => secours };
  }

  test('par défaut, comme avant : le secours répond', async () => {
    const { value, secours } = await deux({});
    expect(value).toBe('Tout autre réponse');
    expect(secours()).toBe(1);
  });

  test('`fallbackAfterText: false` : l’erreur remonte, marquée, et le secours n’est jamais appelé', async () => {
    const { error, shown, secours } = await deux({ fallbackAfterText: false });
    expect(shown.length).toBeGreaterThan(0);
    expect(error).toMatchObject({ code: 'AI_FAILED_AFTER_TEXT', afterText: true });
    expect(error.errors).toHaveLength(1);
    expect(secours()).toBe(0);
  });

  test('la requête peut le demander pour un appel', async () => {
    const { error, secours } = await deux({}, { fallbackAfterText: false });
    expect(error.code).toBe('AI_FAILED_AFTER_TEXT');
    expect(secours()).toBe(0);
  });

  test('sans texte envoyé, le secours reste permis même avec l’option', async () => {
    const fake = await server(({ req, res }) => (req.url.startsWith('/premier') ? sendJson(res, {}, 503) : sendJson(res, chatJson('Secours'))));
    const router = routerOf({ fallbackAfterText: false, providers: [
      createOpenAICompatibleProvider({ id: 'premier', url: `${fake.url}/premier/v1/chat/completions`, getKey: () => KEY, fetch: globalThis.fetch, models: [{ id: 'a' }] }),
      createOpenAICompatibleProvider({ id: 'second', url: `${fake.url}/second/v1/chat/completions`, getKey: () => KEY, fetch: globalThis.fetch, models: [{ id: 'b' }] })
    ] });
    expect(await router.ask('Bonjour', {}, { onText: () => {} })).toBe('Secours');
  });
});

describe('6. les blancs de fin pendant le flux', () => {
  test('visibleSoFar et withoutThinking gardent les blancs de fin sur demande ; par défaut, comme avant', () => {
    expect(visibleSoFar('<think>x</think>Bonjour ')).toBe('Bonjour');
    expect(visibleSoFar('<think>x</think>Bonjour ', { keepTrailingSpace: true })).toBe('Bonjour ');
    expect(visibleSoFar('Bonjour <thi', { keepTrailingSpace: true })).toBe('Bonjour ');
    expect(withoutThinking('  Bonjour \n', { keepTrailingSpace: true })).toBe('Bonjour \n');
    expect(withoutThinking('  Bonjour \n')).toBe('Bonjour');
  });

  test.each(FORMATS)('$name : `ctx.keepTrailingSpace` fait voir « Bonjour » puis « Bonjour » suivi d’un blanc', async (format) => {
    const fake = await server(({ res }) => streamBack(res, format.stream(['Bonjour', ' ', 'à toi']), { max: 4096 }));
    const shown = [];
    await format.create(`${fake.url}${format.path}`).call('a', { onText: (text) => shown.push(text), keepTrailingSpace: true }, { id: 'm' });
    expect(shown).toEqual(['Bonjour', 'Bonjour ', 'Bonjour à toi']);
  });
});
