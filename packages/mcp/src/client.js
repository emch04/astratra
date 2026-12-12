const {
  createSession,
  McpError,
  ErrorCode,
  LATEST_PROTOCOL_VERSION,
  MODERN_PROTOCOL_VERSIONS,
  LEGACY_PROTOCOL_VERSIONS,
  SUPPORTED_PROTOCOL_VERSIONS,
  META_KEYS,
  MODERN_ERROR_CODES,
  CACHEABLE_METHODS,
  isModernProtocolVersion,
  isLegacyProtocolVersion,
  extractToolHeaderSpecs,
  buildToolParamHeaders,
} = require('./jsonrpc');

/*
 * Un client MCP double ère (norme 2026-07-28 par défaut, repli automatique sur 2025-11-25 et antérieures) :
 *   - en 2026-07-28 : découverte par `server/discover`, métadonnées `_meta` sur chaque requête (version, capacités,
 *     identité, contexte OpenTelemetry), allers-retours MRTR (`input_required` bornés par `maxInputRounds`), cache
 *     TTL (`ttlMs`) invalidé par les notifications de changement, extension `io.modelcontextprotocol/tasks`, et
 *     en-têtes `Mcp-Param-*` issus de `x-mcp-header` sur Streamable HTTP ;
 *   - face à un serveur plus ancien : repli automatique vers la poignée de main `initialize` + `notifications/initialized`.
 */

const isPlainObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
const DEFAULT_MAX_INPUT_ROUNDS = 5;
const DEFAULT_PROBE_TIMEOUT_MS = 1000;
// Ce qu'un serveur peut demander au client pendant une requête, et la capacité que le client doit avoir annoncée.
const INPUT_CAPABILITY_BY_METHOD = new Map([
  ['elicitation/create', 'elicitation'],
  ['sampling/createMessage', 'sampling'],
  ['roots/list', 'roots'],
]);

function stableKey(method, params) {
  if (!isPlainObject(params)) return method;
  const cleaned = Object.keys(params)
    .filter((k) => k !== '_meta')
    .sort()
    .reduce((acc, k) => { acc[k] = params[k]; return acc; }, {});
  return `${method}:${JSON.stringify(cleaned)}`;
}

function isModernOnlyFailure(error) {
  if (!error) return false;
  if (error instanceof McpError && MODERN_ERROR_CODES.has(error.code)) return true;
  if (error.status === 401 || error.status === 403) return true;
  if (typeof error.status === 'number' && error.status >= 300 && error.status < 400) return true;
  if (error instanceof McpError && error.code === ErrorCode.ParseError) return true;
  const msg = String(error.message || '');
  if (/larger than|Invalid session id|Invalid JSON|Unexpected content type/.test(msg)) return true;
  return false;
}

/**
 * @param {object} [info]  { name, version } annoncés au serveur
 * @param {object} [options]  { capabilities, timeoutMs, protocolVersion, legacy, probeTimeoutMs, maxInputRounds, onInputRequired, includeClientInfo, traceContext, cache }
 */
function createMcpClient(info = { name: 'astratra-mcp', version: '1.1.0' }, options = {}) {
  const timeoutMs = options.timeoutMs ?? 60_000;
  const allowLegacy = options.legacy !== false;
  const pinnedVersion = options.protocolVersion;
  if (pinnedVersion !== undefined && !SUPPORTED_PROTOCOL_VERSIONS.includes(pinnedVersion)) {
    throw new TypeError(`Unsupported protocolVersion: ${pinnedVersion}`);
  }
  const probeTimeoutMs = options.probeTimeoutMs ?? DEFAULT_PROBE_TIMEOUT_MS;
  const maxInputRounds = options.maxInputRounds ?? DEFAULT_MAX_INPUT_ROUNDS;
  if (!Number.isInteger(maxInputRounds) || maxInputRounds < 1 || maxInputRounds > 50) {
    throw new TypeError('maxInputRounds must be an integer between 1 and 50');
  }
  const clientCapabilities = isPlainObject(options.capabilities) ? { ...options.capabilities } : {};
  const includeClientInfo = options.includeClientInfo !== false;
  const defaultTraceContext = isPlainObject(options.traceContext) ? options.traceContext : null;
  const cacheEnabled = options.cache !== false;

  let session = null;
  let activeTransport = null;
  let serverInfo = null;
  let serverCapabilities = null;
  let instructions = null;
  let protocolVersion = null;
  let supportedVersions = null;
  const cache = new Map();
  const toolHeaderSpecs = new Map();

  function allowedResultTypes() {
    const allowed = new Set(['complete', 'input_required']);
    if (clientCapabilities.extensions?.[META_KEYS.TASKS_EXTENSION] || serverCapabilities?.extensions?.[META_KEYS.TASKS_EXTENSION]) {
      allowed.add('task');
    }
    return allowed;
  }

  function validateResultType(result) {
    if (!isPlainObject(result)) return 'complete';
    if (result.resultType === undefined) return 'complete';
    if (typeof result.resultType !== 'string' || !allowedResultTypes().has(result.resultType)) {
      throw new McpError(ErrorCode.InvalidRequest, `Unsupported resultType: ${String(result.resultType).slice(0, 64)}`);
    }
    return result.resultType;
  }

  /*
   * Une demande d'entrée (input_required) vient du serveur, qui peut être malveillant : elle n'arrive à l'application
   * que si le client a annoncé savoir y répondre. Une génération par le modèle (sampling), la liste des dossiers
   * (roots), une adresse à ouvrir (elicitation en mode url) ou une méthode inconnue, non annoncées, sont refusées.
   */
  function checkInputRequests(inputRequests) {
    const refuse = (what) => {
      throw new McpError(ErrorCode.InvalidRequest, `Server asked for an input the client did not announce: ${String(what).slice(0, 64)}`);
    };
    for (const request of Object.values(inputRequests)) {
      const method = isPlainObject(request) ? request.method : undefined;
      if (typeof method !== 'string') refuse('no method');
      const capability = INPUT_CAPABILITY_BY_METHOD.get(method);
      const announced = capability ? clientCapabilities[capability] : undefined;
      if (!isPlainObject(announced)) refuse(method);
      if (method === 'elicitation/create') {
        // « elicitation: {} » vaut le formulaire ; l'adresse à ouvrir demande « elicitation.url ».
        const mode = isPlainObject(request.params) && request.params.mode !== undefined ? request.params.mode : 'form';
        const allowed = mode === 'url'
          ? Object.hasOwn(announced, 'url')
          : mode === 'form' && (Object.hasOwn(announced, 'form') || !Object.hasOwn(announced, 'url'));
        if (!allowed) refuse(`${method} (${typeof mode === 'string' ? mode : 'mode'})`);
      }
    }
  }

  function buildMeta(version, requestOptions = {}) {
    const trace = isPlainObject(requestOptions.traceContext) ? requestOptions.traceContext : defaultTraceContext;
    const extraMeta = isPlainObject(requestOptions.meta) ? requestOptions.meta : {};
    const meta = {
      ...extraMeta,
      ...(trace?.traceparent !== undefined ? { traceparent: trace.traceparent } : {}),
      ...(trace?.tracestate !== undefined ? { tracestate: trace.tracestate } : {}),
      ...(trace?.baggage !== undefined ? { baggage: trace.baggage } : {}),
      [META_KEYS.PROTOCOL_VERSION]: version,
      [META_KEYS.CLIENT_CAPABILITIES]: clientCapabilities,
      ...(includeClientInfo ? { [META_KEYS.CLIENT_INFO]: { name: info.name, version: info.version } } : {}),
    };
    return meta;
  }

  function attachMeta(params, version, requestOptions) {
    if (!isModernProtocolVersion(version)) return params;
    const base = isPlainObject(params) ? params : {};
    return { ...base, _meta: buildMeta(version, requestOptions) };
  }

  function applyDiscoverResult(result, version) {
    protocolVersion = version;
    supportedVersions = Array.isArray(result.supportedVersions) ? [...result.supportedVersions] : [version];
    serverCapabilities = isPlainObject(result.capabilities) ? result.capabilities : {};
    const metaServerInfo = isPlainObject(result._meta?.[META_KEYS.SERVER_INFO]) ? result._meta[META_KEYS.SERVER_INFO] : null;
    serverInfo = metaServerInfo || (isPlainObject(result.serverInfo) ? result.serverInfo : null);
    instructions = typeof result.instructions === 'string' ? result.instructions : null;
    if (typeof activeTransport?.setProtocolVersion === 'function') activeTransport.setProtocolVersion(protocolVersion);
  }

  async function legacyHandshake(versionToRequest, connectTimeout) {
    if (typeof activeTransport?.setProtocolVersion === 'function') activeTransport.setProtocolVersion(undefined);
    const result = await session.request(
      'initialize',
      { protocolVersion: versionToRequest, capabilities: clientCapabilities, clientInfo: { name: info.name, version: info.version } },
      { timeoutMs: connectTimeout },
    );
    if (!isPlainObject(result) || !SUPPORTED_PROTOCOL_VERSIONS.includes(result.protocolVersion)) {
      throw new Error(`Server's protocol version is not supported: ${isPlainObject(result) ? String(result.protocolVersion).slice(0, 40) : 'none'}`);
    }
    protocolVersion = result.protocolVersion;
    supportedVersions = [protocolVersion];
    serverInfo = isPlainObject(result.serverInfo) ? result.serverInfo : null;
    serverCapabilities = isPlainObject(result.capabilities) ? result.capabilities : {};
    instructions = typeof result.instructions === 'string' ? result.instructions : null;
    if (typeof activeTransport?.setProtocolVersion === 'function') activeTransport.setProtocolVersion(protocolVersion);
    await session.notify('notifications/initialized');
  }

  function pickMutualVersion(advertised, candidates) {
    if (!Array.isArray(advertised)) return null;
    return candidates.find((v) => advertised.includes(v)) || null;
  }

  function invalidateCachePrefix(prefix) {
    for (const key of [...cache.keys()]) {
      const entry = key.slice(key.indexOf('|') + 1);
      if (entry === prefix || entry.startsWith(`${prefix}:`)) cache.delete(key);
    }
  }

  function handleNotification(notification) {
    if (notification.method === 'notifications/tools/list_changed') invalidateCachePrefix('tools/list');
    else if (notification.method === 'notifications/resources/list_changed') {
      invalidateCachePrefix('resources/list');
      invalidateCachePrefix('resources/templates/list');
    } else if (notification.method === 'notifications/resources/updated') invalidateCachePrefix('resources/read');
    else if (notification.method === 'notifications/prompts/list_changed') invalidateCachePrefix('prompts/list');
  }

  async function sendWithMrtr(method, params, requestOptions = {}) {
    const version = protocolVersion || LATEST_PROTOCOL_VERSION;
    const isModern = isModernProtocolVersion(version);
    const onInput = requestOptions.onInputRequired || options.onInputRequired;
    const limit = requestOptions.maxInputRounds ?? maxInputRounds;
    const isCacheable = cacheEnabled && isModern && CACHEABLE_METHODS.has(method)
      && !requestOptions.bypassCache
      && !params?.inputResponses && !params?.requestState;
    // Le jeton de cette requête, tiré une fois : il range le cache (une case par identité) et part avec la requête.
    const auth = typeof activeTransport?.resolveAuth === 'function' ? await activeTransport.resolveAuth() : null;
    const sendOptions = auth ? { ...requestOptions, auth } : requestOptions;
    const key = isCacheable ? `${auth?.partition ?? ''}|${stableKey(method, params)}` : null;

    if (key) {
      const hit = cache.get(key);
      if (hit && Date.now() < hit.expiresAt) return hit.value;
      if (hit) cache.delete(key);
    }

    let currentParams = params;
    let usedMrtr = Boolean(params?.inputResponses || params?.requestState);

    for (let round = 0; ; round += 1) {
      const payload = attachMeta(currentParams, version, requestOptions);
      let result;
      try {
        result = await session.request(method, payload, { timeoutMs, ...sendOptions });
      } catch (error) {
        if (isModern && error instanceof McpError && error.code === ErrorCode.UnsupportedProtocolVersion && round === 0) {
          const mutual = pickMutualVersion(error.data?.supported, MODERN_PROTOCOL_VERSIONS);
          if (mutual && mutual !== protocolVersion) {
            protocolVersion = mutual;
            activeTransport?.setProtocolVersion?.(protocolVersion);
            result = await session.request(method, attachMeta(currentParams, protocolVersion, requestOptions), { timeoutMs, ...sendOptions });
          } else {
            throw error;
          }
        } else {
          throw error;
        }
      }

      if (!isModern) return result;
      const rType = validateResultType(result);

      if (rType === 'input_required') {
        const hasRequests = isPlainObject(result.inputRequests);
        const hasState = typeof result.requestState === 'string';
        if (!hasRequests && !hasState) {
          throw new McpError(ErrorCode.InvalidRequest, 'Invalid input_required result: missing inputRequests and requestState');
        }
        if (hasRequests) checkInputRequests(result.inputRequests);
        if (hasRequests && !onInput) {
          return result;
        }
        if (round >= limit) {
          throw new McpError(ErrorCode.InvalidRequest, `Exceeded maximum input_required rounds (${limit})`);
        }
        usedMrtr = true;
        const responses = hasRequests
          ? await onInput(result.inputRequests, { method, params, requestState: result.requestState, round })
          : undefined;
        const baseParams = isPlainObject(params) ? { ...params } : {};
        if (responses !== undefined) baseParams.inputResponses = responses;
        if (hasState) baseParams.requestState = result.requestState;
        else delete baseParams.requestState;
        currentParams = baseParams;
        continue;
      }

      if (key && !usedMrtr && rType === 'complete' && Number.isInteger(result.ttlMs) && result.ttlMs > 0) {
        cache.set(key, { value: result, expiresAt: Date.now() + result.ttlMs });
      }
      return result;
    }
  }

  const client = {
    async connect(transport, { timeoutMs: connectTimeout = timeoutMs } = {}) {
      if (session) throw new Error('already connected');
      activeTransport = transport;
      session = createSession({
        onRequest: async (request) => {
          if (request.method === 'ping') return {};
          throw new McpError(ErrorCode.MethodNotFound, 'Method not found');
        },
        onNotification: handleNotification,
        onError: (error) => client.onerror?.(error),
        onClose: () => client.onclose?.(),
      });
      await session.connect(transport);
      try {
        if (pinnedVersion && isLegacyProtocolVersion(pinnedVersion)) {
          await legacyHandshake(pinnedVersion, connectTimeout);
          return;
        }
        const initialModern = pinnedVersion || LATEST_PROTOCOL_VERSION;
        let discoverResult;
        try {
          discoverResult = await session.request(
            'server/discover',
            attachMeta({}, initialModern, {}),
            { timeoutMs: Math.min(connectTimeout, probeTimeoutMs), sendCancelNotification: false },
          );
        } catch (error) {
          if (error instanceof McpError && error.code === ErrorCode.UnsupportedProtocolVersion) {
            const mutualModern = pickMutualVersion(error.data?.supported, MODERN_PROTOCOL_VERSIONS);
            if (mutualModern) {
              discoverResult = await session.request('server/discover', attachMeta({}, mutualModern, {}), { timeoutMs: connectTimeout });
              applyDiscoverResult(discoverResult, mutualModern);
              return;
            }
            const mutualLegacy = allowLegacy ? pickMutualVersion(error.data?.supported, LEGACY_PROTOCOL_VERSIONS) : null;
            if (mutualLegacy) {
              await legacyHandshake(mutualLegacy, connectTimeout);
              return;
            }
            throw error;
          }
          if (!allowLegacy || isModernOnlyFailure(error)) throw error;
          // Serveur d'une version antérieure (2025-11-25 ou plus ancienne) : repli vers initialize.
          await legacyHandshake(LEGACY_PROTOCOL_VERSIONS[0], connectTimeout);
          return;
        }

        if (!isPlainObject(discoverResult) || !Array.isArray(discoverResult.supportedVersions)) {
          throw new Error('Invalid server/discover result');
        }
        const chosenModern = pickMutualVersion(discoverResult.supportedVersions, MODERN_PROTOCOL_VERSIONS);
        if (chosenModern) {
          applyDiscoverResult(discoverResult, chosenModern);
          if (cacheEnabled && Number.isInteger(discoverResult.ttlMs) && discoverResult.ttlMs > 0) {
            cache.set(`|${stableKey('server/discover', {})}`, { value: discoverResult, expiresAt: Date.now() + discoverResult.ttlMs });
          }
          return;
        }
        const chosenLegacy = allowLegacy ? pickMutualVersion(discoverResult.supportedVersions, LEGACY_PROTOCOL_VERSIONS) : null;
        if (chosenLegacy) {
          await legacyHandshake(chosenLegacy, connectTimeout);
          return;
        }
        throw new Error(`Server's protocol versions are not supported: ${discoverResult.supportedVersions.join(', ')}`);
      } catch (error) {
        await client.close();
        throw error;
      }
    },

    /** Interroge `server/discover` (MCP 2026-07-28) et met à jour les métadonnées connues du serveur. */
    async discover(requestOptions = {}) {
      if (!isModernProtocolVersion(protocolVersion)) {
        throw new McpError(ErrorCode.MethodNotFound, 'server/discover is only available on MCP 2026-07-28+');
      }
      const result = await sendWithMrtr('server/discover', {}, requestOptions);
      if (isPlainObject(result) && Array.isArray(result.supportedVersions)) {
        applyDiscoverResult(result, protocolVersion);
      }
      return result;
    },

    /** Une page d'outils : { tools, nextCursor?, ttlMs?, cacheScope? }. */
    async listTools(params = {}, requestOptions = {}) {
      if (!serverCapabilities?.tools) throw new McpError(ErrorCode.MethodNotFound, 'Server does not support tools');
      let result;
      try {
        result = await sendWithMrtr('tools/list', params.cursor === undefined ? undefined : { cursor: params.cursor }, requestOptions);
      } catch (error) {
        if (error instanceof McpError && error.code === ErrorCode.InvalidParams && params.cursor !== undefined) {
          invalidateCachePrefix('tools/list');
        }
        throw error;
      }
      if (!isPlainObject(result) || !Array.isArray(result.tools)) throw new McpError(ErrorCode.InvalidRequest, 'Invalid tools/list result');
      const isHttp = activeTransport?.isStreamableHttp === true && isModernProtocolVersion(protocolVersion);
      const validTools = [];
      for (const t of result.tools) {
        if (!isPlainObject(t) || typeof t.name !== 'string') continue;
        if (isHttp) {
          const check = extractToolHeaderSpecs(t.inputSchema);
          if (!check.valid) continue;
          toolHeaderSpecs.set(t.name, check.specs);
        }
        validTools.push(t);
      }
      return {
        tools: validTools,
        ...(typeof result.nextCursor === 'string' ? { nextCursor: result.nextCursor } : {}),
        ...(Number.isInteger(result.ttlMs) && result.ttlMs >= 0 ? { ttlMs: result.ttlMs } : {}),
        ...(result.cacheScope === 'public' || result.cacheScope === 'private' ? { cacheScope: result.cacheScope } : {}),
      };
    },

    /** Tous les outils, page après page (au plus maxPages, 100 par défaut ; un curseur qui se répète arrête la boucle). */
    async listAllTools({ maxPages = 100, ...requestOptions } = {}) {
      const all = [];
      const seen = new Set();
      let cursor;
      for (let page = 0; page < maxPages; page++) {
        const result = await client.listTools(cursor === undefined ? {} : { cursor }, requestOptions);
        all.push(...result.tools);
        cursor = result.nextCursor;
        if (cursor === undefined) return all;
        if (seen.has(cursor)) throw new McpError(ErrorCode.InvalidRequest, 'tools/list returned the same cursor twice');
        seen.add(cursor);
      }
      throw new McpError(ErrorCode.InvalidRequest, `tools/list has more than ${maxPages} pages`);
    },

    /** Appelle un outil : { content, structuredContent?, isError?, resultType?, _meta? }. */
    async callTool({ name, arguments: args = {} }, requestOptions = {}) {
      if (typeof name !== 'string' || !name) throw new TypeError('callTool needs a tool name');
      if (!isPlainObject(args)) throw new TypeError('callTool arguments must be an object');
      const isHttpModern = activeTransport?.isStreamableHttp === true && isModernProtocolVersion(protocolVersion);
      const runCall = async () => {
        const specs = isHttpModern ? toolHeaderSpecs.get(name) : undefined;
        const paramHeaders = specs?.length ? buildToolParamHeaders(specs, args) : undefined;
        const opts = paramHeaders && Object.keys(paramHeaders).length
          ? { ...requestOptions, headers: { ...(requestOptions.headers || {}), ...paramHeaders } }
          : requestOptions;
        return sendWithMrtr('tools/call', { name, arguments: args }, opts);
      };
      let result;
      try {
        result = await runCall();
      } catch (error) {
        // Norme 2026-07-28 : sur HeaderMismatch (-32020), rafraîchir tools/list et réessayer une fois.
        if (isHttpModern && error instanceof McpError && error.code === ErrorCode.HeaderMismatch && serverCapabilities?.tools) {
          await client.listAllTools({ bypassCache: true }).catch(() => {});
          result = await runCall();
        } else {
          throw error;
        }
      }
      if (!isPlainObject(result)) throw new McpError(ErrorCode.InvalidRequest, 'Invalid tools/call result');
      if (result.resultType === 'input_required' || result.resultType === 'task') return result;
      return { ...result, content: Array.isArray(result.content) ? result.content : [] };
    },

    /** Extension `io.modelcontextprotocol/tasks` : consulter l'état d'une tâche. */
    async getTask(taskId, requestOptions = {}) {
      if (typeof taskId !== 'string' || !taskId) throw new TypeError('getTask needs a taskId');
      return sendWithMrtr('tasks/get', { taskId }, requestOptions);
    },

    /** Extension `io.modelcontextprotocol/tasks` : fournir des réponses d'entrée à une tâche. */
    async updateTask(taskId, inputResponses, requestOptions = {}) {
      if (typeof taskId !== 'string' || !taskId) throw new TypeError('updateTask needs a taskId');
      if (!isPlainObject(inputResponses)) throw new TypeError('updateTask needs an inputResponses object');
      return sendWithMrtr('tasks/update', { taskId, inputResponses }, requestOptions);
    },

    /** Extension `io.modelcontextprotocol/tasks` : annuler une tâche. */
    async cancelTask(taskId, requestOptions = {}) {
      if (typeof taskId !== 'string' || !taskId) throw new TypeError('cancelTask needs a taskId');
      return sendWithMrtr('tasks/cancel', { taskId }, requestOptions);
    },

    async ping(requestOptions = {}) {
      return sendWithMrtr('ping', undefined, requestOptions);
    },

    /** Une autre méthode JSON-RPC (resources/list, prompts/get…), avec métadonnées 2026-07-28 si négociée. */
    async request(method, params, requestOptions = {}) {
      return sendWithMrtr(method, params, requestOptions);
    },

    clearCache() {
      cache.clear();
    },

    async close() {
      cache.clear();
      toolHeaderSpecs.clear();
      const current = session;
      if (!current) return;
      await current.close().catch(() => {});
    },

    getServerVersion: () => serverInfo,
    getServerCapabilities: () => serverCapabilities,
    getInstructions: () => instructions,
    getSupportedVersions: () => (supportedVersions ? [...supportedVersions] : null),
    get protocolVersion() {
      return protocolVersion;
    },
    onerror: null,
    onclose: null,
  };
  return client;
}

module.exports = { createMcpClient };
