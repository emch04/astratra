'use strict';

// Les cibles des essais du fuzzing guidé. Elles vivent dans leur propre fichier : c'est lui que la couverture suit.

/** Un défaut enfoui sous quatre conditions : le hasard seul ne l'atteint pas, la couverture y mène pas à pas. */
function deepBug(text) {
  if (text[0] === 'b') {
    if (text[1] === 'u') {
      if (text[2] === 'g') {
        if (text[3] === '!') throw new TypeError('enfoui');
        return 3;
      }
      return 2;
    }
    return 1;
  }
  return 0;
}

/** Le même, en octets. */
function deepBytes(bytes) {
  if (bytes.length > 3 && bytes[0] === 0xca) {
    if (bytes[1] === 0xfe) {
      if (bytes[2] === 0xba) {
        if (bytes[3] === 0xbe) return bytes.readUInt32BE(8);
      }
    }
  }
  return -1;
}

/** Un défaut derrière un mot entier : seul un dictionnaire (ici, les chaînes du fichier) le trouve. */
function needsToken(text) {
  const at = text.indexOf('BEGIN-SEALED-BLOCK');
  if (at === -1) return 'none';
  const end = text.indexOf('END-SEALED-BLOCK');
  if (end !== -1 && end < at) return undefined.length;
  return 'sealed';
}

/** Un petit analyseur sain : il refuse avec une erreur à code, et ne plante jamais. */
function safeParse(text) {
  const out = {};
  for (const pair of String(text).split('&')) {
    if (!pair) continue;
    const eq = pair.indexOf('=');
    if (eq <= 0) throw Object.assign(new Error('paire sans clé'), { code: 'BAD_PAIR' });
    const key = pair.slice(0, eq);
    if (key === '__proto__' || key === 'constructor') throw Object.assign(new Error('clé interdite'), { code: 'BAD_KEY' });
    if (key.length > 64) throw Object.assign(new Error('clé trop longue'), { code: 'KEY_TOO_LONG' });
    out[key] = pair.slice(eq + 1);
  }
  return out;
}

/** Plante dès que l'entrée contient « X » puis « Y » plus loin : pour la réduction. */
function xThenY(text) {
  const x = text.indexOf('X');
  if (x !== -1 && text.indexOf('Y', x) !== -1) throw new RangeError('X puis Y');
  return true;
}

module.exports = { deepBug, deepBytes, needsToken, safeParse, xThenY };
