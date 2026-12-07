/*
 * Les deux formats contre les vrais services, seulement quand on le demande ET que l'environnement fournit déjà
 * de quoi s'y connecter ; sinon chaque essai est sauté. Rien ici ne lit, n'écrit ni n'affiche une clé : elle va
 * de l'environnement à l'en-tête, et les messages d'échec n'en portent jamais.
 *
 *   AI_LIVE_TESTS=1, puis, pour chaque service essayé :
 *     Anthropic Messages : ANTHROPIC_API_KEY, ANTHROPIC_TEST_MODEL (et ANTHROPIC_TEST_VERSION, facultatif)
 *     OpenAI Responses   : OPENAI_API_KEY, OPENAI_TEST_MODEL
 *     Open Responses     : OPEN_RESPONSES_URL (…/v1/responses, un serveur local sans clé : LM Studio, Ollama),
 *                          OPEN_RESPONSES_MODEL, et OPEN_RESPONSES_REASONING (effort de réflexion, 'low' par défaut :
 *                          un modèle qui raisonne passerait sinon ses jetons à réfléchir ; 'off' ne l'envoie pas)
 *   AI_LIVE_MAX_TOKENS : limite de sortie de chaque essai (2 000 par défaut ; 8 000 pour le serveur local, où un
 *                        modèle qui raisonne en effort « low » passe déjà plus de 2 000 jetons à réfléchir).
 *
 * Rejouer : AI_LIVE_TESTS=1 pnpm --filter @astratra/ai exec jest __tests__/formats-vrais-services.test.js
 */
const { createAnthropicProvider, createResponsesProvider } = require('../src');

const env = process.env;
const live = env.AI_LIVE_TESTS === '1';
const toRequest = (_prompt, ctx) => ctx.request;
const maxTokens = Number(env.AI_LIVE_MAX_TOKENS) || 2000;
const localMaxTokens = Number(env.AI_LIVE_MAX_TOKENS) || 8000;
const reasoning = env.OPEN_RESPONSES_REASONING || 'low';

const SERVICES = [
  {
    name: 'Anthropic Messages',
    ready: live && env.ANTHROPIC_API_KEY && env.ANTHROPIC_TEST_MODEL,
    model: env.ANTHROPIC_TEST_MODEL,
    create: () => createAnthropicProvider({ getKey: () => env.ANTHROPIC_API_KEY, version: env.ANTHROPIC_TEST_VERSION, fetch: globalThis.fetch, detailed: true, toRequest, timeoutMs: 60_000 })
  },
  {
    name: 'OpenAI Responses',
    ready: live && env.OPENAI_API_KEY && env.OPENAI_TEST_MODEL,
    model: env.OPENAI_TEST_MODEL,
    create: () => createResponsesProvider({ id: 'openai', url: 'https://api.openai.com/v1/responses', getKey: () => env.OPENAI_API_KEY, fetch: globalThis.fetch, detailed: true, toRequest, timeoutMs: 60_000 })
  },
  {
    name: 'Open Responses (serveur local)',
    ready: live && env.OPEN_RESPONSES_URL && env.OPEN_RESPONSES_MODEL,
    model: env.OPEN_RESPONSES_MODEL,
    maxTokens: localMaxTokens,
    create: () => createResponsesProvider({ id: 'local', url: env.OPEN_RESPONSES_URL, fetch: globalThis.fetch, external: false, detailed: true, toRequest, timeoutMs: 880_000,
      ...(reasoning === 'off' ? {} : { extra: { reasoning: { effort: reasoning } } }) })
  }
];

describe.each(SERVICES)('$name — vrai service', (service) => {
  const run = service.ready ? test : test.skip;
  const ask = (request, ctx = {}) => service.create().call('', { request, ...ctx }, { id: service.model, maxTokens: service.maxTokens || maxTokens });

  run('une réponse simple', async () => {
    const answer = await ask({ messages: [{ role: 'user', text: 'Réponds seulement par le mot « bonjour ».' }] });
    expect(answer.text.toLowerCase()).toContain('bonjour');
  }, 900_000);

  run('une réponse au fil de l’eau', async () => {
    const shown = [];
    const answer = await ask({ messages: [{ role: 'user', text: 'Compte de un à cinq, en lettres.' }] }, { onText: (text) => shown.push(text) });
    expect(answer.text.length).toBeGreaterThan(0);
    expect(shown[shown.length - 1]).toBe(answer.text);
  }, 900_000);

  run('un appel d’outil puis son résultat', async () => {
    const tools = [{ name: 'meteo', description: 'Donne la météo d’une ville.', parameters: { type: 'object', properties: { ville: { type: 'string' } }, required: ['ville'], additionalProperties: false }, strict: true }];
    const messages = [{ role: 'user', text: 'Quel temps fait-il à Lyon ? Utilise l’outil meteo.' }];
    const first = await ask({ messages, tools });
    expect(first.toolCalls[0]).toMatchObject({ name: 'meteo', args: { ville: expect.stringMatching(/lyon/i) } });
    messages.push({ role: 'assistant', text: first.text, toolCalls: first.toolCalls }, { role: 'tool', toolCallId: first.toolCalls[0].id, name: 'meteo', result: { ciel: 'ensoleillé', degres: 21 } });
    const second = await ask({ messages, tools });
    expect(second.text).toMatch(/21|soleil|ensoleill/i);
  }, 900_000);

  run('une sortie structurée', async () => {
    const schema = { type: 'object', properties: { ville: { type: 'string' }, pays: { type: 'string' } }, required: ['ville', 'pays'], additionalProperties: false };
    const answer = await ask({ messages: [{ role: 'user', text: 'Donne la capitale de la France.' }], responseFormat: { name: 'capitale', schema } });
    expect(JSON.parse(answer.text)).toMatchObject({ ville: expect.stringMatching(/paris/i) });
  }, 900_000);
});
