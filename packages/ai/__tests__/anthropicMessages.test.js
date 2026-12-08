/*
 * Le format Messages d'Anthropic (POST /v1/messages), contre un faux serveur HTTP qui rejoue les corps et les flux
 * de la documentation : texte, flux coupé en morceaux arbitraires, appels d'outils, sortie structurée, image,
 * version d'API, erreurs et pannes, et les deux boucles d'outils du pack.
 *
 * Rejouer : pnpm --filter @astratra/ai exec jest __tests__/anthropicMessages.test.js
 */
const {
  askAnthropicModel, createAnthropicProvider, createProviderRouter: createRouter, isProviderOutage,
  runAgentLoop, createToolRegistry, runToolLoop, createToolCaller, toolSpecs
} = require('../src');
const { httpFixture, streamBack, sendJson, anthropicMessage, anthropicError, anthropicStream, sse } = require('./formatServers');

/* Une clé de test assemblée à l'exécution : aucun motif de vraie clé dans le dépôt. */
const KEY = ['test', 'anthropic', 'cle', 'jamais', 'montree'].join('-');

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

const ask = (url, request, io = {}, target = {}) => askAnthropicModel(
  { url: `${url}/v1/messages`, key: KEY, model: 'claude-test', ...target },
  request,
  { fetch: globalThis.fetch, ...io }
);

describe('requête et réponse simples', () => {
  test('en-têtes de version et de clé, corps Messages, texte lu ; la clé ne part que dans son en-tête', async () => {
    const fake = await server(({ res }) => sendJson(res, anthropicMessage([{ type: 'text', text: 'Bonjour !' }])));
    const answer = await ask(fake.url, { system: 'Tu es utile.', messages: [{ role: 'user', text: 'Salut' }] });
    expect(answer).toEqual({ status: 200, text: 'Bonjour !', cut: false });
    const [request] = fake.requests;
    expect(request.path).toBe('/v1/messages');
    expect(request.headers['x-api-key']).toBe(KEY);
    expect(request.headers['anthropic-version']).toBe('2026-10-21');
    expect(request.headers['content-type']).toBe('application/json');
    expect(request.headers.authorization).toBeUndefined();
    expect(request.body).toEqual({ model: 'claude-test', max_tokens: 1200, system: 'Tu es utile.', messages: [{ role: 'user', content: 'Salut' }] });
    expect(request.raw.toString()).not.toContain(KEY);
  });

  test('version 2026-10-21 par défaut, sans température (elle la refuse) ; une autre version par l’option, température comprise', async () => {
    const fake = await server(({ res }) => sendJson(res, anthropicMessage([{ type: 'text', text: 'ok' }])));
    await ask(fake.url, { messages: [{ role: 'user', text: 'a' }], temperature: 0.2 });
    await ask(fake.url, { messages: [{ role: 'user', text: 'a' }], temperature: 0.2 }, {}, { version: '2023-06-01' });
    await ask(fake.url, { messages: [{ role: 'user', text: 'a' }] }, {}, { version: '2023-06-01' });
    expect(fake.requests[0].headers['anthropic-version']).toBe('2026-10-21');
    expect(fake.requests[0].body).not.toHaveProperty('temperature');
    expect(fake.requests[1].headers['anthropic-version']).toBe('2023-06-01');
    expect(fake.requests[1].body.temperature).toBe(0.2);
    expect(fake.requests[2].body).not.toHaveProperty('temperature');
  });

  test('le fournisseur envoie 2026-10-21 par défaut, ou la version de son option `version`', async () => {
    const fake = await server(({ res }) => sendJson(res, anthropicMessage([{ type: 'text', text: 'ok' }])));
    const url = `${fake.url}/v1/messages`;
    await createAnthropicProvider({ url, getKey: () => KEY, fetch: globalThis.fetch }).call('a', {}, { id: 'm' });
    await createAnthropicProvider({ url, getKey: () => KEY, fetch: globalThis.fetch, version: '2023-06-01' }).call('a', {}, { id: 'm' });
    expect(fake.requests.map((request) => request.headers['anthropic-version'])).toEqual(['2026-10-21', '2023-06-01']);
  });

  test('une réponse arrêtée à sa longueur le dit ; la réflexion n’est jamais montrée', async () => {
    const fake = await server(({ res }) => sendJson(res, anthropicMessage([
      { type: 'thinking', thinking: 'je réfléchis', signature: 'sig' },
      { type: 'text', text: 'Début de réponse' }
    ], 'max_tokens')));
    expect(await ask(fake.url, { messages: [{ role: 'user', text: 'a' }] })).toEqual({ status: 200, text: 'Début de réponse', cut: true });
  });

  test('plusieurs blocs de texte sont joints dans l’ordre', async () => {
    const fake = await server(({ res }) => sendJson(res, anthropicMessage([{ type: 'text', text: 'Un, ' }, { type: 'text', text: 'deux.' }])));
    expect((await ask(fake.url, { messages: [{ role: 'user', text: 'a' }] })).text).toBe('Un, deux.');
  });
});

describe('modèle qui raisonne : réflexion seule, réponse vide', () => {
  test('réflexion seule arrêtée à max_tokens : une réponse coupée (422), jamais un texte vide ni une panne', async () => {
    const fake = await server(({ res }) => sendJson(res, anthropicMessage([{ type: 'thinking', thinking: 'je réfléchis longuement', signature: 's' }], 'max_tokens')));
    const error = await ask(fake.url, { messages: [{ role: 'user', text: 'a' }] }).then(() => null, (e) => e);
    expect(error).toMatchObject({ code: 'AI_ANSWER_CUT', statusCode: 422 });
    expect(isProviderOutage(error)).toBe(false);
  });

  test('en flux, réflexion seule puis max_tokens : coupée, rien de montré', async () => {
    const fake = await server(({ res }) => streamBack(res, anthropicStream([{ type: 'thinking', pieces: ['Je ', 'réfléchis'], signature: 'sig' }], 'max_tokens')));
    const shown = [];
    const error = await ask(fake.url, { messages: [{ role: 'user', text: 'a' }] }, { onText: (t) => shown.push(t) }).then(() => null, (e) => e);
    expect(error).toMatchObject({ code: 'AI_ANSWER_CUT', statusCode: 422 });
    expect(shown.join('')).toBe('');
  });

  test('aucun texte ni appel, fin normale : une erreur claire « réponse vide », pas une panne', async () => {
    const fake = await server(({ res }) => sendJson(res, anthropicMessage([{ type: 'thinking', thinking: 'rien', signature: 's' }], 'end_turn')));
    const error = await ask(fake.url, { messages: [{ role: 'user', text: 'a' }] }).then(() => null, (e) => e);
    expect(error).toMatchObject({ code: 'AI_EMPTY_ANSWER', statusCode: 422 });
    expect(isProviderOutage(error)).toBe(false);
  });

  test('un serveur compatible qui dit end_turn alors que les jetons sont au plafond : coupé', async () => {
    const fake = await server(({ res }) => sendJson(res, { ...anthropicMessage([{ type: 'text', text: 'Début' }], 'end_turn'), usage: { input_tokens: 3, output_tokens: 300 } }));
    expect(await ask(fake.url, { messages: [{ role: 'user', text: 'a' }], maxTokens: 300 })).toEqual({ status: 200, text: 'Début', cut: true });
  });
});

describe('transcription, outils, image et sortie structurée', () => {
  test('la transcription du pack devient des blocs Messages : image, tool_use, tool_result groupés, erreurs marquées', async () => {
    const fake = await server(({ res }) => sendJson(res, anthropicMessage([{ type: 'text', text: 'ok' }])));
    await ask(fake.url, {
      system: 'Consigne.',
      messages: [
        { role: 'user', text: 'Que vois-tu ?', images: [{ mimeType: 'image/png', data: 'iVBORw0KGgo=' }] },
        { role: 'assistant', text: 'Je regarde.', toolCalls: [{ id: 'toolu_1', name: 'lire', args: { id: 3 } }, { id: 'toolu_2', name: 'casse', args: null }] },
        { role: 'tool', toolCallId: 'toolu_1', name: 'lire', result: { titre: 'Fiche' } },
        { role: 'tool', toolCallId: 'toolu_2', name: 'casse', result: { error: 'There is no tool called casse.' } },
        { role: 'system', content: 'Rappel : sois bref.' },
        { role: 'user', text: 'Alors ?' }
      ],
      tools: [{ name: 'lire', description: 'Lit une fiche.', parameters: { type: 'object', properties: { id: { type: 'number' } }, required: ['id'], additionalProperties: false }, strict: true }]
    });
    const { body } = fake.requests[0];
    expect(body.system).toBe('Consigne.\n\nRappel : sois bref.');
    expect(body.messages).toEqual([
      { role: 'user', content: [{ type: 'text', text: 'Que vois-tu ?' }, { type: 'image', source: { type: 'base64', media_type: 'image/png', data: 'iVBORw0KGgo=' } }] },
      { role: 'assistant', content: [
        { type: 'text', text: 'Je regarde.' },
        { type: 'tool_use', id: 'toolu_1', name: 'lire', input: { id: 3 } },
        { type: 'tool_use', id: 'toolu_2', name: 'casse', input: {} }
      ] },
      { role: 'user', content: [
        { type: 'tool_result', tool_use_id: 'toolu_1', content: '{"titre":"Fiche"}' },
        { type: 'tool_result', tool_use_id: 'toolu_2', content: '{"error":"There is no tool called casse."}', is_error: true },
        { type: 'text', text: 'Alors ?' }
      ] }
    ]);
    expect(body.tools).toEqual([{ name: 'lire', description: 'Lit une fiche.', input_schema: { type: 'object', properties: { id: { type: 'number' } }, required: ['id'], additionalProperties: false }, strict: true }]);
  });

  test('un appel d’outil est lu ; des arguments qui ne sont pas un objet sont signalés, pas levés', async () => {
    const fake = await server(({ res }) => sendJson(res, anthropicMessage([
      { type: 'text', text: 'Je cherche.' },
      { type: 'tool_use', id: 'toolu_a', name: 'chercher', input: { q: 'pain' } },
      { type: 'tool_use', id: 'toolu_b', name: 'chercher', input: ['pas', 'un', 'objet'] }
    ], 'tool_use')));
    const answer = await ask(fake.url, { messages: [{ role: 'user', text: 'a' }], tools: [{ name: 'chercher', parameters: { type: 'object' } }] });
    expect(answer).toEqual({ status: 200, text: null, toolCalls: [
      { id: 'toolu_a', name: 'chercher', args: { q: 'pain' } },
      { id: 'toolu_b', name: 'chercher', args: null, invalid: true, invalidReason: 'not_object' }
    ] });
  });

  test('sortie structurée : output_config.format porte le schéma, la réponse est le JSON', async () => {
    const schema = { type: 'object', properties: { ville: { type: 'string' } }, required: ['ville'], additionalProperties: false };
    const fake = await server(({ res }) => sendJson(res, anthropicMessage([{ type: 'text', text: '{"ville":"Lyon"}' }])));
    const answer = await ask(fake.url, { messages: [{ role: 'user', text: 'Où ?' }], responseFormat: { name: 'lieu', schema } });
    expect(fake.requests[0].body.output_config).toEqual({ format: { type: 'json_schema', schema } });
    expect(JSON.parse(answer.text)).toEqual({ ville: 'Lyon' });
  });

  test('`extra` se joint au corps (réglages propres au service) sans écraser les messages', async () => {
    const fake = await server(({ res }) => sendJson(res, anthropicMessage([{ type: 'text', text: 'ok' }])));
    await ask(fake.url, { messages: [{ role: 'user', text: 'a' }] }, {}, { extra: { output_config: { effort: 'low' }, metadata: { user_id: 'u1' }, messages: [], stream: true } });
    expect(fake.requests[0].body.output_config).toEqual({ effort: 'low' });
    expect(fake.requests[0].body.metadata).toEqual({ user_id: 'u1' });
    expect(fake.requests[0].body.messages).toEqual([{ role: 'user', content: 'a' }]);
    expect(fake.requests[0].body).not.toHaveProperty('stream');
  });
});

describe('réponse au fil de l’eau', () => {
  test('un flux coupé n’importe où (même au milieu d’un caractère) donne le même texte, montré au fur et à mesure', async () => {
    const pieces = ['Bon', 'jour ', 'à toi ', '— ', 'ça va ? ', '🙂'];
    const fake = await server(({ res }) => streamBack(res, anthropicStream([{ type: 'text', pieces }]), { seed: 3, max: 5 }));
    const shown = [];
    const answer = await ask(fake.url, { messages: [{ role: 'user', text: 'a' }] }, { onText: (text) => shown.push(text) });
    expect(fake.requests[0].body.stream).toBe(true);
    expect(answer).toEqual({ status: 200, text: 'Bonjour à toi — ça va ? 🙂', cut: false });
    expect(shown.length).toBeGreaterThan(2);
    expect(shown[shown.length - 1]).toBe('Bonjour à toi — ça va ? 🙂');
    shown.forEach((text, index) => { if (index) expect(text.startsWith(shown[index - 1].trimEnd())).toBe(true); });
  });

  test('un appel d’outil en flux : le JSON partiel est recollé ; un JSON cassé est signalé', async () => {
    const fake = await server(({ res }) => streamBack(res, anthropicStream([
      { type: 'text', pieces: ['Je ', 'regarde.'] },
      { type: 'tool_use', id: 'toolu_01', name: 'meteo', pieces: ['{"lieu":', ' "Pa', 'ris"}'] },
      { type: 'tool_use', id: 'toolu_02', name: 'meteo', pieces: ['{"lieu":'] }
    ], 'tool_use'), { seed: 11, max: 7 }));
    const answer = await ask(fake.url, { messages: [{ role: 'user', text: 'a' }], tools: [{ name: 'meteo', parameters: { type: 'object' } }] }, { onText: () => {} });
    expect(answer.text).toBeNull();
    expect(answer.toolCalls).toEqual([
      { id: 'toolu_01', name: 'meteo', args: { lieu: 'Paris' } },
      { id: 'toolu_02', name: 'meteo', args: null, invalid: true, invalidReason: 'not_json', invalidDetail: expect.any(String) }
    ]);
  });

  test('un outil sans argument (partial_json vide) reçoit un objet vide', async () => {
    const fake = await server(({ res }) => streamBack(res, anthropicStream([{ type: 'tool_use', id: 'toolu_x', name: 'heure', pieces: [] }], 'tool_use')));
    const answer = await ask(fake.url, { messages: [{ role: 'user', text: 'a' }], tools: [{ name: 'heure', parameters: { type: 'object' } }] }, { onText: () => {} });
    expect(answer.toolCalls).toEqual([{ id: 'toolu_x', name: 'heure', args: {} }]);
  });

  test('la réflexion et sa signature accompagnent l’appel, et repartent au tour suivant avant lui', async () => {
    let turn = 0;
    const fake = await server(({ res }) => {
      turn += 1;
      if (turn === 1) return streamBack(res, anthropicStream([
        { type: 'thinking', pieces: ['Il faut ', 'la météo.'], signature: 'EqQBCgIYAhIM' },
        { type: 'tool_use', id: 'toolu_t', name: 'meteo', pieces: ['{"lieu":"Nice"}'] }
      ], 'tool_use'));
      return streamBack(res, anthropicStream([{ type: 'text', pieces: ['Il fait beau.'] }]));
    });
    const first = await ask(fake.url, { messages: [{ role: 'user', text: 'Météo ?' }], tools: [{ name: 'meteo', parameters: { type: 'object' } }] }, { onText: () => {} });
    expect(first.toolCalls[0]).toMatchObject({ id: 'toolu_t', name: 'meteo', args: { lieu: 'Nice' } });
    const messages = [
      { role: 'user', text: 'Météo ?' },
      { role: 'assistant', text: null, toolCalls: first.toolCalls },
      { role: 'tool', toolCallId: 'toolu_t', name: 'meteo', result: { ciel: 'clair' } }
    ];
    await ask(fake.url, { messages, tools: [{ name: 'meteo', parameters: { type: 'object' } }] }, { onText: () => {} });
    expect(fake.requests[1].body.messages[1].content).toEqual([
      { type: 'thinking', thinking: 'Il faut la météo.', signature: 'EqQBCgIYAhIM' },
      { type: 'tool_use', id: 'toolu_t', name: 'meteo', input: { lieu: 'Nice' } }
    ]);
  });

  test('un serveur qui ignore `stream` et rend du JSON est lu quand même', async () => {
    const fake = await server(({ res }) => sendJson(res, anthropicMessage([{ type: 'text', text: 'Entier.' }])));
    expect((await ask(fake.url, { messages: [{ role: 'user', text: 'a' }] }, { onText: () => {} })).text).toBe('Entier.');
  });
});

describe('erreurs et pannes', () => {
  const provider = (fetch, extra = {}) => createAnthropicProvider({ getKey: () => KEY, fetch, models: [{ id: 'claude-test' }], ...extra });
  const call = async (provider, ctx) => provider.call('Bonjour', ctx, { id: 'claude-test' }).then(() => null, (error) => error);

  test.each([
    [429, 'rate_limit_error', false],
    [529, 'overloaded_error', true],
    [500, 'api_error', true],
    [503, 'api_error', true],
    [400, 'invalid_request_error', false],
    [401, 'authentication_error', false]
  ])('HTTP %i (%s) : statut transmis, panne pour les disjoncteurs : %s ; la clé n’apparaît jamais', async (status, type, outage) => {
    const fake = await server(({ res }) => sendJson(res, anthropicError(type, `message ${KEY}`), status, status === 429 ? { 'retry-after': '7' } : {}));
    const error = await call(provider(globalThis.fetch, { url: `${fake.url}/v1/messages` }));
    expect(error.statusCode).toBe(status);
    expect(isProviderOutage(error)).toBe(outage);
    if (status === 429) expect(error.retryAfterMs).toBe(7000);
    expect(`${error.message} ${error.stack}`).not.toContain(KEY);
  });

  test('une surcharge annoncée au milieu du flux (événement error) devient une panne 529', async () => {
    const fake = await server(({ res }) => streamBack(res, sse([
      ['message_start', { type: 'message_start', message: { id: 'm', type: 'message', role: 'assistant', content: [], model: 'claude-test', stop_reason: null, usage: { input_tokens: 1, output_tokens: 1 } } }],
      ['content_block_start', { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } }],
      ['content_block_delta', { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'Déb' } }],
      ['error', { type: 'error', error: { type: 'overloaded_error', message: 'Overloaded' } }]
    ])));
    const error = await call(provider(globalThis.fetch, { url: `${fake.url}/v1/messages` }), { onText: () => {} });
    expect(error.statusCode).toBe(529);
    expect(isProviderOutage(error)).toBe(true);
  });

  test('un flux coupé avant message_stop est une panne, pas une réponse', async () => {
    const full = anthropicStream([{ type: 'text', pieces: ['Une réponse ', 'interrompue'] }]);
    const fake = await server(({ res }) => streamBack(res, full.slice(0, full.indexOf('event: message_delta'))));
    const error = await call(provider(globalThis.fetch, { url: `${fake.url}/v1/messages` }), { onText: () => {} });
    expect(error.code).toBe('AI_STREAM_INCOMPLETE');
    expect(isProviderOutage(error)).toBe(true);
  });

  test('derrière le routeur : 429 met le modèle au repos, 529 passe au suivant, et le secours répond', async () => {
    let status = 429;
    const fake = await server(({ req, res }) => {
      if (req.url.startsWith('/primaire')) return sendJson(res, anthropicError('x', 'x'), status);
      return sendJson(res, anthropicMessage([{ type: 'text', text: 'Secours' }]));
    });
    const router = createProviderRouter({ providers: [
      createAnthropicProvider({ id: 'primaire', url: `${fake.url}/primaire/v1/messages`, getKey: () => KEY, fetch: globalThis.fetch, models: [{ id: 'claude-a' }] }),
      createAnthropicProvider({ id: 'secours', url: `${fake.url}/secours/v1/messages`, getKey: () => KEY, fetch: globalThis.fetch, models: [{ id: 'claude-b' }] })
    ] });
    expect(await router.ask('Bonjour')).toBe('Secours');
    expect(router.getStats()['primaire:claude-a'].cooldown).toBe(true);
    status = 529;
    router.reset();
    expect(await router.ask('Bonjour')).toBe('Secours');
    expect(router.getStats()['primaire:claude-a']).toMatchObject({ cooldown: false, failures: 1 });
  });

  test('sans clé, le fournisseur est sauté sans requête', async () => {
    const fake = await server(({ res }) => sendJson(res, anthropicMessage([{ type: 'text', text: 'non' }])));
    const sans = createAnthropicProvider({ url: `${fake.url}/v1/messages`, getKey: () => '', fetch: globalThis.fetch, models: [{ id: 'm' }] });
    expect(await sans.available({})).toBe(false);
    expect(fake.requests).toHaveLength(0);
  });
});

describe('fournisseur et boucles d’outils', () => {
  test('defaults : id « anthropic », adresse d’Anthropic ; `detailed` rend { text, toolCalls, cut, usage }', async () => {
    const urls = [];
    const fetch = async (url, init) => { urls.push(url); return globalThis.fetch(fakeUrl, init); };
    const fake = await server(({ res }) => sendJson(res, anthropicMessage([{ type: 'text', text: 'Détail' }])));
    const fakeUrl = `${fake.url}/v1/messages`;
    const provider = createAnthropicProvider({ getKey: () => KEY, fetch, models: [{ id: 'claude-test', maxTokens: 300 }], detailed: true });
    expect(provider.id).toBe('anthropic');
    expect(await provider.call('Bonjour', {}, { id: 'claude-test', maxTokens: 300 })).toEqual({ text: 'Détail', toolCalls: [], cut: false, usage: { inputTokens: 12, outputTokens: 6 } });
    expect(urls).toEqual(['https://api.anthropic.com/v1/messages']);
    expect(fake.requests[0].body.max_tokens).toBe(300);
  });

  test('runToolLoop : appel natif, outil exécuté, tool_result renvoyé, réponse finale', async () => {
    let turn = 0;
    const fake = await server(({ body, res }) => {
      turn += 1;
      if (turn === 1) return streamBack(res, anthropicStream([{ type: 'tool_use', id: 'toolu_s', name: 'solde', pieces: ['{"compte":', '"A1"}'] }], 'tool_use'));
      const last = body.messages[body.messages.length - 1].content[0];
      return sendJson(res, anthropicMessage([{ type: 'text', text: `Solde lu : ${JSON.parse(last.content).montant} €.` }]));
    });
    const provider = createAnthropicProvider({
      url: `${fake.url}/v1/messages`, getKey: () => KEY, fetch: globalThis.fetch, models: [{ id: 'claude-test' }], detailed: true,
      toRequest: (_prompt, ctx) => ({ system: ctx.system, messages: ctx.messages, tools: ctx.tools })
    });
    const router = createProviderRouter({ providers: [provider] });
    const appels = [];
    const tools = [{ name: 'solde', description: 'Lit un solde.', kind: 'read', parameters: { type: 'object', properties: { compte: { type: 'string' } } }, run: async (args) => { appels.push(args); return { data: { montant: 42 } }; } }];
    const messages = [{ role: 'user', text: 'Mon solde ?' }];
    const result = await runToolLoop({
      system: 'Banque.', messages, tools: toolSpecs(tools), callTool: createToolCaller({ tools }),
      turn: ({ system, messages: transcript, tools: specs }) => router.ask('', {}, { system, messages: transcript, tools: specs, onText: () => {} })
    });
    expect(result).toEqual({ text: 'Solde lu : 42 €.', turns: 2 });
    expect(appels).toEqual([{ compte: 'A1' }]);
    expect(fake.requests[1].body.messages.slice(1)).toEqual([
      { role: 'assistant', content: [{ type: 'tool_use', id: 'toolu_s', name: 'solde', input: { compte: 'A1' } }] },
      { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'toolu_s', content: '{"montant":42}' }] }
    ]);
  });

  test('runAgentLoop : le protocole écrit du pack passe par ce format, outil compris', async () => {
    let turn = 0;
    const fake = await server(({ res }) => {
      turn += 1;
      return sendJson(res, anthropicMessage([{ type: 'text', text: turn === 1 ? '<tool_call name="heure">{}</tool_call>' : 'Il est midi.' }]));
    });
    const registry = createToolRegistry();
    registry.register({ name: 'heure', description: 'Donne l’heure.', type: 'read', roles: ['member'], handler: async () => ({ heure: '12:00' }) });
    const router = createProviderRouter({ providers: [createAnthropicProvider({ url: `${fake.url}/v1/messages`, getKey: () => KEY, fetch: globalThis.fetch, models: [{ id: 'claude-test', complexity: ['agent'] }] })] });
    expect(await runAgentLoop({ prompt: 'Quelle heure ?', registry, router, userRole: 'member' })).toBe('Il est midi.');
    expect(fake.requests[1].body.messages[0].content).toContain('<tool_result name="heure">{"heure":"12:00"}</tool_result>');
  });
});
