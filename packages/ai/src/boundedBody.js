/**
 * Lire la réponse d'un service d'IA sans lui faire confiance : un corps (JSON entier ou flux SSE) borné en
 * taille et en temps. Module interne, partagé par les adaptateurs Anthropic Messages et OpenAI Responses.
 *
 *   - la taille est comptée pendant la lecture : un corps géant, ou une ligne qui ne finit jamais, est coupé
 *     AVANT d'être gardé en mémoire ;
 *   - le temps : le signal de l'appel (limite de temps, départ de la personne) coupe aussi la lecture du corps,
 *     et la connexion est relâchée ;
 *   - un flux SSE : lignes `event:` et `data:` (plusieurs `data:` se joignent), un bloc vide termine l'événement ;
 *     commentaires, `id:`, `retry:` et JSON illisible sont ignorés ;
 *   - chaque erreur porte un statut (502 : le service a mal répondu) que le routeur et les disjoncteurs lisent,
 *     jamais le contenu reçu ni la clé.
 */

const DEFAULT_MAX_RESPONSE_BYTES = 16 * 1024 * 1024;

/** Une erreur de lecture : un code stable, un statut 5xx (une panne du service pour isProviderOutage). */
function readError(code, message, statusCode = 502) {
  const error = new Error(message);
  error.code = code;
  error.statusCode = statusCode;
  return error;
}

const limitOf = (value, fallback) => (Number.isFinite(value) && value > 0 ? Math.floor(value) : fallback);

/* La limite d'un événement vaut par défaut celle de la réponse : l'événement final d'un flux (Responses, Ollama)
   recopie toute la sortie, réflexion comprise ; une limite plus petite la refuserait alors que la réponse entière
   passe. Plus basse si on la donne : une ligne sans fin est alors coupée plus tôt. */
function limitsOf(io = {}) {
  const maxResponseBytes = limitOf(io.maxResponseBytes, DEFAULT_MAX_RESPONSE_BYTES);
  return { maxResponseBytes, maxEventBytes: Math.min(limitOf(io.maxEventBytes, maxResponseBytes), maxResponseBytes) };
}

const tooLarge = (what, limit) => readError('AI_RESPONSE_TOO_LARGE', `The AI service sent ${what} larger than ${limit} bytes.`);

/* Un morceau lu, ou l'abandon quand le signal s'interrompt (même si le lecteur l'ignore). */
function readChunk(reader, signal) {
  if (!signal) return reader.read();
  if (signal.aborted) return Promise.reject(signal.reason);
  return new Promise((resolve, reject) => {
    const stop = () => reject(signal.reason);
    signal.addEventListener('abort', stop, { once: true });
    reader.read().then(resolve, reject).finally(() => signal.removeEventListener('abort', stop));
  });
}

/* Chaque morceau d'un corps, la taille totale comptée ; le lecteur est relâché quoi qu'il arrive. */
async function eachChunk(response, { maxResponseBytes, signal, onFirstByte }, onChunk) {
  const body = response && response.body;
  if (!body || typeof body.getReader !== 'function') {
    /* Un corps sans flux (un double d'essai, un relais qui a tout gardé) : lu d'un coup, borné de même. */
    const text = typeof response.text === 'function' ? await response.text() : JSON.stringify(await response.json());
    if (onFirstByte) onFirstByte();
    const bytes = Buffer.byteLength(text);
    if (bytes > maxResponseBytes) throw tooLarge('a response', maxResponseBytes);
    onChunk(new globalThis.TextEncoder().encode(text));
    return;
  }
  const reader = body.getReader();
  let total = 0;
  try {
    for (;;) {
      const { value, done } = await readChunk(reader, signal);
      if (done) return;
      if (total === 0 && onFirstByte) onFirstByte();
      total += value.byteLength;
      if (total > maxResponseBytes) throw tooLarge('a response', maxResponseBytes);
      onChunk(value);
    }
  } finally {
    /* Relâcher la connexion : un service qui continue d'écrire n'est plus lu. */
    reader.cancel().catch(() => {});
  }
}

/**
 * Le corps entier, lu comme du JSON.
 * @throws AI_RESPONSE_TOO_LARGE, AI_RESPONSE_INVALID (502), ou la raison du signal.
 */
async function readJsonBody(response, io = {}) {
  const { maxResponseBytes } = limitsOf(io);
  const decoder = new globalThis.TextDecoder();
  let text = '';
  await eachChunk(response, { maxResponseBytes, signal: io.signal, onFirstByte: io.onFirstByte }, (chunk) => { text += decoder.decode(chunk, { stream: true }); });
  text += decoder.decode();
  try {
    return JSON.parse(text);
  } catch (_error) {
    throw readError('AI_RESPONSE_INVALID', 'The AI service sent a body that is not JSON.');
  }
}

/**
 * Les événements d'un flux SSE : onEvent(données JSON, nom de l'événement ou ''). Un événement dont les données
 * ne sont pas du JSON est ignoré ; `onEvent` peut lever pour arrêter la lecture (une erreur annoncée par le flux).
 * @throws AI_RESPONSE_TOO_LARGE (un événement ou le flux trop grand), ou la raison du signal.
 */
async function readEventStream(response, onEvent, io = {}) {
  const { maxResponseBytes, maxEventBytes } = limitsOf(io);
  const decoder = new globalThis.TextDecoder();
  let pending = '';
  let name = '';
  let data = [];
  let dataBytes = 0;

  const dispatch = () => {
    if (!data.length) { name = ''; return; }
    const raw = data.join('\n');
    const eventName = name;
    name = '';
    data = [];
    dataBytes = 0;
    if (!raw.trim() || raw.trim() === '[DONE]') return;
    let event;
    try {
      event = JSON.parse(raw);
    } catch (_error) {
      return;
    }
    if (event && typeof event === 'object' && !Array.isArray(event)) onEvent(event, eventName);
  };
  const line = (raw) => {
    const text = raw.endsWith('\r') ? raw.slice(0, -1) : raw;
    if (text === '') return dispatch();
    if (text.startsWith(':')) return undefined;
    const colon = text.indexOf(':');
    const field = colon < 0 ? text : text.slice(0, colon);
    let value = colon < 0 ? '' : text.slice(colon + 1);
    if (value.startsWith(' ')) value = value.slice(1);
    if (field === 'event') name = value;
    else if (field === 'data') {
      dataBytes += value.length + 1;
      if (dataBytes > maxEventBytes) throw tooLarge('an event', maxEventBytes);
      data.push(value);
    }
    return undefined;
  };

  await eachChunk(response, { maxResponseBytes, signal: io.signal, onFirstByte: io.onFirstByte }, (chunk) => {
    pending += decoder.decode(chunk, { stream: true });
    let end;
    while ((end = pending.indexOf('\n')) >= 0) {
      line(pending.slice(0, end));
      pending = pending.slice(end + 1);
    }
    /* Une ligne qui ne finit jamais : coupée à la taille d'un événement, sans attendre la limite de temps. */
    if (pending.length > maxEventBytes) throw tooLarge('an event', maxEventBytes);
  });
  pending += decoder.decode();
  if (pending) line(pending);
  dispatch();
}

/**
 * Une fin sans texte ni appel d'outil n'est jamais une réponse : coupée à la limite de sortie (`AI_ANSWER_CUT`,
 * un modèle qui a passé tous ses jetons à réfléchir), ou vide (`AI_EMPTY_ANSWER`). Statut 422 : le routeur passe au
 * modèle suivant, mais ce n'est pas une panne pour les disjoncteurs (le service a répondu).
 */
function emptyAnswer(cut) {
  return cut
    ? readError('AI_ANSWER_CUT', 'The model reached its output limit before writing any answer (raise maxTokens, or lower its reasoning effort).', 422)
    : readError('AI_EMPTY_ANSWER', 'The model gave an empty answer: no text and no tool call.', 422);
}

/** Le plafond de jetons de sortie atteint, d'après l'usage annoncé (un serveur qui ne dit pas « coupé »). */
const reachedLimit = (usage, limit) => Boolean(usage && Number.isFinite(usage.output_tokens) && Number.isFinite(limit) && limit > 0 && usage.output_tokens >= limit);

/**
 * Le délai de première réponse (`firstByteTimeoutMs`), distinct du délai total : le service doit avoir commencé à
 * répondre (en flux, un premier octet du corps ; sinon, ses en-têtes), ensuite la réponse prend le temps qu'il faut,
 * jusqu'au délai total. Dépassé : `AI_FIRST_BYTE_TIMEOUT`, statut 504 (une panne pour les disjoncteurs).
 * @returns {{ signal: AbortSignal|null, done: () => void }}
 */
function firstByteWatch(io = {}) {
  const ms = io.firstByteTimeoutMs;
  if (!Number.isFinite(ms) || ms <= 0) return { signal: null, done() {} };
  const controller = new globalThis.AbortController();
  const timer = setTimeout(() => controller.abort(readError('AI_FIRST_BYTE_TIMEOUT', `The AI service did not start answering within ${ms} ms.`, 504)), ms);
  return { signal: controller.signal, done() { clearTimeout(timer); } };
}

/** Le signal d'un appel : la limite de temps, jointe au départ de la personne (et au délai de première réponse). */
function callSignal(io = {}, defaultTimeoutMs = 45_000, extra = null) {
  const Signal = globalThis.AbortSignal;
  const timeout = Signal.timeout(limitOf(io.timeoutMs, defaultTimeoutMs));
  const signals = [io.signal, timeout, extra].filter(Boolean);
  return signals.length === 1 ? timeout : Signal.any(signals);
}

/**
 * Le fetch d'un appel sous délai de première réponse : quand le délai coupe, l'erreur levée est la sienne (et pas
 * l'« AbortError » générique qu'un fetch peut rendre).
 */
async function guardedFetch(watch, run) {
  try {
    return await run();
  } catch (error) {
    if (watch.signal && watch.signal.aborted) throw watch.signal.reason;
    throw error;
  }
}

const contentTypeOf = (response) => (response.headers && typeof response.headers.get === 'function' && response.headers.get('content-type')) || '';

module.exports = {
  readJsonBody, readEventStream, readError, emptyAnswer, reachedLimit, callSignal, firstByteWatch, guardedFetch, contentTypeOf, limitsOf,
  DEFAULT_MAX_RESPONSE_BYTES
};
