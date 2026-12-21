/**
 * Deux magasins, injectables, pour que plusieurs instances d'une application partagent leur état :
 *
 * - le magasin de TRANSACTIONS garde, le temps d'un aller-retour chez le fournisseur d'identité, ce que la demande a
 *   produit (identifiant de l'AuthnRequest, `state`, `nonce`, vérificateur PKCE). Une transaction se PREND : la lire
 *   l'efface dans le même geste, si bien qu'un retour rejoué, ou deux retours simultanés, n'en trouvent qu'un ;
 *   interface : `poser(cle, valeur, ttlSecondes)` et `prendre(cle) → valeur | undefined` ;
 * - le magasin de REJEU retient les assertions déjà acceptées ; interface `markUsed(cle, ttlSecondes) → boolean`
 *   (vrai la première fois, faux ensuite), la même que le magasin de rejeu de @astratra/security, qui convient donc
 *   aussi.
 *
 * Les versions mémoire sont bornées et ne valent que pour une seule instance. Les versions Redis prennent un client
 * node-redis (v4 ou plus) ou toute fonction `envoyer(args)` qui envoie une commande brute (ioredis : `(a) =>
 * client.call(...a)`). `prendre` y est atomique (GETDEL, Redis 6.2 ou plus).
 */
const { ErreurSso, CODES } = require('./erreurs');

const CAPACITE_DEFAUT = 10_000;

function ttlValide(ttlSecondes) {
  if (!Number.isFinite(ttlSecondes) || ttlSecondes <= 0) throw new TypeError('ttlSecondes doit être une durée positive.');
  return Math.ceil(ttlSecondes);
}

/** Une Map à expiration, bornée : à saturation, seules les entrées expirées libèrent de la place. */
function carteBornee(capacite, maintenant) {
  const entrees = new Map();
  let prochaineExpiration = Infinity;
  return {
    entrees,
    placer(cle, valeur, expireA) {
      const t = maintenant();
      if (entrees.size >= capacite && prochaineExpiration <= t) {
        prochaineExpiration = Infinity;
        for (const [c, e] of entrees) {
          if (e.expireA <= t) entrees.delete(c);
          else prochaineExpiration = Math.min(prochaineExpiration, e.expireA);
        }
      }
      if (entrees.size >= capacite) throw new ErreurSso(CODES.MAGASIN_INDISPONIBLE, 'Le magasin est plein.');
      entrees.set(cle, { valeur, expireA });
      prochaineExpiration = Math.min(prochaineExpiration, expireA);
    }
  };
}

/**
 * @param {{ capacite?: number, maintenant?: () => number }} [options]
 */
function creerMagasinTransactionsMemoire({ capacite = CAPACITE_DEFAUT, maintenant = Date.now } = {}) {
  const carte = carteBornee(capacite, maintenant);
  return {
    async poser(cle, valeur, ttlSecondes) {
      const duree = ttlValide(ttlSecondes);
      if (carte.entrees.has(cle)) throw new ErreurSso(CODES.MAGASIN_INDISPONIBLE, 'Transaction déjà posée.');
      carte.placer(cle, JSON.stringify(valeur), maintenant() + duree * 1000);
    },
    async prendre(cle) {
      const entree = carte.entrees.get(cle);
      if (!entree) return undefined;
      carte.entrees.delete(cle);
      if (entree.expireA <= maintenant()) return undefined;
      return JSON.parse(entree.valeur);
    }
  };
}

/**
 * @param {{ capacite?: number, maintenant?: () => number }} [options]
 */
function creerMagasinRejeuMemoire({ capacite = CAPACITE_DEFAUT, maintenant = Date.now } = {}) {
  const carte = carteBornee(capacite, maintenant);
  return {
    async markUsed(cle, ttlSecondes) {
      const duree = ttlValide(ttlSecondes);
      const t = maintenant();
      const entree = carte.entrees.get(cle);
      if (entree && entree.expireA > t) return false;
      if (entree) carte.entrees.delete(cle);
      carte.placer(cle, true, t + duree * 1000);
      return true;
    }
  };
}

function envoyeurRedis({ client, envoyer }) {
  if (typeof envoyer === 'function') return envoyer;
  if (client && typeof client.sendCommand === 'function') return (args) => client.sendCommand(args);
  throw new ErreurSso(CODES.CONFIGURATION, 'Donner un client node-redis (sendCommand) ou une fonction envoyer(args).');
}

/**
 * @param {{ client?: { sendCommand(args: string[]): Promise<unknown> }, envoyer?: (args: string[]) => Promise<unknown>, prefixe?: string }} options
 */
function creerMagasinTransactionsRedis({ client, envoyer, prefixe = 'astratra:sso:tx:' } = {}) {
  const commande = envoyeurRedis({ client, envoyer });
  return {
    async poser(cle, valeur, ttlSecondes) {
      const reponse = await commande(['SET', prefixe + cle, JSON.stringify(valeur), 'EX', String(ttlValide(ttlSecondes)), 'NX']);
      if (reponse !== 'OK') throw new ErreurSso(CODES.MAGASIN_INDISPONIBLE, 'Transaction déjà posée.');
    },
    async prendre(cle) {
      const valeur = await commande(['GETDEL', prefixe + cle]);
      if (valeur === null || valeur === undefined) return undefined;
      return JSON.parse(Buffer.isBuffer(valeur) ? valeur.toString('utf8') : String(valeur));
    }
  };
}

/**
 * @param {{ client?: { sendCommand(args: string[]): Promise<unknown> }, envoyer?: (args: string[]) => Promise<unknown>, prefixe?: string }} options
 */
function creerMagasinRejeuRedis({ client, envoyer, prefixe = 'astratra:sso:rejeu:' } = {}) {
  const commande = envoyeurRedis({ client, envoyer });
  return {
    async markUsed(cle, ttlSecondes) {
      const reponse = await commande(['SET', prefixe + cle, '1', 'EX', String(ttlValide(ttlSecondes)), 'NX']);
      return reponse === 'OK';
    }
  };
}

module.exports = {
  creerMagasinTransactionsMemoire,
  creerMagasinRejeuMemoire,
  creerMagasinTransactionsRedis,
  creerMagasinRejeuRedis
};
