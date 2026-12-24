function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

/* Un corps de moins de 100 Ko peut porter des dizaines de milliers de niveaux : les parcourir débordait la pile, et
   n'importe qui obtenait une erreur 500 sans être connecté. Aucun client ordinaire n'en envoie autant. */
const MAX_DEPTH = 200;
const tooDeep = () => Object.assign(new Error('Request data is nested too deeply.'), { status: 400, statusCode: 400, expose: true });

// Mutates in place rather than reassigning req.body/req.query/req.params —
// req.query in particular is a getter-only property on some Express/router
// setups, so `req.query = clean` silently breaks in ways that are easy to
// miss in dev and only surface under a specific framework version.
function stripDangerousKeys(value, replaceWith, depth = 0) {
  if (depth > MAX_DEPTH && value !== null && typeof value === 'object') throw tooDeep();
  if (Array.isArray(value)) {
    value.forEach((item) => stripDangerousKeys(item, replaceWith, depth + 1));
    return value;
  }
  if (!isPlainObject(value)) return value;

  for (const key of Object.keys(value)) {
    // `$`-prefixed keys are Mongo query operators ($gt, $where, $ne...);
    // dotted keys reach into nested/array fields ("services.0.date"). Either
    // one, if it survives from req.query/req.body into a driver call like
    // Model.find({ date }), turns a simple equality filter the app wrote
    // into an attacker-chosen query — found via a real consumer route that
    // passed `date` from req.query straight into a Mongoose filter, letting
    // `?date[$gt]=` (Express's default `qs` parser turns bracket notation
    // into a nested object) return every document instead of one day's.
    if (key.startsWith('$') || key.includes('.')) {
      const original = value[key];
      delete value[key];
      if (replaceWith !== undefined) value[replaceWith] = original;
      continue;
    }
    stripDangerousKeys(value[key], replaceWith, depth + 1);
  }
  return value;
}

const DEFAULT_TARGETS = ['body', 'query', 'params'];

/* Express 5 définit req.query par un lecteur (getter) qui relit l'adresse à
   chaque accès : nettoyer l'objet rendu une première fois ne servait à rien,
   le suivant revenait intact (« ?date[$gt]= » atteignait la route). L'objet
   nettoyé devient donc la valeur propre de req.query. Rien à faire quand la
   propriété est déjà une simple valeur (Express 4, req.body, req.params). */
function keepCleaned(req, target, value) {
  const own = Object.getOwnPropertyDescriptor(req, target);
  if (own && 'value' in own) return;
  try {
    Object.defineProperty(req, target, { value, writable: true, configurable: true, enumerable: true });
  } catch (_error) {
    /* Propriété verrouillée : l'objet a au moins été nettoyé en place. */
  }
}

/**
 * Strips Mongo operator injection out of req.body/req.query/req.params
 * before it reaches a database call — see stripDangerousKeys() for the bug
 * this closes. Safe as a blanket default: no legitimate REST client sends a
 * literal `$`-prefixed or dotted JSON key, so there's no plausible request
 * this rejects that a normal client would ever send.
 *
 * createMongoSanitizeMiddleware({ replaceWith: '_blocked' }) keeps the
 * offending value under a renamed key instead of dropping it silently, if a
 * consumer wants to log/inspect what was stripped.
 */
const createMongoSanitizeMiddleware = (options = {}) => {
  const targets = options.targets || DEFAULT_TARGETS;
  const replaceWith = options.replaceWith;

  return (req, res, next) => {
    try {
      for (const target of targets) {
        const value = req[target];
        if (value && typeof value === 'object') {
          stripDangerousKeys(value, replaceWith);
          keepCleaned(req, target, value);
        }
      }
    } catch (error) {
      return next(error);
    }
    return next();
  };
};

module.exports = { createMongoSanitizeMiddleware };
