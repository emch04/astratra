/* global AbortController, TextDecoder, queueMicrotask */
const crypto = require('node:crypto');
const net = require('node:net');
const {
  messageKind,
  McpError,
  ErrorCode,
  SUPPORTED_PROTOCOL_VERSIONS,
  LEGACY_PROTOCOL_VERSIONS,
  META_KEYS,
  NAMED_METHODS,
  isModernProtocolVersion,
  isLegacyProtocolVersion,
  encodeHeaderValue,
  decodeHeaderValue,
  extractToolHeaderSpecs,
  getValueAtPath,
} = require('./jsonrpc');
const { createHttpAuthGuard, parseWwwAuthenticate } = require('./auth');

/*
 * Les transports MCP (norme 2026-07-28 + compatibilité 2025-11-25) :
 *   - createInMemoryTransportPair : deux bouts reliés, pour les essais ;
 *   - createStdioServerTransport : un message JSON par ligne sur stdin et stdout ;
 *   - createStreamableHttpClientTransport : POST sur un seul point de terminaison, réponse JSON ou flux SSE limité
 *     à la requête, en-têtes MCP-Protocol-Version / Mcp-Method / Mcp-Name / Mcp-Param-*, jeton porteur Bearer,
 *     reprise SSE retirée ;
 *   - createStreamableHttpHandler : serveur HTTP sans état pour 2026-07-28 (plus de session ni Mcp-Session-Id),
 *     sessions bornées conservées pour les clients 2025-11-25, métadonnées RFC 9728 et vérification Bearer/audience/
 *     scopes (401/403 WWW-Authenticate), contrôle d'Origin, plafond de taille et de temps.
 */

const MAX_MESSAGE = 4 * 1024 * 1024;
const MAX_STREAM = 16 * 1024 * 1024;
const LOOPBACK = new Set(['127.0.0.1', '[::1]', 'localhost']);
const SESSION_ID = /^[\x21-\x7e]{1,256}$/;
const BEARER_TOKEN = /^[\x21-\x7e]+$/;
const isPlainObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);

const parseJson = (text) => {
  try {
    return { ok: true, value: JSON.parse(text) };
  } catch {
    return { ok: false };
  }
};

/** Deux bouts reliés : ce qu'envoie l'un, l'autre le reçoit (copié, comme sur un vrai fil). */
function createInMemoryTransportPair() {
  const make = () => ({ other: null, closed: false, onmessage: null, onclose: null, onerror: null });
  const a = make();
  const b = make();
  a.other = b;
  b.other = a;
  for (const side of [a, b]) {
    side.start = async () => {};
    side.send = async (message) => {
      if (side.closed) throw new McpError(ErrorCode.ConnectionClosed, 'Connection closed');
      const copy = JSON.parse(JSON.stringify(message));
      queueMicrotask(() => side.other.onmessage?.(copy));
    };
    side.close = async () => {
      for (const s of [side, side.other]) {
        if (s.closed) continue;
        s.closed = true;
        s.onclose?.();
      }
    };
  }
  return [a, b];
}

/** Le serveur en stdio : une ligne JSON par message. */
function createStdioServerTransport({ stdin = process.stdin, stdout = process.stdout, maxMessageBytes = MAX_MESSAGE } = {}) {
  let buffer = '';
  let started = false;
  const transport = {
    onmessage: null,
    onclose: null,
    onerror: null,
    async start() {
      if (started) throw new Error('already started');
      started = true;
      stdin.setEncoding?.('utf8');
      stdin.on('data', onData);
      stdin.on('error', onError);
      stdin.on('end', onEnd);
    },
    async send(message) {
      const line = `${JSON.stringify(message)}\n`;
      if (!stdout.write(line)) await new Promise((resolve) => stdout.once('drain', resolve));
    },
    async close() {
      stdin.off('data', onData);
      stdin.off('error', onError);
      stdin.off('end', onEnd);
      stdin.pause?.();
      buffer = '';
      transport.onclose?.();
    },
  };
  function onData(chunk) {
    buffer += typeof chunk === 'string' ? chunk : chunk.toString('utf8');
    let index;
    while ((index = buffer.indexOf('\n')) >= 0) {
      const line = buffer.slice(0, index).replace(/\r$/, '');
      buffer = buffer.slice(index + 1);
      if (!line.trim()) continue;
      const parsed = parseJson(line);
      if (!parsed.ok) transport.onerror?.(new McpError(ErrorCode.ParseError, 'Parse error'));
      else transport.onmessage?.(parsed.value);
    }
    if (Buffer.byteLength(buffer) > maxMessageBytes) {
      buffer = '';
      transport.onerror?.(new McpError(ErrorCode.InvalidRequest, `message larger than ${maxMessageBytes} bytes`));
    }
  }
  function onError(error) {
    transport.onerror?.(error);
  }
  function onEnd() {
    transport.close().catch(() => {});
  }
  return transport;
}

/** Lit un flux SSE (text/event-stream) et rend chaque événement { event, data, id }. */
async function* readServerSentEvents(body, { maxEventBytes = MAX_MESSAGE, maxStreamBytes = MAX_STREAM } = {}) {
  const decoder = new TextDecoder();
  let buffer = '';
  let total = 0;
  let event = { event: 'message', data: [], id: undefined };
  // La taille de l'événement en cours, tenue au fil des lignes (retour à la ligne compris) : la recompter à chaque ligne
  // laissait un serveur hostile figer le processus avec des milliers de « data: » vides.
  let eventSize = 0;
  const reader = body.getReader();
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > maxStreamBytes) throw new McpError(ErrorCode.InvalidRequest, `stream larger than ${maxStreamBytes} bytes`);
      buffer += decoder.decode(value, { stream: true });
      let index;
      while ((index = buffer.search(/\r\n|\r|\n/)) >= 0) {
        const line = buffer.slice(0, index);
        buffer = buffer.slice(index + (buffer[index] === '\r' && buffer[index + 1] === '\n' ? 2 : 1));
        if (line === '') {
          if (event.data.length) yield { event: event.event, data: event.data.join('\n'), id: event.id };
          event = { event: 'message', data: [], id: undefined };
          eventSize = 0;
          continue;
        }
        if (line.startsWith(':')) continue;
        const colon = line.indexOf(':');
        const field = colon < 0 ? line : line.slice(0, colon);
        let content = colon < 0 ? '' : line.slice(colon + 1);
        if (content.startsWith(' ')) content = content.slice(1);
        if (field === 'data') {
          eventSize += content.length + 1;
          if (eventSize > maxEventBytes) throw new McpError(ErrorCode.InvalidRequest, `event larger than ${maxEventBytes} bytes`);
          event.data.push(content);
        } else if (field === 'event') event.event = content;
        else if (field === 'id' && !content.includes('\0')) event.id = content;
      }
      if (buffer.length > maxEventBytes) throw new McpError(ErrorCode.InvalidRequest, `line larger than ${maxEventBytes} bytes`);
    }
    if (event.data.length) yield { event: event.event, data: event.data.join('\n'), id: event.id };
  } finally {
    reader.cancel().catch(() => {});
  }
}

async function readLimited(response, limit) {
  const reader = response.body?.getReader();
  if (!reader) return '';
  const chunks = [];
  let size = 0;
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > limit) throw new McpError(ErrorCode.InvalidRequest, `response larger than ${limit} bytes`);
      chunks.push(value);
    }
  } finally {
    reader.cancel().catch(() => {});
  }
  return Buffer.concat(chunks).toString('utf8');
}

function checkUrl(url) {
  let parsed;
  try {
    parsed = new URL(url);
  } catch {
    throw new TypeError('MCP server url must be a URL');
  }
  if (parsed.username || parsed.password) throw new TypeError('MCP server url must not contain credentials (use headers)');
  if (parsed.protocol === 'http:' && !LOOPBACK.has(parsed.hostname)) throw new TypeError('MCP server url must use https:// (http:// only to this machine)');
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') throw new TypeError('MCP server url must use https://');
  return parsed;
}

const MANAGED = new Set(['content-type', 'accept', 'mcp-session-id', 'mcp-protocol-version', 'mcp-method', 'mcp-name', 'content-length', 'host']);

function validateTokenValue(value) {
  if (typeof value !== 'string' || !value || !BEARER_TOKEN.test(value)) {
    throw new TypeError('Bearer token must be a non-empty single-line token');
  }
  return value;
}

/**
 * Le client « Streamable HTTP » (MCP 2026-07-28 + compatibilité 2025-11-25).
 * @param {string|URL} url
 * @param {object} [options]  { headers, token, fetch, maxMessageBytes, maxStreamBytes }
 */
function createStreamableHttpClientTransport(url, options = {}) {
  const endpoint = checkUrl(url);
  const fetchFn = options.fetch || globalThis.fetch;
  const extra = {};
  let hasAuthHeader = false;
  for (const [name, value] of Object.entries(options.headers || {})) {
    const lower = name.toLowerCase();
    if (MANAGED.has(lower)) throw new TypeError(`header ${name} is set by the transport`);
    if (/[\r\n]/.test(String(value))) throw new TypeError(`header ${name} has a line break`);
    if (lower === 'authorization') hasAuthHeader = true;
    extra[name] = String(value);
  }
  const tokenOption = options.token;
  if (tokenOption !== undefined) {
    if (hasAuthHeader) throw new TypeError('Provide either options.token or headers.Authorization, not both');
    if (typeof tokenOption === 'string') validateTokenValue(tokenOption);
    else if (typeof tokenOption !== 'function') throw new TypeError('options.token must be a string or function');
  }
  const maxMessageBytes = options.maxMessageBytes ?? MAX_MESSAGE;
  const maxStreamBytes = options.maxStreamBytes ?? MAX_STREAM;
  let controller = new AbortController();
  let sessionId;
  let protocolVersion;
  let closed = false;

  async function resolveAuthHeader() {
    if (tokenOption === undefined) return {};
    const raw = typeof tokenOption === 'function' ? await tokenOption() : tokenOption;
    if (raw === undefined || raw === null || raw === '') return {};
    return { authorization: `Bearer ${validateTokenValue(raw)}` };
  }

  /*
   * Le jeton d'une requête, tiré une seule fois, avec ce qui range le cache du client : rien pour un jeton fixe
   * (une seule identité), une empreinte du jeton quand il vient d'une fonction (un même client peut alors parler
   * pour plusieurs personnes, et la réponse faite à l'une ne doit pas servir à l'autre).
   */
  async function resolveAuth() {
    const headers = await resolveAuthHeader();
    const partition = typeof tokenOption === 'function' && headers.authorization
      ? crypto.createHash('sha256').update(headers.authorization).digest('hex')
      : '';
    return { headers, partition };
  }

  const buildHeaders = async (message, sendOptions) => {
    // Le jeton déjà tiré par le client pour cette requête (resolveAuth), sinon tiré ici.
    const authHeader = isPlainObject(sendOptions?.auth?.headers) ? sendOptions.auth.headers : await resolveAuthHeader();
    const metaVersion = message?.params?._meta?.[META_KEYS.PROTOCOL_VERSION];
    const msgModern = isModernProtocolVersion(metaVersion) || (isModernProtocolVersion(protocolVersion) && message?.method !== 'initialize');
    const out = {
      ...extra,
      ...authHeader,
      'content-type': 'application/json',
      accept: 'application/json, text/event-stream',
    };
    if (msgModern) {
      const ver = typeof metaVersion === 'string' ? metaVersion : protocolVersion;
      if (ver) out['mcp-protocol-version'] = ver;
      if (messageKind(message) === 'request') {
        out['mcp-method'] = message.method;
        const nameField = NAMED_METHODS.get(message.method);
        if (nameField && typeof message.params?.[nameField] === 'string') {
          out['mcp-name'] = encodeHeaderValue(message.params[nameField]);
        }
        if (isPlainObject(sendOptions?.headers)) {
          for (const [k, v] of Object.entries(sendOptions.headers)) {
            if (!/[\r\n]/.test(String(v))) out[k] = String(v);
          }
        }
      }
    } else {
      if (sessionId) out['mcp-session-id'] = sessionId;
      if (protocolVersion && isLegacyProtocolVersion(protocolVersion)) out['mcp-protocol-version'] = protocolVersion;
    }
    return out;
  };

  const deliver = (value) => {
    for (const message of Array.isArray(value) ? value : [value]) transport.onmessage?.(message);
  };

  const transport = {
    isStreamableHttp: true,
    onmessage: null,
    onclose: null,
    onerror: null,
    async start() {},
    resolveAuth,
    setProtocolVersion(version) {
      protocolVersion = version;
    },
    get sessionId() {
      return sessionId;
    },
    async send(message, sendOptions) {
      if (closed) throw new McpError(ErrorCode.ConnectionClosed, 'Connection closed');
      const reqHeaders = await buildHeaders(message, sendOptions);
      const response = await fetchFn(endpoint, { method: 'POST', headers: reqHeaders, body: JSON.stringify(message), redirect: 'manual', signal: controller.signal });
      const newSession = response.headers.get('mcp-session-id');
      if (newSession) {
        if (!SESSION_ID.test(newSession)) throw new McpError(ErrorCode.InvalidRequest, 'Invalid session id from server');
        sessionId = newSession;
      }
      if (response.status === 202) {
        response.body?.cancel().catch(() => {});
        return;
      }
      if (!response.ok) {
        const text = await readLimited(response, 64 * 1024).catch(() => '');
        if (response.status === 404 && sessionId) sessionId = undefined;
        const parsed = parseJson(text);
        let error;
        if (parsed.ok && isPlainObject(parsed.value?.error) && Number.isInteger(parsed.value.error.code) && typeof parsed.value.error.message === 'string') {
          error = new McpError(parsed.value.error.code, String(parsed.value.error.message).slice(0, 1000), parsed.value.error.data);
        } else {
          const detail = parsed.ok && parsed.value?.error?.message ? `: ${String(parsed.value.error.message).slice(0, 200)}` : '';
          error = new McpError(ErrorCode.ConnectionClosed, `HTTP ${response.status} from MCP server${detail}`);
        }
        error.status = response.status;
        if (response.status === 401 || response.status === 403) {
          const www = response.headers.get('www-authenticate');
          if (www) {
            error.wwwAuthenticateRaw = www;
            error.wwwAuthenticate = parseWwwAuthenticate(www);
          }
        }
        throw error;
      }
      const type = (response.headers.get('content-type') || '').split(';')[0].trim().toLowerCase();
      if (type === 'application/json') {
        const parsed = parseJson(await readLimited(response, maxMessageBytes));
        if (!parsed.ok) throw new McpError(ErrorCode.ParseError, 'Invalid JSON from MCP server');
        deliver(parsed.value);
        return;
      }
      if (type === 'text/event-stream') {
        const expected = messageKind(message) === 'request' ? message.id : undefined;
        const failRequest = (message2) => {
          if (expected !== undefined && !closed) transport.onmessage?.({ jsonrpc: '2.0', id: expected, error: { code: ErrorCode.ConnectionClosed, message: message2 } });
        };
        (async () => {
          for await (const event of readServerSentEvents(response.body, { maxEventBytes: maxMessageBytes, maxStreamBytes })) {
            if (event.event !== 'message') continue;
            const parsed = parseJson(event.data);
            if (!parsed.ok) {
              transport.onerror?.(new McpError(ErrorCode.ParseError, 'Invalid JSON in event stream'));
              continue;
            }
            deliver(parsed.value);
            if (expected !== undefined && (Array.isArray(parsed.value) ? parsed.value : [parsed.value]).some((m) => m && m.id === expected && ('result' in m || 'error' in m))) return;
          }
          failRequest('Event stream ended without a response');
        })().catch((error) => {
          if (closed) return;
          transport.onerror?.(error);
          failRequest(error instanceof McpError ? error.rawMessage : 'Event stream failed');
        });
        return;
      }
      response.body?.cancel().catch(() => {});
      throw new McpError(ErrorCode.InvalidRequest, `Unexpected content type from MCP server: ${type.slice(0, 60)}`);
    },
    async close() {
      if (closed) return;
      closed = true;
      controller.abort();
      // Fermeture de session uniquement en mode compatible 2025-11-25 (sessionId présent).
      if (sessionId) {
        const authHeader = await resolveAuthHeader().catch(() => ({}));
        const goodbye = new AbortController();
        const timer = setTimeout(() => goodbye.abort(), 5000);
        timer.unref?.();
        await fetchFn(endpoint, {
          method: 'DELETE',
          headers: { ...extra, ...authHeader, 'mcp-session-id': sessionId, ...(protocolVersion && isLegacyProtocolVersion(protocolVersion) ? { 'mcp-protocol-version': protocolVersion } : {}) },
          redirect: 'manual',
          signal: goodbye.signal,
        })
          .then((r) => r.body?.cancel())
          .catch(() => {})
          .finally(() => clearTimeout(timer));
      }
      controller = new AbortController();
      transport.onclose?.();
    },
  };
  return transport;
}

/** Le transport d'une session côté serveur HTTP (mode compatible 2025-11-25). */
function sessionTransport() {
  const waiting = new Map();
  const requestAuth = new Map();
  return {
    onmessage: null,
    onclose: null,
    onerror: null,
    sessionId: undefined,
    waiting,
    setRequestAuth(id, auth) {
      if (auth) requestAuth.set(id, auth);
    },
    getRequestAuth(id) {
      const a = requestAuth.get(id);
      requestAuth.delete(id);
      return a ?? null;
    },
    async start() {},
    async send(message) {
      const resolve = message && message.id !== undefined ? waiting.get(message.id) : undefined;
      if (resolve) {
        waiting.delete(message.id);
        requestAuth.delete(message.id);
        resolve(message);
      }
    },
    async close() {
      for (const resolve of waiting.values()) resolve(null);
      waiting.clear();
      requestAuth.clear();
      this.onclose?.();
    },
  };
}

function readBody(req, limit) {
  if (req.body !== undefined) {
    const raw = typeof req.body === 'string' ? req.body : Buffer.isBuffer(req.body) ? req.body.toString('utf8') : JSON.stringify(req.body);
    if (Buffer.byteLength(raw, 'utf8') > limit) return Promise.reject(Object.assign(new Error('too large'), { status: 413 }));
    return Promise.resolve(raw);
  }
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > limit) {
        // La lecture s'arrête ici ; la connexion est fermée une fois la réponse 413 partie.
        reject(Object.assign(new Error('too large'), { status: 413 }));
        req.pause();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}

/*
 * Ce qui identifie un client d'après son adresse. Un abonné IPv6 reçoit un bloc entier et change d'adresse à chaque
 * requête : son bloc /56 compte pour un seul client. Une IPv4 écrite en IPv6 (::ffff:a.b.c.d) est cette IPv4.
 */
function clientBlock(address) {
  let text = String(address).trim().toLowerCase();
  if (text.startsWith('[') && text.endsWith(']')) text = text.slice(1, -1);
  const zone = text.indexOf('%');
  if (zone !== -1) text = text.slice(0, zone);
  if (!net.isIPv6(text)) return text;
  let expanded = text;
  const lastColon = text.lastIndexOf(':');
  const tailV4 = text.slice(lastColon + 1);
  if (net.isIPv4(tailV4)) {
    const bytes = tailV4.split('.').map(Number);
    expanded = `${text.slice(0, lastColon + 1)}${((bytes[0] << 8) | bytes[1]).toString(16)}:${((bytes[2] << 8) | bytes[3]).toString(16)}`;
  }
  const [head, tail] = expanded.split('::');
  const left = head ? head.split(':') : [];
  const right = tail ? tail.split(':') : [];
  const groups = [...left, ...Array(expanded.includes('::') ? Math.max(0, 8 - left.length - right.length) : 0).fill('0'), ...right].map((group) => parseInt(group, 16) || 0);
  if (groups.length !== 8) return text;
  if (groups.slice(0, 5).every((group) => group === 0) && groups[5] === 0xffff) {
    return `${groups[6] >> 8}.${groups[6] & 0xff}.${groups[7] >> 8}.${groups[7] & 0xff}`;
  }
  return `${groups[0].toString(16)}:${groups[1].toString(16)}:${groups[2].toString(16)}:${(groups[3] & 0xff00).toString(16)}::/56`;
}

/*
 * Les en-têtes miroirs (Mcp-Method, Mcp-Name, Mcp-Param-*) laissent une passerelle filtrer sans lire le corps : ce
 * qu'elle y lit doit être exactement ce que le serveur exécute. Deux lignes du même en-tête sont donc refusées (Node
 * les recollerait en une valeur « a, b » qu'une passerelle ne lit pas ainsi).
 */
function duplicatedMcpHeader(req) {
  const raw = Array.isArray(req.rawHeaders) ? req.rawHeaders : [];
  const seen = new Set();
  for (let i = 0; i < raw.length; i += 2) {
    const name = String(raw[i]).toLowerCase();
    if (!name.startsWith('mcp-')) continue;
    if (seen.has(name)) return name;
    seen.add(name);
  }
  return null;
}

/** La valeur du corps a-t-elle le type que le schéma annonce pour cet en-tête ? Sinon elle ne se compare pas. */
function matchesHeaderType(value, type) {
  if (type === 'integer') return Number.isSafeInteger(value);
  if (type === 'boolean') return typeof value === 'boolean';
  return typeof value === 'string';
}

function validateModernParamHeaders(reqHeaders, server, message) {
  if (message.method !== 'tools/call') return null;
  const toolName = message.params?.name;
  if (typeof toolName !== 'string') return null;
  const def = server.getToolDefinition?.(toolName);
  if (!def?.inputSchema) return null;
  const { valid, specs } = extractToolHeaderSpecs(def.inputSchema);
  if (!valid || !specs.length) return null;
  const args = message.params?.arguments;
  if (!isPlainObject(args)) return null;
  for (const spec of specs) {
    const bodyVal = getValueAtPath(args, spec.path);
    const raw = reqHeaders[spec.lowerName];
    if (bodyVal === undefined || bodyVal === null) {
      // Un en-tête sans l'argument dans le corps annonce une valeur que l'outil ne reçoit pas.
      if (raw !== undefined) return `Header mismatch: ${spec.headerName} has no matching body value`;
      continue;
    }
    if (typeof raw !== 'string') return `Header mismatch: missing ${spec.headerName} header`;
    const decoded = decodeHeaderValue(raw);
    if (!decoded.ok) return `Header mismatch: invalid encoding in ${spec.headerName}`;
    // Une seule écriture par valeur : celle de String() sur une valeur du type annoncé (16, jamais 0x10, 16.0 ni +16).
    if (!matchesHeaderType(bodyVal, spec.type) || decoded.value !== String(bodyVal)) {
      return `Header mismatch: ${spec.headerName} does not match body value`;
    }
  }
  return null;
}

/**
 * Le serveur « Streamable HTTP » : (req, res) pour node:http ou Express.
 * Parle 2026-07-28 sans état par défaut et reste compatible avec les sessions 2025-11-25 (sauf `legacy: false`).
 */
function createStreamableHttpHandler({
  createServer,
  allowedOrigins = [],
  maxBodyBytes = MAX_MESSAGE,
  maxSessions = 1000,
  maxSessionsPerClient,
  clientKey,
  sessionIdleMs = 30 * 60_000,
  requestTimeoutMs = 5 * 60_000,
  auth,
  supportedVersions,
  legacy,
} = {}) {
  if (typeof createServer !== 'function') throw new TypeError('createStreamableHttpHandler needs createServer()');
  const rawVersions = Array.isArray(supportedVersions) ? supportedVersions : SUPPORTED_PROTOCOL_VERSIONS;
  const allowedVersions = legacy === false
    ? rawVersions.filter(isModernProtocolVersion)
    : rawVersions.filter((v) => SUPPORTED_PROTOCOL_VERSIONS.includes(v));
  if (!allowedVersions.length) throw new TypeError('supportedVersions must contain at least one supported MCP version');
  const modernVersions = allowedVersions.filter(isModernProtocolVersion);
  const legacyVersions = allowedVersions.filter(isLegacyProtocolVersion);
  const authGuard = auth ? createHttpAuthGuard(auth) : null;

  const perClient = maxSessionsPerClient === undefined ? Math.max(1, Math.ceil(maxSessions / 10)) : maxSessionsPerClient;
  if (!Number.isInteger(perClient) || perClient < 1) throw new TypeError('maxSessionsPerClient must be a positive integer');
  if (clientKey !== undefined && typeof clientKey !== 'function') throw new TypeError('clientKey must be a function (req) => string');
  const keyOf = (req) => {
    if (clientKey) {
      const key = clientKey(req);
      return key === undefined || key === null || key === '' ? 'unknown' : String(key).slice(0, 256);
    }
    const address = req.ip || req.socket?.remoteAddress;
    return address === undefined || address === null || address === '' ? 'unknown' : clientBlock(address).slice(0, 256);
  };
  const sessions = new Map();
  /*
   * À qui est une session (norme 2025-11-25) : la personne du jeton qui l'a ouverte (subject, sinon sub). Avec une
   * autorisation réglée, une autre personne, même munie d'un jeton valable, ne s'en sert pas et ne la ferme pas.
   */
  const ownerOf = (authContext) => {
    const subject = authContext?.subject ?? authContext?.sub;
    return subject === undefined || subject === null ? null : String(subject);
  };
  const ownedBy = (entry, authContext) => !authGuard || entry.owner === ownerOf(authContext);

  const reply = (res, status, body, headers = {}) => {
    if (res.headersSent) return;
    const text = body === undefined ? '' : JSON.stringify(body);
    res.writeHead(status, { ...(body === undefined ? {} : { 'content-type': 'application/json' }), ...headers });
    res.end(text);
  };
  const rpcError = (code, message, id = null, data) => ({
    jsonrpc: '2.0',
    error: { code, message, ...(data !== undefined ? { data } : {}) },
    id,
  });

  function touch(entry) {
    clearTimeout(entry.timer);
    entry.timer = setTimeout(() => {
      if (entry.inflight > 0) touch(entry);
      else closeSession(entry.id);
    }, sessionIdleMs);
    entry.timer.unref?.();
  }
  async function closeSession(id) {
    const entry = sessions.get(id);
    if (!entry) return;
    sessions.delete(id);
    clearTimeout(entry.timer);
    await entry.server.close().catch(() => {});
  }

  async function handleModernPost(req, res, batch, messages, authContext) {
    if (batch) {
      return reply(res, 400, rpcError(ErrorCode.InvalidRequest, 'Invalid Request: JSON-RPC batches are not supported in MCP 2026-07-28'));
    }
    const message = messages[0];
    const kind = messageKind(message);
    if (kind === 'notification') return reply(res, 202);
    if (kind !== 'request') return reply(res, 400, rpcError(ErrorCode.InvalidRequest, 'Invalid Request: expected JSON-RPC request or notification'));

    const duplicated = duplicatedMcpHeader(req);
    if (duplicated) {
      return reply(res, 400, rpcError(ErrorCode.HeaderMismatch, `Header mismatch: ${duplicated} is sent more than once`, message.id));
    }

    const versionHeader = req.headers['mcp-protocol-version'];
    if (typeof versionHeader !== 'string' || !versionHeader) {
      const suffix = message.method === 'initialize' ? ` (supported versions: ${allowedVersions.join(', ')})` : '';
      return reply(res, 400, rpcError(ErrorCode.HeaderMismatch, `Header mismatch: MCP-Protocol-Version header is required${suffix}`, message.id));
    }
    const bodyMetaVersion = message.params?._meta?.[META_KEYS.PROTOCOL_VERSION];
    if (typeof bodyMetaVersion === 'string' && bodyMetaVersion !== versionHeader) {
      return reply(res, 400, rpcError(ErrorCode.HeaderMismatch, `Header mismatch: MCP-Protocol-Version '${versionHeader.slice(0, 64)}' does not match _meta protocolVersion`, message.id));
    }
    if (!modernVersions.includes(versionHeader)) {
      return reply(res, 400, rpcError(ErrorCode.UnsupportedProtocolVersion, 'Unsupported protocol version', message.id, { supported: [...allowedVersions], requested: versionHeader }));
    }

    const methodHeader = req.headers['mcp-method'];
    if (typeof methodHeader !== 'string' || methodHeader !== message.method) {
      return reply(res, 400, rpcError(ErrorCode.HeaderMismatch, 'Header mismatch: Mcp-Method header does not match body method', message.id));
    }

    const nameField = NAMED_METHODS.get(message.method);
    if (nameField) {
      const bodyName = message.params?.[nameField];
      if (typeof bodyName === 'string') {
        const rawName = req.headers['mcp-name'];
        const decoded = typeof rawName === 'string' ? decodeHeaderValue(rawName) : { ok: false };
        if (!decoded.ok || decoded.value !== bodyName) {
          return reply(res, 400, rpcError(ErrorCode.HeaderMismatch, 'Header mismatch: Mcp-Name header does not match body value', message.id));
        }
      }
    }

    const server = createServer();
    const paramProblem = validateModernParamHeaders(req.headers, server, message);
    if (paramProblem) {
      await server.close().catch(() => {});
      return reply(res, 400, rpcError(ErrorCode.HeaderMismatch, paramProblem, message.id));
    }

    const controller = new AbortController();
    let timer;
    const timeout = new Promise((resolve) => {
      timer = setTimeout(() => {
        controller.abort(new Error('timeout'));
        resolve('timeout');
      }, requestTimeoutMs);
      timer.unref?.();
    });

    try {
      const outcome = await Promise.race([
        server.handleStateless(message, { signal: controller.signal, auth: authContext, forceModern: true })
          .then((result) => ({ ok: true, result }))
          .catch((error) => ({ ok: false, error })),
        timeout,
      ]);
      clearTimeout(timer);
      if (outcome === 'timeout') {
        return reply(res, 504, rpcError(ErrorCode.RequestTimeout, 'Request timed out', message.id));
      }
      if (outcome.ok) {
        return reply(res, 200, { jsonrpc: '2.0', id: message.id, result: outcome.result });
      }
      const err = outcome.error;
      const known = err instanceof McpError;
      const code = known ? err.code : ErrorCode.InternalError;
      const msg = known ? err.rawMessage : 'Internal error';
      const data = known ? err.data : undefined;
      let status = 200;
      if (code === ErrorCode.HeaderMismatch || code === ErrorCode.MissingRequiredClientCapability || code === ErrorCode.UnsupportedProtocolVersion || err?.httpStatus === 400) {
        status = 400;
      } else if (code === ErrorCode.MethodNotFound) {
        status = 404;
      }
      return reply(res, status, rpcError(code, msg, message.id, data));
    } finally {
      clearTimeout(timer);
      await server.close().catch(() => {});
    }
  }

  async function handler(req, res) {
    try {
      const origin = req.headers.origin;
      if (origin !== undefined && !allowedOrigins.includes(origin)) return reply(res, 403, rpcError(ErrorCode.ConnectionClosed, 'Forbidden: origin not allowed'));

      // Métadonnées OAuth 2.0 Protected Resource Metadata (RFC 9728), publiques sur GET.
      if (authGuard && req.method === 'GET' && authGuard.matchesMetadataPath(req.url)) {
        return reply(res, 200, authGuard.metadata, { 'cache-control': 'public, max-age=3600' });
      }

      // Contrôle du jeton Bearer OAuth 2.1 (si configuré).
      let authContext = null;
      if (authGuard) {
        const authResult = await authGuard.authenticate(req);
        if (!authResult.ok) {
          return reply(res, authResult.status, rpcError(ErrorCode.ConnectionClosed, authResult.message), { 'www-authenticate': authResult.wwwAuthenticate });
        }
        authContext = authResult.auth;
      }

      const sessionHeader = req.headers['mcp-session-id'];
      if (req.method === 'GET' || req.method === 'DELETE') {
        if (!legacyVersions.length) return reply(res, 405, rpcError(ErrorCode.ConnectionClosed, 'Method not allowed.'), { allow: 'POST' });
        if (!sessionHeader) return reply(res, 400, rpcError(ErrorCode.ConnectionClosed, 'Bad Request: Mcp-Session-Id header is required'));
        if (!sessions.has(sessionHeader) || !ownedBy(sessions.get(sessionHeader), authContext)) return reply(res, 404, rpcError(-32001, 'Session not found'));
        if (req.method === 'GET') return reply(res, 405, rpcError(ErrorCode.ConnectionClosed, 'Method not allowed.'), { allow: 'POST, DELETE' });
        await closeSession(sessionHeader);
        return reply(res, 200);
      }
      if (req.method !== 'POST') return reply(res, 405, rpcError(ErrorCode.ConnectionClosed, 'Method not allowed.'), { allow: legacyVersions.length ? 'POST, DELETE' : 'POST' });

      const accept = String(req.headers.accept || '');
      if (!accept.includes('application/json') || !accept.includes('text/event-stream')) return reply(res, 406, rpcError(ErrorCode.ConnectionClosed, 'Not Acceptable: Client must accept both application/json and text/event-stream'));
      if (!String(req.headers['content-type'] || '').includes('application/json')) return reply(res, 415, rpcError(ErrorCode.ConnectionClosed, 'Unsupported Media Type: Content-Type must be application/json'));

      let text;
      try {
        text = await readBody(req, maxBodyBytes);
      } catch (error) {
        res.on('finish', () => req.destroy());
        return reply(res, error.status === 413 ? 413 : 400, rpcError(ErrorCode.ParseError, error.status === 413 ? 'Payload too large' : 'Parse error'), { connection: 'close' });
      }
      const parsed = parseJson(text);
      if (!parsed.ok) return reply(res, 400, rpcError(ErrorCode.ParseError, 'Parse error: Invalid JSON-RPC message'));
      const batch = Array.isArray(parsed.value);
      const messages = batch ? parsed.value : [parsed.value];
      if (!messages.length || messages.length > 100 || messages.some((m) => messageKind(m) === null)) return reply(res, 400, rpcError(ErrorCode.ParseError, 'Parse error: Invalid JSON-RPC message'));

      const versionHeader = req.headers['mcp-protocol-version'];
      const methodHeader = req.headers['mcp-method'];
      const initialize = messages.some((m) => m.method === 'initialize' && messageKind(m) === 'request');

      const useModern = modernVersions.length > 0 && (
        !legacyVersions.length
        || (!sessionHeader && !initialize && (
          isModernProtocolVersion(versionHeader)
          || methodHeader !== undefined
          || (!batch && (messages[0].method === 'server/discover' || (isPlainObject(messages[0].params) && Object.hasOwn(messages[0].params, '_meta'))))
          || (versionHeader !== undefined && !LEGACY_PROTOCOL_VERSIONS.includes(versionHeader))
        ))
      );

      if (useModern) {
        return handleModernPost(req, res, batch, messages, authContext);
      }

      // Chemin compatible 2025-11-25 et antérieures (avec sessions).
      if (versionHeader !== undefined && !legacyVersions.includes(versionHeader)) {
        return reply(res, 400, rpcError(ErrorCode.ConnectionClosed, `Bad Request: Unsupported protocol version: ${String(versionHeader).slice(0, 40)} (supported versions: ${legacyVersions.join(', ')})`));
      }

      let entry;
      if (initialize) {
        if (messages.length > 1) return reply(res, 400, rpcError(ErrorCode.InvalidRequest, 'Invalid Request: Only one initialization request is allowed'));
        if (sessionHeader && sessions.has(sessionHeader)) return reply(res, 400, rpcError(ErrorCode.InvalidRequest, 'Invalid Request: Server already initialized'));
        const client = keyOf(req);
        const own = [...sessions.values()].filter((session) => session.client === client);
        if (own.length >= perClient) {
          const idle = own.find((session) => session.inflight === 0);
          if (!idle) return reply(res, 429, rpcError(ErrorCode.ConnectionClosed, 'Too many sessions for this client'));
          await closeSession(idle.id);
        }
        if (sessions.size >= maxSessions) return reply(res, 503, rpcError(ErrorCode.ConnectionClosed, 'Too many sessions'));
        const transport = sessionTransport();
        transport.sessionId = crypto.randomUUID();
        const server = createServer();
        await server.connect(transport);
        entry = { id: transport.sessionId, server, transport, inflight: 0, client, owner: ownerOf(authContext) };
        sessions.set(entry.id, entry);
      } else {
        if (!sessionHeader) return reply(res, 400, rpcError(ErrorCode.ConnectionClosed, 'Bad Request: Mcp-Session-Id header is required'));
        entry = sessions.get(sessionHeader);
        // La session d'une autre personne répond comme une session inconnue : rien ne dit qu'elle existe.
        if (!entry || !ownedBy(entry, authContext)) return reply(res, 404, rpcError(-32001, 'Session not found'));
      }
      touch(entry);

      const requests = messages.filter((m) => messageKind(m) === 'request');
      const answers = requests.map((m) => new Promise((resolve) => {
        if (entry.transport.waiting.has(m.id)) {
          resolve(rpcError(ErrorCode.InvalidRequest, 'Duplicate request id', m.id));
          return;
        }
        entry.transport.setRequestAuth(m.id, authContext);
        entry.transport.waiting.set(m.id, resolve);
      }));
      for (const message of messages) entry.transport.onmessage?.(message);
      if (!requests.length) return reply(res, 202);

      let timer;
      const timeout = new Promise((resolve) => {
        timer = setTimeout(() => resolve('timeout'), requestTimeoutMs);
        timer.unref?.();
      });
      entry.inflight += 1;
      const results = await Promise.race([Promise.all(answers), timeout]);
      entry.inflight -= 1;
      clearTimeout(timer);
      touch(entry);
      if (results === 'timeout') {
        for (const m of requests) entry.transport.waiting.delete(m.id);
        return reply(res, 504, rpcError(ErrorCode.RequestTimeout, 'Request timed out'));
      }
      const body = results.map((r, i) => r || rpcError(ErrorCode.ConnectionClosed, 'Connection closed', requests[i].id));
      return reply(res, 200, batch ? body : body[0], initialize ? { 'mcp-session-id': entry.id } : {});
    } catch {
      return reply(res, 500, rpcError(ErrorCode.InternalError, 'Internal server error'));
    }
  }

  handler.closeAll = async () => {
    for (const id of [...sessions.keys()]) await closeSession(id);
  };
  Object.defineProperty(handler, 'sessionCount', { get: () => sessions.size });
  return handler;
}

module.exports = { createInMemoryTransportPair, createStdioServerTransport, createStreamableHttpClientTransport, createStreamableHttpHandler, readServerSentEvents };
