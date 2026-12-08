const {
  createSession,
  McpError,
  ErrorCode,
  SUPPORTED_PROTOCOL_VERSIONS,
  META_KEYS,
  CACHEABLE_METHODS,
  isModernProtocolVersion,
  isLegacyProtocolVersion,
  validateRequestMeta,
} = require('./jsonrpc');

/*
 * Un serveur MCP double ère (2026-07-28 par défaut + compatibilité 2025-11-25 à 2024-10-07) :
 *   - 2026-07-28 sans état : chaque requête porte version et capacités dans `_meta`, `server/discover` obligatoire,
 *     `resultType` ("complete" / "input_required" / "task"), cache `ttlMs` + `cacheScope`, contexte OpenTelemetry
 *     (`traceparent`, `tracestate`, `baggage`), allers-retours MRTR (`input_required` / `inputResponses` /
 *     `requestState`) avec vérification des capacités du client (-32021) ;
 *   - 2025-11-25 et antérieures : poignée de main `initialize` / `notifications/initialized`, `ping`.
 *
 * Différences de sécurité conservées :
 *   - une exception levée par un traitement revient en « Internal error », sans son message ;
 *   - avec tool(), une exception de l'outil revient en résultat isError: true avec un message générique ; les
 *     arguments sont vérifiés contre le schéma avant l'appel et les propriétés hors schéma retirées quand
 *     additionalProperties vaut false ;
 *   - initialize ou tools/call sans paramètres requis répond -32602 ; un curseur inconnu répond -32602.
 */

const isPlainObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
const TOOL_NAME = /^[A-Za-z0-9_.-]{1,128}$/;
const PAGE = 100;
const MAX_REQUEST_STATE_BYTES = 64 * 1024;
const INPUT_CAPABILITY_BY_METHOD = new Map([
  ['elicitation/create', 'elicitation'],
  ['sampling/createMessage', 'sampling'],
  ['roots/list', 'roots'],
]);

/** Une vérification simple d'arguments contre un schéma JSON d'outil (objet, required, type des propriétés). */
function checkArguments(schema, args) {
  if (!isPlainObject(args)) return 'arguments must be an object';
  if (!isPlainObject(schema)) return null;
  for (const name of Array.isArray(schema.required) ? schema.required : []) {
    if (!Object.hasOwn(args, name)) return `missing required argument "${name}"`;
  }
  const properties = isPlainObject(schema.properties) ? schema.properties : {};
  for (const [name, value] of Object.entries(args)) {
    const property = Object.hasOwn(properties, name) ? properties[name] : null;
    if (!property) {
      if (schema.additionalProperties === false) return `unknown argument "${name}"`;
      continue;
    }
    const types = Array.isArray(property.type) ? property.type : property.type ? [property.type] : [];
    if (!types.length) continue;
    const actual = value === null ? 'null' : Array.isArray(value) ? 'array' : Number.isInteger(value) ? 'integer' : typeof value;
    const ok = types.some((t) => t === actual || (t === 'number' && actual === 'integer'));
    if (!ok) return `argument "${name}" must be ${types.join(' or ')}`;
    if (Array.isArray(property.enum) && !property.enum.some((e) => e === value)) return `argument "${name}" must be one of ${property.enum.map((e) => JSON.stringify(e)).join(', ')}`;
  }
  return null;
}

function normalizeCacheOptions(cache) {
  const ttlMs = cache?.ttlMs === undefined ? 0 : cache.ttlMs;
  if (!Number.isSafeInteger(ttlMs) || ttlMs < 0) throw new TypeError('cache.ttlMs must be a non-negative integer');
  const cacheScope = cache?.cacheScope === undefined ? 'private' : cache.cacheScope;
  if (cacheScope !== 'public' && cacheScope !== 'private') throw new TypeError('cache.cacheScope must be "public" or "private"');
  return { ttlMs, cacheScope };
}

/**
 * @param {object} info  { name, version, title? }
 * @param {object} [options]  { capabilities, instructions, supportedVersions, legacy, cache, includeServerInfo }
 */
function createMcpServer(info = {}, options = {}) {
  if (typeof info.name !== 'string' || !info.name || typeof info.version !== 'string' || !info.version) throw new TypeError('createMcpServer needs { name, version }');
  const rawVersions = Array.isArray(options.supportedVersions) ? options.supportedVersions : SUPPORTED_PROTOCOL_VERSIONS;
  const supportedVersions = options.legacy === false
    ? rawVersions.filter(isModernProtocolVersion)
    : rawVersions.filter((v) => SUPPORTED_PROTOCOL_VERSIONS.includes(v));
  if (!supportedVersions.length) throw new TypeError('createMcpServer needs at least one supported protocol version');
  const modernVersions = supportedVersions.filter(isModernProtocolVersion);
  const legacyVersions = supportedVersions.filter(isLegacyProtocolVersion);
  const defaultCache = normalizeCacheOptions(options.cache);
  const includeServerInfo = options.includeServerInfo !== false;

  const handlers = new Map();
  const tools = new Map();
  const capabilities = { ...(options.capabilities || {}) };
  let session = null;
  let clientInfo = null;
  let clientCapabilities = null;
  let protocolVersion = null;
  let oninitialized = null;

  function validateInputRequiredResult(result, clientCaps) {
    const hasRequests = result.inputRequests !== undefined;
    const hasState = result.requestState !== undefined;
    if (!hasRequests && !hasState) {
      throw new McpError(ErrorCode.InternalError, 'Internal error');
    }
    if (hasRequests) {
      if (!isPlainObject(result.inputRequests)) throw new McpError(ErrorCode.InternalError, 'Internal error');
      const missing = [];
      for (const req of Object.values(result.inputRequests)) {
        if (!isPlainObject(req) || typeof req.method !== 'string') continue;
        const neededCap = INPUT_CAPABILITY_BY_METHOD.get(req.method);
        if (neededCap && !clientCaps?.[neededCap] && !missing.includes(neededCap)) {
          missing.push(neededCap);
        }
      }
      if (missing.length) {
        const err = new McpError(ErrorCode.MissingRequiredClientCapability, `Client missing required capabilities: ${missing.join(', ')}`, { requiredCapabilities: missing });
        err.httpStatus = 400;
        throw err;
      }
    }
  }

  function finalizeModernResult(method, rawResult, clientCaps) {
    const base = isPlainObject(rawResult) ? { ...rawResult } : {};
    const resultType = typeof base.resultType === 'string' ? base.resultType : 'complete';
    base.resultType = resultType;
    if (resultType === 'input_required') {
      validateInputRequiredResult(base, clientCaps);
      delete base.ttlMs;
      delete base.cacheScope;
    } else if (resultType === 'complete' && CACHEABLE_METHODS.has(method)) {
      if (base.ttlMs === undefined) base.ttlMs = defaultCache.ttlMs;
      if (base.cacheScope === undefined) base.cacheScope = defaultCache.cacheScope;
    }
    if (includeServerInfo) {
      const existingMeta = isPlainObject(base._meta) ? base._meta : {};
      if (!Object.hasOwn(existingMeta, META_KEYS.SERVER_INFO)) {
        base._meta = { ...existingMeta, [META_KEYS.SERVER_INFO]: { ...info } };
      }
    }
    return base;
  }

  async function dispatch(request, extra) {
    if (request.method === 'initialize') {
      if (!legacyVersions.length) {
        const err = new McpError(
          ErrorCode.MethodNotFound,
          `initialize is not supported; supported protocol versions: ${supportedVersions.join(', ')}`,
          { supported: [...supportedVersions] },
        );
        err.httpStatus = 400;
        throw err;
      }
      const params = request.params;
      if (!isPlainObject(params) || typeof params.protocolVersion !== 'string') {
        throw new McpError(ErrorCode.InvalidParams, 'Invalid params: initialize needs params.protocolVersion');
      }
      const requested = params.protocolVersion;
      protocolVersion = legacyVersions.includes(requested) ? requested : legacyVersions[0];
      clientInfo = isPlainObject(params.clientInfo) ? params.clientInfo : null;
      clientCapabilities = isPlainObject(params.capabilities) ? params.capabilities : null;
      return {
        protocolVersion,
        capabilities,
        serverInfo: { ...info },
        ...(options.instructions ? { instructions: options.instructions } : {}),
      };
    }

    const useModern = modernVersions.length > 0 && (
      extra.forceModern === true
      || !legacyVersions.length
      || request.method === 'server/discover'
      || (isPlainObject(request.params) && Object.hasOwn(request.params, '_meta'))
    );

    if (useModern) {
      const metaInfo = validateRequestMeta(request.params);
      if (!modernVersions.includes(metaInfo.protocolVersion)) {
        const err = new McpError(
          ErrorCode.UnsupportedProtocolVersion,
          'Unsupported protocol version',
          { supported: [...supportedVersions], requested: metaInfo.protocolVersion },
        );
        err.httpStatus = 400;
        throw err;
      }
      // Vérification des champs MRTR sur les réessais (requestState, inputResponses).
      const reqState = request.params?.requestState;
      if (reqState !== undefined && (typeof reqState !== 'string' || Buffer.byteLength(reqState, 'utf8') > MAX_REQUEST_STATE_BYTES)) {
        const err = new McpError(ErrorCode.InvalidParams, 'Invalid params: requestState must be a bounded string');
        err.httpStatus = 400;
        throw err;
      }
      const inputResponses = request.params?.inputResponses;
      if (inputResponses !== undefined && !isPlainObject(inputResponses)) {
        const err = new McpError(ErrorCode.InvalidParams, 'Invalid params: inputResponses must be an object');
        err.httpStatus = 400;
        throw err;
      }

      if (request.method === 'server/discover') {
        return finalizeModernResult('server/discover', {
          resultType: 'complete',
          supportedVersions: [...supportedVersions],
          capabilities: { ...capabilities },
          ...(options.instructions ? { instructions: options.instructions } : {}),
        }, metaInfo.clientCapabilities);
      }

      if (request.method === 'ping') {
        throw new McpError(ErrorCode.MethodNotFound, 'Method not found');
      }

      const handler = handlers.get(request.method);
      if (!handler) throw new McpError(ErrorCode.MethodNotFound, 'Method not found');

      const enriched = {
        ...extra,
        protocolVersion: metaInfo.protocolVersion,
        clientInfo: metaInfo.clientInfo,
        clientCapabilities: metaInfo.clientCapabilities,
        meta: metaInfo.meta,
        traceContext: metaInfo.traceContext,
        logLevel: metaInfo.logLevel,
        inputResponses,
        requestState: reqState,
        auth: extra.auth ?? null,
      };
      const raw = await handler(request, enriched);
      return finalizeModernResult(request.method, raw, metaInfo.clientCapabilities);
    }

    // Mode compatible 2025-11-25 et antérieures
    if (request.method === 'ping') return {};
    const handler = handlers.get(request.method);
    if (!handler) throw new McpError(ErrorCode.MethodNotFound, 'Method not found');
    const enriched = {
      ...extra,
      protocolVersion: protocolVersion || legacyVersions[0] || null,
      clientInfo,
      clientCapabilities,
      meta: isPlainObject(request.params?._meta) ? request.params._meta : null,
      traceContext: null,
      logLevel: null,
      inputResponses: undefined,
      requestState: undefined,
      auth: extra.auth ?? null,
    };
    return handler(request, enriched);
  }

  const server = {
    /** Une méthode JSON-RPC : handler(request, extra) rend le résultat (objet) ou lève. */
    setRequestHandler(method, handler) {
      if (typeof method !== 'string' || typeof handler !== 'function') throw new TypeError('setRequestHandler(method, handler)');
      if (method === 'initialize' || method === 'ping' || method === 'server/discover') throw new Error(`${method} is handled by the server`);
      if (method.startsWith('tools/') && !capabilities.tools) throw new Error('Server does not support tools (declare capabilities.tools)');
      handlers.set(method, handler);
      return server;
    },

    /**
     * Un outil : { name, description, inputSchema, annotations?, title?, outputSchema? }, et handler(args, extra) qui
     * rend un résultat MCP ({ content: [...] }, { resultType: 'input_required', ... }, { resultType: 'task', ... }) ou un texte.
     */
    tool(definition, handler) {
      if (!isPlainObject(definition) || !TOOL_NAME.test(definition.name || '')) throw new TypeError('tool needs a name of letters, digits, "_", "-" or "." (128 at most)');
      if (typeof handler !== 'function') throw new TypeError('tool needs a handler');
      if (tools.has(definition.name)) throw new Error(`tool ${definition.name} is already registered`);
      const inputSchema = isPlainObject(definition.inputSchema) ? definition.inputSchema : { type: 'object', properties: {} };
      tools.set(definition.name, { definition: { ...definition, inputSchema }, handler });
      if (!capabilities.tools) capabilities.tools = { listChanged: false };
      if (!handlers.has('tools/list')) {
        handlers.set('tools/list', async (request) => {
          const all = [...tools.values()].map((t) => t.definition);
          const start = request.params?.cursor === undefined ? 0 : Number.parseInt(String(request.params.cursor), 10);
          if (!Number.isSafeInteger(start) || start < 0 || start > all.length) throw new McpError(ErrorCode.InvalidParams, 'Invalid cursor');
          const page = all.slice(start, start + PAGE);
          return { tools: page, ...(start + PAGE < all.length ? { nextCursor: String(start + PAGE) } : {}) };
        });
        handlers.set('tools/call', async (request, extra) => {
          const name = request.params?.name;
          if (typeof name !== 'string') throw new McpError(ErrorCode.InvalidParams, 'Invalid params: name is required');
          const toolError = (text) => ({ content: [{ type: 'text', text }], isError: true });
          const entry = tools.get(name);
          if (!entry) return toolError(`MCP error -32602: Tool ${String(name).slice(0, 128)} not found`);
          const given = request.params.arguments === undefined ? {} : request.params.arguments;
          const problem = checkArguments({ ...entry.definition.inputSchema, additionalProperties: true }, given);
          if (problem) return toolError(`MCP error -32602: Input validation error: Invalid arguments for tool ${name}: ${problem}`);
          const schema = entry.definition.inputSchema;
          const args = schema.additionalProperties === false && isPlainObject(schema.properties) ? Object.fromEntries(Object.entries(given).filter(([k]) => Object.hasOwn(schema.properties, k))) : given;
          try {
            const result = await entry.handler(args, extra);
            if (typeof result === 'string') return { content: [{ type: 'text', text: result }] };
            return isPlainObject(result) ? result : { content: [] };
          } catch (error) {
            if (extra.signal.aborted) throw error;
            if (error instanceof McpError) throw error;
            return { isError: true, content: [{ type: 'text', text: `Tool ${name} failed` }] };
          }
        });
      }
      return server;
    },

    getToolDefinition(name) {
      return tools.get(name)?.definition || null;
    },

    /** Traite une seule requête sans état (utilisé par Streamable HTTP 2026-07-28). */
    async handleStateless(request, extra = {}) {
      return dispatch(request, {
        signal: extra.signal,
        requestId: request.id,
        sessionId: undefined,
        sendNotification: extra.sendNotification || (async () => {}),
        auth: extra.auth ?? null,
        forceModern: extra.forceModern ?? true,
      });
    },

    async connect(transport) {
      if (session) throw new Error('already connected');
      session = createSession({
        onRequest: (request, extra) => dispatch(request, { ...extra, auth: transport.getRequestAuth?.(request.id) ?? null }),
        onNotification: (notification) => {
          if (notification.method === 'notifications/initialized') oninitialized?.();
        },
        onError: (error) => server.onerror?.(error),
        onClose: () => server.onclose?.(),
      });
      await session.connect(transport);
    },

    async close() {
      if (session) await session.close();
    },

    getClientVersion: () => clientInfo,
    getClientCapabilities: () => clientCapabilities,
    get supportedVersions() {
      return [...supportedVersions];
    },
    get protocolVersion() {
      return protocolVersion;
    },
    set oninitialized(fn) {
      oninitialized = fn;
    },
    onerror: null,
    onclose: null,
  };
  return server;
}

module.exports = { createMcpServer, checkArguments };
