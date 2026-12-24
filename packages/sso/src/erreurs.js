/**
 * Toute erreur du pack est une ErreurSso avec un code stable. Son message ne contient jamais le contenu reçu (réponse
 * SAML, jeton, code d'autorisation, secret) : il peut aller tel quel dans un journal. La cause d'origine, quand une
 * bibliothèque a refusé, reste dans `cause`, pour le journal du serveur seulement (jamais pour le navigateur).
 */
class ErreurSso extends Error {
  /**
   * @param {string} code
   * @param {string} message
   * @param {{ cause?: unknown }} [options]
   */
  constructor(code, message, options = {}) {
    super(message, options.cause === undefined ? undefined : { cause: options.cause });
    this.name = 'ErreurSso';
    this.code = code;
  }
}

const CODES = Object.freeze({
  CONFIGURATION: 'configuration',
  ENTREE_INVALIDE: 'entree-invalide',
  TRANSACTION_INCONNUE: 'transaction-inconnue',
  ETAT_INVALIDE: 'etat-invalide',
  MAGASIN_INDISPONIBLE: 'magasin-indisponible',

  XML_TROP_GRAND: 'xml-trop-grand',
  XML_TROP_DE_NOEUDS: 'xml-trop-de-noeuds',
  XML_TROP_D_ESPACES_DE_NOMS: 'xml-trop-d-espaces-de-noms',
  XML_TROP_D_ATTRIBUTS: 'xml-trop-d-attributs',
  XML_TROP_PROFOND: 'xml-trop-profond',
  XML_DTD_INTERDITE: 'xml-dtd-interdite',
  XML_INVALIDE: 'xml-invalide',

  SAML_CHIFFREE: 'saml-chiffree-non-prise-en-charge',
  SAML_ASSERTIONS_MULTIPLES: 'saml-assertions-multiples',
  SAML_ALGORITHME_REFUSE: 'saml-algorithme-refuse',
  SAML_SIGNATURE: 'saml-signature-invalide',
  SAML_STATUT: 'saml-statut-echec',
  SAML_EMETTEUR: 'saml-emetteur',
  SAML_AUDIENCE: 'saml-audience',
  SAML_DESTINATION: 'saml-destination',
  SAML_CONFIRMATION: 'saml-confirmation',
  SAML_IN_RESPONSE_TO: 'saml-in-response-to',
  SAML_EXPIREE: 'saml-expiree',
  SAML_PAS_ENCORE_VALIDE: 'saml-pas-encore-valide',
  SAML_STRUCTURE: 'saml-structure',
  SAML_REJEU: 'saml-rejeu',

  OIDC_DECOUVERTE: 'oidc-decouverte',
  OIDC_REFUS_FOURNISSEUR: 'oidc-refus-fournisseur',
  OIDC_REPONSE_INVALIDE: 'oidc-reponse-invalide',
  RESEAU_REFUSE: 'reseau-refuse',
  RESEAU_ECHEC: 'reseau-echec'
});

module.exports = { ErreurSso, CODES };
