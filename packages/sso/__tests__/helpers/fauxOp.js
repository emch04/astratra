// Un faux fournisseur OpenID pour les essais : un vrai serveur HTTP sur 127.0.0.1 (découverte, JWKS, échange du
// code), des id_token signés par jose. Chaque champ de l'id_token peut être faussé pour un essai d'attaque.
// La preuve contre un vrai fournisseur est dans keycloak.reel.test.js.
const http = require('node:http');
const { createHash, randomBytes } = require('node:crypto');
const { URLSearchParams } = require('node:url');

async function monterFauxOp({ issParametre = false } = {}) {
  const jose = await import('jose');
  const cle = await jose.generateKeyPair('RS256', { extractable: true });
  const cleEtrangere = await jose.generateKeyPair('RS256', { extractable: true });
  const jwk = { ...(await jose.exportJWK(cle.publicKey)), kid: 'cle-1', alg: 'RS256', use: 'sig' };
  const codes = new Map();
  const requetes = [];
  let base;
  const reglages = { faux: {} };

  const serveur = http.createServer(async (req, res) => {
    const url = new URL(req.url, base);
    requetes.push(`${req.method} ${url.pathname}`);
    const json = (statut, corps) => {
      res.writeHead(statut, { 'content-type': 'application/json', 'cache-control': 'no-store' });
      res.end(JSON.stringify(corps));
    };
    if (url.pathname === '/.well-known/openid-configuration') {
      return json(200, {
        issuer: base,
        authorization_endpoint: `${base}/authorize`,
        token_endpoint: `${base}/token`,
        jwks_uri: `${base}/jwks`,
        response_types_supported: ['code'],
        subject_types_supported: ['public'],
        id_token_signing_alg_values_supported: ['RS256'],
        code_challenge_methods_supported: ['S256'],
        token_endpoint_auth_methods_supported: ['client_secret_basic', 'client_secret_post'],
        ...(issParametre ? { authorization_response_iss_parameter_supported: true } : {})
      });
    }
    if (url.pathname === '/jwks') return json(200, { keys: [jwk] });
    if (url.pathname === '/token' && req.method === 'POST') {
      let corps = '';
      for await (const morceau of req) corps += morceau;
      const p = new URLSearchParams(corps);
      const auth = Buffer.from(String(req.headers.authorization || '').replace(/^Basic /, ''), 'base64').toString();
      const [id, secret] = auth.split(':').map(decodeURIComponent);
      if (id !== reglages.clientId || secret !== reglages.secret) return json(401, { error: 'invalid_client' });
      const demande = codes.get(p.get('code'));
      codes.delete(p.get('code'));
      if (!demande) return json(400, { error: 'invalid_grant' });
      const attendu = createHash('sha256').update(p.get('code_verifier') || '').digest('base64url');
      if (attendu !== demande.challenge || p.get('redirect_uri') !== demande.redirectUri) return json(400, { error: 'invalid_grant' });
      const f = reglages.faux;
      const maintenant = Math.floor(Date.now() / 1000);
      const choisir = (nom, defaut) => (Object.hasOwn(f, nom) ? f[nom] : defaut);
      const revendications = {
        iss: choisir('iss', base), aud: choisir('aud', reglages.clientId), sub: choisir('sub', 'utilisateur-42'),
        email: 'alice@example.test', email_verified: true,
        nonce: choisir('nonce', demande.nonce), iat: choisir('iat', maintenant), exp: choisir('exp', maintenant + 300)
      };
      for (const [nom, valeur] of Object.entries(revendications)) if (valeur === null) delete revendications[nom];
      let idToken;
      if (f.alg === 'none') {
        idToken = `${Buffer.from(JSON.stringify({ alg: 'none' })).toString('base64url')}.${Buffer.from(JSON.stringify(revendications)).toString('base64url')}.`;
      } else {
        idToken = await new jose.SignJWT(revendications)
          .setProtectedHeader({ alg: 'RS256', kid: 'cle-1' })
          .sign(f.cleEtrangere ? cleEtrangere.privateKey : cle.privateKey);
      }
      return json(200, { access_token: 'jeton-acces', token_type: 'Bearer', expires_in: 300, id_token: idToken });
    }
    return json(404, { error: 'introuvable' });
  });
  await new Promise((r) => serveur.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${serveur.address().port}`;

  /** Ce que ferait le fournisseur après la connexion de la personne : un code lié au challenge, au nonce et au retour. */
  function autoriser(urlAutorisation, { etat } = {}) {
    const u = new URL(urlAutorisation);
    if (u.searchParams.get('code_challenge_method') !== 'S256') throw new Error('PKCE S256 attendu');
    const code = randomBytes(16).toString('base64url');
    codes.set(code, {
      challenge: u.searchParams.get('code_challenge'),
      nonce: u.searchParams.get('nonce'),
      redirectUri: u.searchParams.get('redirect_uri')
    });
    const retour = { code, state: etat ?? u.searchParams.get('state') };
    if (issParametre) retour.iss = base;
    return retour;
  }

  return {
    get base() { return base; },
    reglages,
    requetes,
    autoriser,
    fermer: () => new Promise((r) => serveur.close(r))
  };
}

module.exports = { monterFauxOp };
