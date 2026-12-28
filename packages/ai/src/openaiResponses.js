/**
 * L'API Responses d'OpenAI (POST /v1/responses) et sa version ouverte, Open Responses (LM Studio, Ollama, vLLM,
 * des passerelles), en mode SANS ÉTAT : toute la conversation repart dans `input` à chaque tour, jamais de
 * `previous_response_id` ni de `conversation` (Ollama ne les connaît pas), et `store: false` par défaut (rien
 * n'est gardé chez le service ; `store` règle cela, `null` ne l'envoie pas).
 *
 * Ce que le format impose :
 *
 *   - la consigne système part dans `instructions` ; un message `system` du milieu de la transcription reste un
 *     élément `{ role: 'system' }` à sa place ;
 *   - un appel d'outil est un élément `function_call` (rattaché par `call_id`, pas par l'`id` de l'élément) et son
 *     résultat un élément `function_call_output` ;
 *   - les outils sont définis à plat (`{ type: 'function', name, description, parameters, strict }`) ; `strict`
 *     part toujours, faux sauf demande : l'API d'OpenAI le suppose vrai quand il manque, et refuserait alors un
 *     schéma qui n'est pas strict ;
 *   - la sortie structurée passe par `text.format` (`json_schema`, avec un nom ; stricte par défaut) ;
 *   - `temperature` ne part que demandée (des modèles qui raisonnent la refusent) ;
 *   - la réponse est une liste d'éléments : messages (`output_text`, `refusal`), appels, réflexion (jamais montrée) ;
 *   - en flux, `response.failed` et `error` deviennent l'erreur de l'appel avec un statut (429 pour une limite, une
 *     panne sinon), et un flux fini sans événement final (`response.completed` ou `response.incomplete`) est une
 *     panne (502). Un événement final sans `output` (des serveurs locaux) laisse la réponse assemblée au fil des
 *     événements ;
 *   - la réflexion (éléments `reasoning`, événements `response.reasoning_summary_text.*`) n'est jamais montrée ; une
 *     fin sans texte ni appel n'est jamais une réponse : `AI_ANSWER_CUT` quand la limite de sortie est atteinte
 *     (`incomplete`, ou jetons de sortie au plafond : Ollama dit alors `completed`), `AI_EMPTY_ANSWER` sinon ;
 *     statut 422, pas une panne. Un texte arrivé au plafond de jetons est marqué `cut`.
 */

const { readRetryAfter } = require('./providerLimits');
const { providerResult, readWrittenAnswer, toolCallOf, withoutThinking } = require('./modelAnswers');
const { textReporter } = require('./streamedAnswer');
const { readJsonBody, readEventStream, readError, emptyAnswer, reachedLimit, callSignal, firstByteWatch, guardedFetch, contentTypeOf } = require('./boundedBody');
const { requestDefaults, callTimings } = require('./modelAnswers');
const { responsesUsage, withUsage } = require('./tokenUsage');

const textOf = (message) => (message.text === undefined ? message.content : message.text);
const argsOf = (args) => (args && typeof args === 'object' && !Array.isArray(args) ? args : {});
const resultText = (result) => (typeof result === 'string' ? result : JSON.stringify(result === undefined ? null : result));

/** La transcription du pack en éléments d'entrée Responses. */
function toResponsesInput(messages) {
  const input = [];
  for (const message of Array.isArray(messages) ? messages : []) {
    if (!message || typeof message !== 'object') continue;
    const text = textOf(message);
    if (message.role === 'assistant') {
      if (typeof text === 'string' && text) input.push({ role: 'assistant', content: text });
      for (const call of Array.isArray(message.toolCalls) ? message.toolCalls : []) {
        input.push({ type: 'function_call', call_id: call.id, name: call.name, arguments: JSON.stringify(argsOf(call.args)) });
      }
      continue;
    }
    if (message.role === 'tool') {
      input.push({ type: 'function_call_output', call_id: message.toolCallId, output: resultText(message.result) });
      continue;
    }
    const role = message.role === 'system' ? 'system' : 'user';
    const images = Array.isArray(message.images) ? message.images : [];
    if (images.length) {
      input.push({ role, content: [
        ...(typeof text === 'string' && text ? [{ type: 'input_text', text }] : []),
        ...images.map(({ mimeType, data }) => ({ type: 'input_image', image_url: `data:${mimeType};base64,${data}` }))
      ] });
    } else if (typeof text === 'string' && text) {
      input.push({ role, content: text });
    }
  }
  return input;
}

const toolOf = (tool) => ({
  type: 'function',
  name: tool.name,
  ...(tool.description ? { description: tool.description } : {}),
  parameters: tool.parameters || { type: 'object', properties: {} },
  strict: tool.strict === true
});

function formatOf(responseFormat) {
  return {
    type: 'json_schema',
    name: typeof responseFormat.name === 'string' && responseFormat.name ? responseFormat.name : 'response',
    ...(responseFormat.description ? { description: responseFormat.description } : {}),
    schema: responseFormat.schema,
    strict: responseFormat.strict !== false
  };
}

function requestBody(target, request, stream) {
  const body = {
    model: target.model,
    ...(request.system ? { instructions: request.system } : {}),
    input: toResponsesInput(request.messages),
    /* null : laissée au service. */
    ...(request.maxTokens === null ? {} : { max_output_tokens: request.maxTokens || 1200 })
  };
  if (target.store !== null) body.store = target.store === undefined ? false : target.store;
  if (request.temperature !== undefined && request.temperature !== null) body.temperature = request.temperature;
  if (request.tools && request.tools.length) {
    body.tools = request.tools.map(toolOf);
    if (request.toolChoice === 'none') body.tool_choice = 'none';
  }
  if (request.responseFormat && request.responseFormat.schema) body.text = { format: formatOf(request.responseFormat) };
  /* `extra` règle le service (effort de réflexion…) ; il ne remplace ni la transcription ni le flux, et ne
     rattache pas la conversation à un état gardé chez le service. */
  const extra = { ...(target.extra || {}) };
  for (const field of ['input', 'stream', 'previous_response_id', 'conversation']) delete extra[field];
  Object.assign(body, extra);
  if (stream) body.stream = true;
  return body;
}

/* Le code d'erreur d'un service Responses et le statut qu'il vaut ; une limite (429) n'est pas une panne. */
function statusOfCode(code, fallback) {
  const value = String(code || '');
  if (/rate_limit|quota/.test(value)) return 429;
  if (/server_error|internal/.test(value)) return 500;
  if (/timeout/.test(value)) return 504;
  if (/overloaded|unavailable/.test(value)) return 503;
  return fallback;
}
// Un code d'erreur de service : des mots en minuscules joints par des soulignés (rate_limit_error), 40 caractères au plus.
const ERROR_LABEL = /^(?=.{1,40}$)[a-z]+(?:_[a-z0-9]+)*$/;
function serviceError(details, fallbackStatus) {
  const source = details && typeof details === 'object' ? details : {};
  const code = (typeof source.code === 'string' && source.code) || (typeof source.type === 'string' && source.type) || '';
  // Le texte vient du service : seul un code court de la forme d'un identifiant entre dans le message.
  return readError('AI_SERVICE_ERROR', `The AI service reported an error${ERROR_LABEL.test(code) ? ` (${code})` : ''}.`, statusOfCode(code, fallbackStatus));
}

/* Un flux Responses rassemblé : la réponse finale, sa sortie complétée par ce qui a été assemblé au fil de l'eau. */
async function readResponseStream(response, report, io) {
  const items = [];
  let final = null;
  let shown = '';
  const itemAt = (event) => {
    if (Number.isInteger(event.output_index) && event.output_index >= 0 && event.output_index < 4096) return items[event.output_index];
    return items.find((item) => item && event.item_id && item.id === event.item_id);
  };
  await readEventStream(response, (event, name) => {
    const type = typeof event.type === 'string' ? event.type : name;
    if (type === 'error') throw serviceError(event.error && typeof event.error === 'object' ? event.error : event, 502);
    if (type === 'response.failed') throw serviceError(event.response && event.response.error, 500);
    if (type === 'response.completed' || type === 'response.incomplete') {
      final = event.response && typeof event.response === 'object' ? event.response : { status: type === 'response.incomplete' ? 'incomplete' : 'completed' };
      return;
    }
    if (type === 'response.output_item.added' || type === 'response.output_item.done') {
      if (!Number.isInteger(event.output_index) || event.output_index < 0 || event.output_index >= 4096) return;
      if (!event.item || typeof event.item !== 'object') return;
      const known = items[event.output_index] || {};
      items[event.output_index] = { ...known, ...event.item, text: known.text || '', ...(type === 'response.output_item.done' ? { done: true } : {}) };
      return;
    }
    const item = itemAt(event);
    if (!item || typeof event !== 'object') return;
    if ((type === 'response.output_text.delta' || type === 'response.refusal.delta') && typeof event.delta === 'string') {
      if (type === 'response.refusal.delta') item.refusal = true;
      item.text += event.delta;
      shown += event.delta;
      report(shown);
    } else if (type === 'response.function_call_arguments.delta' && typeof event.delta === 'string') {
      item.arguments = (typeof item.arguments === 'string' ? item.arguments : '') + event.delta;
    } else if (type === 'response.function_call_arguments.done' && typeof event.arguments === 'string') {
      item.arguments = event.arguments;
    }
  }, io);
  if (!final) throw readError('AI_STREAM_INCOMPLETE', 'The AI service stream ended without a final response event.');
  if (Array.isArray(final.output) && final.output.length) return final;
  const output = items.filter(Boolean).map(({ text, done: _done, refusal, ...item }) => {
    if (item.type !== 'message') return item;
    const parts = Array.isArray(item.content) && item.content.length ? item.content : [refusal ? { type: 'refusal', refusal: text } : { type: 'output_text', text }];
    return { ...item, content: parts };
  });
  return { ...final, output };
}

/* Le texte montrable d'une sortie : les parties `output_text` (et un refus) des messages, dans l'ordre. */
function textOfOutput(output) {
  return output.filter((item) => item && item.type === 'message' && Array.isArray(item.content))
    .flatMap((item) => item.content)
    .map((part) => {
      if (part && part.type === 'output_text' && typeof part.text === 'string') return part.text;
      if (part && part.type === 'refusal' && typeof part.refusal === 'string') return part.refusal;
      return '';
    })
    .join('');
}

/**
 * Demande à un modèle par l'API Responses (sans état).
 * @param {{ url: string, key?: string, model: string, store?: boolean|null, extra?: object, headers?: object }} target
 *   Sans `key`, aucun en-tête Authorization (un serveur local).
 * @param {{ system?: string, messages: object[], tools?: object[], maxTokens?: number, temperature?: number,
 *   responseFormat?: { schema: object, name?: string, description?: string, strict?: boolean } }} request
 * @param {{ fetch: Function, signal?: AbortSignal, timeoutMs?: number, onText?: Function,
 *   maxResponseBytes?: number, maxEventBytes?: number }} io
 * @returns {Promise<{ status: number, text?: string|null, toolCalls?: object[], cut?: boolean, retryAfterMs?: number }>}
 */
async function askResponsesModel(target, request, io = {}) {
  if (typeof io.fetch !== 'function') throw new Error('askResponsesModel requires io.fetch.');
  if (!target || !target.url) throw new Error('askResponsesModel requires target.url.');
  const watch = firstByteWatch(io);
  try {
    return await askOnce(target, request, io, watch);
  } finally {
    watch.done();
  }
}

async function askOnce(settings, request, io, watch) {
  const signal = callSignal(io, 45_000, watch.signal);
  const report = textReporter(io.onText, { keepTrailingSpace: io.keepTrailingSpace });
  const body = requestBody(settings, request || {}, Boolean(report));
  const response = await guardedFetch(watch, () => io.fetch(settings.url, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      ...(settings.headers || {}),
      ...(settings.key ? { authorization: `Bearer ${settings.key}` } : {})
    },
    body: JSON.stringify(body),
    signal
  }));
  if (!response.ok) {
    if (response.body && typeof response.body.cancel === 'function') response.body.cancel().catch(() => {});
    const retryAfterMs = readRetryAfter(response);
    return { status: response.status, ...(retryAfterMs === null ? {} : { retryAfterMs }) };
  }
  const streamed = Boolean(report) && contentTypeOf(response).includes('text/event-stream');
  if (!streamed) watch.done();
  const limits = { signal, maxResponseBytes: io.maxResponseBytes, maxEventBytes: io.maxEventBytes, onFirstByte: watch.done };
  const answer = await guardedFetch(watch, () => (streamed ? readResponseStream(response, report, limits) : readJsonBody(response, limits)));
  if (!answer || typeof answer !== 'object' || Array.isArray(answer)) throw readError('AI_RESPONSE_INVALID', 'The AI service sent a body that is not a response.');
  if (answer.status === 'failed') throw serviceError(answer.error, 500);
  const output = Array.isArray(answer.output) ? answer.output : [];
  /* `io.usage` : le compte exact des jetons, quand le service le donne (le fournisseur `detailed` le demande). */
  const usage = withUsage(io.usage === true, responsesUsage(answer.usage));
  const toolCalls = output.filter((item) => item && item.type === 'function_call')
    .map((item) => toolCallOf(item.call_id || item.id, item.name, item.arguments));
  if (toolCalls.length) return { status: response.status, text: null, toolCalls, ...usage };
  const text = withoutThinking(textOfOutput(output));
  const written = readWrittenAnswer(text, Boolean(request && request.tools && request.tools.length));
  if (written) return { status: response.status, ...written, ...usage };
  const reason = answer.incomplete_details && answer.incomplete_details.reason;
  /* Coupée : dite `incomplete` par manque de jetons, ou jetons de sortie au plafond (Ollama dit alors `completed`). */
  const cut = (answer.status === 'incomplete' && reason === 'max_output_tokens') || reachedLimit(answer.usage, body.max_output_tokens);
  /* Un refus : une partie `refusal`, ou une réponse arrêtée par le filtre du service. */
  const refused = reason === 'content_filter' || output.some((item) => item && item.type === 'message' && Array.isArray(item.content) && item.content.some((part) => part && part.type === 'refusal'));
  if (!text && refused) throw refusedError();
  /* Un modèle qui raisonne peut tout passer en réflexion (jamais montrée) : sans texte, ce n'est pas une réponse. */
  if (!text) throw emptyAnswer(cut);
  return { status: response.status, text, cut, ...(refused ? { refused: true } : {}), ...usage };
}

/* Un refus du service sans texte : `AI_REFUSED`, statut 451 (pas une panne), `refused: true`. */
function refusedError() {
  return Object.assign(readError('AI_REFUSED', 'The AI service refused to answer.', 451), { refused: true });
}


/**
 * Un fournisseur Responses pour createProviderRouter : mêmes options que createOpenAICompatibleProvider.
 *
 * @param {object} options
 * @param {string} options.id
 * @param {string|Function} options.url   l'adresse complète (…/v1/responses), ou (ctx) => adresse. Aucune par défaut.
 * @param {Function} [options.getKey]     (ctx) => clé ; sans clé, le fournisseur est sauté. Absent : aucune clé
 *   n'est envoyée (LM Studio, Ollama sur cette machine).
 * @param {boolean|null} [options.store]  défaut false ; null : le champ ne part pas.
 * @param {object[]} options.models
 * @param {Function} options.fetch
 * @param {boolean} [options.external]    false pour un modèle sur cette machine : le routeur ne masque pas.
 * @param {number} [options.timeoutMs]
 * @param {number} [options.maxResponseBytes] défaut 16 Mio.
 * @param {number} [options.maxEventBytes]    défaut : celle de la réponse.
 * @param {object} [options.extra]
 * @param {object} [options.headers]
 * @param {Function} [options.lane]
 * @param {boolean} [options.detailed]
 * @param {Function} [options.toRequest]  (prompt, ctx) => { system?, messages, tools?, maxTokens?, responseFormat? }.
 */
function createResponsesProvider(options = {}) {
  if (typeof options.id !== 'string' || !options.id) throw new Error('createResponsesProvider requires options.id.');
  if (!(typeof options.url === 'function' || (typeof options.url === 'string' && options.url))) {
    throw new Error('createResponsesProvider requires options.url.');
  }
  if (typeof options.fetch !== 'function') throw new Error('createResponsesProvider requires options.fetch.');
  if (options.getKey !== undefined && typeof options.getKey !== 'function') throw new Error('createResponsesProvider: options.getKey must be a function.');
  const toRequest = options.toRequest || ((prompt) => ({ messages: [{ role: 'user', text: String(prompt) }] }));
  const urlOf = (ctx) => (typeof options.url === 'function' ? options.url(ctx) : options.url);
  const keyed = typeof options.getKey === 'function' && options.optionalKey !== true;
  const keyOf = async (ctx) => (typeof options.getKey === 'function' ? options.getKey(ctx) : undefined);

  return {
    id: options.id,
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
        const missing = new Error(`Provider "${options.id}" has no key.`);
        missing.statusCode = 401;
        throw missing;
      }
      const answer = await askResponsesModel(
        { url, key, model: model.id, store: options.store, headers: options.headers, extra: { ...(options.extra || {}), ...(model.extra || {}) } },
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
      return providerResult(options.id, answer, options.detailed);
    }
  };
}

module.exports = { askResponsesModel, createResponsesProvider, toResponsesInput };
