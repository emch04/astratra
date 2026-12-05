const { createLogger } = require('@astratra/core');
const { bodyLeftUnparsed } = require('./requestBody');

const logger = createLogger('waf');

/*
 * Un motif « un début, n'importe quoi, une fin » essayé sur un texte fait de débuts sans fin relit toute la suite à
 * chaque début : son temps croît comme le carré de la longueur, et un corps de moins de 100 Ko occupait le processus
 * plusieurs secondes, avant toute authentification. Ces motifs gardent leur expression (source, usage ordinaire),
 * mais leur test() rend la même réponse en un seul passage.
 */
class LinearPattern extends RegExp {
  constructor(source, flags, matcher) {
    super(source, flags);
    this.matcher = matcher;
  }

  test(text) {
    return typeof this.matcher === 'function' ? this.matcher(String(text)) : super.test(text);
  }
}

/* Les lignes d'un texte : « . » ne franchit pas une fin de ligne, les motifs d'origine non plus. */
const linesOf = (text) => text.split(/[\n\r\u2028\u2029]/);

const SQL_VERB = /\b(?:union|select|insert|update|delete|drop|alter|create)\b/i;
const SQL_TARGET = /\b(?:from|into|table|database)\b/gi;
/* Un verbe SQL puis, plus loin sur la même ligne, une cible : le premier verbe laisse la plus longue suite. */
const sqlStatement = (text) => linesOf(text).some((line) => {
  const verb = SQL_VERB.exec(line);
  if (!verb) return false;
  SQL_TARGET.lastIndex = verb.index + verb[0].length;
  return SQL_TARGET.test(line);
});

/* « ${ » puis « } », ou « $( » puis « ) », sur la même ligne. */
const closedAfter = (line, open, close) => {
  const at = line.indexOf(open);
  return at !== -1 && line.indexOf(close, at + open.length) !== -1;
};
const templateExpression = (text) => linesOf(text).some((line) => closedAfter(line, '${', '}') || closedAfter(line, '$(', ')'));

const WAF_PATTERNS = [
  new LinearPattern('(\\b(union|select|insert|update|delete|drop|alter|create)\\b.*\\b(from|into|table|database)\\b)', 'gi', sqlStatement),
  /(\b(or|and)\b\s+\d+\s*=\s*\d+)/gi,
  /(--|#|\/\*|\*\/|;--)/g,
  /(\.\.\/(\.\.\/){2,})/g,
  /(\/etc\/passwd|\/proc\/self|\/dev\/null)/gi,
  /(<script[\s>]|javascript:|on(error|load|click|mouseover)\s*=)/gi,
  new LinearPattern('(\\$\\{.*\\}|\\$\\(.*\\))', 'g', templateExpression),
  /(\bexec\b|\beval\b|\bFunction\b)\s*\(/gi
];

const DEFAULT_MESSAGE = {
  success: false,
  message: 'Request blocked by security policy.'
};

const safeStringify = (value) => {
  if (typeof value === 'string') return value;
  try {
    return JSON.stringify(value || {});
  } catch (_error) {
    return '';
  }
};

const createWafMiddleware = (options = {}) => {
  const message = options.message || DEFAULT_MESSAGE;
  const patterns = options.patterns || WAF_PATTERNS;
  // Avertit une seule fois par instance de middleware, pas à chaque requête :
  // le problème (mauvais ordre au montage) ne change pas d'une requête à
  // l'autre, et logguer en boucle sous charge serait juste du bruit.
  let warnedUnparsedBody = false;

  return (req, res, next) => {
    // Un corps envoyé mais laissé à `undefined` signifie qu'aucun body-parser
    // (express.json, express.urlencoded...) n'a tourné avant ce middleware.
    // Express 5 laisse aussi req.body à `undefined` quand la requête n'a pas
    // de corps : seul un corps annoncé (voir requestBody.js) compte. Sans cette détection, ce middleware inspectait silencieusement
    // une chaîne vide à la place du corps de la requête : aucune erreur,
    // aucun log, juste une protection qui ne protégeait rien.
    if (bodyLeftUnparsed(req) && !warnedUnparsedBody) {
      warnedUnparsedBody = true;
      logger.warn(
        'req.body est undefined — createWafMiddleware() doit être monté APRÈS ' +
        'express.json()/express.urlencoded(), sinon le corps des requêtes ' +
        "n'est jamais inspecté (SQLi/XSS dans le body passeraient sans être bloqués)."
      );
    }

    const targets = [
      req.path,
      safeStringify(req.query),
      safeStringify(req.body)
    ].join(' ');

    for (const pattern of patterns) {
      pattern.lastIndex = 0;
      if (pattern.test(targets)) {
        return res.status(403).json(message);
      }
    }

    return next();
  };
};

module.exports = {
  createWafMiddleware,
  WAF_PATTERNS
};
