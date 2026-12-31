const { readRetryAfter } = require('./providerLimits');
/**
 * Providers that speak the OpenAI chat format (Groq, Mistral, Cloudflare
 * Workers AI, gateways…): one request shape, one way to read the answer.
 *
 * Three things real traffic taught:
 *
 *   - a model sometimes returns tool arguments that are not JSON. Parsing them
 *     blindly threw inside the turn and lost the whole answer; a malformed call
 *     is now reported as such and the loop decides;
 *   - reasoning models write their thinking between think tags inside the
 *     answer — never shown, even when the closing tag is missing;
 *   - an error carries the HTTP status (a 429 must reach the router's cooldown)
 *     and never the key.
 */

const { providerResult, readToolArguments, readWrittenAnswer, readWrittenToolCalls, toolCallOf, withoutThinking, requestDefaults, callTimings } = require('./modelAnswers');
const { readServerEvents, textReporter } = require('./streamedAnswer');
const { firstByteWatch, guardedFetch } = require('./boundedBody');
const { openAIUsage, withUsage } = require('./tokenUsage');

/* Les signatures de pensée de Gemini 3 voyagent dans `extra_content.google.thought_signature`, une extension de Google :
   envoyées à Google, ou à une cible qui les demande (`thoughtSignatures: true`, une passerelle qui les relaie), jamais ailleurs. */
const signatureOf = (call) => {
  const signature = call && call.extra_content && call.extra_content.google && call.extra_content.google.thought_signature;
  return typeof signature === 'string' && signature ? signature : undefined;
};
function sendsSignatures(target) {
  if (typeof target.thoughtSignatures === 'boolean') return target.thoughtSignatures;
  try { return new URL(target.url).hostname.endsWith('.googleapis.com'); } catch (_error) { return false; }
}

function toTranscript(messages, signatures = false) {
  return (Array.isArray(messages) ? messages : []).map((message) => {
    if (message.role === 'assistant') {
      return {
        role: 'assistant',
        content: message.text === undefined ? message.content || '' : message.text,
        ...(message.toolCalls && message.toolCalls.length ? {
          tool_calls: message.toolCalls.map((call) => ({
            id: call.id,
            type: 'function',
            /* Des arguments illisibles (null) repartent en objet vide : le fournisseur refuserait « null ». */
            function: { name: call.name, arguments: JSON.stringify(call.args && typeof call.args === 'object' ? call.args : {}) },
            ...(signatures && call.signature ? { extra_content: { google: { thought_signature: call.signature } } } : {})
          }))
        } : {})
      };
    }
    if (message.role === 'tool') {
      return { role: 'tool', tool_call_id: message.toolCallId, content: typeof message.result === 'string' ? message.result : JSON.stringify(message.result) };
    }
    const text = message.text === undefined ? message.content || '' : message.text;
    /* A photo joined by the person: an image part with a data address. Only
       send it to models that see. */
    if (message.images && message.images.length) {
      return {
        role: 'user',
        content: [
          { type: 'text', text },
          ...message.images.map(({ mimeType, data }) => ({ type: 'image_url', image_url: { url: `data:${mimeType};base64,${data}` } }))
        ]
      };
    }
    return { role: message.role === 'system' ? 'system' : 'user', content: text };
  });
}

/**
 * Ask one model.
 * @param {{ url: string, key: string, model: string, extra?: object }} target
 * @param {{ system?: string, messages: object[], tools?: object[], maxTokens?: number, temperature?: number }} request
 * @param {{ fetch: Function, signal?: AbortSignal, timeoutMs?: number, firstByteTimeoutMs?: number, onText?: Function, keepTrailingSpace?: boolean }} io
 *   `onText` : la réponse est demandée en flux (`stream`) et `onText(texte)` reçoit le texte montrable
 *   entier à chaque avancée ; la valeur rendue est la même que sans flux. `keepTrailingSpace` : les blancs de
 *   fin restent dans le texte montré. `firstByteTimeoutMs` : délai de première réponse (AI_FIRST_BYTE_TIMEOUT).
 *   Sans clé, aucun en-tête Authorization ; `temperature` ou `maxTokens` à null : laissés au service.
 *   Un refus du service (`finish_reason: content_filter`) rend `refused: true`.
 * @returns {Promise<{ status: number, text?: string|null, toolCalls?: object[], cut?: boolean }>}
 *   A non-2xx answer resolves `{ status }` — nothing is thrown for it.
 */
async function askChatModel(target, request, io = {}) {
  if (typeof io.fetch !== 'function') throw new Error('askChatModel requires io.fetch.');
  const { url, key, model, extra = {} } = target || {};
  const timeoutMs = io.timeoutMs || 45_000;
  const Signal = globalThis.AbortSignal;
  const timeout = Signal.timeout(timeoutMs);
  const watch = firstByteWatch(io);
  const sources = [io.signal, timeout, watch.signal].filter(Boolean);
  const signal = sources.length > 1 ? Signal.any(sources) : timeout;
  const report = textReporter(io.onText, { keepTrailingSpace: io.keepTrailingSpace });
  const messages = [
    ...(request.system ? [{ role: 'system', content: request.system }] : []),
    ...toTranscript(request.messages, sendsSignatures(target || {}))
  ];
  try {
    return await askOnce();
  } finally {
    watch.done();
  }

  async function askOnce() {
  /* Une clé vide n'envoie plus « Bearer » : un service local sans clé (llama.cpp, Ollama) n'en veut pas. */
  const response = await guardedFetch(watch, () => io.fetch(url, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...(key ? { authorization: `Bearer ${key}` } : {}) },
    body: JSON.stringify({
      model,
      messages,
      /* null : laissé au service. */
      ...(request.temperature === null ? {} : { temperature: request.temperature === undefined ? 0.4 : request.temperature }),
      ...(request.maxTokens === null ? {} : { max_tokens: request.maxTokens || 1200 }),
      ...(request.tools && request.tools.length ? { tools: request.tools.map((tool) => ({ type: 'function', function: tool })), ...(request.toolChoice === 'none' ? { tool_choice: 'none' } : {}) } : {}),
      ...extra,
      ...(report ? { stream: true } : {}),
      /* `streamUsage` : le compte des jetons demandé aussi en flux (dernier morceau) ; jamais sans flux, OpenAI le refuse. */
      ...(report && (target || {}).streamUsage === true ? { stream_options: { include_usage: true } } : {})
    }),
    signal
  }));
  if (!response.ok) {
    watch.done();
    const retryAfterMs = readRetryAfter(response);
    return { status: response.status, ...(retryAfterMs === null ? {} : { retryAfterMs }) };
  }
  const contentType = (response.headers && typeof response.headers.get === 'function' && response.headers.get('content-type')) || '';
  const streamed = report && contentType.includes('text/event-stream');
  /* Entière, la réponse a commencé avec ses en-têtes ; en flux, avec son premier octet. */
  if (!streamed) watch.done();
  const answer = await guardedFetch(watch, () => (streamed ? readChatStream(response, report, watch.done) : response.json()));
  const choice = (answer && answer.choices && answer.choices[0]) || {};
  const message = choice.message || {};
  const refused = choice.finish_reason === 'content_filter' ? { refused: true } : {};
  /* `io.usage` : le compte exact des jetons, quand le service le donne (le fournisseur `detailed` le demande). */
  const usage = withUsage(io.usage === true, openAIUsage(answer && answer.usage));
  if (Array.isArray(message.tool_calls) && message.tool_calls.length) {
    return {
      status: response.status,
      text: null,
      toolCalls: message.tool_calls.map((call) => toolCallOf(call.id, call.function && call.function.name, call.function && call.function.arguments, signatureOf(call))),
      ...usage
    };
  }
  const text = withoutThinking(message.content);
  const written = readWrittenAnswer(text, Boolean(request.tools && request.tools.length));
  if (written) return { status: response.status, ...written, ...usage };
  return { status: response.status, text, cut: choice.finish_reason === 'length', ...refused, ...usage };
  }
}

/* Une réponse en flux, rassemblée dans la forme d'une réponse entière (message, appels d'outils, fin). */
const MAX_CALLS = 4096;

async function readChatStream(response, report, onFirstByte) {
  let content = '';
  let finish = null;
  const calls = [];
  let usage;
  await readServerEvents(response, (event) => {
    /* L'usage arrive dans le dernier morceau, souvent sans `choices` (OpenAI) ou avec la fin (llama.cpp). */
    if (event && event.usage && typeof event.usage === 'object') usage = event.usage;
    const choice = event && Array.isArray(event.choices) ? event.choices[0] : null;
    if (!choice) return;
    if (choice.finish_reason) finish = choice.finish_reason;
    const delta = choice.delta || {};
    if (typeof delta.content === 'string' && delta.content) {
      content += delta.content;
      report(content);
    }
    for (const part of Array.isArray(delta.tool_calls) ? delta.tool_calls : []) {
      const index = Number.isInteger(part.index) ? part.index : calls.length;
      // A far index would leave a huge hole to walk through, and a negative one a call nobody sees.
      if (index < 0 || index >= MAX_CALLS) continue;
      const call = calls[index] || (calls[index] = { id: '', function: { name: '', arguments: '' } });
      if (part.id) call.id = part.id;
      if (part.function && part.function.name) call.function.name += part.function.name;
      if (part.function && typeof part.function.arguments === 'string') call.function.arguments += part.function.arguments;
      if (signatureOf(part)) call.extra_content = part.extra_content;
    }
  }, { onFirstByte });
  const toolCalls = calls.filter(Boolean).map((call, index) => ({ ...call, id: call.id || `call_${index}` }));
  return { choices: [{ message: { content, ...(toolCalls.length ? { tool_calls: toolCalls } : {}) }, finish_reason: finish }], ...(usage ? { usage } : {}) };
}

/**
 * A provider for createProviderRouter, over an OpenAI-compatible endpoint.
 *
 * @param {object} options
 * @param {string} options.id
 * @param {string|Function} options.url  or (ctx) => url, read at every call (an account id kept with the keys).
 * @param {Function} [options.getKey]  (ctx) => key, read at every call: a key changed
 *   from the settings screen takes effect without a restart. Absent: no key, no Authorization header (a local
 *   model: llama.cpp, Ollama). A key read empty skips the provider, unless `optionalKey: true`.
 * @param {boolean} [options.optionalKey] true: an empty key still takes the provider, without Authorization.
 * @param {number|null} [options.temperature] for every model (default 0.4) ; null leaves it to the service.
 * @param {number|null} [options.maxTokens] for models without their own (default 1200) ; null leaves it to the service.
 * @param {number} [options.firstByteTimeoutMs] the service must start answering in time ; `ctx.firstByteTimeoutMs` wins.
 * @param {object[]} options.models  router model entries ({ id, rpm, rpd, tpd, complexity, extra? }).
 *   A model's `extra` joins the provider's for that model only.
 * @param {Function} options.fetch   `ctx.fetch`, when given, replaces it for one call.
 * @param {boolean} [options.external] false for a model on this machine: the router then does not mask.
 * @param {number} [options.timeoutMs] `ctx.timeoutMs` replaces it for one call.
 * @param {object} [options.extra]   joined to each request.
 * @param {Function} [options.lane]  (ctx) => string | null — a key of its own for this use: the router rests it apart.
 * @param {boolean} [options.detailed] true: the call resolves { text, toolCalls, cut } (an empty text
 *   included, for the router's `accepts` to judge) instead of the text alone.
 * @param {Function} [options.toRequest] (prompt, ctx) => { system?, messages, tools?, maxTokens? }. Default: the prompt as one user message.
 * @param {boolean} [options.thoughtSignatures] send the thought signatures of Gemini 3 back (default: only to *.googleapis.com);
 *   true for a gateway that relays them.
 */
function createOpenAICompatibleProvider(options = {}) {
  if (typeof options.id !== 'string' || !options.id) throw new Error('createOpenAICompatibleProvider requires options.id.');
  if (!(typeof options.url === 'function' || (typeof options.url === 'string' && options.url))) {
    throw new Error('createOpenAICompatibleProvider requires options.url.');
  }
  if (options.getKey !== undefined && typeof options.getKey !== 'function') throw new Error('createOpenAICompatibleProvider: options.getKey must be a function.');
  if (typeof options.fetch !== 'function') throw new Error('createOpenAICompatibleProvider requires options.fetch.');
  const toRequest = options.toRequest || ((prompt) => ({ messages: [{ role: 'user', text: String(prompt) }] }));
  const urlOf = (ctx) => (typeof options.url === 'function' ? options.url(ctx) : options.url);
  const keyRequired = typeof options.getKey === 'function' && options.optionalKey !== true;
  const keyOf = async (ctx) => (typeof options.getKey === 'function' ? options.getKey(ctx) : undefined);

  return {
    id: options.id,
    models: options.models || [],
    ...(options.external === false ? { external: false } : {}),
    ...(typeof options.lane === 'function' ? { lane: options.lane } : {}),
    /* Sans clé exigée (ou sans adresse), le routeur saute ce fournisseur sans rien lui demander. */
    async available(ctx = {}) {
      return Boolean(urlOf(ctx)) && (!keyRequired || Boolean(await keyOf(ctx)));
    },
    async call(prompt, ctx = {}, model = {}) {
      const key = await keyOf(ctx);
      const url = urlOf(ctx);
      if ((keyRequired && !key) || !url) {
        const missing = new Error(`Provider "${options.id}" has no key.`);
        missing.statusCode = 401;
        throw missing;
      }
      const answer = await askChatModel(
        { url, key, model: model.id, extra: { ...(options.extra || {}), ...(model.extra || {}) },
          ...(typeof options.thoughtSignatures === 'boolean' ? { thoughtSignatures: options.thoughtSignatures } : {}),
          ...(options.streamUsage === true ? { streamUsage: true } : {}) },
        { ...requestDefaults(options, model), ...toRequest(prompt, ctx) },
        { fetch: typeof ctx.fetch === 'function' ? ctx.fetch : options.fetch, ...callTimings(ctx, options), onText: ctx.onText, keepTrailingSpace: ctx.keepTrailingSpace, usage: options.detailed === true }
      );
      return providerResult(options.id, answer, options.detailed);
    }
  };
}

module.exports = { askChatModel, createOpenAICompatibleProvider, readToolArguments, readWrittenToolCalls, withoutThinking };
