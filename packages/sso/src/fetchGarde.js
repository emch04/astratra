/**
 * Un `fetch` qui n'ouvre pas de porte vers le réseau interne (SSRF), employé par défaut par la partie de confiance
 * OIDC pour la découverte, les clés (JWKS) et l'échange du code. L'adresse d'un fournisseur d'identité est souvent
 * réglée par le client d'une application à plusieurs organisations : sans garde, il suffirait d'y écrire
 * http://169.254.169.254/ ou un nom qui se résout vers 10.0.0.1 pour faire lire au serveur ses propres secrets.
 *
 * - https seulement, sur le port 443 (ou ceux permis), sans identifiants dans l'adresse ;
 * - le nom est résolu AVANT la connexion, et la connexion part vers l'adresse vérifiée elle-même (`lookup` de
 *   https.request) : un DNS qui changerait de réponse entre-temps (DNS rebinding) n'y gagne rien. Si UNE des
 *   adresses du nom n'est pas publique, tout est refusé ;
 * - le certificat reste vérifié pour le nom demandé (SNI) ;
 * - aucune redirection n'est suivie (openid-client n'en suit pas non plus) ;
 * - un délai pour toute la requête et une taille maximale comptée après décompression.
 *
 * L'application peut fournir son propre `fetch` à creerPartieOidc (garde d'entreprise, mandataire sortant) : il
 * remplace celui-ci entièrement.
 */
const https = require('node:https');
const dns = require('node:dns');
const zlib = require('node:zlib');
const { PassThrough, pipeline } = require('node:stream');
const { URLSearchParams } = require('node:url');
const { ErreurSso, CODES } = require('./erreurs');
const { estAdressePublique, estNomBloque } = require('./adresses');

const DEFAUTS = Object.freeze({ ports: [443], delaiMs: 10_000, octetsMax: 1024 * 1024 });

const refus = (message) => new ErreurSso(CODES.RESEAU_REFUSE, message);

function lookupSur(resoudre) {
  return function lookup(nom, options, rappel) {
    const cb = typeof options === 'function' ? options : rappel;
    const opts = typeof options === 'object' && options ? options : {};
    resoudre(nom, { all: true, family: opts.family || 0 }, (erreur, adresses) => {
      if (erreur) return cb(erreur);
      const liste = (Array.isArray(adresses) ? adresses : [{ address: adresses, family: opts.family || 4 }])
        .filter((entree) => entree && entree.address);
      if (!liste.length) return cb(refus('le nom ne se résout vers aucune adresse'));
      if (liste.some((entree) => !estAdressePublique(entree.address))) return cb(refus("l'adresse du fournisseur n'est pas publique"));
      const famille = (a) => a.family || (a.address.includes(':') ? 6 : 4);
      if (opts.all) return cb(null, liste.map((a) => ({ address: a.address, family: famille(a) })));
      return cb(null, liste[0].address, famille(liste[0]));
    });
  };
}

function verifierAdresse(valeur, ports) {
  let url;
  try {
    url = new URL(String(valeur));
  } catch {
    throw refus('adresse illisible');
  }
  if (url.protocol !== 'https:') throw refus('seules les adresses https sont permises');
  if (url.username || url.password) throw refus("une adresse avec identifiants n'est pas permise");
  const port = url.port ? Number(url.port) : 443;
  if (!ports.includes(port)) throw refus(`le port ${port} n'est pas permis`);
  if (estNomBloque(url.hostname)) throw refus("l'hôte n'est pas public");
  return url;
}

function enTetesEnObjet(entetes) {
  const resultat = {};
  if (!entetes) return resultat;
  const paires = typeof entetes.entries === 'function' && !Array.isArray(entetes) ? [...entetes.entries()]
    : Array.isArray(entetes) ? entetes : Object.entries(entetes);
  for (const [nom, valeur] of paires) resultat[String(nom).toLowerCase()] = String(valeur);
  return resultat;
}

function corpsEnTampon(corps) {
  if (corps === undefined || corps === null) return null;
  if (typeof corps === 'string') return Buffer.from(corps, 'utf8');
  if (corps instanceof URLSearchParams) return Buffer.from(corps.toString(), 'utf8');
  if (Buffer.isBuffer(corps) || corps instanceof Uint8Array) return Buffer.from(corps);
  throw refus("ce genre de corps de requête n'est pas pris en charge");
}

function decodeur(encodage) {
  const valeur = String(encodage || '').toLowerCase().trim();
  if (!valeur || valeur === 'identity') return new PassThrough();
  if (valeur === 'gzip' || valeur === 'x-gzip') return zlib.createGunzip();
  if (valeur === 'deflate') return zlib.createInflate();
  if (valeur === 'br') return zlib.createBrotliDecompress();
  return null;
}

/**
 * @param {object} [options]
 * @param {number[]} [options.ports]   Défaut [443].
 * @param {number} [options.delaiMs]   Pour toute la requête. Défaut 10 s.
 * @param {number} [options.octetsMax] Après décompression. Défaut 1 Mio.
 * @param {Function} [options.resoudre] dns.lookup (remplaçable dans les essais).
 * @param {Function} [options.requete]  https.request (remplaçable dans les essais).
 * @returns {(url: string | URL, init?: object) => Promise<Response>}
 */
function creerFetchGarde(options = {}) {
  const reglages = { ...DEFAUTS, ...Object.fromEntries(Object.entries(options).filter(([, v]) => v !== undefined)) };
  if (!Array.isArray(reglages.ports) || !reglages.ports.every((p) => Number.isInteger(p) && p > 0 && p < 65536)) {
    throw new ErreurSso(CODES.CONFIGURATION, 'ports doit être une liste de ports');
  }
  const lookup = lookupSur(reglages.resoudre || dns.lookup);
  const requete = reglages.requete || https.request;

  return function fetchGarde(adresse, init = {}) {
    return new Promise((resoudrePromesse, rejeter) => {
      let url;
      let corps;
      try {
        url = verifierAdresse(adresse instanceof URL ? adresse.href : adresse, reglages.ports);
        corps = corpsEnTampon(init.body);
      } catch (erreur) {
        rejeter(erreur);
        return;
      }
      const methode = String(init.method || 'GET').toUpperCase();
      if (methode !== 'GET' && methode !== 'POST') {
        rejeter(refus(`la méthode ${methode.slice(0, 10)} n'est pas permise`));
        return;
      }
      const entetes = { ...enTetesEnObjet(init.headers), 'accept-encoding': 'gzip, deflate, br' };
      if (corps) entetes['content-length'] = String(corps.length);
      let fini = false;
      const terminer = (fn, valeur) => {
        if (fini) return;
        fini = true;
        clearTimeout(minuterie);
        init.signal?.removeEventListener?.('abort', surAbandon);
        fn(valeur);
      };
      const hote = url.hostname.replace(/^\[|\]$/g, '');
      const req = requete({
        protocol: 'https:', hostname: hote, port: url.port ? Number(url.port) : 443,
        path: `${url.pathname}${url.search}`, method: methode, headers: entetes, lookup, servername: hote, agent: false
      }, (res) => {
        const flux = decodeur(res.headers['content-encoding']);
        if (!flux) {
          req.destroy();
          res.destroy?.();
          terminer(rejeter, refus("encodage de réponse non pris en charge"));
          return;
        }
        const morceaux = [];
        let taille = 0;
        flux.on('data', (morceau) => {
          taille += morceau.length;
          if (taille > reglages.octetsMax) {
            req.destroy();
            flux.destroy();
            terminer(rejeter, refus('réponse trop grande'));
            return;
          }
          morceaux.push(morceau);
        });
        flux.on('end', () => {
          const statut = res.statusCode || 0;
          const entetesReponse = new globalThis.Headers();
          for (const [nom, valeur] of Object.entries(res.headers)) {
            if (nom === 'content-encoding' || nom === 'content-length' || nom === 'set-cookie') continue;
            entetesReponse.set(nom, Array.isArray(valeur) ? valeur.join(', ') : String(valeur));
          }
          const sansCorps = statut === 204 || statut === 304 || methode === 'HEAD';
          try {
            terminer(resoudrePromesse, new globalThis.Response(sansCorps ? null : Buffer.concat(morceaux), { status: statut, headers: entetesReponse }));
          } catch {
            terminer(rejeter, new ErreurSso(CODES.RESEAU_ECHEC, 'réponse illisible'));
          }
        });
        pipeline(res, flux, (erreur) => {
          if (!erreur) return;
          req.destroy();
          terminer(rejeter, new ErreurSso(CODES.RESEAU_ECHEC, `lecture interrompue (${String(erreur.code || 'coupure').slice(0, 40)})`));
        });
      });
      const minuterie = setTimeout(() => {
        req.destroy();
        terminer(rejeter, new ErreurSso(CODES.RESEAU_ECHEC, 'délai dépassé'));
      }, reglages.delaiMs);
      const surAbandon = () => {
        req.destroy();
        terminer(rejeter, init.signal.reason ?? new ErreurSso(CODES.RESEAU_ECHEC, 'requête abandonnée'));
      };
      if (init.signal) {
        if (init.signal.aborted) {
          surAbandon();
          return;
        }
        init.signal.addEventListener('abort', surAbandon, { once: true });
      }
      req.on('error', (erreur) => {
        if (erreur instanceof ErreurSso) return terminer(rejeter, erreur);
        terminer(rejeter, new ErreurSso(CODES.RESEAU_ECHEC, `connexion impossible (${String(erreur.code || 'réseau').slice(0, 40)})`));
      });
      req.end(corps || undefined);
    });
  };
}

module.exports = { creerFetchGarde };
