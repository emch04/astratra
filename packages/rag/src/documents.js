const { createHash } = require('crypto');

const decodeEntities = (value) => String(value).replace(/&(#(?:x[0-9a-f]+|\d+)|amp|lt|gt|quot|apos|nbsp);/gi, (whole, entity) => {
  const named = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' };
  if (named[entity.toLowerCase()]) return named[entity.toLowerCase()];
  const code = entity[1]?.toLowerCase() === 'x' ? parseInt(entity.slice(2), 16) : Number(entity.slice(1));
  return Number.isInteger(code) && code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : whole;
});
const clean = (text) => decodeEntities(text).replace(/[\u200b\u00ad]/g, '').replace(/\s+/g, ' ').trim();

/*
 * Le découpage se fait en un seul passage. Chercher « une ouverture, n'importe quoi, une fermeture » par expression
 * régulière relisait toute la suite à partir de chaque ouverture : un document fait d'ouvertures sans fermeture
 * (« <p » répété, « [ » répété) coûtait le carré de sa longueur, et 200 Ko bloquaient le processus plus de dix
 * secondes. Les fonctions ci-dessous rendent les mêmes blocs, à la lettre.
 */

/* La fermeture « </nom> » après `from`, sans tenir compte de la casse. Quand il n'y en a plus, on le retient : plus
   loin, il n'y en aura pas davantage. */
function closingFinder(text) {
  const exhausted = new Set();
  return (name, from) => {
    const key = name.toLowerCase();
    if (exhausted.has(key)) return null;
    const pattern = new RegExp(`</${key}>`, 'gi');
    pattern.lastIndex = from;
    const found = pattern.exec(text);
    if (!found) { exhausted.add(key); return null; }
    return { start: found.index, end: found.index + found[0].length };
  };
}

/* Les éléments `<nom …>…</nom>` de `text` dont le nom répond à `opening` (collante, sans casse), de gauche à droite et
   sans chevauchement : { start, end, tag, attributes, content }. */
function elementsOf(text, opening) {
  const elements = [];
  const closingOf = closingFinder(text);
  for (let at = text.indexOf('<'); at !== -1; at = text.indexOf('<', at)) {
    opening.lastIndex = at;
    const head = opening.exec(text);
    if (!head) { at += 1; continue; }
    const close = text.indexOf('>', at + head[0].length);
    if (close === -1) break; // plus aucune balise ne se ferme : plus aucun élément
    const closing = closingOf(head[1], close + 1);
    if (!closing) { at += 1; continue; }
    elements.push({ start: at, end: closing.end, tag: head[1], attributes: text.slice(at + head[0].length, close), content: text.slice(close + 1, closing.start) });
    at = closing.end;
  }
  return elements;
}

const REMOVED = /<(script|style|aside|nav|form|textarea)\b/iy;
const BLOCK = /<(h[1-6]|p|li|blockquote)\b/iy;
const BREAK = /<br\b/iy;

/* Retire de `text` chaque balise (de « < » au premier « > » qui suit) retenue par `keep` ; `replacement` la remplace. */
function replaceTags(text, keep, replacement) {
  let out = '';
  let from = 0;
  for (let at = text.indexOf('<'); at !== -1; at = text.indexOf('<', at)) {
    if (!keep(at)) { at += 1; continue; }
    const close = text.indexOf('>', at);
    if (close === -1) break;
    out += text.slice(from, at) + replacement;
    from = close + 1;
    at = from;
  }
  return out + text.slice(from);
}

function htmlBlocks(html) {
  const source = String(html ?? '');
  let body = '';
  let from = 0;
  for (const element of elementsOf(source, REMOVED)) {
    body += source.slice(from, element.start);
    from = element.end;
  }
  body += source.slice(from);
  const blocks = [];
  for (const { tag, attributes, content } of elementsOf(body, BLOCK)) {
    const withoutBreaks = replaceTags(content, (at) => { BREAK.lastIndex = at; return BREAK.test(content); }, ' ');
    const text = clean(replaceTags(withoutBreaks, () => true, ''));
    if (!text) continue;
    const number = /data-(?:pnum|paragraph)=["'](\d+)["']/.exec(attributes)?.[1];
    const kind = /^h/.test(tag) ? 'heading' : /\bquestion\b|\bqu\b/.test(attributes) ? 'question' : 'paragraph';
    blocks.push({ kind, text, ...(number ? { number: Number(number) } : {}) });
  }
  return blocks;
}

/* « [texte](adresse) » et « ![texte](adresse) » deviennent « texte », en un passage. */
function unlink(line) {
  let out = '';
  let from = 0;
  for (let at = line.indexOf('['); at !== -1; at = line.indexOf('[', at)) {
    const bracket = line.indexOf(']', at + 1);
    if (bracket === -1) break; // plus aucun crochet fermant : plus aucun lien
    if (bracket === at + 1) { at += 1; continue; }
    /* Le texte d'un lien va jusqu'au premier « ] » : s'il n'ouvre pas une adresse, aucun « [ » avant lui ne fait un lien. */
    if (line[bracket + 1] !== '(') { at = bracket + 1; continue; }
    const paren = line.indexOf(')', bracket + 2);
    if (paren === -1) break;
    const start = at > from && line[at - 1] === '!' ? at - 1 : at;
    out += line.slice(from, start) + line.slice(at + 1, bracket);
    from = paren + 1;
    at = from;
  }
  return out + line.slice(from);
}

function markdownBlocks(markdown) {
  return String(markdown ?? '').replace(/```[\s\S]*?```/g, '').split(/\n\s*\n/).flatMap((part) => {
    const lines = part.trim().split('\n');
    if (!lines[0]) return [];
    const heading = /^#{1,6}\s+(.+)$/.exec(lines[0]);
    const text = clean(lines.map((line) => unlink(line.replace(/^\s*(?:[-*+] |\d+[.)] )/, '')).replace(/[*_`~]/g, '')).join(' '));
    return [{ kind: heading ? 'heading' : 'paragraph', text: heading ? clean(heading[1]) : text }];
  }).filter((block) => block.text);
}
function textBlocks(text) {
  return String(text ?? '').split(/\n\s*\n/).map((part) => ({ kind: 'paragraph', text: clean(part) })).filter((part) => part.text);
}
function normalizeDocument(input, { extractors = {}, format = input?.format || 'text' } = {}) {
  if (!input || typeof input !== 'object' || !input.id) throw new TypeError('INVALID_DOCUMENT');
  const extractor = extractors[format] || { html: htmlBlocks, markdown: markdownBlocks, text: textBlocks }[format];
  if (typeof extractor !== 'function') throw new TypeError('EXTRACTOR_REQUIRED');
  const blocks = extractor(input.content ?? input.text ?? '', input);
  if (!Array.isArray(blocks) || blocks.some((block) => !block || !['heading', 'question', 'paragraph'].includes(block.kind) || typeof block.text !== 'string')) throw new TypeError('INVALID_BLOCKS');
  const normalized = blocks.map((block) => ({ ...block, text: clean(block.text) })).filter((block) => block.text);
  return { id: String(input.id), version: input.version ?? null, title: clean(input.title ?? ''), format, metadata: input.metadata || {}, blocks: normalized };
}
function contentHash(value) {
  return createHash('sha256').update(typeof value === 'string' ? value : JSON.stringify(value)).digest('hex');
}
module.exports = { normalizeDocument, htmlBlocks, markdownBlocks, textBlocks, contentHash };
