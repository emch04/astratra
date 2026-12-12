# @astratra/mcp

Le Model Context Protocol (**norme 2026-07-28**, rétrocompatible jusqu'à **2025-11-25** et **2024-10-07**) sans dépendance : un **client** pour brancher une IA sur un serveur MCP, un **serveur** pour offrir des outils à une IA, les transports **stdio** et **Streamable HTTP**, et la prise en charge d'**OAuth 2.1** côté HTTP (RFC 9728, RFC 8414, RFC 7636 PKCE, RFC 8707, RFC 9207).

## Protocole 2026-07-28 et compatibilité

- **Sans état par défaut** : en 2026-07-28, plus d'`initialize`, plus de session ni d'en-tête `Mcp-Session-Id`. Chaque requête porte sa version et ses capacités dans `params._meta` (`io.modelcontextprotocol/protocolVersion`, `io.modelcontextprotocol/clientCapabilities`, `io.modelcontextprotocol/clientInfo`), et chaque réponse porte `resultType` (`"complete"`, `"input_required"` ou `"task"`) et `_meta["io.modelcontextprotocol/serverInfo"]`.
- **Découverte (`server/discover`)** : implémentée automatiquement par tout serveur ; utilisée par le client pour découvrir versions, capacités, instructions et paramètres de cache (`ttlMs`, `cacheScope`).
- **Négociation dans les deux sens** :
  - un serveur double ère (par défaut) répond sans état aux clients 2026-07-28 et accepte toujours la poignée de main `initialize` + sessions pour les clients 2025-11-25 à 2024-10-07 (`legacy: false` ou `supportedVersions: ['2026-07-28']` impose le mode 2026-07-28 seul) ;
  - un client double ère (par défaut) sonde `server/discover` en 2026-07-28 et se replie automatiquement sur `initialize` (2025-11-25) face à un serveur plus ancien (`protocolVersion: '2025-11-25'` force l'ancien mode ; `legacy: false` refuse le repli).
- **Allers-retours (MRTR / `input_required`)** : les demandes du serveur vers le client (élicitation, ou les fonctions dépréciées Roots / Sampling) passent par `resultType: "input_required"` (`inputRequests`, `requestState`), puis réessai du client avec un nouvel identifiant JSON-RPC, `inputResponses` et `requestState` renvoyé tel quel. Le serveur vérifie que le client a déclaré la capacité demandée (`-32021`) ; le client borne le nombre de tours (`maxInputRounds`, 5 par défaut).
- **Cache, OpenTelemetry et tâches** : indices `ttlMs` et `cacheScope` (`"public"` ou `"private"`) sur les listes et lectures, mis en cache côté client et invalidés par les notifications de changement ; propagation W3C (`traceparent`, `tracestate`, `baggage`) dans `_meta` ; prise en charge de l'extension `io.modelcontextprotocol/tasks` (`resultType: "task"`, `getTask`, `updateTask`, `cancelTask`).

## Un serveur d'outils

```js
const { createMcpServer, createStdioServerTransport } = require('@astratra/mcp');

const server = createMcpServer(
  { name: 'mes-outils', version: '1.0.0' },
  { instructions: 'Outils de la boutique.', cache: { ttlMs: 60_000, cacheScope: 'public' } },
).tool({
  name: 'stock',
  description: 'Le stock d’un produit',
  inputSchema: { type: 'object', properties: { sku: { type: 'string' } }, required: ['sku'], additionalProperties: false },
  annotations: { readOnlyHint: true },
}, async ({ sku }, { signal, auth, traceContext }) => JSON.stringify(await lireStock(sku, { signal, auth, traceContext })));

await server.connect(createStdioServerTransport());   // un éditeur ou un assistant lance ce fichier
```

Le texte rendu devient un résultat `{ resultType: 'complete', content: [{ type: 'text', text }] }` (sans `resultType` en mode 2025-11-25) ; un objet (`{ content }`, `{ resultType: 'input_required', ... }` ou `{ resultType: 'task', ... }`) est rendu tel quel. Les arguments sont vérifiés contre le schéma avant l'appel (objet, `required`, type et `enum` des propriétés) ; un argument hors du schéma est retiré quand `additionalProperties` vaut `false`. Une exception de l'outil revient en résultat `isError` avec un message générique : jamais le message de l'exception.

Pour une autre méthode : `server.setRequestHandler('resources/list', async (request, extra) => ({ … }))`. Une `McpError(code, message, data)` garde son code et son message ; toute autre exception devient « Internal error ».

## En HTTP (Streamable HTTP et OAuth 2.1)

```js
const http = require('node:http');
const { createStreamableHttpHandler } = require('@astratra/mcp');

const handler = createStreamableHttpHandler({
  createServer: () => creerMonServeur(),
  allowedOrigins: ['https://app.exemple.fr'],     // pages web permises (aucune par défaut)
  auth: {
    resource: 'https://mcp.exemple.fr/mcp',
    authorizationServers: ['https://auth.exemple.fr'],
    scopesSupported: ['outils:lire'],
    requiredScopes: ['outils:lire'],
    verifyToken: async (token, req) => verifierJeton(token, req), // ex. via @astratra/security
  },
});
http.createServer(handler).listen(3001);
```

- **Sans état en 2026-07-28** : aucune session n'est créée (`sessionCount` reste à 0), aucun en-tête `Mcp-Session-Id` n'est émis, la reprise SSE par `Last-Event-ID` est retirée. Les en-têtes miroirs `MCP-Protocol-Version`, `Mcp-Method`, `Mcp-Name` et `Mcp-Param-*` (`x-mcp-header`, y compris l'encodage `=?base64?...?=`) sont contrôlés face au corps JSON (`400` + `-32020 HeaderMismatch` en cas d'écart). Une version inconnue répond `400` + `-32022 UnsupportedProtocolVersion` ; une méthode inconnue répond `404` + `-32601`.
- **Autorisation OAuth 2.1 (RFC 9728)** : quand `auth` est donné, le gestionnaire publie les métadonnées de ressource protégée sur `GET /.well-known/oauth-protected-resource<chemin>` (et repli à la racine), vérifie le jeton porteur via `verifyToken`, contrôle l'expiration (`exp` / `expiresAt`), l'audience (`audience` / `aud` face à `auth.audience ?? auth.resource`) et les portées (`requiredScopes`). Sans jeton valide : `401 Unauthorized` avec `WWW-Authenticate: Bearer resource_metadata="…"`. Portée insuffisante : `403 Forbidden` avec `error="insufficient_scope"`. La vérification cryptographique du jeton reste toujours chez l'appelant.
- **L'en-tête Origin est vérifié** sur toutes les routes (y compris `server/discover` et `/.well-known/oauth-protected-resource`) : une page web non listée dans `allowedOrigins` reçoit `403`.
- **Limites conservées** : corps de 4 Mio au plus (`413`), délai par requête de 5 minutes par défaut (`504`), lots JSON-RPC refusés en 2026-07-28 (plafonnés à 100 messages en 2025-11-25) ; pour les sessions 2025-11-25, plafond global (`maxSessions`, 1 000) et part par client (`maxSessionsPerClient`, 100 par défaut, agrégation IPv6 en `/56` ou `clientKey`).

## Un client

```js
const {
  createMcpClient,
  createStreamableHttpClientTransport,
  discoverProtectedResourceMetadata,
  discoverAuthorizationServerMetadata,
  createPkceChallenge,
  buildAuthorizationUrl,
  validateAuthorizationResponse,
} = require('@astratra/mcp');

const client = createMcpClient(
  { name: 'mon-app', version: '1.0.0' },
  {
    capabilities: { elicitation: { form: {} } },
    onInputRequired: async (inputRequests) => repondreAuxDemandes(inputRequests),
  },
);
await client.connect(createStreamableHttpClientTransport('https://mcp.exemple.fr/mcp', {
  token: async () => obtenirJeton(),
}));

const outils = await client.listAllTools();
const resultat = await client.callTool({ name: 'stock', arguments: { sku: 'A12' } }, { timeoutMs: 20_000, signal });
await client.close();
```

- L'adresse doit être en `https://` (`http://` seulement vers la machine), sans identifiants ; aucune redirection n'est suivie.
- Réponse plafonnée à 4 Mio, flux SSE à 16 Mio ; un flux qui casse fait échouer sa requête aussitôt.
- `listAllTools` s'arrête si un serveur renvoie deux fois le même curseur ; sur Streamable HTTP, tout outil portant une annotation `x-mcp-header` invalide est écarté de `tools/list`.
- **Ce qu'un serveur ne fait pas faire au client** : une demande d'entrée (`input_required`) n'arrive à `onInputRequired` que si le client a annoncé la capacité (`elicitation`, avec `url` pour une adresse à ouvrir, `sampling`, `roots`) ; sinon la requête échoue (`InvalidRequest`). Le cache (`ttlMs`) est rangé par jeton quand `token` est une fonction : la réponse faite pour une personne ne sert jamais à une autre. `discoverProtectedResourceMetadata` ne lit une adresse `resource_metadata` reçue du serveur que sur l'origine de ce serveur, et refuse un document dont `resource` ne couvre pas le serveur (même origine, même chemin ou chemin parent).
- **Aides OAuth 2.1 sans dépendance** : `discoverProtectedResourceMetadata` (RFC 9728, depuis `WWW-Authenticate` ou `/.well-known/oauth-protected-resource`), `discoverAuthorizationServerMetadata` (RFC 8414 et OIDC Discovery 1.0 avec contrôle strict d'`issuer` et exigence PKCE `S256`), `createPkceChallenge` (RFC 7636), `canonicalResourceUri` et `buildAuthorizationUrl` (RFC 8707 + Client ID Metadata Documents), `validateAuthorizationResponse` (RFC 9207 §2.4, comparaison stricte de `iss` et vérification de `state` en temps constant).

## Avec le SDK officiel

Les transports gardent la forme de ceux du SDK (`start`, `send`, `close`, `onmessage`…). Les essais d'interopérabilité directe avec le SDK se lancent avec `MCP_SDK_PROJECT=/chemin/vers/un/projet` qui l'a installé.

## Tests

```bash
pnpm --filter @astratra/mcp test
pnpm --filter @astratra/mcp run verify:mutations   # 34 mutations
```

Les réponses 2025-11-25 restent comparées au SDK 1.32.2 enregistré (`scripts/record-sdk-reference.cjs`), et les exigences 2026-07-28 ainsi que les scénarios d'attaque sont couverts par `__tests__/mcp-2026-07-28.test.js` et `__tests__/attaque-2026-07-28.test.js`.
