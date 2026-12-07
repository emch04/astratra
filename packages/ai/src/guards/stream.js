'use strict';
const { findPersonalData } = require('./leaks');

/**
 * La vérification d'une réponse en flux : le texte part par mots vérifiés PENDANT qu'il s'écrit, jamais un secret.
 *
 *   - `push(texte)` reçoit le texte montrable ENTIER jusqu'ici (ce que donne `onText`) ; ce qui est sûr part par
 *     `onText(morceau)`, en morceaux qui se suivent (la personne les met bout à bout) ;
 *   - un mot fini (suivi d'un blanc) est vérifié et part ; le mot en cours part tout de suite, sauf s'il peut encore
 *     devenir un secret (« s » peut devenir « sk-… », « e » un jeton « eyJ… », « - » un bloc de clé privée) : il
 *     attend alors d'être tranché ;
 *   - un bloc de clé privée ne compte qu'entier, de « -----BEGIN » à « -----END » ;
 *   - un secret trouvé est remplacé (`replacement`), sauf s'il est permis (`allowed` : celui que la personne a
 *     donné elle-même) ; la vérification repart du début du mot en cours, un secret n'est jamais lu à moitié ;
 *   - un texte qui ne prolonge pas ce qui est déjà parti (un autre modèle qui repart de zéro) est ignoré ;
 *   - `end(texteFinal?)` envoie le reste ; le texte final (une réponse sans flux) complète ce qui est parti s'il le
 *     prolonge.
 *
 * @param {object} [options]
 * @param {(chunk: string) => void} [options.onText] reçoit chaque morceau sûr ; une erreur levée est ignorée.
 * @param {string[]} [options.types] détecteurs de findPersonalData. Défaut : apiKey, jwt, privateKey.
 * @param {(secret: { type: string, key: string }) => boolean} [options.allowed]
 * @param {string|((secret: { type: string }) => string)} [options.replacement] défaut `[<type> removed]`.
 * @returns {{ push(text: string): void, end(finalText?: string): { text: string, removed: number } }}
 */
function createStreamingLeakFilter(options = {}) {
  const types = Array.isArray(options.types) && options.types.length ? options.types : ['apiKey', 'jwt', 'privateKey'];
  const allowed = typeof options.allowed === 'function' ? options.allowed : () => false;
  const replace = typeof options.replacement === 'function'
    ? options.replacement
    : (typeof options.replacement === 'string' ? () => options.replacement : (secret) => `[${secret.type} removed]`);
  const onText = typeof options.onText === 'function' ? options.onText : () => {};

  let received = '';
  let verified = 0;
  let released = '';
  let removed = 0;
  let ended = false;

  const emit = (chunk) => {
    if (!chunk) return;
    released += chunk;
    try {
      onText(chunk);
    } catch (_error) {
      /* Une page partie n'arrête pas la vérification. */
    }
  };

  function advance(final) {
    let end = final ? received.length : endOfWholeWords(received);
    if (!final && !mayBecomeSecret(received.slice(end), types)) end = received.length;
    /* Un bloc de clé privée ouvert retient tout depuis son début, même un mot qui ne ressemble à rien (« PRIVATE »). */
    if (!final) end = Math.min(end, openBlockStart(received));
    if (end <= verified) return;
    const start = wordStart(received, verified);
    const found = findPersonalData(received.slice(start, end), types).filter((secret) => !allowed(secret));
    let safe = '';
    let cursor = verified;
    for (const secret of found) {
      const from = Math.max(start + secret.start, cursor);
      const to = Math.min(start + secret.end, end);
      if (to <= cursor) continue;
      safe += received.slice(cursor, from) + replace(secret);
      removed += 1;
      cursor = to;
    }
    safe += received.slice(cursor, end);
    verified = end;
    emit(safe);
  }

  return {
    push(text) {
      if (ended || typeof text !== 'string') return;
      if (verified > 0 && !text.startsWith(received.slice(0, verified))) return;
      received = text;
      advance(false);
    },
    end(finalText) {
      if (!ended) {
        if (typeof finalText === 'string' && finalText.startsWith(received.slice(0, verified))) received = finalText;
        advance(true);
        ended = true;
      }
      return { text: released, removed };
    }
  };
}

/** Où finit le dernier mot entier. */
function endOfWholeWords(text) {
  for (let i = text.length - 1; i >= 0; i -= 1) {
    if (/\s/.test(text[i])) return i + 1;
  }
  return 0;
}

/** Le début d'un bloc de clé privée ouvert et pas encore fermé (« -----END » complet), sinon la fin du texte. */
function openBlockStart(text) {
  const block = text.lastIndexOf('-----BEGIN');
  if (block < 0) return text.length;
  const close = text.indexOf('-----END', block);
  return close >= 0 && /-----END [A-Z ]*-----/.test(text.slice(close)) ? text.length : block;
}

/** Le début du mot où tombe cette position. */
function wordStart(text, position) {
  let start = position;
  while (start > 0 && !/\s/.test(text[start - 1])) start -= 1;
  return start;
}

/* Les débuts publics des secrets que les détecteurs connaissent : un mot qui en est un début peut encore le devenir. */
/* Une clé d'un nouveau service ajoutée aux détecteurs (guards/leaks.js) ajoute son début ici. */
const HEADS = {
  apiKey: ['sk-ant-', 'sk-proj-', 'sk-svcacct-', 'sk-', 'AIza', 'ghp_', 'gho_', 'ghu_', 'ghs_', 'ghr_', 'github_pat_',
    'sk_live_', 'sk_test_', 'rk_live_', 'rk_test_', 'pk_live_', 'pk_test_', 'whsec_', 'AKIA', 'xoxb-', 'xoxa-', 'xoxp-',
    'xoxr-', 'xoxs-', 'gsk_', 'hf_'],
  jwt: ['eyJ'],
  privateKey: ['-----BEGIN']
};
/**
 * Ce mot en cours peut-il encore devenir un secret ? Oui s'il commence (au début du mot ou après une ponctuation)
 * comme le début public d'un secret, ou en est déjà un. Un détecteur sans début connu (`types` choisis) n'est pas
 * retenu à l'avance : la vérification repart alors du début du mot, et seul ce qui était déjà parti reste.
 */
function mayBecomeSecret(word, types) {
  if (!word) return false;
  /* Les endroits où un secret peut commencer : le début du mot, ou après un caractère qui n'en fait pas partie. */
  for (let at = 0; at < word.length; at += 1) {
    if (at > 0 && /[A-Za-z0-9_-]/.test(word[at - 1])) continue;
    const tail = word.slice(at);
    for (const type of types) {
      if ((HEADS[type] || []).some((head) => (head.length > tail.length ? head.startsWith(tail) : tail.startsWith(head)))) return true;
    }
  }
  return false;
}

module.exports = { createStreamingLeakFilter };
