export const LATEST_PROTOCOL_VERSION: '2026-07-28';
export const MODERN_PROTOCOL_VERSIONS: readonly string[];
export const LEGACY_PROTOCOL_VERSIONS: readonly string[];
export const DEFAULT_NEGOTIATED_PROTOCOL_VERSION: '2025-03-26';
export const SUPPORTED_PROTOCOL_VERSIONS: string[];

export const META_KEYS: {
  readonly PROTOCOL_VERSION: 'io.modelcontextprotocol/protocolVersion';
  readonly CLIENT_INFO: 'io.modelcontextprotocol/clientInfo';
  readonly CLIENT_CAPABILITIES: 'io.modelcontextprotocol/clientCapabilities';
  readonly SERVER_INFO: 'io.modelcontextprotocol/serverInfo';
  readonly LOG_LEVEL: 'io.modelcontextprotocol/logLevel';
  readonly SUBSCRIPTION_ID: 'io.modelcontextprotocol/subscriptionId';
  readonly TASKS_EXTENSION: 'io.modelcontextprotocol/tasks';
};

export const ErrorCode: {
  readonly ConnectionClosed: -32000;
  readonly RequestTimeout: -32001;
  readonly HeaderMismatch: -32020;
  readonly MissingRequiredClientCapability: -32021;
  readonly UnsupportedProtocolVersion: -32022;
  readonly ParseError: -32700;
  readonly InvalidRequest: -32600;
  readonly MethodNotFound: -32601;
  readonly InvalidParams: -32602;
  readonly InternalError: -32603;
};

export class McpError extends Error {
  constructor(code: number, message: string, data?: unknown);
  code: number;
  /** The message without the "MCP error <code>: " prefix. */
  rawMessage: string;
  data?: unknown;
  /** Set when an HTTP transport received a non-2xx status. */
  status?: number;
  /** Parsed WWW-Authenticate challenge on 401/403 HTTP responses. */
  wwwAuthenticate?: WwwAuthenticateChallenge | null;
  wwwAuthenticateRaw?: string;
}

export type JsonRpcId = string | number;
export interface JsonRpcRequest { jsonrpc: '2.0'; id: JsonRpcId; method: string; params?: Record<string, any> }
export interface JsonRpcNotification { jsonrpc: '2.0'; method: string; params?: Record<string, any> }
export type JsonRpcMessage = JsonRpcRequest | JsonRpcNotification | { jsonrpc: '2.0'; id: JsonRpcId; result: Record<string, any> } | { jsonrpc: '2.0'; id: JsonRpcId; error: { code: number; message: string; data?: unknown } };
export function messageKind(message: unknown): 'request' | 'notification' | 'response' | 'error' | null;
export function isModernProtocolVersion(version: unknown): boolean;
export function isLegacyProtocolVersion(version: unknown): boolean;
export function isValidTraceparent(value: unknown): boolean;
export function extractTraceContext(meta: unknown): TraceContext | null;
export function encodeHeaderValue(raw: string | number | boolean): string;
export function decodeHeaderValue(header: string): { ok: true; value: string } | { ok: false };

export interface TraceContext {
  traceparent?: string;
  tracestate?: string;
  baggage?: string;
}

export type CacheScope = 'public' | 'private';
export type ResultType = 'complete' | 'input_required' | 'task' | string;

export interface InputRequest {
  method: string;
  params?: Record<string, any>;
}
export type InputRequests = Record<string, InputRequest>;
export type InputResponses = Record<string, Record<string, any>>;

export interface InputRequiredResult {
  resultType: 'input_required';
  inputRequests?: InputRequests;
  requestState?: string;
  _meta?: Record<string, unknown>;
  [key: string]: unknown;
}

export interface DiscoverResult {
  resultType: 'complete';
  supportedVersions: string[];
  capabilities: Record<string, any>;
  instructions?: string;
  ttlMs: number;
  cacheScope: CacheScope;
  _meta?: Record<string, any>;
}

/** Shaped like the official SDK's transports: an SDK transport plugs in as is. */
export interface Transport {
  start(): Promise<void>;
  send(message: JsonRpcMessage, options?: { headers?: Record<string, string>; auth?: { headers: Record<string, string>; partition: string } }): Promise<void>;
  close(): Promise<void>;
  onmessage?: ((message: any) => void) | null;
  onclose?: (() => void) | null;
  onerror?: ((error: Error) => void) | null;
  sessionId?: string;
  isStreamableHttp?: boolean;
  setProtocolVersion?(version: string | undefined): void;
  /** Le jeton d'une requête, tiré une fois, et ce qui range le cache du client (vide pour une seule identité). */
  resolveAuth?(): Promise<{ headers: Record<string, string>; partition: string }>;
}

export interface AuthContext {
  subject?: string;
  audience?: string | string[];
  aud?: string | string[];
  scopes?: string[];
  scope?: string;
  exp?: number;
  expiresAt?: number | Date;
  insufficientScope?: boolean;
  requiredScopes?: string[];
  [key: string]: unknown;
}

export interface RequestExtra {
  signal: AbortSignal;
  requestId: JsonRpcId;
  sessionId?: string;
  protocolVersion?: string | null;
  clientInfo?: { name: string; version: string; [key: string]: unknown } | null;
  clientCapabilities?: Record<string, any> | null;
  meta?: Record<string, unknown> | null;
  traceContext?: TraceContext | null;
  logLevel?: string | null;
  inputResponses?: InputResponses;
  requestState?: string;
  auth?: AuthContext | null;
  sendNotification(notification: { method: string; params?: Record<string, any> }): Promise<void>;
}

export interface RequestOptions {
  timeoutMs?: number;
  signal?: AbortSignal;
  meta?: Record<string, unknown>;
  traceContext?: TraceContext;
  bypassCache?: boolean;
  maxInputRounds?: number;
  onInputRequired?: (inputRequests: InputRequests, context: { method: string; params?: Record<string, any>; requestState?: string; round: number }) => Promise<InputResponses> | InputResponses;
  headers?: Record<string, string>;
}

export function createSession(options: { onRequest: (request: JsonRpcRequest, extra: RequestExtra) => Promise<Record<string, any>>; onNotification?: (notification: JsonRpcNotification) => void; onError?: (error: Error) => void; onClose?: () => void }): {
  connect(transport: Transport): Promise<void>;
  request(method: string, params?: Record<string, any>, options?: RequestOptions & { sendCancelNotification?: boolean }): Promise<any>;
  notify(method: string, params?: Record<string, any>): Promise<void>;
  close(): Promise<void>;
  readonly transport: Transport | null;
};

export interface ToolDefinition {
  name: string;
  description?: string;
  title?: string;
  inputSchema?: Record<string, any>;
  outputSchema?: Record<string, any>;
  annotations?: { title?: string; readOnlyHint?: boolean; destructiveHint?: boolean; idempotentHint?: boolean; openWorldHint?: boolean };
  [key: string]: unknown;
}
export interface ContentPart { type: string; text?: string; data?: string; mimeType?: string; [key: string]: unknown }
export interface CallToolResult {
  content: ContentPart[];
  structuredContent?: Record<string, any>;
  isError?: boolean;
  resultType?: ResultType;
  _meta?: Record<string, any>;
  [key: string]: unknown;
}

export interface McpServerOptions {
  capabilities?: Record<string, any>;
  instructions?: string;
  supportedVersions?: string[];
  legacy?: boolean;
  cache?: { ttlMs?: number; cacheScope?: CacheScope };
  includeServerInfo?: boolean;
}

export interface McpServer {
  setRequestHandler(method: string, handler: (request: JsonRpcRequest, extra: RequestExtra) => Promise<Record<string, any>> | Record<string, any>): McpServer;
  /** A tool: its handler returns an MCP result, an InputRequiredResult, a task result, or a text. */
  tool(definition: ToolDefinition, handler: (args: Record<string, any>, extra: RequestExtra) => Promise<CallToolResult | InputRequiredResult | Record<string, any> | string> | CallToolResult | InputRequiredResult | Record<string, any> | string): McpServer;
  getToolDefinition(name: string): ToolDefinition | null;
  handleStateless(request: JsonRpcRequest, extra?: Partial<RequestExtra> & { forceModern?: boolean }): Promise<Record<string, any>>;
  connect(transport: Transport): Promise<void>;
  close(): Promise<void>;
  getClientVersion(): { name: string; version: string } | null;
  getClientCapabilities(): Record<string, any> | null;
  readonly supportedVersions: string[];
  readonly protocolVersion: string | null;
  oninitialized: (() => void) | null;
  onerror: ((error: Error) => void) | null;
  onclose: (() => void) | null;
}
export function createMcpServer(info: { name: string; version: string; title?: string }, options?: McpServerOptions): McpServer;
export function checkArguments(schema: Record<string, any> | undefined, args: unknown): string | null;

export interface McpClientOptions {
  capabilities?: Record<string, any>;
  timeoutMs?: number;
  protocolVersion?: string;
  legacy?: boolean;
  probeTimeoutMs?: number;
  maxInputRounds?: number;
  onInputRequired?: (inputRequests: InputRequests, context: { method: string; params?: Record<string, any>; requestState?: string; round: number }) => Promise<InputResponses> | InputResponses;
  includeClientInfo?: boolean;
  traceContext?: TraceContext;
  cache?: boolean;
}

export interface McpClient {
  connect(transport: Transport, options?: { timeoutMs?: number }): Promise<void>;
  discover(options?: RequestOptions): Promise<DiscoverResult>;
  listTools(params?: { cursor?: string }, options?: RequestOptions): Promise<{ tools: ToolDefinition[]; nextCursor?: string; ttlMs?: number; cacheScope?: CacheScope }>;
  listAllTools(options?: RequestOptions & { maxPages?: number }): Promise<ToolDefinition[]>;
  callTool(params: { name: string; arguments?: Record<string, any> }, options?: RequestOptions): Promise<CallToolResult>;
  getTask(taskId: string, options?: RequestOptions): Promise<Record<string, any>>;
  updateTask(taskId: string, inputResponses: InputResponses, options?: RequestOptions): Promise<Record<string, any>>;
  cancelTask(taskId: string, options?: RequestOptions): Promise<Record<string, any>>;
  ping(options?: RequestOptions): Promise<Record<string, never>>;
  request(method: string, params?: Record<string, any>, options?: RequestOptions): Promise<any>;
  clearCache(): void;
  close(): Promise<void>;
  getServerVersion(): { name: string; version: string; [key: string]: unknown } | null;
  getServerCapabilities(): Record<string, any> | null;
  getInstructions(): string | null;
  getSupportedVersions(): string[] | null;
  readonly protocolVersion: string | null;
  onerror: ((error: Error) => void) | null;
  onclose: (() => void) | null;
}
export function createMcpClient(info?: { name: string; version: string }, options?: McpClientOptions): McpClient;

export interface HttpAuthConfig {
  verifyToken: (token: string, req: import('node:http').IncomingMessage) => Promise<AuthContext | null | false> | AuthContext | null | false;
  resource: string;
  authorizationServers: string[];
  scopesSupported?: string[];
  requiredScopes?: string[];
  audience?: string | string[];
  resourceMetadataUrl?: string;
  metadata?: Record<string, unknown>;
}

export interface WwwAuthenticateChallenge {
  scheme: 'Bearer';
  params: Record<string, string>;
  resourceMetadata?: string;
  scope?: string;
  error?: string;
  errorDescription?: string;
}

export interface ProtectedResourceMetadata {
  resource: string;
  authorization_servers: string[];
  bearer_methods_supported?: string[];
  scopes_supported?: string[];
  [key: string]: unknown;
}

export interface AuthorizationServerMetadata {
  issuer: string;
  authorization_endpoint?: string;
  token_endpoint?: string;
  code_challenge_methods_supported: string[];
  authorization_response_iss_parameter_supported?: boolean;
  [key: string]: unknown;
}

export function canonicalResourceUri(url: string): string;
export function protectedResourceMetadataPath(resourceUrl: string): string;
export function createProtectedResourceMetadata(config: Omit<HttpAuthConfig, 'verifyToken'>): ProtectedResourceMetadata;
export function formatWwwAuthenticate(options?: { resourceMetadata?: string; scope?: string; error?: string; errorDescription?: string }): string;
export function parseWwwAuthenticate(header: string): WwwAuthenticateChallenge | null;
export function discoverProtectedResourceMetadata(serverUrl: string, options?: { wwwAuthenticate?: string; resourceMetadataUrl?: string; fetch?: typeof fetch; timeoutMs?: number; maxBytes?: number }): Promise<ProtectedResourceMetadata>;
export function discoverAuthorizationServerMetadata(issuerUrl: string, options?: { fetch?: typeof fetch; timeoutMs?: number; maxBytes?: number }): Promise<AuthorizationServerMetadata>;
export function createPkceChallenge(): { codeVerifier: string; codeChallenge: string; codeChallengeMethod: 'S256' };
export function buildAuthorizationUrl(options: { authorizationEndpoint: string; clientId: string; redirectUri: string; resource: string; codeChallenge: string; state: string; scope?: string | string[] }): string;
export function validateAuthorizationResponse(responseParams: Record<string, string> | URLSearchParams | string, options: { expectedState: string; expectedIssuer: string; issParameterSupported?: boolean }): { code: string; state: string; iss?: string };

export function createInMemoryTransportPair(): [Transport, Transport];
export function createStdioServerTransport(options?: { stdin?: NodeJS.ReadableStream; stdout?: NodeJS.WritableStream; maxMessageBytes?: number }): Transport;
export function createStreamableHttpClientTransport(url: string | URL, options?: { headers?: Record<string, string>; token?: string | (() => Promise<string | null | undefined> | string | null | undefined); fetch?: typeof fetch; maxMessageBytes?: number; maxStreamBytes?: number }): Transport & { readonly sessionId: string | undefined };
export interface StreamableHttpHandler {
  (req: import('node:http').IncomingMessage & { body?: unknown }, res: import('node:http').ServerResponse): Promise<void>;
  closeAll(): Promise<void>;
  readonly sessionCount: number;
}
export function createStreamableHttpHandler(options: { createServer: () => McpServer; allowedOrigins?: string[]; maxBodyBytes?: number; maxSessions?: number; /** Sessions one client may hold (default: a tenth of maxSessions). Opening one more closes its oldest idle session. */ maxSessionsPerClient?: number; /** What tells clients apart (default: req.ip, else the connection address). Give it behind a proxy. */ clientKey?: (req: any) => string | undefined; sessionIdleMs?: number; requestTimeoutMs?: number; auth?: HttpAuthConfig; supportedVersions?: string[]; legacy?: boolean }): StreamableHttpHandler;
export function readServerSentEvents(body: ReadableStream<Uint8Array>, options?: { maxEventBytes?: number; maxStreamBytes?: number }): AsyncGenerator<{ event: string; data: string; id?: string }>;
