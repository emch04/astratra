// La garde SSRF du fetch par défaut de la partie OIDC. Le DNS et https.request sont remplacés : on observe ce qui
// partirait sur le réseau, sans rien envoyer.
const { PassThrough } = require('node:stream');
const { EventEmitter } = require('node:events');
const { URLSearchParams } = require('node:url');
const { creerFetchGarde, CODES } = require('../src');

const PUBLIQUE = '93.184.215.14';

/** Un faux https.request : appelle le lookup fourni (comme le ferait Node) puis répond. */
function fausseRequete({ statut = 200, corps = '{"ok":true}', entetes = { 'content-type': 'application/json' }, appels = [] } = {}) {
  return (options, rappel) => {
    const req = new EventEmitter();
    req.destroy = () => {};
    req.end = (envoye) => {
      options.lookup(options.hostname, { all: false }, (erreur, adresse) => {
        appels.push({ options, adresse, envoye: envoye ? envoye.toString() : null, erreur });
        if (erreur) return req.emit('error', erreur);
        const res = new PassThrough();
        res.statusCode = statut;
        res.headers = entetes;
        rappel(res);
        res.end(corps);
      });
    };
    return req;
  };
}

const dnsVers = (...adresses) => (_nom, _o, cb) => cb(null, adresses.map((address) => ({ address, family: address.includes(':') ? 6 : 4 })));
const refuse = (promesse) => expect(promesse).rejects.toMatchObject({ name: 'ErreurSso', code: CODES.RESEAU_REFUSE });

describe('fetch gardé', () => {
  test('une adresse https publique passe, vers l\'adresse résolue et vérifiée, avec SNI', async () => {
    const appels = [];
    const f = creerFetchGarde({ resoudre: dnsVers(PUBLIQUE), requete: fausseRequete({ appels }) });
    const reponse = await f('https://idp.example.test/.well-known/openid-configuration', { headers: { accept: 'application/json' } });
    expect(reponse.status).toBe(200);
    expect(await reponse.json()).toEqual({ ok: true });
    expect(appels[0].adresse).toBe(PUBLIQUE);
    expect(appels[0].options.servername).toBe('idp.example.test');
    expect(appels[0].options.agent).toBe(false);
  });

  test('POST avec un corps URLSearchParams (échange du code)', async () => {
    const appels = [];
    const f = creerFetchGarde({ resoudre: dnsVers(PUBLIQUE), requete: fausseRequete({ appels }) });
    await f(new URL('https://idp.example.test/token'), { method: 'POST', body: new URLSearchParams({ code: 'abc' }), headers: new globalThis.Headers({ 'content-type': 'application/x-www-form-urlencoded' }) });
    expect(appels[0].envoye).toBe('code=abc');
    expect(appels[0].options.headers['content-length']).toBe('8');
  });

  test.each([
    ['http', 'http://idp.example.test/'],
    ['identifiants dans l\'adresse', 'https://a:b@idp.example.test/'],
    ['port non permis', 'https://idp.example.test:8443/'],
    ['boucle locale', 'https://127.0.0.1/'],
    ['localhost', 'https://localhost/'],
    ['métadonnées du nuage', 'https://169.254.169.254/latest/meta-data/'],
    ['réseau privé', 'https://10.0.0.1/'],
    ['IPv6 locale', 'https://[::1]/'],
    ['IPv4 mappée en IPv6', 'https://[::ffff:10.0.0.1]/'],
    ['nom interne', 'https://idp.internal/'],
    ['nom sans point', 'https://intranet/']
  ])('refusé sans requête : %s', async (_nom, adresse) => {
    const appels = [];
    const f = creerFetchGarde({ resoudre: dnsVers(PUBLIQUE), requete: fausseRequete({ appels }) });
    await refuse(f(adresse));
    expect(appels).toHaveLength(0);
  });

  test('un nom public qui se résout vers une adresse privée est refusé', async () => {
    const f = creerFetchGarde({ resoudre: dnsVers('10.1.2.3'), requete: fausseRequete() });
    await refuse(f('https://idp.example.test/'));
  });

  test('DNS rebinding : une seule adresse privée parmi les réponses suffit à refuser', async () => {
    const f = creerFetchGarde({ resoudre: dnsVers(PUBLIQUE, '127.0.0.1'), requete: fausseRequete() });
    await refuse(f('https://idp.example.test/'));
  });

  test('une redirection n\'est pas suivie : la réponse 302 est rendue telle quelle', async () => {
    const appels = [];
    const f = creerFetchGarde({ resoudre: dnsVers(PUBLIQUE), requete: fausseRequete({ statut: 302, corps: '', entetes: { location: 'http://169.254.169.254/' }, appels }) });
    const reponse = await f('https://idp.example.test/');
    expect(reponse.status).toBe(302);
    expect(appels).toHaveLength(1);
  });

  test('une réponse trop grande est coupée et refusée', async () => {
    const f = creerFetchGarde({ octetsMax: 1000, resoudre: dnsVers(PUBLIQUE), requete: fausseRequete({ corps: 'x'.repeat(5000) }) });
    await refuse(f('https://idp.example.test/'));
  });

  test('méthode autre que GET ou POST refusée', async () => {
    const f = creerFetchGarde({ resoudre: dnsVers(PUBLIQUE), requete: fausseRequete() });
    await refuse(f('https://idp.example.test/', { method: 'DELETE' }));
  });
});
