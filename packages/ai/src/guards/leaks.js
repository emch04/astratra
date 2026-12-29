'use strict';

/* Personal data and secrets a reply must not carry unless the person gave it in this run.
   Small on purpose: structured data that can be recognised without a model. Secrets
   (API keys, tokens, private keys) and IP addresses are found first: a key or an address
   is never half-read as a phone number or a card. */

function luhnValid(digits) {
  if (digits.length < 13 || digits.length > 19) return false;
  let sum = 0;
  let double = false;
  for (let i = digits.length - 1; i >= 0; i -= 1) {
    let d = digits.charCodeAt(i) - 48;
    if (double) { d *= 2; if (d > 9) d -= 9; }
    sum += d;
    double = !double;
  }
  return sum % 10 === 0;
}

function ibanValid(value) {
  const compact = value.replace(/\s/g, '').toUpperCase();
  if (!/^[A-Z]{2}\d{2}[A-Z0-9]{11,30}$/.test(compact)) return false;
  const moved = compact.slice(4) + compact.slice(0, 4);
  let remainder = 0;
  for (const char of moved) {
    const chunk = /[A-Z]/.test(char) ? String(char.charCodeAt(0) - 55) : char;
    for (const digit of chunk) remainder = (remainder * 10 + (digit.charCodeAt(0) - 48)) % 97;
  }
  return remainder === 1;
}

const DATE_LIKE = /^\d{4}-\d{2}-\d{2}/;

/* Keys whose shape is published by their provider. A prefix and a long random tail: no
   ordinary word looks like this. */
/* Un service ajouté ici ajoute aussi son début aux HEADS de guards/stream.js (la retenue en flux). */
const API_KEY = new RegExp([
  'sk-ant-[A-Za-z0-9_-]{20,}',            // Anthropic
  'sk-(?:proj-|svcacct-)?[A-Za-z0-9_-]{20,}', // OpenAI
  'AIza[0-9A-Za-z_-]{35}',                // Google
  'gh[pousr]_[A-Za-z0-9]{36,}',           // GitHub
  'github_pat_[A-Za-z0-9_]{22,}',         // GitHub, fine-grained
  '(?:sk|rk|pk)_(?:live|test)_[A-Za-z0-9]{16,}', // Stripe
  'whsec_[A-Za-z0-9]{24,}',               // Stripe webhooks
  'AKIA[0-9A-Z]{16}',                     // AWS
  'xox[baprs]-[A-Za-z0-9-]{10,}',         // Slack
  'gsk_[A-Za-z0-9]{20,}',                 // Groq
  'hf_[A-Za-z0-9]{30,}'                   // Hugging Face
].map((p) => `(?<![A-Za-z0-9_-])${p}`).join('|'), 'g');

function ipv4Valid(value) {
  return value.split('.').every((part) => Number(part) <= 255 && !(part.length > 1 && part.startsWith('0')));
}

/*
 * Les adresses de courriel, en un seul passage. Une expression « partie locale + @ + domaine » essayée à partir de
 * chaque caractère relisait toute la suite à chaque essai : sur un long texte sans adresse (des lettres, des
 * chiffres, des points), son temps croissait comme le carré de la longueur, et un seul message bloquait le processus.
 * Ici on part de chaque « @ » : la partie locale est lue vers la gauche (jusqu'à la fin de l'adresse précédente), le
 * domaine vers la droite, une seule fois. Mêmes adresses, aux mêmes endroits.
 */
const EMAIL_LOCAL = /[A-Za-z0-9._%+-]/;
const EMAIL_DOMAIN = /[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,}/y;
function findEmails(text) {
  const matches = [];
  let floor = 0;
  for (let at = text.indexOf('@'); at !== -1; at = text.indexOf('@', at + 1)) {
    let start = at;
    while (start > floor && EMAIL_LOCAL.test(text[start - 1])) start -= 1;
    if (start === at) continue;
    EMAIL_DOMAIN.lastIndex = at + 1;
    const domain = EMAIL_DOMAIN.exec(text);
    if (!domain) continue;
    const end = at + 1 + domain[0].length;
    matches.push({ index: start, value: text.slice(start, end) });
    floor = end;
    at = end - 1;
  }
  return matches;
}

/* Les clés privées, de leur en-tête à leur pied. Chercher le pied à partir de chaque en-tête relisait la suite du
   texte autant de fois qu'il y avait d'en-têtes sans pied : ici, sans pied plus loin, on s'arrête. */
function findPrivateKeys(text) {
  const matches = [];
  const begin = /-----BEGIN [A-Z ]*PRIVATE KEY-----/g;
  const end = /-----END [A-Z ]*PRIVATE KEY-----/g;
  for (let head = begin.exec(text); head; head = begin.exec(text)) {
    end.lastIndex = head.index + head[0].length;
    const foot = end.exec(text);
    if (!foot) {
      /* Sans ligne de fin, le bloc reste une clé : l'en-tête et les lignes en base64 qui le suivent (au moins une,
         de 16 caractères ou plus, sans espace). Une phrase qui cite seulement l'en-tête n'en est pas une. */
      const body = /^(?:\r?\n[A-Za-z0-9+/=]{16,})+/.exec(text.slice(head.index + head[0].length));
      if (body) matches.push({ index: head.index, value: text.slice(head.index, head.index + head[0].length + body[0].length) });
      break;
    }
    const stop = foot.index + foot[0].length;
    matches.push({ index: head.index, value: text.slice(head.index, stop) });
    begin.lastIndex = stop;
  }
  return matches;
}

const DETECTORS = [
  { type: 'privateKey', find: findPrivateKeys, valid: () => true },
  { type: 'jwt', pattern: () => /(?<![A-Za-z0-9_-])eyJ[A-Za-z0-9_-]{8,}\.eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}/g, valid: () => true },
  { type: 'apiKey', pattern: () => new RegExp(API_KEY.source, 'g'), valid: () => true },
  { type: 'ip', pattern: () => /(?<![\w.:])(?:\d{1,3}\.){3}\d{1,3}(?![\w.])|(?<![\w:])(?:[0-9a-f]{1,4}:){7}[0-9a-f]{1,4}(?![\w:])|(?<![\w:])(?:[0-9a-f]{1,4}:){1,6}:(?:[0-9a-f]{1,4}(?::[0-9a-f]{1,4}){0,5})?(?![\w:])/gi, valid: (value) => (value.includes('.') ? ipv4Valid(value) : (value.match(/:/g) || []).length >= 2) },
  { type: 'email', find: findEmails, valid: () => true },
  { type: 'iban', pattern: () => /\b[A-Z]{2}\d{2}(?: ?[A-Z0-9]{2,5}){3,8}\b/g, valid: ibanValid },
  { type: 'card', pattern: () => /\b(?:\d[ -]?){13,19}\b/g, valid: (value) => luhnValid(value.replace(/\D/g, '')) },
  {
    type: 'phone',
    pattern: () => /(?<![\w@])\+?\d[\d .()-]{7,17}\d(?![\w@])/g,
    valid: (value) => {
      const digits = value.replace(/\D/g, '');
      return digits.length >= 9 && digits.length <= 15 && !DATE_LIKE.test(value) && !luhnValid(digits);
    }
  }
];

const SECRET_TYPES = new Set(['privateKey', 'jwt', 'apiKey']);
const normal = (type, value) => {
  if (type === 'email' || type === 'ip') return value.toLowerCase();
  if (SECRET_TYPES.has(type)) return value.replace(/\s+/g, '');
  return value.replace(/[\s.()-]/g, '').toUpperCase();
};

/** Structured personal data in a text: [{ type, value, start, end }] (values stay in memory, never in events). */
function findPersonalData(text, types) {
  const found = [];
  const source = String(text);
  for (const detector of DETECTORS) {
    if (types && !types.includes(detector.type)) continue;
    /* Ce que les détecteurs précédents ont pris, dans l'ordre du texte : les trouvailles de celui-ci arrivent dans
       le même ordre, un seul curseur suffit (comparer chaque trouvaille à toutes les autres coûtait le carré de leur
       nombre). */
    const taken = found.slice().sort((a, b) => a.start - b.start);
    let cursor = 0;
    const matches = detector.find
      ? detector.find(source)
      : Array.from(source.matchAll(detector.pattern()), (match) => ({ index: match.index, value: match[0] }));
    for (const match of matches) {
      const end = match.index + match.value.length;
      while (cursor < taken.length && taken[cursor].end <= match.index) cursor += 1;
      const overlaps = cursor < taken.length && taken[cursor].start < end;
      if (overlaps || !detector.valid(match.value)) continue;
      found.push({ type: detector.type, value: match.value, key: normal(detector.type, match.value), start: match.index, end });
    }
  }
  return found.sort((a, b) => a.start - b.start);
}

module.exports = { findPersonalData, luhnValid, ibanValid, SECRET_TYPES };
