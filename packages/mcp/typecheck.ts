import http from 'node:http';
import {
  createMcpServer,
  createMcpClient,
  createStreamableHttpClientTransport,
  createStreamableHttpHandler,
  createStdioServerTransport,
  createInMemoryTransportPair,
  discoverProtectedResourceMetadata,
  discoverAuthorizationServerMetadata,
  createPkceChallenge,
  buildAuthorizationUrl,
  validateAuthorizationResponse,
  canonicalResourceUri,
  McpError,
  ErrorCode,
  LATEST_PROTOCOL_VERSION,
  type CallToolResult,
  type DiscoverResult,
} from './src/index';

async function exercise(): Promise<void> {
  const version: '2026-07-28' = LATEST_PROTOCOL_VERSION;
  const server = createMcpServer({ name: 'outils', version: '1.1.0' }, { instructions: 'Lis-moi.', cache: { ttlMs: 60_000, cacheScope: 'public' } })
    .tool({ name: 'addition', description: 'Additionne', inputSchema: { type: 'object', properties: { a: { type: 'number' }, b: { type: 'number' } }, required: ['a', 'b'] }, annotations: { readOnlyHint: true } }, async ({ a, b }) => String(a + b));
  await server.connect(createStdioServerTransport());
  const handler = createStreamableHttpHandler({
    createServer: () => createMcpServer({ name: 'h', version: '1' }),
    allowedOrigins: ['https://app.example'],
    auth: {
      resource: 'https://mcp.example/mcp',
      authorizationServers: ['https://auth.example'],
      verifyToken: async () => ({ subject: 'u', audience: 'https://mcp.example/mcp', scopes: ['tools:read'] }),
    },
  });
  http.createServer(handler);
  const client = createMcpClient({ name: 'c', version: '1' }, {
    timeoutMs: 10_000,
    maxInputRounds: 3,
    onInputRequired: async () => ({ ok: { action: 'accept' } }),
  });
  await client.connect(createStreamableHttpClientTransport('https://mcp.example/mcp', { token: async () => 'jeton' }));
  const discovered: DiscoverResult = await client.discover();
  const tools = await client.listAllTools();
  const result: CallToolResult = await client.callTool({ name: tools[0].name, arguments: {} }, { signal: AbortSignal.timeout(5000) });
  const [a, b] = createInMemoryTransportPair();
  const pkce = createPkceChallenge();
  const authUrl = buildAuthorizationUrl({
    authorizationEndpoint: 'https://auth.example/authorize',
    clientId: 'https://client.example/meta.json',
    redirectUri: 'https://client.example/cb',
    resource: canonicalResourceUri('https://mcp.example/mcp/'),
    codeChallenge: pkce.codeChallenge,
    state: 's',
  });
  const cb = validateAuthorizationResponse({ code: 'c', state: 's', iss: 'https://auth.example' }, { expectedState: 's', expectedIssuer: 'https://auth.example', issParameterSupported: true });
  void [version, discovered.ttlMs, result.isError, a, b, client.getInstructions(), handler.sessionCount, new McpError(ErrorCode.UnsupportedProtocolVersion, 'x').rawMessage, discoverProtectedResourceMetadata, discoverAuthorizationServerMetadata, authUrl, cb.code];
}

void exercise;
