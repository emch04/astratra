/**
 * L'API Messages d'Anthropic (POST /v1/messages) : la même requête que le format OpenAI du pack (consigne,
 * transcription, outils, photos, sortie structurée), traduite dans la sienne, et sa réponse lue de la même façon.
 *
 * Ce que le format impose :
 *
 *   - la consigne système est un champ à part (`system`) ; les messages `system` du milieu de la transcription
 *     (un rappel de la boucle) la rejoignent, Messages n'en accepte pas ailleurs ;
 *   - les rôles alternent : des messages consécutifs du même rôle sont réunis, et les résultats d'outils
 *     (`tool_result`, rattachés par `tool_use_id`) partent ensemble dans le message `user` qui suit les appels,
 *     avant tout texte ; un résultat `{ error }` (outil inconnu, arguments illisibles, outil en échec) est
 *     marqué `is_error` ;
 *   - `max_tokens` est obligatoire ; `temperature` ne part que demandée, et jamais avec la version d'API
 *     2026-10-21, qui la refuse (400) ;
 *   - la clé part dans `x-api-key` (accepté par toutes les versions), la version dans `anthropic-version` :
 *     2026-10-21 par défaut, la plus récente ; l'option `version` en choisit une autre (2023-06-01 pour garder
 *     une température choisie) ;
 *   - la sortie structurée passe par `output_config.format` (`json_schema`), un outil strict par `strict: true` ;
 *   - la réflexion (blocs `thinking`, et `redacted_thinking`) n'est jamais montrée ; quand elle précède des appels
 *     d'outils, elle voyage avec le premier appel (`thinkingBlocks`) et repart telle quelle, signature comprise, au
 *     tour suivant : l'API la redemande quand la réflexion est activée ;
 *   - en flux, un événement `error` (surcharge…) devient l'erreur de l'appel avec le statut HTTP équivalent, et un
 *     flux fini sans `message_stop` est une panne (502), pas une réponse ;
 *   - une fin sans texte ni appel (une réflexion seule) n'est jamais une réponse : `AI_ANSWER_CUT` quand la limite
 *     de sortie est atteinte (`max_tokens`, ou jetons au plafond), `AI_EMPTY_ANSWER` sinon ; statut 422, pas une panne.
 */

const { readRetryAfter } = require('./providerLimits');
const { providerResult, readWrittenAnswer, toolCallOf, withoutThinking } = require('./modelAnswers');
const { textReporter } = require('./streamedAnswer');
const { readJsonBody, readEventStream, readError, emptyAnswer, reachedLimit, callSignal, firstByteWatch, guardedFetch, contentTypeOf } = require('./boundedBody');
const { requestDefaults, callTimings } = require('./modelAnswers');
const { anthropicUsage, mergeAnthropicUsage, withUsage } = require('./tokenUsage');

const DEFAULT_URL = 'https://api.anthropic.com/v1/messages';
const DEFAULT_VERSION = '2026-10-21';
/* Les versions qui refusent `temperature`, `top_p` et `top_k` (400 même à leur valeur par défaut). */
const NO_SAMPLING = new Set(['2026-10-21']);

/* Le type d'erreur d'Anthropic, et le statut HTTP qu'il porte hors flux. */
const ERROR_STATUS = {
  invalid_request_error: 400,
  authentication_error: 401,
  billing_error: 402,
  permission_error: 403,
  not_found_error: 404,
  request_too_large: 413,
  rate_limit_error: 429,
  api_error: 500,
  timeout_error: 504,
  overloaded_error: 529
};

const textOf = (message) => (message.text === undefined ? message.content : message.text);
const argsOf = (args) => (args && typeof args === 'object' && !Array.isArray(args) ? args : {});
const isFailure = (result) => Boolean(result && typeof result === 'object' && !Array.isArray(result) && 'error' in result);
const resultText = (result) => (typeof result === 'string' ? result : JSON.stringify(result === undefined ? null : result));

/* Les blocs d'un message du pack, au format Messages. */
function blocksOf(message) {
  if (message.role === 'assistant') {
    const blocks = [];
    const calls = Array.isArray(message.toolCalls) ? message.toolCalls : [];
    for (const call of calls) {
      for (const block of Array.isArray(call.thinkingBlocks) ? call.thinkingBlocks : []) blocks.push(block);
    }
    const text = textOf(message);
    if (typeof text === 'string' && text) blocks.push({ type: 'text', text });
    for (const call of calls) blocks.push({ type: 'tool_use', id: call.id, name: call.name, input: argsOf(call.args) });
    return blocks;
  }
  if (message.role === 'tool') {
    return [{ type: 'tool_result', tool_use_id: message.toolCallId, content: resultText(message.result), ...(isFailure(message.result) ? { is_error: true } : {}) }];
  }
  const text = textOf(message);
  const blocks = [];
  if (typeof text === 'string' && text) blocks.push({ type: 'text', text });
  for (const { mimeType, data } of Array.isArray(message.images) ? message.images : []) {
    blocks.push({ type: 'image', source: { type: 'base64', media_type: mimeType, data } });
  }
  return blocks;
}

/**
 * La transcription du pack en { system, messages } Messages.
 * @returns {{ system: string, messages: object[] }}
 */
function toAnthropicMessages(system, messages) {
  const systems = system ? [system] : [];
  const out = [];
  for (const message of Array.isArray(messages) ? messages : []) {
    if (!message || typeof message !== 'object') continue;
    if (message.role === 'system') {
      const text = textOf(message);
      if (typeof text === 'string' && text) systems.push(text);
      continue;
    }
    const role = message.role === 'assistant' ? 'assistant' : 'user';
    const blocks = blocksOf(message);
    if (!blocks.length) continue;
    const previous = out[out.length - 1];
    if (previous && previous.role === role) previous.blocks.push(...blocks);
    else out.push({ role, blocks });
  }
  return {
    system: systems.join('\n\n'),
    messages: out.map(({ role, blocks }) => {
      /* Les résultats d'outils viennent en tête du message `user`. */
      const ordered = role === 'user' ? [...blocks.filter((b) => b.type === 'tool_result'), ...blocks.filter((b) => b.type !== 'tool_result')] : blocks;
      const plain = ordered.length === 1 && ordered[0].type === 'text';
      return { role, content: plain ? ordered[0].text : ordered };
    })
  };
}

/* Un outil du pack ({ name, description, parameters, strict }) au format Messages. */
function toolOf(tool) {
  return {
    name: tool.name,
    ...(tool.description ? { description: tool.description } : {}),
    input_schema: tool.parameters || tool.input_schema || { type: 'object', properties: {} },
    ...(tool.strict === true ? { strict: true } : {})
  };
}

function requestBody(target, request, stream) {
  const { system, messages } = toAnthropicMessages(request.system, request.messages);
  const version = target.version || DEFAULT_VERSION;
  const body = {
    model: target.model,
    /* Obligatoire chez Messages : `null` (laisser au service) vaut la valeur par défaut. */
    max_tokens: request.maxTokens || 1200,
    ...(system ? { system } : {}),
    messages
  };
  if (request.temperature !== undefined && request.temperature !== null && !NO_SAMPLING.has(version)) body.temperature = request.temperature;
  if (request.tools && request.tools.length) {
    body.tools = request.tools.map(toolOf);
    if (request.toolChoice === 'none') body.tool_choice = { type: 'none' };
  }
  if (request.responseFormat && request.responseFormat.schema) {
    body.output_config = { format: { type: 'json_schema', schema: request.responseFormat.schema } };
  }
  /* `extra` règle le service (effort, métadonnées…) ; il ne remplace ni la transcription ni le flux. */
  const extra = { ...(target.extra || {}) };
  delete extra.messages;
  delete extra.stream;
  Object.assign(body, extra);
  if (stream) body.stream = true;
  return body;
}

/* Une erreur annoncée par le service (corps ou flux) : son statut, jamais son texte (il peut citer la requête). */
// Un code d'erreur de service : des mots en minuscules joints par des soulignés (rate_limit_error), 40 caractères au plus.
const ERROR_LABEL = /^(?=.{1,40}$)[a-z]+(?:_[a-z0-9]+)*$/;
function serviceError(error, fallbackStatus = 502) {
  const type = error && typeof error.type === 'string' ? error.type : '';
  const status = ERROR_STATUS[type] || fallbackStatus;
  // Le texte vient du service : seul un code court de la forme d'un identifiant entre dans le message.
  const failure = readError('AI_SERVICE_ERROR', `The AI service reported an error${ERROR_LABEL.test(type) ? ` (${type})` : ''}.`, status);
  return failure;
}

/* Un flux Messages rassemblé dans la forme d'une réponse entière. */
async function readMessageStream(response, report, io) {
  const blocks = [];
  let stopReason = null;
  let usage = null;
  let started = false;
  let stopped = false;
  let shown = '';
  await readEventStream(response, (event, name) => {
    const type = typeof event.type === 'string' ? event.type : name;
    if (type === 'error') throw serviceError(event.error);
    if (type === 'message_start') {
      started = true;
      if (event.message && event.message.usage && typeof event.message.usage === 'object') usage = mergeAnthropicUsage(usage, event.message.usage);
      return;
    }
    if (type === 'message_stop') { stopped = true; return; }
    if (type === 'message_delta') {
      if (event.delta && event.delta.stop_reason) stopReason = event.delta.stop_reason;
      /* Les comptes de message_delta sont cumulés : ils remplacent ceux du début (un null garde l'ancien). */
      if (event.usage && typeof event.usage === 'object') usage = mergeAnthropicUsage(usage, event.usage);
      return;
    }
    const index = Number.isInteger(event.index) && event.index >= 0 && event.index < 4096 ? event.index : null;
    if (index === null) return;
    if (type === 'content_block_start') {
      const block = event.content_block && typeof event.content_block === 'object' ? event.content_block : {};
      blocks[index] = { ...block, partial: '' };
      return;
    }
    if (type !== 'content_block_delta' || !blocks[index] || !event.delta) return;
    const block = blocks[index];
    const delta = event.delta;
    if (delta.type === 'text_delta' && typeof delta.text === 'string') {
      block.text = (block.text || '') + delta.text;
      shown += delta.text;
      report(shown);
    } else if (delta.type === 'input_json_delta' && typeof delta.partial_json === 'string') {
      block.partial += delta.partial_json;
    } else if (delta.type === 'thinking_delta' && typeof delta.thinking === 'string') {
      block.thinking = (block.thinking || '') + delta.thinking;
    } else if (delta.type === 'signature_delta' && typeof delta.signature === 'string') {
      block.signature = delta.signature;
    }
  }, io);
  if (!started || !stopped) throw readError('AI_STREAM_INCOMPLETE', 'The AI service stream ended before message_stop.');
  return {
    stop_reason: stopReason,
    ...(usage ? { usage } : {}),
    content: blocks.filter(Boolean).map(({ partial, ...block }) => (block.type === 'tool_use' ? { ...block, input: partial } : block))
  };
}

/* Les appels d'outil d'une réponse ; la réflexion qui les précède part avec le premier. */
function toolCallsOf(content) {
  const thinking = content.filter((block) => block.type === 'thinking' || block.type === 'redacted_thinking')
    .map((block) => (block.type === 'thinking'
      ? { type: 'thinking', thinking: block.thinking || '', signature: block.signature || '' }
      : { type: 'redacted_thinking', data: block.data }));
  return content.filter((block) => block.type === 'tool_use').map((block, index) => {
    const call = toolCallOf(block.id, block.name, block.input);
    return index === 0 && thinking.length ? { ...call, thinkingBlocks: thinking } : call;
  });
}

/**
 * Demande à un modèle par l'API Messages.
 * @param {{ url?: string, key?: string, model: string, version?: string, extra?: object, headers?: object }} target
 * @param {{ system?: string, messages: object[], tools?: object[], maxTokens?: number, temperature?: number,
 *   responseFormat?: { schema: object, name?: string } }} request
 * @param {{ fetch: Function, signal?: AbortSignal, timeoutMs?: number, onText?: Function,
 *   maxResponseBytes?: number, maxEventBytes?: number }} io
 * @returns {Promise<{ status: number, text?: string|null, toolCalls?: object[], cut?: boolean, retryAfterMs?: number }>}
 *   Une réponse non 2xx se résout en `{ status }` ; une réponse illisible, trop grande, ou un flux interrompu lève
 *   une erreur à statut 5xx (une panne).
 */
async function askAnthropicModel(target, request, io = {}) {
  if (typeof io.fetch !== 'function') throw new Error('askAnthropicModel requires io.fetch.');
  const watch = firstByteWatch(io);
  try {
    return await askOnce(target || {}, request, io, watch);
  } finally {
    watch.done();
  }
}

async function askOnce(settings, request, io, watch) {
  const signal = callSignal(io, 45_000, watch.signal);
  const report = textReporter(io.onText, { keepTrailingSpace: io.keepTrailingSpace });
  const body = requestBody(settings, request || {}, Boolean(report));
  const headers = {
    'content-type': 'application/json',
    'anthropic-version': settings.version || DEFAULT_VERSION,
    ...(settings.headers || {}),
    ...(settings.key ? { 'x-api-key': settings.key } : {})
  };
  const response = await guardedFetch(watch, () => io.fetch(settings.url || DEFAULT_URL, {
    method: 'POST',
    headers,
    body: JSON.stringify(body),
    signal
  }));
  if (!response.ok) {
    if (response.body && typeof response.body.cancel === 'function') response.body.cancel().catch(() => {});
    const retryAfterMs = readRetryAfter(response);
    return { status: response.status, ...(retryAfterMs === null ? {} : { retryAfterMs }) };
  }
  const streamed = Boolean(report) && contentTypeOf(response).includes('text/event-stream');
  /* Entière, la réponse a commencé avec ses en-têtes ; en flux, avec son premier octet. */
  if (!streamed) watch.done();
  const limits = { signal, maxResponseBytes: io.maxResponseBytes, maxEventBytes: io.maxEventBytes, onFirstByte: watch.done };
  const answer = await guardedFetch(watch, () => (streamed ? readMessageStream(response, report, limits) : readJsonBody(response, limits)));
  if (!answer || typeof answer !== 'object' || Array.isArray(answer)) throw readError('AI_RESPONSE_INVALID', 'The AI service sent a body that is not a message.');
  if (answer.type === 'error') throw serviceError(answer.error);
  const content = answer && Array.isArray(answer.content) ? answer.content.filter((block) => block && typeof block === 'object') : [];
  /* `io.usage` : le compte exact des jetons, quand le service le donne (le fournisseur `detailed` le demande). */
  const usage = withUsage(io.usage === true, anthropicUsage(answer.usage));
  const toolCalls = toolCallsOf(content);
  if (toolCalls.length) return { status: response.status, text: null, toolCalls, ...usage };
  const text = withoutThinking(content.filter((block) => block.type === 'text').map((block) => (typeof block.text === 'string' ? block.text : '')).join(''));
  const written = readWrittenAnswer(text, Boolean(request && request.tools && request.tools.length));
  if (written) return { status: response.status, ...written, ...usage };
  /* Coupée : arrêtée à sa longueur, ou jetons de sortie au plafond (un serveur compatible qui ne le dit pas). */
  const cut = answer.stop_reason === 'max_tokens' || answer.stop_reason === 'model_context_window_exceeded' || reachedLimit(answer.usage, body.max_tokens);
  const refused = answer.stop_reason === 'refusal';
  if (!text && refused) throw refusedError();
  /* Une réflexion seule (jamais montrée), ou rien : ce n'est pas une réponse. */
  if (!text) throw emptyAnswer(cut);
  return { status: response.status, text, cut, ...(refused ? { refused: true } : {}), ...usage };
}

/* Un refus du service sans texte : `AI_REFUSED`, statut 451 (pas une panne), `refused: true`. */
function refusedError() {
  return Object.assign(readError('AI_REFUSED', 'The AI service refused to answer.', 451), { refused: true });
}


/**
 * Un fournisseur Messages pour createProviderRouter : mêmes options que createOpenAICompatibleProvider.
 *
 * @param {object} options
 * @param {string} [options.id='anthropic']
 * @param {string|Function} [options.url] défaut : le point d'accès d'Anthropic ; ou (ctx) => adresse (un serveur
 *   compatible Messages).
 * @param {Function} [options.getKey] (ctx) => clé, relue à chaque appel ; sans clé, le fournisseur est sauté.
 *   Absent : aucune clé n'est envoyée (un serveur local compatible).
 * @param {string} [options.version] `anthropic-version`. Défaut '2026-10-21' (qui refuse `temperature`).
 * @param {object[]} options.models
 * @param {Function} options.fetch `ctx.fetch` le remplace pour un appel.
 * @param {boolean} [options.external] false pour un modèle sur cette machine : le routeur ne masque pas.
 * @param {number} [options.timeoutMs] `ctx.timeoutMs` le remplace pour un appel.
 * @param {number} [options.maxResponseBytes] taille d'une réponse (corps ou flux). Défaut 16 Mio.
 * @param {number} [options.maxEventBytes] taille d'un événement du flux. Défaut : celle de la réponse.
 * @param {object} [options.extra] joint à chaque requête (un modèle peut avoir le sien).
 * @param {object} [options.headers] en-têtes ajoutés (par exemple `anthropic-beta`).
 * @param {Function} [options.lane]
 * @param {boolean} [options.detailed]
 * @param {Function} [options.toRequest] (prompt, ctx) => { system?, messages, tools?, maxTokens?, responseFormat? }.
 */
function createAnthropicProvider(options = {}) {
  if (typeof options.fetch !== 'function') throw new Error('createAnthropicProvider requires options.fetch.');
  if (options.getKey !== undefined && typeof options.getKey !== 'function') throw new Error('createAnthropicProvider: options.getKey must be a function.');
  if (options.url !== undefined && !(typeof options.url === 'function' || (typeof options.url === 'string' && options.url))) {
    throw new Error('createAnthropicProvider: options.url must be a string or a function.');
  }
  const id = options.id || 'anthropic';
  const toRequest = options.toRequest || ((prompt) => ({ messages: [{ role: 'user', text: String(prompt) }] }));
  const urlOf = (ctx) => (typeof options.url === 'function' ? options.url(ctx) : (options.url || DEFAULT_URL));
  const keyed = typeof options.getKey === 'function' && options.optionalKey !== true;
  const keyOf = async (ctx) => (typeof options.getKey === 'function' ? options.getKey(ctx) : undefined);

  return {
    id,
    models: options.models || [],
    ...(options.external === false ? { external: false } : {}),
    ...(typeof options.lane === 'function' ? { lane: options.lane } : {}),
    async available(ctx = {}) {
      return Boolean(urlOf(ctx)) && (!keyed || Boolean(await keyOf(ctx)));
    },
    async call(prompt, ctx = {}, model = {}) {
      const key = await keyOf(ctx);
      const url = urlOf(ctx);
      if ((keyed && !key) || !url) {
        const missing = new Error(`Provider "${id}" has no key.`);
        missing.statusCode = 401;
        throw missing;
      }
      const answer = await askAnthropicModel(
        { url, key, model: model.id, version: options.version, headers: options.headers, extra: { ...(options.extra || {}), ...(model.extra || {}) } },
        { ...requestDefaults(options, model), ...toRequest(prompt, ctx) },
        {
          fetch: typeof ctx.fetch === 'function' ? ctx.fetch : options.fetch,
          ...callTimings(ctx, options),
          onText: ctx.onText,
          keepTrailingSpace: ctx.keepTrailingSpace,
          maxResponseBytes: options.maxResponseBytes,
          maxEventBytes: options.maxEventBytes,
          usage: options.detailed === true
        }
      );
      return providerResult(id, answer, options.detailed);
    }
  };
}

module.exports = { askAnthropicModel, createAnthropicProvider, toAnthropicMessages };
