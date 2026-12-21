const { randomBytes, timingSafeEqual } = require('node:crypto');
const { ErreurSso, CODES } = require('./erreurs');

const IDENTIFIANT = /^[A-Za-z0-9_-]{43}$/;

/** 256 bits d'aléa, en base64url (43 caractères). */
const nouvelIdentifiant = () => randomBytes(32).toString('base64url');

const identifiantValide = (valeur) => typeof valeur === 'string' && IDENTIFIANT.test(valeur);

/** Comparaison à temps constant de deux textes (faux si l'un n'est pas un texte). */
function egal(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string') return false;
  const gauche = Buffer.from(a, 'utf8');
  const droite = Buffer.from(b, 'utf8');
  return gauche.length === droite.length && timingSafeEqual(gauche, droite);
}

/**
 * Un chemin de retour après connexion : sur ce site seulement (« /tableau?onglet=2 »). Refusés : adresse complète,
 * « //autre.site », « /\autre.site », caractères de contrôle. Évite qu'une connexion serve de redirection ouverte.
 */
function retourValide(valeur) {
  return typeof valeur === 'string' && valeur.length <= 2048 && /^\/(?![/\\])[\x21-\x7e]*$/.test(valeur);
}

function verifierMagasinTransactions(magasin) {
  if (!magasin || typeof magasin.poser !== 'function' || typeof magasin.prendre !== 'function') {
    throw new ErreurSso(CODES.CONFIGURATION, 'magasinTransactions doit offrir poser(cle, valeur, ttlSecondes) et prendre(cle).');
  }
}

function verifierMagasinRejeu(magasin) {
  if (!magasin || typeof magasin.markUsed !== 'function') {
    throw new ErreurSso(CODES.CONFIGURATION, 'magasinRejeu doit offrir markUsed(cle, ttlSecondes).');
  }
}

module.exports = { nouvelIdentifiant, identifiantValide, egal, retourValide, verifierMagasinTransactions, verifierMagasinRejeu };
