// Partie de confiance OIDC contre un faux fournisseur (vrai serveur HTTP local, id_token signés par jose).
const { creerPartieOidc, creerMagasinTransactionsMemoire, CODES, ErreurSso } = require('../src');
const { URLSearchParams } = require('node:url');
const { monterFauxOp } = require('./helpers/fauxOp');

const SECRET = 'secret-client-de-32-caracteres!!';
const RETOUR = 'http://127.0.0.1:4999/oidc/retour';
let op;

beforeAll(async () => {
  op = await monterFauxOp();
  op.reglages.clientId = 'application-essai';
  op.reglages.secret = SECRET;
});
afterAll(() => op.fermer());
beforeEach(() => { op.reglages.faux = {}; });

function partie(options = {}) {
  return creerPartieOidc({
    emetteur: op.base,
    clientId: 'application-essai',
    secretClient: SECRET,
    redirectUri: RETOUR,
    fetch: globalThis.fetch,
    httpLocalPermis: true,
    magasinTransactions: creerMagasinTransactionsMemoire(),
    ...options
  });
}

const refuse = (promesse, code) => expect(promesse).rejects.toMatchObject({ name: 'ErreurSso', code });

describe('OIDC : cas permis', () => {
  test('demarrer rend une adresse d\'autorisation PKCE S256 avec state et nonce, et une transaction', async () => {
    const rp = partie();
    const { url, transaction, expireA } = await rp.demarrer({ retour: '/tableau' });
    const u = new URL(url);
    expect(u.origin + u.pathname).toBe(`${op.base}/authorize`);
    expect(u.searchParams.get('client_id')).toBe('application-essai');
    expect(u.searchParams.get('redirect_uri')).toBe(RETOUR);
    expect(u.searchParams.get('response_type')).toBe('code');
    expect(u.searchParams.get('scope')).toBe('openid email profile');
    expect(u.searchParams.get('code_challenge_method')).toBe('S256');
    expect(u.searchParams.get('code_challenge')).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(u.searchParams.get('state')).toBeTruthy();
    expect(u.searchParams.get('nonce')).toBeTruthy();
    expect(transaction).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(url).not.toContain(transaction);
    expect(expireA).toBeGreaterThan(Date.now());
  });

  test('terminer échange le code et rend le sujet vérifié, ses revendications et le chemin de retour', async () => {
    const rp = partie();
    const { url, transaction } = await rp.demarrer({ retour: '/tableau' });
    const resultat = await rp.terminer({ transaction, parametres: op.autoriser(url) });
    expect(resultat).toMatchObject({
      sujet: 'utilisateur-42', emetteur: op.base, retour: '/tableau',
      revendications: { email: 'alice@example.test', email_verified: true, aud: 'application-essai' },
      jetons: { accessToken: 'jeton-acces', tokenType: 'bearer', expiresIn: 300 }
    });
    expect(resultat.jetons.idToken.split('.')).toHaveLength(3);
  });

  test('les paramètres de retour se donnent aussi en texte ou en URLSearchParams', async () => {
    const rp = partie();
    const a = await rp.demarrer();
    await expect(rp.terminer({ transaction: a.transaction, parametres: new URLSearchParams(op.autoriser(a.url)).toString() })).resolves.toBeTruthy();
    const b = await rp.demarrer();
    await expect(rp.terminer({ transaction: b.transaction, parametres: new URLSearchParams(op.autoriser(b.url)) })).resolves.toBeTruthy();
  });

  test('client_secret_post est pris en charge', async () => {
    // Le faux fournisseur n'accepte que Basic : l'échec prouve que le secret part bien dans le corps.
    const rp = partie({ methodeAuthentification: 'client_secret_post' });
    const { url, transaction } = await rp.demarrer();
    await refuse(rp.terminer({ transaction, parametres: op.autoriser(url) }), CODES.OIDC_REPONSE_INVALIDE);
  });

  test('la découverte n\'est faite qu\'une fois', async () => {
    const rp = partie();
    const avant = op.requetes.filter((r) => r.includes('openid-configuration')).length;
    await rp.demarrer();
    await rp.demarrer();
    expect(op.requetes.filter((r) => r.includes('openid-configuration')).length - avant).toBe(1);
  });
});

describe('OIDC : attaques', () => {
  test('state rejoué : le même retour une seconde fois est refusé', async () => {
    const rp = partie();
    const { url, transaction } = await rp.demarrer();
    const parametres = op.autoriser(url);
    await rp.terminer({ transaction, parametres });
    await refuse(rp.terminer({ transaction, parametres }), CODES.TRANSACTION_INCONNUE);
  });

  test('state faux : refusé, et la transaction est consommée', async () => {
    const rp = partie();
    const { url, transaction } = await rp.demarrer();
    const parametres = op.autoriser(url, { etat: 'etat-de-l-attaquant' });
    await refuse(rp.terminer({ transaction, parametres }), CODES.OIDC_REPONSE_INVALIDE);
    await refuse(rp.terminer({ transaction, parametres: op.autoriser(url) }), CODES.TRANSACTION_INCONNUE);
  });

  test('connexion forcée : le retour de l\'attaquant dans le navigateur de la victime est refusé', async () => {
    const rp = partie();
    const attaquant = await rp.demarrer();
    const victime = await rp.demarrer();
    await refuse(rp.terminer({ transaction: victime.transaction, parametres: op.autoriser(attaquant.url) }), CODES.OIDC_REPONSE_INVALIDE);
  });

  test('sans cookie de transaction : refusé', async () => {
    const rp = partie();
    const { url } = await rp.demarrer();
    await refuse(rp.terminer({ parametres: op.autoriser(url) }), CODES.TRANSACTION_INCONNUE);
    await refuse(rp.terminer({ transaction: 'a'.repeat(43), parametres: op.autoriser(url) }), CODES.TRANSACTION_INCONNUE);
  });

  test('nonce faux dans l\'id_token', async () => {
    const rp = partie();
    const { url, transaction } = await rp.demarrer();
    op.reglages.faux = { nonce: 'autre-nonce' };
    await refuse(rp.terminer({ transaction, parametres: op.autoriser(url) }), CODES.OIDC_REPONSE_INVALIDE);
  });

  test('nonce absent de l\'id_token', async () => {
    const rp = partie();
    const { url, transaction } = await rp.demarrer();
    op.reglages.faux = { nonce: null };
    await refuse(rp.terminer({ transaction, parametres: op.autoriser(url) }), CODES.OIDC_REPONSE_INVALIDE);
  });

  test('id_token d\'un autre émetteur', async () => {
    const rp = partie();
    const { url, transaction } = await rp.demarrer();
    op.reglages.faux = { iss: 'https://autre-idp.example.test' };
    await refuse(rp.terminer({ transaction, parametres: op.autoriser(url) }), CODES.OIDC_REPONSE_INVALIDE);
  });

  test('id_token pour un autre client (aud)', async () => {
    const rp = partie();
    const { url, transaction } = await rp.demarrer();
    op.reglages.faux = { aud: 'autre-application' };
    await refuse(rp.terminer({ transaction, parametres: op.autoriser(url) }), CODES.OIDC_REPONSE_INVALIDE);
  });

  test('id_token signé par une clé absente du JWKS', async () => {
    const rp = partie();
    const { url, transaction } = await rp.demarrer();
    op.reglages.faux = { cleEtrangere: true };
    await refuse(rp.terminer({ transaction, parametres: op.autoriser(url) }), CODES.OIDC_REPONSE_INVALIDE);
  });

  test('id_token non signé (alg none)', async () => {
    const rp = partie();
    const { url, transaction } = await rp.demarrer();
    op.reglages.faux = { alg: 'none' };
    await refuse(rp.terminer({ transaction, parametres: op.autoriser(url) }), CODES.OIDC_REPONSE_INVALIDE);
  });

  test('id_token expiré', async () => {
    const rp = partie();
    const { url, transaction } = await rp.demarrer();
    op.reglages.faux = { exp: Math.floor(Date.now() / 1000) - 3600, iat: Math.floor(Date.now() / 1000) - 7200 };
    await refuse(rp.terminer({ transaction, parametres: op.autoriser(url) }), CODES.OIDC_REPONSE_INVALIDE);
  });

  test('refus du fournisseur (error=access_denied) : code lisible, rien d\'autre recopié', async () => {
    const rp = partie();
    const { transaction } = await rp.demarrer();
    const refus = await rp.terminer({ transaction, parametres: { error: 'access_denied', error_description: '<script>' } }).catch((e) => e);
    expect(refus.code).toBe(CODES.OIDC_REFUS_FOURNISSEUR);
    expect(refus.erreurFournisseur).toBe('access_denied');
    expect(refus.message).not.toContain('<script>');
  });

  test('paramètre répété (tableau de req.query) : refusé', async () => {
    const rp = partie();
    const { url, transaction } = await rp.demarrer();
    const { code, state } = op.autoriser(url);
    await refuse(rp.terminer({ transaction, parametres: { code, state: [state, 'autre'] } }), CODES.ENTREE_INVALIDE);
    const second = await rp.demarrer();
    await refuse(rp.terminer({ transaction: second.transaction, parametres: 'code=a&code=b&state=x' }), CODES.ENTREE_INVALIDE);
  });

  test('transaction SAML présentée au retour OIDC : refusée', async () => {
    const magasin = creerMagasinTransactionsMemoire();
    await magasin.poser('b'.repeat(43), { type: 'saml', idDemande: '_x', etat: 'e', creeA: Date.now() }, 60);
    const rp = partie({ magasinTransactions: magasin });
    await refuse(rp.terminer({ transaction: 'b'.repeat(43), parametres: { code: 'x', state: 'e' } }), CODES.TRANSACTION_INCONNUE);
  });

  test('paramètre iss faux quand le fournisseur annonce RFC 9207', async () => {
    const op2 = await monterFauxOp({ issParametre: true });
    op2.reglages.clientId = 'application-essai';
    op2.reglages.secret = SECRET;
    try {
      const rp = partie({ emetteur: op2.base });
      const bon = await rp.demarrer();
      await expect(rp.terminer({ transaction: bon.transaction, parametres: op2.autoriser(bon.url) })).resolves.toBeTruthy();
      const { url, transaction } = await rp.demarrer();
      const parametres = { ...op2.autoriser(url), iss: 'https://autre-idp.example.test' };
      await refuse(rp.terminer({ transaction, parametres }), CODES.OIDC_REPONSE_INVALIDE);
      const sansIss = await rp.demarrer();
      const reste = op2.autoriser(sansIss.url);
      delete reste.iss;
      await refuse(rp.terminer({ transaction: sansIss.transaction, parametres: reste }), CODES.OIDC_REPONSE_INVALIDE);
    } finally {
      await op2.fermer();
    }
  });

  test('le secret client n\'apparaît ni dans l\'objet, ni dans une erreur', async () => {
    const rp = partie({ emetteur: 'http://127.0.0.1:1/' });
    const refus = await rp.demarrer().catch((e) => e);
    expect(refus.code).toBe(CODES.OIDC_DECOUVERTE);
    expect(JSON.stringify(rp)).not.toContain(SECRET);
    expect(String(refus.message)).not.toContain(SECRET);
    expect(JSON.stringify(refus)).not.toContain(SECRET);
  });

  test('par défaut (sans fetch fourni), l\'émetteur local est refusé par la garde SSRF', async () => {
    const rp = creerPartieOidc({ emetteur: op.base, clientId: 'application-essai', secretClient: SECRET, redirectUri: RETOUR, httpLocalPermis: true });
    const refus = await rp.demarrer().catch((e) => e);
    expect(refus.code).toBe(CODES.OIDC_DECOUVERTE);
    expect(refus.cause).toBeInstanceOf(ErreurSso);
    expect(refus.cause.code).toBe(CODES.RESEAU_REFUSE);
  });
});

describe('OIDC : configuration', () => {
  test.each([
    ['émetteur en http hors localhost', { emetteur: 'http://idp.example.test' }],
    ['émetteur http local sans httpLocalPermis', { httpLocalPermis: false }],
    ['redirectUri avec paramètres', { redirectUri: 'https://app.example.test/retour?x=1' }],
    ['secret trop court', { secretClient: 'court' }],
    ['portée sans openid', { portee: 'email' }],
    ['client public avec secret', { methodeAuthentification: 'none' }],
    ['fetch qui n\'est pas une fonction', { fetch: 'non' }]
  ])('refuse : %s', (_nom, options) => {
    expect(() => partie(options)).toThrow(ErreurSso);
  });

  test('les paramètres réservés ne se remplacent pas à demarrer', async () => {
    const rp = partie();
    for (const nom of ['redirect_uri', 'state', 'nonce', 'code_challenge', 'scope']) {
      await refuse(rp.demarrer({ parametres: { [nom]: 'x' } }), CODES.ENTREE_INVALIDE);
    }
    const { url } = await rp.demarrer({ parametres: { prompt: 'login', login_hint: 'alice@example.test' } });
    expect(new URL(url).searchParams.get('prompt')).toBe('login');
  });
});
