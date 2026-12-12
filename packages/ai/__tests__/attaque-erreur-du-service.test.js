// Revue 4.1.0 : un service d'IA (ou un relais devant lui) choisit le texte de ses erreurs. Ce texte n'entre pas dans le
// message d'erreur du pack : seul un code court de la forme d'un identifiant y figure. Sinon la clé envoyée, renvoyée
// en écho par le service, se retrouve dans les journaux de l'application. Vrai serveur HTTP sur 127.0.0.1.
const http = require('node:http');
const util = require('node:util');
const { createAnthropicProvider, createResponsesProvider } = require('../src');

const CLE = ['sk', 'ant', 'api03', 'A1b2C3d4E5f6G7h8I9j0A1b2C3d4E5f6G7h8I9j0'].join('-');
let serveur;
let repondre;

beforeAll(async () => {
  serveur = http.createServer((req, res) => {
    req.resume();
    req.on('end', () => repondre(req, res));
  });
  await new Promise((resolve) => serveur.listen(0, '127.0.0.1', resolve));
});
afterAll(async () => {
  serveur.closeAllConnections();
  await new Promise((resolve) => serveur.close(resolve));
});

const base = () => 'http://127.0.0.1:' + serveur.address().port;
const echo = (req) => String(req.headers['x-api-key'] || req.headers.authorization || '');
const FORMATS = [
  ['Anthropic Messages', () => createAnthropicProvider({ url: base() + '/v1/messages', fetch: globalThis.fetch, getKey: () => CLE, models: [{ id: 'm' }] })],
  ['OpenAI Responses', () => createResponsesProvider({ id: 'r', url: base() + '/v1/responses', fetch: globalThis.fetch, getKey: () => CLE, models: [{ id: 'm' }] })]
];
const json = (res, corps) => { res.writeHead(200, { 'content-type': 'application/json' }); res.end(JSON.stringify(corps)); };
const flux = (res, evenements) => { res.writeHead(200, { 'content-type': 'text/event-stream' }); res.end(evenements.map((e) => `event: ${e.type}\ndata: ${JSON.stringify(e)}\n\n`).join('')); };
const echec = (provider, ctx = {}) => provider.call('Bonjour', ctx, { id: 'm' }).then(() => { throw new Error('aurait dû échouer'); }, (error) => error);
const toutLeTexte = (error) => util.inspect(error, { depth: 8, showHidden: true }) + JSON.stringify(error, Object.getOwnPropertyNames(error));

describe.each(FORMATS)('%s : le texte d’erreur du service', (_nom, creer) => {
  test('une clé renvoyée en écho dans le corps d’une erreur n’entre pas dans le message', async () => {
    repondre = (req, res) => json(res, { type: 'error', status: 'failed', error: { type: echo(req), code: echo(req), message: echo(req) } });
    const error = await echec(creer());
    expect(error.code).toBe('AI_SERVICE_ERROR');
    expect(toutLeTexte(error)).not.toContain(CLE.slice(0, 20));
  });

  test('ni dans une erreur envoyée en flux', async () => {
    repondre = (req, res) => flux(res, [
      { type: 'error', error: { type: echo(req), code: echo(req), message: echo(req) } },
      { type: 'response.failed', response: { error: { code: echo(req), message: echo(req) } } }
    ]);
    const error = await echec(creer(), { onText: () => {} });
    expect(error.code).toBe('AI_SERVICE_ERROR');
    expect(toutLeTexte(error)).not.toContain(CLE.slice(0, 20));
  });

  test.each(['ligne 1\nligne 2', 'x'.repeat(200), 'avec espace', '<script>', 'Clé : abc', '', 'Rate_Limit', 'sk-proj-abcdef', 'a.b', '_x', 'x_'])('un code qui n’a pas la forme d’un identifiant (%j) est tu', async (code) => {
    repondre = (_req, res) => json(res, { type: 'error', status: 'failed', error: { type: code, code } });
    const error = await echec(creer());
    expect(error.message).toBe('The AI service reported an error.');
  });

  test('un code court de la forme d’un identifiant reste dit, et règle toujours le statut', async () => {
    repondre = (_req, res) => json(res, { type: 'error', status: 'failed', error: { type: 'rate_limit_error', code: 'rate_limit_exceeded' } });
    const error = await echec(creer());
    expect(error.message).toMatch(/^The AI service reported an error \(rate_limit_(error|exceeded)\)\.$/);
    expect(error.statusCode ?? error.status).toBe(429);
  });
});
