const { creerFournisseurSaml, ALGORITHMES_SAML } = require('./saml');
const { creerPartieOidc } = require('./oidc');
const { creerFetchGarde } = require('./fetchGarde');
const {
  creerMagasinTransactionsMemoire,
  creerMagasinRejeuMemoire,
  creerMagasinTransactionsRedis,
  creerMagasinRejeuRedis
} = require('./magasins');
const { BORNES_DEFAUT } = require('./bornesXml');
const { ErreurSso, CODES } = require('./erreurs');

module.exports = {
  creerFournisseurSaml,
  creerPartieOidc,
  creerFetchGarde,
  creerMagasinTransactionsMemoire,
  creerMagasinRejeuMemoire,
  creerMagasinTransactionsRedis,
  creerMagasinRejeuRedis,
  ErreurSso,
  CODES,
  BORNES_DEFAUT,
  ALGORITHMES_SAML
};
