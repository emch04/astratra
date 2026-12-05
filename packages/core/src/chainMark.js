// La marque des chaînes de validation de core, posée par validation.js et exigée par validateMiddleware. Symbol.for :
// les chaînes d'une autre copie de core (un pack avec sa propre installation) la portent aussi.
module.exports = Symbol.for('astratra.validation.chain');
