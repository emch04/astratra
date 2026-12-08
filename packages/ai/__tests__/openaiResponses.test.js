/*
 * Le format Responses d'OpenAI (POST /v1/responses) et sa version ouverte Open Responses (LM Studio, Ollama,
 * vLLM), en mode sans état : toute la conversation repart dans `input`, jamais de `previous_response_id`.
 * Contre un faux serveur HTTP qui rejoue les corps et les flux de la documentation : texte, flux coupé en
 * morceaux arbitraires, outils définis à plat, sortie structurée (`text.format`), image, erreurs et pannes,
 * et les deux boucles d'outils du pack.
 *
 * Rejouer : pnpm --filter @astratra/ai exec jest __tests__/openaiResponses.test.js
 */
const {
  askResponsesModel, createResponsesProvider, createProviderRouter: createRouter, isProviderOutage,
  runAgentLoop, createToolRegistry, runToolLoop, createToolCaller, toolSpecs
} = require('../src');
const { httpFixture, streamBack, sendJson, sse, responsesBody, outputMessage, functionCall, responsesStream, ollamaReasoningStream } = require('./formatServers');

const { createCircuitBreaker } = require('@astratra/resilience');

const KEY = ['test', 'responses', 'cle', 'jamais', 'montree'].join('-');

const openRouters = [];
const createProviderRouter = (config) => {
  const router = createRouter(config);
  openRouters.push(router);
  return router;
};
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

const ask = (url, request, io = {}, target = {}) => askResponsesModel(
  { url: `${url}/v1/responses`, key: KEY, model: 'model-test', ...target },
  request,
  { fetch: globalThis.fetch, ...io }
);

describe('requête et réponse simples', () => {
  test('clé en Bearer, instructions, input, store: false, aucun previous_response_id ; texte lu', async () => {
    const fake = await server(({ res }) => sendJson(res, responsesBody([{ type: 'reasoning', id: 'rs_1', summary: [] }, outputMessage('Bonjour !')])));
    const answer = await ask(fake.url, { system: 'Tu es utile.', messages: [{ role: 'user', text: 'Salut' }] });
    expect(answer).toEqual({ status: 200, text: 'Bonjour !', cut: false });
    const [request] = fake.requests;
    expect(request.path).toBe('/v1/responses');
    expect(request.headers.authorization).toBe(`Bearer ${KEY}`);
    expect(request.body).toEqual({ model: 'model-test', instructions: 'Tu es utile.', input: [{ role: 'user', content: 'Salut' }], max_output_tokens: 1200, store: false });
    expect(request.raw.toString()).not.toContain(KEY);
  });

  test('un serveur local sans clé : aucun en-tête Authorization', async () => {
    const fake = await server(({ res }) => sendJson(res, responsesBody([outputMessage('Local.')])));
    const answer = await ask(fake.url, { messages: [{ role: 'user', text: 'a' }] }, {}, { key: undefined });
    expect(answer.text).toBe('Local.');
    expect(fake.requests[0].headers.authorization).toBeUndefined();
  });

  test('température seulement demandée ; `store` réglable ; `extra` joint au corps', async () => {
    const fake = await server(({ res }) => sendJson(res, responsesBody([outputMessage('ok')])));
    await ask(fake.url, { messages: [{ role: 'user', text: 'a' }], temperature: 0.3 }, {}, { store: null, extra: { reasoning: { effort: 'low' }, previous_response_id: 'resp_ancien', conversation: 'conv_1', input: [] } });
    expect(fake.requests[0].body.temperature).toBe(0.3);
    expect(fake.requests[0].body).not.toHaveProperty('store');
    expect(fake.requests[0].body.reasoning).toEqual({ effort: 'low' });
    /* Sans état : `extra` ne rattache jamais la conversation à un état gardé chez le service, ni ne vide l'entrée. */
    expect(fake.requests[0].body).not.toHaveProperty('previous_response_id');
    expect(fake.requests[0].body).not.toHaveProperty('conversation');
    expect(fake.requests[0].body.input).toEqual([{ role: 'user', content: 'a' }]);
  });

  test('une réponse incomplète par manque de jetons le dit ; un refus est rendu comme texte', async () => {
    const fake = await server(({ res, requests }) => (requests.length === 1
      ? sendJson(res, responsesBody([outputMessage('Début')], 'incomplete', { reason: 'max_output_tokens' }))
      : sendJson(res, responsesBody([{ type: 'message', id: 'm', status: 'completed', role: 'assistant', content: [{ type: 'refusal', refusal: 'Je ne peux pas aider.' }] }]))));
    expect(await ask(fake.url, { messages: [{ role: 'user', text: 'a' }] })).toEqual({ status: 200, text: 'Début', cut: true });
    expect((await ask(fake.url, { messages: [{ role: 'user', text: 'b' }] })).text).toBe('Je ne peux pas aider.');
  });
});

describe('transcription, outils, image et sortie structurée', () => {
  test('la transcription devient des éléments d’entrée : input_image, function_call, function_call_output', async () => {
    const fake = await server(({ res }) => sendJson(res, responsesBody([outputMessage('ok')])));
    await ask(fake.url, {
      messages: [
        { role: 'user', text: 'Que vois-tu ?', images: [{ mimeType: 'image/jpeg', data: '/9j/4AAQ' }] },
        { role: 'assistant', text: 'Je regarde.', toolCalls: [{ id: 'call_1', name: 'lire', args: { id: 3 } }, { id: 'call_2', name: 'casse', args: null }] },
        { role: 'tool', toolCallId: 'call_1', name: 'lire', result: { titre: 'Fiche' } },
        { role: 'tool', toolCallId: 'call_2', name: 'casse', result: 'texte brut' },
        { role: 'system', content: 'Rappel.' },
        { role: 'user', text: 'Alors ?' }
      ],
      tools: [
        { name: 'lire', description: 'Lit une fiche.', parameters: { type: 'object', properties: { id: { type: 'number' } }, required: ['id'], additionalProperties: false }, strict: true },
        { name: 'libre', parameters: { type: 'object' } }
      ]
    });
    const { body } = fake.requests[0];
    expect(body.input).toEqual([
      { role: 'user', content: [{ type: 'input_text', text: 'Que vois-tu ?' }, { type: 'input_image', image_url: 'data:image/jpeg;base64,/9j/4AAQ' }] },
      { role: 'assistant', content: 'Je regarde.' },
      { type: 'function_call', call_id: 'call_1', name: 'lire', arguments: '{"id":3}' },
      { type: 'function_call', call_id: 'call_2', name: 'casse', arguments: '{}' },
      { type: 'function_call_output', call_id: 'call_1', output: '{"titre":"Fiche"}' },
      { type: 'function_call_output', call_id: 'call_2', output: 'texte brut' },
      { role: 'system', content: 'Rappel.' },
      { role: 'user', content: 'Alors ?' }
    ]);
    expect(body.tools).toEqual([
      { type: 'function', name: 'lire', description: 'Lit une fiche.', parameters: { type: 'object', properties: { id: { type: 'number' } }, required: ['id'], additionalProperties: false }, strict: true },
      { type: 'function', name: 'libre', parameters: { type: 'object' }, strict: false }
    ]);
  });

  test('les appels de fonction sont lus par leur call_id ; des arguments illisibles sont signalés', async () => {
    const fake = await server(({ res }) => sendJson(res, responsesBody([
      functionCall('call_a', 'chercher', '{"q":"pain"}'),
      functionCall('call_b', 'chercher', '{"q":')
    ])));
    const answer = await ask(fake.url, { messages: [{ role: 'user', text: 'a' }], tools: [{ name: 'chercher', parameters: { type: 'object' } }] });
    expect(answer).toEqual({ status: 200, text: null, toolCalls: [
      { id: 'call_a', name: 'chercher', args: { q: 'pain' } },
      { id: 'call_b', name: 'chercher', args: null, invalid: true, invalidReason: 'not_json', invalidDetail: expect.any(String) }
    ] });
  });

  test('sortie structurée : text.format json_schema (nom, schéma, strict par défaut)', async () => {
    const schema = { type: 'object', properties: { ville: { type: 'string' } }, required: ['ville'], additionalProperties: false };
    const fake = await server(({ res }) => sendJson(res, responsesBody([outputMessage('{"ville":"Lyon"}')])));
    const answer = await ask(fake.url, { messages: [{ role: 'user', text: 'Où ?' }], responseFormat: { name: 'lieu', schema, description: 'Un lieu.' } });
    expect(fake.requests[0].body.text).toEqual({ format: { type: 'json_schema', name: 'lieu', description: 'Un lieu.', schema, strict: true } });
    expect(JSON.parse(answer.text)).toEqual({ ville: 'Lyon' });
    await ask(fake.url, { messages: [{ role: 'user', text: 'Où ?' }], responseFormat: { schema, strict: false } });
    expect(fake.requests[1].body.text.format).toEqual({ type: 'json_schema', name: 'response', schema, strict: false });
  });
});

describe('réponse au fil de l’eau', () => {
  test('un flux coupé n’importe où donne le même texte, montré au fur et à mesure', async () => {
    const pieces = ['Bon', 'jour ', 'à toi ', '— ', 'ça va ? ', '🙂'];
    const fake = await server(({ res }) => streamBack(res, responsesStream([{ type: 'message', pieces }]), { seed: 5, max: 6 }));
    const shown = [];
    const answer = await ask(fake.url, { messages: [{ role: 'user', text: 'a' }] }, { onText: (text) => shown.push(text) });
    expect(fake.requests[0].body.stream).toBe(true);
    expect(answer).toEqual({ status: 200, text: 'Bonjour à toi — ça va ? 🙂', cut: false });
    expect(shown.length).toBeGreaterThan(2);
    expect(shown[shown.length - 1]).toBe('Bonjour à toi — ça va ? 🙂');
  });

  test('des appels de fonction en flux sont recollés, même si l’événement final ne porte pas la sortie', async () => {
    const fake = await server(({ res }) => streamBack(res, responsesStream([
      { type: 'function_call', callId: 'call_1', name: 'meteo', pieces: ['{"lieu":', ' "Pa', 'ris"}'] },
      { type: 'function_call', callId: 'call_2', name: 'heure', pieces: [] }
    ], { finalOutput: false }), { seed: 9, max: 8 }));
    const answer = await ask(fake.url, { messages: [{ role: 'user', text: 'a' }], tools: [{ name: 'meteo', parameters: { type: 'object' } }] }, { onText: () => {} });
    expect(answer).toEqual({ status: 200, text: null, toolCalls: [
      { id: 'call_1', name: 'meteo', args: { lieu: 'Paris' } },
      { id: 'call_2', name: 'heure', args: {} }
    ] });
  });

  test('des lignes `data:` sans ligne `event:` (relais minimalistes) sont lues de même', async () => {
    const text = responsesStream([{ type: 'message', pieces: ['Sans ', 'nom.'] }]).replace(/^event: .*\n/gm, '');
    const fake = await server(({ res }) => streamBack(res, text));
    expect((await ask(fake.url, { messages: [{ role: 'user', text: 'a' }] }, { onText: () => {} })).text).toBe('Sans nom.');
  });

  test('response.incomplete en flux : coupé', async () => {
    const fake = await server(({ res }) => streamBack(res, responsesStream([{ type: 'message', pieces: ['Début'] }], { status: 'incomplete', incomplete: { reason: 'max_output_tokens' } })));
    expect(await ask(fake.url, { messages: [{ role: 'user', text: 'a' }] }, { onText: () => {} })).toEqual({ status: 200, text: 'Début', cut: true });
  });
});

describe('modèle qui raisonne : réflexion seule, jetons au plafond (Ollama 0.31, relevé réel)', () => {
  const answer = (url, ctx = {}, options = {}) => createResponsesProvider({ id: 'ollama', url: `${url}/v1/responses`, fetch: globalThis.fetch, external: false, models: [{ id: 'qwen3.5:9b' }], ...options })
    .call('Réponds seulement par le mot « bonjour ».', ctx, { id: 'qwen3.5:9b', maxTokens: 1200 });
  const call = (...args) => answer(...args).then(() => null, (error) => error);

  test.each([['en flux', true], ['entier', false]])('%s : la réflexion seule au plafond de jetons est une réponse coupée, jamais un texte vide ni une panne', async (_name, streamed) => {
    const { stream, body } = ollamaReasoningStream();
    const fake = await server(({ res }) => (streamed ? streamBack(res, stream, { max: 4096 }) : sendJson(res, body)));
    const shown = [];
    const error = await call(fake.url, streamed ? { onText: (text) => shown.push(text) } : {});
    expect(error).toMatchObject({ code: 'AI_ANSWER_CUT', statusCode: 422 });
    expect(isProviderOutage(error)).toBe(false);
    expect(shown.join('')).toBe('');
  });

  test('en mode détaillé aussi : jamais { text: "" } rendu comme une réponse', async () => {
    const fake = await server(({ res }) => streamBack(res, ollamaReasoningStream().stream, { max: 4096 }));
    expect(await call(fake.url, { onText: () => {} }, { detailed: true })).toMatchObject({ code: 'AI_ANSWER_CUT' });
  });

  test('réflexion seule sous le plafond : une erreur claire « réponse vide », pas une panne', async () => {
    const fake = await server(({ res }) => streamBack(res, ollamaReasoningStream({ deltas: 40, outputTokens: 40 }).stream));
    const error = await call(fake.url, { onText: () => {} });
    expect(error).toMatchObject({ code: 'AI_EMPTY_ANSWER', statusCode: 422 });
    expect(error.message).toMatch(/empty answer/);
    expect(isProviderOutage(error)).toBe(false);
  });

  test('un texte arrivé au plafond de jetons est marqué coupé, même annoncé « completed »', async () => {
    const fake = await server(({ res, requests }) => (requests.length === 1
      ? streamBack(res, ollamaReasoningStream({ deltas: 30, text: 'bonj' }).stream)
      : streamBack(res, ollamaReasoningStream({ deltas: 30, outputTokens: 60, text: 'bonjour' }).stream)));
    const ask = () => askResponsesModel({ url: `${fake.url}/v1/responses`, model: 'qwen3.5:9b' }, { messages: [{ role: 'user', text: 'a' }], maxTokens: 1200 }, { fetch: globalThis.fetch, onText: () => {} });
    expect(await ask()).toEqual({ status: 200, text: 'bonj', cut: true });
    expect(await ask()).toEqual({ status: 200, text: 'bonjour', cut: false });
  });

  test('une longue réflexion (milliers d’événements, recopiée dans l’événement final) passe dans les limites par défaut, sans être montrée', async () => {
    /* 2 000 morceaux de 700 caractères : 1,4 Mo de réflexion, recopiés deux fois dans `output_item.done` et dans
       `response.completed` (2,8 Mo chacun, plus que l'ancienne limite d'un événement, 1 Mio) ; 7 Mo en tout. */
    const fake = await server(({ res }) => streamBack(res, ollamaReasoningStream({ deltas: 2000, pieceSize: 700, outputTokens: 900, text: 'bonjour' }).stream, { max: 64 * 1024 }));
    const shown = [];
    expect(await answer(fake.url, { onText: (text) => shown.push(text) }, { detailed: true })).toEqual({ text: 'bonjour', toolCalls: [], cut: false, usage: { inputTokens: 21, outputTokens: 900 } });
    expect(shown).toEqual(['bonjour']);
  });

  test('derrière le routeur : la réponse coupée vide passe au modèle suivant sans ouvrir de disjoncteur', async () => {
    const fake = await server(({ req, res }) => (req.url.startsWith('/raisonne')
      ? streamBack(res, ollamaReasoningStream({ deltas: 20 }).stream)
      : sendJson(res, responsesBody([outputMessage('bonjour')]))));
    const router = createProviderRouter({ providers: [
      createResponsesProvider({ id: 'raisonne', url: `${fake.url}/raisonne/v1/responses`, fetch: globalThis.fetch, models: [{ id: 'qwen' }] }),
      createResponsesProvider({ id: 'direct', url: `${fake.url}/direct/v1/responses`, fetch: globalThis.fetch, models: [{ id: 'autre' }] })
    ], breakers: (id) => createCircuitBreaker({ name: id, failureThreshold: 1, isFailure: isProviderOutage }) });
    expect(await router.ask('Bonjour', {}, { onText: () => {} })).toBe('bonjour');
    const [error] = (await router.route('Bonjour', { select: (model) => model.id === 'qwen' }, { onText: () => {} }).catch((e) => e)).errors;
    expect(error.code).toBe('AI_ANSWER_CUT');
    /* Deux échecs, seuil d'un seul : le disjoncteur serait ouvert si c'était compté comme une panne. */
    expect(router.getStats()['raisonne:qwen'].circuit).toBe('closed');
  });
});

describe('erreurs et pannes', () => {
  const provider = (url) => createResponsesProvider({ id: 'resp', url, getKey: () => KEY, fetch: globalThis.fetch, models: [{ id: 'model-test' }] });
  const call = async (p, ctx) => p.call('Bonjour', ctx, { id: 'model-test' }).then(() => null, (error) => error);

  test.each([[429, false], [500, true], [503, true], [400, false], [401, false]])('HTTP %i : statut transmis, panne : %s ; la clé n’apparaît jamais', async (status, outage) => {
    const fake = await server(({ res }) => sendJson(res, { error: { message: `bad ${KEY}`, type: 'x', code: null } }, status, status === 429 ? { 'retry-after': '2' } : {}));
    const error = await call(provider(`${fake.url}/v1/responses`));
    expect(error.statusCode).toBe(status);
    expect(isProviderOutage(error)).toBe(outage);
    if (status === 429) expect(error.retryAfterMs).toBe(2000);
    expect(`${error.message} ${error.stack}`).not.toContain(KEY);
  });

  test('response.failed (erreur du serveur) en flux devient une panne', async () => {
    const fake = await server(({ res }) => streamBack(res, sse([
      ['response.created', { type: 'response.created', sequence_number: 1, response: responsesBody([], 'in_progress') }],
      ['response.failed', { type: 'response.failed', sequence_number: 2, response: { ...responsesBody([], 'failed'), error: { code: 'server_error', message: 'boom' } } }]
    ])));
    const error = await call(provider(`${fake.url}/v1/responses`), { onText: () => {} });
    expect(error.statusCode).toBe(500);
    expect(isProviderOutage(error)).toBe(true);
  });

  test('un événement `error` de limite en flux devient un 429 (repos, pas panne)', async () => {
    const fake = await server(({ res }) => streamBack(res, sse([
      ['error', { type: 'error', sequence_number: 1, code: 'rate_limit_exceeded', message: 'slow down', param: null }]
    ])));
    const error = await call(provider(`${fake.url}/v1/responses`), { onText: () => {} });
    expect(error.statusCode).toBe(429);
    expect(isProviderOutage(error)).toBe(false);
  });

  test('un flux sans événement final est une panne', async () => {
    const fake = await server(({ res }) => streamBack(res, responsesStream([{ type: 'message', pieces: ['Coupé'] }], { terminal: false })));
    const error = await call(provider(`${fake.url}/v1/responses`), { onText: () => {} });
    expect(error.code).toBe('AI_STREAM_INCOMPLETE');
    expect(isProviderOutage(error)).toBe(true);
  });

  test('adresse obligatoire ; sans clé ni adresse, sauté', async () => {
    expect(() => createResponsesProvider({ id: 'x', fetch: globalThis.fetch })).toThrow(/url/);
    const p = createResponsesProvider({ id: 'x', url: () => null, fetch: globalThis.fetch });
    expect(await p.available({})).toBe(false);
    const keyed = createResponsesProvider({ id: 'y', url: 'http://127.0.0.1:1/v1/responses', getKey: () => null, fetch: globalThis.fetch });
    expect(await keyed.available({})).toBe(false);
  });
});

describe('fournisseur et boucles d’outils', () => {
  test('runToolLoop sans état : chaque tour renvoie toute la conversation, appels et résultats compris', async () => {
    let turn = 0;
    const fake = await server(({ body, res }) => {
      turn += 1;
      if (turn === 1) return streamBack(res, responsesStream([{ type: 'function_call', callId: 'call_s', name: 'solde', pieces: ['{"compte":', '"A1"}'] }]));
      const out = body.input.find((item) => item.type === 'function_call_output');
      return sendJson(res, responsesBody([outputMessage(`Solde lu : ${JSON.parse(out.output).montant} €.`)]));
    });
    const router = createProviderRouter({ providers: [createResponsesProvider({
      id: 'local', url: `${fake.url}/v1/responses`, fetch: globalThis.fetch, external: false, models: [{ id: 'model-test' }], detailed: true,
      toRequest: (_prompt, ctx) => ({ system: ctx.system, messages: ctx.messages, tools: ctx.tools })
    })] });
    const appels = [];
    const tools = [{ name: 'solde', description: 'Lit un solde.', kind: 'read', parameters: { type: 'object', properties: { compte: { type: 'string' } } }, run: async (args) => { appels.push(args); return { data: { montant: 42 } }; } }];
    const result = await runToolLoop({
      system: 'Banque.', messages: [{ role: 'user', text: 'Mon solde ?' }], tools: toolSpecs(tools), callTool: createToolCaller({ tools }),
      turn: ({ system, messages, tools: specs }) => router.ask('', {}, { system, messages, tools: specs, onText: () => {} })
    });
    expect(result).toEqual({ text: 'Solde lu : 42 €.', turns: 2 });
    expect(appels).toEqual([{ compte: 'A1' }]);
    const second = fake.requests[1].body;
    expect(second).not.toHaveProperty('previous_response_id');
    expect(second.input).toEqual([
      { role: 'user', content: 'Mon solde ?' },
      { type: 'function_call', call_id: 'call_s', name: 'solde', arguments: '{"compte":"A1"}' },
      { type: 'function_call_output', call_id: 'call_s', output: '{"montant":42}' }
    ]);
  });

  test('runAgentLoop : le protocole écrit du pack passe par ce format', async () => {
    let turn = 0;
    const fake = await server(({ res }) => {
      turn += 1;
      return sendJson(res, responsesBody([outputMessage(turn === 1 ? '<tool_call name="heure">{}</tool_call>' : 'Il est midi.')]));
    });
    const registry = createToolRegistry();
    registry.register({ name: 'heure', description: 'Donne l’heure.', type: 'read', roles: ['member'], handler: async () => ({ heure: '12:00' }) });
    const router = createProviderRouter({ providers: [createResponsesProvider({ id: 'r', url: `${fake.url}/v1/responses`, getKey: () => KEY, fetch: globalThis.fetch, models: [{ id: 'model-test', complexity: ['agent'] }] })] });
    expect(await runAgentLoop({ prompt: 'Quelle heure ?', registry, router, userRole: 'member' })).toBe('Il est midi.');
    expect(fake.requests[1].body.input[0].content).toContain('<tool_result name="heure">{"heure":"12:00"}</tool_result>');
  });
});
