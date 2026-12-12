// Aide des essais d'attaque OAuth (revue 4.1.0) : un vrai serveur Express écoute sur 127.0.0.1, les requêtes passent
// par le réseau local (fetch), le magasin est celui du pack.
const http = require('node:http');
const { randomBytes } = require('node:crypto');
const { URLSearchParams } = require('node:url');
const express = require('../../../saas-kit/node_modules/express');
const mcp = require('../../../mcp/src');
const { createOAuthAuthorizationServer, createMemoryOAuthStore } = require('../../src');

const clientId = 'https://client.example.test/oauth.json';
const redirectUri = 'http://127.0.0.1:41230/retour';
const identities = {
  alice: { subject: 'alice', sessionId: 'session-alice' },
  bob: { subject: 'bob', sessionId: 'session-bob' }
};
const ouverts = [];

async function monter({ store = createMemoryOAuthStore(), options = {}, client = { clientId, redirectUris: [redirectUri] } } = {}) {
  const app = express();
  const server = http.createServer(app);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  ouverts.push(server);
  const base = 'http://127.0.0.1:' + server.address().port;
  const issuer = base + '/oauth';
  const resource = base + '/api/mcp';
  const vues = [];
  const oauth = createOAuthAuthorizationServer({
    issuer, resources: { [resource]: ['mcp'] }, secret: randomBytes(32), store, rateLimit: 10_000,
    readClient: async () => client,
    identify: (req) => identities[req.get('x-session')],
    renderConsent: (_req, res, view) => { vues.push(view); return res.json(view); },
    ...options
  });
  oauth.mount(app, express);
  app.use((error, _req, res, _next) => res.status(500).json({ panne: String(error?.message) }));
  const pkce = mcp.createPkceChallenge();
  const get = (url, session) => globalThis.fetch(url, { headers: { 'x-session': session }, redirect: 'manual' });
  const post = (url, fields, session) => globalThis.fetch(url, {
    method: 'POST', redirect: 'manual',
    headers: { ...(session ? { 'x-session': session } : {}), 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams(fields).toString()
  });
  const authUrl = (changes = {}) => {
    const url = new URL(issuer + '/authorize');
    const fields = {
      response_type: 'code', client_id: clientId, redirect_uri: redirectUri, state: 'etat', resource, scope: 'mcp',
      code_challenge: pkce.codeChallenge, code_challenge_method: 'S256', ...changes
    };
    for (const [name, value] of Object.entries(fields)) url.searchParams.set(name, value);
    return url.toString();
  };
  const demander = (session, changes) => get(authUrl(changes), session);
  const jetons = async (session) => {
    const view = await (await demander(session)).json();
    const decision = await post(issuer + '/authorize', { request_id: view.requestId, csrf_token: view.csrfToken, decision: 'allow' }, session);
    const code = new URL(decision.headers.get('location')).searchParams.get('code');
    const reponse = await post(issuer + '/token', {
      grant_type: 'authorization_code', client_id: clientId, code, redirect_uri: redirectUri, code_verifier: pkce.codeVerifier, resource
    });
    return reponse.json();
  };
  const rafraichir = (refreshToken) => post(issuer + '/token', { grant_type: 'refresh_token', client_id: clientId, refresh_token: refreshToken, resource });
  const revoquer = (token) => post(issuer + '/revoke', { client_id: clientId, token });
  const actives = async (session) => (await (await get(issuer + '/grants', session)).json()).grants;
  return { oauth, issuer, resource, vues, get, post, demander, jetons, rafraichir, revoquer, actives, verifier: oauth.verifyToken(resource, { requiredScopes: ['mcp'] }) };
}

/** À appeler après chaque essai : ferme les serveurs ouverts par monter(). */
async function fermer() {
  for (const server of ouverts.splice(0)) {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  }
}

module.exports = { monter, fermer, clientId, redirectUri };
