/* global AbortController */
/*
 * Le cœur JSON-RPC 2.0 de MCP (norme 2026-07-28 et compatibilité descendante jusqu'à 2024-10-07) :
 *   - vérifier un message, relier chaque réponse à sa requête, abandonner une requête trop longue ;
 *   - métadonnées par requête (_meta : protocolVersion, clientCapabilities, clientInfo, logLevel, traceparent) ;
 *   - encodage/décodage des en-têtes miroirs Streamable HTTP (Mcp-Method, Mcp-Name, Mcp-Param-* / x-mcp-header) ;
 *   - codes d'erreur officiels MCP 2026-07-28 (-32020 HeaderMismatch, -32021 MissingRequiredClientCapability,
 *     -32022 UnsupportedProtocolVersion).
 *
 * Un transport a la forme de ceux du SDK officiel : start(), send(message), close(), et les rappels onmessage,
 * onclose, onerror posés par la session. Un transport du SDK se branche donc tel quel.
 */

const LATEST_PROTOCOL_VERSION = '2026-07-28';
const MODERN_PROTOCOL_VERSIONS = Object.freeze([LATEST_PROTOCOL_VERSION]);
const LEGACY_PROTOCOL_VERSIONS = Object.freeze(['2025-11-25', '2025-06-18', '2025-03-26', '2024-11-05', '2024-10-07']);
const SUPPORTED_PROTOCOL_VERSIONS = [...MODERN_PROTOCOL_VERSIONS, ...LEGACY_PROTOCOL_VERSIONS];
const DEFAULT_NEGOTIATED_PROTOCOL_VERSION = '2025-03-26';

const META_KEYS = Object.freeze({
  PROTOCOL_VERSION: 'io.modelcontextprotocol/protocolVersion',
  CLIENT_INFO: 'io.modelcontextprotocol/clientInfo',
  CLIENT_CAPABILITIES: 'io.modelcontextprotocol/clientCapabilities',
  SERVER_INFO: 'io.modelcontextprotocol/serverInfo',
  LOG_LEVEL: 'io.modelcontextprotocol/logLevel',
  SUBSCRIPTION_ID: 'io.modelcontextprotocol/subscriptionId',
  TASKS_EXTENSION: 'io.modelcontextprotocol/tasks',
});

const ErrorCode = Object.freeze({
  ConnectionClosed: -32000,
  RequestTimeout: -32001,
  HeaderMismatch: -32020,
  MissingRequiredClientCapability: -32021,
  UnsupportedProtocolVersion: -32022,
  ParseError: -32700,
  InvalidRequest: -32600,
  MethodNotFound: -32601,
  InvalidParams: -32602,
  InternalError: -32603,
});

const MODERN_ERROR_CODES = new Set([
  ErrorCode.HeaderMismatch,
  ErrorCode.MissingRequiredClientCapability,
  ErrorCode.UnsupportedProtocolVersion,
]);

const LOG_LEVELS = new Set(['debug', 'info', 'notice', 'warning', 'error', 'critical', 'alert', 'emergency']);
const CACHEABLE_METHODS = new Set(['server/discover', 'tools/list', 'prompts/list', 'resources/list', 'resources/templates/list', 'resources/read']);
const NAMED_METHODS = new Map([['tools/call', 'name'], ['prompts/get', 'name'], ['resources/read', 'uri']]);

const TRACEPARENT = /^[0-9a-f]{2}-[0-9a-f]{32}-[0-9a-f]{16}-[0-9a-f]{2}$/;
const ZERO_TRACE = /^0{32}$/;
const ZERO_PARENT = /^0{16}$/;
const HTTP_TOKEN = /^[!#$%&'*+\-.^_`|~0-9A-Za-z]+$/;
const SAFE_HEADER_CHARS = /^[\t\x20-\x7e]+$/;
const hasCtlChar = (value) => {
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i);
    if (code <= 0x08 || (code >= 0x0a && code <= 0x1f) || code === 0x7f) return true;
  }
  return false;
};
const BASE64_BODY = /^[A-Za-z0-9+/]+={0,2}$/;

class McpError extends Error {
  constructor(code, message, data) {
    super(`MCP error ${code}: ${message}`);
    this.name = 'McpError';
    this.code = code;
    this.rawMessage = message;
    if (data !== undefined) this.data = data;
  }
}

const isPlainObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
const isId = (id) => (typeof id === 'string' && id.length <= 256) || Number.isSafeInteger(id);
const isModernProtocolVersion = (version) => typeof version === 'string' && MODERN_PROTOCOL_VERSIONS.includes(version);
const isLegacyProtocolVersion = (version) => typeof version === 'string' && LEGACY_PROTOCOL_VERSIONS.includes(version);

function isValidTraceparent(value) {
  if (typeof value !== 'string' || !TRACEPARENT.test(value)) return false;
  if (value.startsWith('ff-')) return false;
  const parts = value.split('-');
  return !ZERO_TRACE.test(parts[1]) && !ZERO_PARENT.test(parts[2]);
}

function extractTraceContext(meta) {
  if (!isPlainObject(meta)) return null;
  const out = {};
  if (meta.traceparent !== undefined) out.traceparent = meta.traceparent;
  if (meta.tracestate !== undefined) out.tracestate = meta.tracestate;
  if (meta.baggage !== undefined) out.baggage = meta.baggage;
  return Object.keys(out).length ? out : null;
}

/** Vérifie le champ `_meta` d'une requête MCP 2026-07-28 ; lève McpError(-32602, httpStatus=400) s'il est invalide. */
function validateRequestMeta(params) {
  const fail = (message) => {
    const err = new McpError(ErrorCode.InvalidParams, message);
    err.httpStatus = 400;
    throw err;
  };
  if (!isPlainObject(params) || !isPlainObject(params._meta)) {
    fail('Invalid params: _meta object is required');
  }
  const meta = params._meta;
  const protocolVersion = meta[META_KEYS.PROTOCOL_VERSION];
  if (typeof protocolVersion !== 'string' || !protocolVersion || protocolVersion.length > 64) {
    fail(`Invalid params: _meta["${META_KEYS.PROTOCOL_VERSION}"] must be a non-empty string`);
  }
  const clientCapabilities = meta[META_KEYS.CLIENT_CAPABILITIES];
  if (!isPlainObject(clientCapabilities)) {
    fail(`Invalid params: _meta["${META_KEYS.CLIENT_CAPABILITIES}"] must be an object`);
  }
  const rawInfo = meta[META_KEYS.CLIENT_INFO];
  let clientInfo = null;
  if (rawInfo !== undefined) {
    if (!isPlainObject(rawInfo) || typeof rawInfo.name !== 'string' || !rawInfo.name || typeof rawInfo.version !== 'string') {
      fail(`Invalid params: _meta["${META_KEYS.CLIENT_INFO}"] must be { name, version }`);
    }
    clientInfo = rawInfo;
  }
  const logLevel = meta[META_KEYS.LOG_LEVEL];
  if (logLevel !== undefined && (typeof logLevel !== 'string' || !LOG_LEVELS.has(logLevel))) {
    fail(`Invalid params: _meta["${META_KEYS.LOG_LEVEL}"] is not a valid log level`);
  }
  if (meta.traceparent !== undefined && !isValidTraceparent(meta.traceparent)) {
    fail('Invalid params: _meta.traceparent must follow W3C Trace Context');
  }
  for (const key of ['tracestate', 'baggage']) {
    if (meta[key] !== undefined) {
      if (typeof meta[key] !== 'string' || meta[key].length > 8192 || hasCtlChar(meta[key])) {
        fail(`Invalid params: _meta.${key} must be a single-line string`);
      }
    }
  }
  return {
    meta,
    protocolVersion,
    clientCapabilities,
    clientInfo,
    logLevel: logLevel ?? null,
    traceContext: extractTraceContext(meta),
  };
}

/** Encode une valeur pour un en-tête MCP (`Mcp-Name` ou `Mcp-Param-*`) selon la règle Base64 sentinelle 2026-07-28. */
function encodeHeaderValue(raw) {
  let text;
  if (typeof raw === 'string') text = raw;
  else if (typeof raw === 'boolean') text = raw ? 'true' : 'false';
  else if (typeof raw === 'number' && Number.isSafeInteger(raw)) text = String(raw);
  else throw new TypeError('Header value must be a string, boolean, or safe integer');
  const isSentinel = text.startsWith('=?base64?') && text.endsWith('?=');
  const plainSafe = text.length > 0
    && text[0] !== ' ' && text[0] !== '\t'
    && text[text.length - 1] !== ' ' && text[text.length - 1] !== '\t'
    && SAFE_HEADER_CHARS.test(text)
    && !isSentinel;
  if (plainSafe) return text;
  return `=?base64?${Buffer.from(text, 'utf8').toString('base64')}?=`;
}

/** Décode un en-tête MCP (`Mcp-Name` ou `Mcp-Param-*`). Retourne `{ ok, value }`. */
function decodeHeaderValue(header) {
  if (typeof header !== 'string' || !header.length) return { ok: false };
  if (!SAFE_HEADER_CHARS.test(header)) return { ok: false };
  if (header.startsWith('=?base64?') && header.endsWith('?=')) {
    const encoded = header.slice(9, -2);
    if (encoded === '') return { ok: true, value: '' };
    if (encoded.length % 4 !== 0 || !BASE64_BODY.test(encoded)) return { ok: false };
    const decoded = Buffer.from(encoded, 'base64');
    if (decoded.toString('base64') !== encoded) return { ok: false };
    return { ok: true, value: decoded.toString('utf8') };
  }
  return { ok: true, value: header };
}

/**
 * Inspecte le schéma JSON d'un outil et extrait les spécifications `x-mcp-header` valides.
 * Retourne `{ valid: true, specs: [{ headerName, lowerName, path, type }] }` ou `{ valid: false, reason }`.
 */
function extractToolHeaderSpecs(schema) {
  if (!isPlainObject(schema)) return { valid: true, specs: [] };
  const specs = [];
  const seen = new Set();

  function walk(node, propPath, reachable, depth) {
    if (depth > 32 || !isPlainObject(node)) return null;
    if (Object.hasOwn(node, 'x-mcp-header')) {
      if (!reachable) return 'x-mcp-header must be statically reachable via properties only';
      const raw = node['x-mcp-header'];
      if (typeof raw !== 'string' || !raw || !HTTP_TOKEN.test(raw)) return 'x-mcp-header must be a valid HTTP token';
      const lower = raw.toLowerCase();
      if (seen.has(lower)) return `duplicate x-mcp-header "${raw}"`;
      const type = node.type;
      if (type !== 'string' && type !== 'integer' && type !== 'boolean') {
        return `x-mcp-header "${raw}" requires primitive type string, integer, or boolean`;
      }
      seen.add(lower);
      specs.push({ headerName: `Mcp-Param-${raw}`, lowerName: `mcp-param-${lower}`, path: propPath, type });
    }
    if (isPlainObject(node.properties)) {
      for (const [key, child] of Object.entries(node.properties)) {
        const err = walk(child, [...propPath, key], reachable, depth + 1);
        if (err) return err;
      }
    }
    // Tout x-mcp-header sous items, composition, condition ou $ref est interdit.
    for (const kw of ['items', 'additionalItems', 'prefixItems', 'oneOf', 'anyOf', 'allOf', 'not', 'if', 'then', 'else', '$defs', 'definitions']) {
      const sub = node[kw];
      if (Array.isArray(sub)) {
        for (const entry of sub) {
          const err = walk(entry, propPath, false, depth + 1);
          if (err) return err;
        }
      } else if (isPlainObject(sub)) {
        const err = walk(sub, propPath, false, depth + 1);
        if (err) return err;
      }
    }
    return null;
  }

  const reason = walk(schema, [], true, 0);
  if (reason) return { valid: false, reason, specs: [] };
  return { valid: true, specs };
}

function getValueAtPath(obj, propPath) {
  let cur = obj;
  for (const key of propPath) {
    if (!isPlainObject(cur) || !Object.hasOwn(cur, key)) return undefined;
    cur = cur[key];
  }
  return cur;
}

/** Construit les en-têtes `Mcp-Param-*` à partir des arguments d'un appel d'outil et des specs validées. */
function buildToolParamHeaders(specs, args) {
  const out = {};
  if (!Array.isArray(specs) || !specs.length || !isPlainObject(args)) return out;
  for (const spec of specs) {
    const val = getValueAtPath(args, spec.path);
    if (val === undefined || val === null) continue;
    if (spec.type === 'integer' && (!Number.isSafeInteger(val))) continue;
    if (spec.type === 'string' && typeof val !== 'string') continue;
    if (spec.type === 'boolean' && typeof val !== 'boolean') continue;
    out[spec.headerName] = encodeHeaderValue(val);
  }
  return out;
}

/** La sorte d'un message JSON-RPC 2.0, ou null s'il n'en est pas un. */
function messageKind(message) {
  if (!isPlainObject(message) || message.jsonrpc !== '2.0') return null;
  const hasMethod = typeof message.method === 'string' && message.method.length > 0 && message.method.length <= 256;
  if (message.params !== undefined && !isPlainObject(message.params)) return null;
  if (hasMethod && 'id' in message) return isId(message.id) ? 'request' : null;
  if (hasMethod) return 'notification';
  if (!('id' in message) || !isId(message.id)) return null;
  if ('result' in message && !('error' in message)) return isPlainObject(message.result) ? 'response' : null;
  if ('error' in message && !('result' in message)) return isPlainObject(message.error) && Number.isInteger(message.error.code) && typeof message.error.message === 'string' ? 'error' : null;
  return null;
}

/**
 * Une session JSON-RPC sur un transport.
 * @param {object} options
 * @param {(request, extra) => Promise<object>} options.onRequest  rend le résultat, ou lève (McpError pour un code)
 * @param {(notification) => void} [options.onNotification]
 * @param {(error) => void} [options.onError]
 * @param {() => void} [options.onClose]
 */
function createSession({ onRequest, onNotification = () => {}, onError = () => {}, onClose = () => {} }) {
  let transport = null;
  let nextId = 0;
  let closed = false;
  const pending = new Map();
  const running = new Map();

  const fail = (error) => {
    try {
      onError(error);
    } catch {
      // un rappel d'erreur qui lève ne doit pas arrêter la session
    }
  };

  async function send(message, sendOptions) {
    if (!transport || closed) throw new McpError(ErrorCode.ConnectionClosed, 'Connection closed');
    await transport.send(message, sendOptions);
  }

  function settle(id, fn) {
    const entry = pending.get(id);
    if (!entry) return;
    pending.delete(id);
    clearTimeout(entry.timer);
    entry.signal?.removeEventListener('abort', entry.onAbort);
    fn(entry);
  }

  async function handleRequest(message) {
    const controller = new AbortController();
    running.set(message.id, controller);
    let response;
    try {
      const result = await onRequest(message, {
        signal: controller.signal,
        requestId: message.id,
        sessionId: transport?.sessionId,
        sendNotification: (notification) => (controller.signal.aborted ? Promise.resolve() : send({ jsonrpc: '2.0', ...notification })),
      });
      response = { jsonrpc: '2.0', id: message.id, result: isPlainObject(result) ? result : {} };
    } catch (error) {
      const known = error instanceof McpError;
      response = { jsonrpc: '2.0', id: message.id, error: { code: known ? error.code : ErrorCode.InternalError, message: known ? error.rawMessage : 'Internal error', ...(known && error.data !== undefined ? { data: error.data } : {}) } };
    } finally {
      running.delete(message.id);
    }
    // Une requête annulée ne reçoit pas de réponse (spécification MCP, « Cancellation »).
    if (controller.signal.aborted) return;
    await send(response).catch(fail);
  }

  function receive(message) {
    const kind = messageKind(message);
    if (kind === 'request') {
      handleRequest(message).catch(fail);
    } else if (kind === 'notification') {
      if (message.method === 'notifications/cancelled') {
        const id = message.params?.requestId;
        running.get(id)?.abort(message.params?.reason);
        return;
      }
      try {
        onNotification(message);
      } catch (error) {
        fail(error);
      }
    } else if (kind === 'response') {
      settle(message.id, (entry) => entry.resolve(message.result));
    } else if (kind === 'error') {
      settle(message.id, (entry) => entry.reject(new McpError(message.error.code, String(message.error.message).slice(0, 1000), message.error.data)));
    } else {
      fail(new McpError(ErrorCode.InvalidRequest, 'Invalid JSON-RPC message'));
    }
  }

  function shutdown() {
    if (closed) return;
    closed = true;
    for (const id of [...pending.keys()]) settle(id, (entry) => entry.reject(new McpError(ErrorCode.ConnectionClosed, 'Connection closed')));
    for (const controller of running.values()) controller.abort();
    running.clear();
    try {
      onClose();
    } catch (error) {
      fail(error);
    }
  }

  return {
    async connect(t) {
      if (transport) throw new Error('already connected');
      transport = t;
      t.onmessage = (message) => receive(message);
      t.onerror = (error) => fail(error);
      t.onclose = () => shutdown();
      await t.start();
    },

    /** Envoie une requête et attend sa réponse (abandon après timeoutMs, ou sur signal, avec notifications/cancelled). */
    request(method, params, { timeoutMs = 60_000, signal, headers, auth, sendCancelNotification = true } = {}) {
      if (closed || !transport) return Promise.reject(new McpError(ErrorCode.ConnectionClosed, 'Connection closed'));
      if (signal?.aborted) return Promise.reject(signal.reason instanceof Error ? signal.reason : new McpError(ErrorCode.RequestTimeout, 'Request aborted'));
      const id = nextId++;
      return new Promise((resolve, reject) => {
        const cancel = (reason, error) => {
          settle(id, () => reject(error));
          if (sendCancelNotification) {
            send({ jsonrpc: '2.0', method: 'notifications/cancelled', params: { requestId: id, reason } }).catch(() => {});
          }
        };
        const entry = { resolve, reject, signal };
        entry.timer = setTimeout(() => {
          const error = new McpError(ErrorCode.RequestTimeout, 'Request timed out', { timeout: timeoutMs });
          cancel(String(error), error);
        }, timeoutMs);
        entry.timer.unref?.();
        if (signal) {
          entry.onAbort = () => cancel(String(signal.reason?.message || signal.reason || 'aborted'), signal.reason instanceof Error ? signal.reason : new McpError(ErrorCode.RequestTimeout, 'Request aborted'));
          signal.addEventListener('abort', entry.onAbort, { once: true });
        }
        pending.set(id, entry);
        const msg = { jsonrpc: '2.0', id, method, ...(params === undefined ? {} : { params }) };
        const sendOptions = headers || auth ? { ...(headers ? { headers } : {}), ...(auth ? { auth } : {}) } : undefined;
        send(msg, sendOptions).catch((error) => settle(id, () => reject(error)));
      });
    },

    notify(method, params) {
      return send({ jsonrpc: '2.0', method, ...(params === undefined ? {} : { params }) });
    },

    async close() {
      const t = transport;
      shutdown();
      if (t) await t.close();
    },

    get transport() {
      return transport;
    },
  };
}

module.exports = {
  createSession,
  messageKind,
  McpError,
  ErrorCode,
  LATEST_PROTOCOL_VERSION,
  MODERN_PROTOCOL_VERSIONS,
  LEGACY_PROTOCOL_VERSIONS,
  SUPPORTED_PROTOCOL_VERSIONS,
  DEFAULT_NEGOTIATED_PROTOCOL_VERSION,
  META_KEYS,
  MODERN_ERROR_CODES,
  CACHEABLE_METHODS,
  NAMED_METHODS,
  isModernProtocolVersion,
  isLegacyProtocolVersion,
  isValidTraceparent,
  extractTraceContext,
  validateRequestMeta,
  encodeHeaderValue,
  decodeHeaderValue,
  extractToolHeaderSpecs,
  getValueAtPath,
  buildToolParamHeaders,
};
