const { validationResult } = require('./validation');
const apiResponse = require('./apiResponse');
const CHAIN = require('./chainMark');

const HOW_TO_FIX = 'A rule written with express-validator would run but its errors would never be read, so every request would pass: '
  + 'import body, param, query, header, cookie, check, validationResult and matchedData from @astratra/core instead. '
  + 'Chains built by a copy of @astratra/core older than 1.3.2 are refused too.';

/*
 * Seules les chaînes de core : validationResult ne lit que leurs erreurs. Une règle d'express-validator a elle aussi
 * run(req) : elle s'exécutait, ses erreurs restaient invisibles et la requête passait sans aucune validation.
 */
function assertCoreChains(validations) {
  if (!Array.isArray(validations)) {
    throw new TypeError(`validateMiddleware needs an array of validation chains from @astratra/core. ${HOW_TO_FIX}`);
  }
  for (const [index, validation] of validations.entries()) {
    if (!validation?.[CHAIN]) {
      throw new TypeError(`validateMiddleware: rule ${index} is not a validation chain from @astratra/core. ${HOW_TO_FIX}`);
    }
  }
}

function validateMiddleware(validations = []) {
  assertCoreChains(validations);

  return async function validateRequest(req, res, next) {
    let result;
    try {
      assertCoreChains(validations); // la liste a pu changer depuis le montage
      for (const validation of validations) {
        await validation.run(req);
      }
      result = validationResult(req); // lève si des chaînes d'express-validator ont tourné avant
    } catch (error) {
      return next(error);
    }

    if (result.isEmpty()) {
      return next();
    }

    return apiResponse(res, 400, 'Validation failed', { errors: result.array() }, false);
  };
}

module.exports = validateMiddleware;
