/**
 * Partie de confiance OpenID Connect (flux du code d'autorisation), sur openid-client (panva), qui fait toute la
 * vérification : découverte et contrôle de l'émetteur, PKCE S256, `state`, paramètre `iss` (RFC 9207) quand le
 * fournisseur l'annonce, `nonce`, signature de l'id_token par les clés JWKS, `iss`, `aud`, `azp`, `exp`, `iat`.
 * Ce module ajoute :
 *
 *   LIEN AU NAVIGATEUR. demarrer() rend un identifiant de transaction que l'application met dans un cookie ; le
 *   vérificateur PKCE, le `state` et le `nonce` restent côté serveur, sous cet identifiant. terminer() prend la
 *   transaction (lue et effacée) : un `state` rejoué, ou un retour arrivé dans un autre navigateur, est refusé.
 *
 *   GARDE SSRF. Toutes les requêtes sortantes (découverte, JWKS, échange du code) passent par `fetch` : par défaut
 *   une garde qui n'accepte que des adresses publiques en https (creerFetchGarde) ; l'application peut imposer la
 *   sienne.
 *
 *   SECRET CLIENT. Il ne vit que dans la fermeture de cet objet : jamais rendu, jamais dans un message d'erreur.
 *   Le stocker chiffré (par exemple avec @astratra/credentials) reste l'affaire de l'application.
 *
 *   ADRESSE DE RETOUR FIXE. terminer() reconstruit l'adresse de retour à partir de `redirectUri` et des seuls
 *   paramètres reçus : l'en-tête Host de la requête n'est jamais cru.
 */
const { URLSearchParams } = require('node:url');
const { ErreurSso, CODES } = require('./erreurs');
const { creerFetchGarde } = require('./fetchGarde');
const { creerMagasinTransactionsMemoire } = require('./magasins');
const { estBoucleLocale } = require('./adresses');
const { nouvelIdentifiant, identifiantValide, retourValide, verifierMagasinTransactions } = require('./outils');

const erreur = (code, message, cause) => new ErreurSso(code, message, cause === undefined ? {} : { cause });
const PARAMETRES_RETOUR = new Set(['code', 'state', 'iss', 'error', 'error_description', 'error_uri', 'session_state']);
const PORTEE = /^[\x21\x23-\x5b\x5d-\x7e]+( [\x21\x23-\x5b\x5d-\x7e]+)*$/;

/** Une ErreurSso du réseau (garde SSRF) enfouie dans les causes d'openid-client remonte comme cause directe. */
function causePrecise(cause) {
  for (let c = cause, tours = 0; c && tours < 8; c = c.cause, tours += 1) {
    if (c instanceof ErreurSso) return c;
  }
  return cause;
}

let chargement;
/** openid-client est un module ES : il se charge par import(), une seule fois. */
const openidClient = () => {
  chargement ??= import('openid-client');
  return chargement;
};

function adresse(nom, valeur, { httpLocalPermis, sansRequete = false }) {
  let url;
  try {
    url = new URL(String(valeur));
  } catch {
    throw erreur(CODES.CONFIGURATION, `${nom} doit être une adresse complète.`);
  }
  const locale = url.protocol === 'http:' && httpLocalPermis && estBoucleLocale(url.hostname);
  if (url.protocol !== 'https:' && !locale) {
    throw erreur(CODES.CONFIGURATION, `${nom} doit être en https${httpLocalPermis ? ' (http seulement sur localhost)' : ''}.`);
  }
  if (url.username || url.password || url.hash || (sansRequete && url.search)) {
    throw erreur(CODES.CONFIGURATION, `${nom} ne doit porter ni identifiants, ni fragment${sansRequete ? ', ni paramètres' : ''}.`);
  }
  return url;
}

/** Les paramètres du retour (req.query, URLSearchParams ou texte), chacun présent une fois au plus. */
function parametresDuRetour(parametres) {
  let paires;
  if (typeof parametres === 'string') paires = [...new URLSearchParams(parametres.replace(/^\?/, ''))];
  else if (parametres instanceof URLSearchParams) paires = [...parametres];
  else if (parametres && typeof parametres === 'object') paires = Object.entries(parametres);
  else throw erreur(CODES.ENTREE_INVALIDE, 'Paramètres de retour absents.');
  const resultat = new URLSearchParams();
  for (const [nom, valeur] of paires) {
    if (!PARAMETRES_RETOUR.has(nom)) continue;
    if (typeof valeur !== 'string' || valeur.length > 4096) throw erreur(CODES.ENTREE_INVALIDE, `Paramètre ${nom} invalide ou répété.`);
    if (resultat.has(nom)) throw erreur(CODES.ENTREE_INVALIDE, `Paramètre ${nom} répété.`);
    resultat.set(nom, valeur);
  }
  return resultat;
}

/**
 * @param {object} options voir index.d.ts (OptionsPartieOidc).
 */
function creerPartieOidc(options = {}) {
  const {
    emetteur, clientId, secretClient, redirectUri,
    fetch,
    magasinTransactions = creerMagasinTransactionsMemoire(),
    portee = 'openid email profile',
    methodeAuthentification = secretClient ? 'client_secret_basic' : 'none',
    dureeTransactionSecondes = 600,
    toleranceSecondes = 30,
    delaiSecondes = 10,
    httpLocalPermis = false
  } = options;

  const urlEmetteur = adresse('emetteur', emetteur, { httpLocalPermis });
  const urlRetour = adresse('redirectUri', redirectUri, { httpLocalPermis, sansRequete: true });
  if (typeof clientId !== 'string' || !clientId || clientId.length > 512) throw erreur(CODES.CONFIGURATION, 'clientId doit être un texte non vide.');
  if (!['client_secret_basic', 'client_secret_post', 'none'].includes(methodeAuthentification)) {
    throw erreur(CODES.CONFIGURATION, 'methodeAuthentification : client_secret_basic, client_secret_post ou none.');
  }
  if (methodeAuthentification !== 'none' && (typeof secretClient !== 'string' || secretClient.length < 16)) {
    throw erreur(CODES.CONFIGURATION, 'secretClient doit être un texte d\'au moins 16 caractères.');
  }
  if (methodeAuthentification === 'none' && secretClient !== undefined) {
    throw erreur(CODES.CONFIGURATION, 'Un client public (none) ne prend pas de secretClient.');
  }
  if (typeof portee !== 'string' || !PORTEE.test(portee) || !portee.split(' ').includes('openid')) {
    throw erreur(CODES.CONFIGURATION, 'portee doit contenir « openid ».');
  }
  if (fetch !== undefined && typeof fetch !== 'function') throw erreur(CODES.CONFIGURATION, 'fetch doit être une fonction.');
  if (!Number.isInteger(dureeTransactionSecondes) || dureeTransactionSecondes < 30 || dureeTransactionSecondes > 3600) {
    throw erreur(CODES.CONFIGURATION, 'dureeTransactionSecondes : un entier de 30 à 3600.');
  }
  if (!Number.isInteger(toleranceSecondes) || toleranceSecondes < 0 || toleranceSecondes > 300) {
    throw erreur(CODES.CONFIGURATION, 'toleranceSecondes : un entier de 0 à 300.');
  }
  verifierMagasinTransactions(magasinTransactions);
  const fetchSortant = fetch ?? creerFetchGarde({ delaiMs: delaiSecondes * 1000 });
  const secret = methodeAuthentification === 'none' ? undefined : secretClient;

  let configuration;
  async function config() {
    if (!configuration) {
      configuration = (async () => {
        const client = await openidClient();
        const authentification = methodeAuthentification === 'client_secret_post' ? client.ClientSecretPost(secret)
          : methodeAuthentification === 'client_secret_basic' ? client.ClientSecretBasic(secret)
            : client.None();
        try {
          return await client.discovery(urlEmetteur, clientId, { [client.clockTolerance]: toleranceSecondes }, authentification, {
            [client.customFetch]: fetchSortant,
            timeout: delaiSecondes,
            // La signature de l'id_token est toujours vérifiée par les clés JWKS, même reçu du point d'échange en
            // TLS (openid-client ne le fait pas d'office : la norme le permet, nous ne nous en contentons pas).
            execute: [
              client.enableNonRepudiationChecks,
              ...(urlEmetteur.protocol === 'http:' ? [client.allowInsecureRequests] : [])
            ]
          });
        } catch (cause) {
          throw erreur(CODES.OIDC_DECOUVERTE, 'Découverte du fournisseur OpenID impossible.', causePrecise(cause));
        }
      })();
      // Un échec (réseau, fournisseur absent) ne reste pas en cache : la prochaine connexion réessaie.
      configuration.catch(() => { configuration = undefined; });
    }
    return configuration;
  }

  /**
   * Démarre une connexion. L'application met `transaction` dans un cookie (HttpOnly, Secure, SameSite=Lax suffit :
   * le retour est une navigation GET) et redirige vers `url`.
   * @param {{ retour?: string, parametres?: Record<string, string> }} [demande]
   */
  async function demarrer({ retour, parametres = {} } = {}) {
    if (retour !== undefined && !retourValide(retour)) {
      throw erreur(CODES.ENTREE_INVALIDE, 'retour doit être un chemin de ce site, commençant par une seule barre oblique.');
    }
    const interdits = ['redirect_uri', 'scope', 'state', 'nonce', 'code_challenge', 'code_challenge_method', 'response_type', 'client_id'];
    for (const [nom, valeur] of Object.entries(parametres)) {
      if (interdits.includes(nom) || typeof valeur !== 'string') throw erreur(CODES.ENTREE_INVALIDE, `Paramètre ${nom} non permis.`);
    }
    const client = await openidClient();
    const reglages = await config();
    const verificateur = client.randomPKCECodeVerifier();
    const etat = client.randomState();
    const nonce = client.randomNonce();
    const transaction = nouvelIdentifiant();
    const creeA = Date.now();
    await magasinTransactions.poser(transaction, {
      type: 'oidc', verificateur, etat, nonce, retour: retour ?? null, creeA
    }, dureeTransactionSecondes);
    const url = client.buildAuthorizationUrl(reglages, {
      ...parametres,
      redirect_uri: urlRetour.href,
      scope: portee,
      code_challenge: await client.calculatePKCECodeChallenge(verificateur),
      code_challenge_method: 'S256',
      state: etat,
      nonce
    });
    return { url: url.href, transaction, expireA: creeA + dureeTransactionSecondes * 1000 };
  }

  /**
   * Termine la connexion sur l'adresse de retour. `transaction` vient du cookie posé par demarrer.
   * @param {{ transaction: string, parametres: string | URLSearchParams | Record<string, unknown> }} entree
   */
  async function terminer({ transaction, parametres } = {}) {
    if (!identifiantValide(transaction)) throw erreur(CODES.TRANSACTION_INCONNUE, 'Aucune connexion en cours dans ce navigateur.');
    let enCours;
    try {
      enCours = await magasinTransactions.prendre(transaction);
    } catch (cause) {
      throw erreur(CODES.MAGASIN_INDISPONIBLE, 'Magasin des transactions indisponible.', cause);
    }
    if (!enCours || enCours.type !== 'oidc' || typeof enCours.etat !== 'string' || typeof enCours.nonce !== 'string'
      || typeof enCours.verificateur !== 'string') {
      throw erreur(CODES.TRANSACTION_INCONNUE, 'Aucune connexion OpenID en cours dans ce navigateur.');
    }
    if (!Number.isFinite(enCours.creeA) || Date.now() > enCours.creeA + dureeTransactionSecondes * 1000) {
      throw erreur(CODES.TRANSACTION_INCONNUE, 'La connexion en cours a expiré.');
    }
    const recus = parametresDuRetour(parametres);
    if (recus.has('error')) {
      const code = /^[A-Za-z0-9_.-]{1,64}$/.test(recus.get('error')) ? recus.get('error') : 'inconnu';
      const refus = erreur(CODES.OIDC_REFUS_FOURNISSEUR, `Le fournisseur OpenID a refusé la connexion (${code}).`);
      refus.erreurFournisseur = code;
      throw refus;
    }
    const client = await openidClient();
    const reglages = await config();
    const courante = new URL(urlRetour.href);
    courante.search = recus.toString();
    let jetons;
    try {
      jetons = await client.authorizationCodeGrant(reglages, courante, {
        pkceCodeVerifier: enCours.verificateur,
        expectedState: enCours.etat,
        expectedNonce: enCours.nonce,
        idTokenExpected: true
      });
    } catch (cause) {
      throw erreur(CODES.OIDC_REPONSE_INVALIDE, 'Réponse OpenID refusée.', causePrecise(cause));
    }
    const revendications = jetons.claims();
    const emetteurAttendu = reglages.serverMetadata().issuer;
    if (!revendications || revendications.iss !== emetteurAttendu || typeof revendications.sub !== 'string' || !revendications.sub) {
      throw erreur(CODES.OIDC_REPONSE_INVALIDE, 'id_token sans émetteur ou sujet attendus.');
    }
    return {
      sujet: revendications.sub,
      emetteur: revendications.iss,
      revendications: { ...revendications },
      jetons: {
        accessToken: jetons.access_token,
        idToken: jetons.id_token,
        refreshToken: jetons.refresh_token ?? null,
        expiresIn: typeof jetons.expires_in === 'number' ? jetons.expires_in : null,
        tokenType: jetons.token_type
      },
      retour: enCours.retour ?? null
    };
  }

  return Object.freeze({ demarrer, terminer, emetteur: urlEmetteur.href, clientId, redirectUri: urlRetour.href });
}

module.exports = { creerPartieOidc };
