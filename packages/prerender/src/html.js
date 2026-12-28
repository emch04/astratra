const GENERATOR_TAG = '<meta name="generator" content="Astratra">';

// Ce qui peut précéder ou remplir l'en-tête : un blanc, un commentaire, un doctype, ou une balise (une valeur
// entre guillemets peut contenir « > »).
const HEAD_TOKEN = /\s+|<!--[\s\S]*?-->|<[!?][^>]*>|<(\/?)([a-zA-Z][^\s/>]*)((?:[^>"']|"[^"]*"|'[^']*')*)>/y;
const HEAD_ELEMENTS = new Set(['base', 'link', 'meta', 'noscript', 'script', 'style', 'template', 'title']);
// Leur contenu est du texte : un script qui écrit « </head> » ou « <meta …> » ne ferme ni n'ouvre rien.
const RAW_TEXT = new Set(['noscript', 'script', 'style', 'template', 'title']);

function attributes(source) {
  const found = new Map();
  for (const [, name, ...values] of source.matchAll(/([^\s"'>/=]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]*)))?/g)) {
    const key = name.toLowerCase();
    if (!found.has(key)) found.set(key, values.find((value) => value !== undefined) ?? '');
  }
  return found;
}

/**
 * Pose `<meta name="generator" content="Astratra">` à la fin de l'en-tête, lu comme un navigateur le lit : les
 * commentaires et le contenu des scripts, styles et titres sont sautés, et la lecture s'arrête où l'en-tête finit
 * (`</head>`, `<body>`, un autre élément ou un texte). Rien n'est ajouté si l'en-tête porte déjà une balise
 * `generator` Astratra ou Humalis ; la balise d'un autre outil est gardée. Un fragment (ni doctype, ni `<html>`, ni
 * `<head>`) reste tel quel.
 */
function signHtml(html) {
  const input = String(html);
  let position = input.charCodeAt(0) === 0xfeff ? 1 : 0;
  let isPage = false;
  for (;;) {
    HEAD_TOKEN.lastIndex = position;
    const match = HEAD_TOKEN.exec(input);
    if (!match) break;
    const [token, closing, rawName = '', attrs = ''] = match;
    const name = rawName.toLowerCase();
    if (closing && (name === 'head' || name === 'body' || name === 'html')) break;
    if (!closing && name && name !== 'html' && name !== 'head' && !HEAD_ELEMENTS.has(name)) break;
    if (/^<!doctype/i.test(token) || (!closing && (name === 'html' || name === 'head'))) isPage = true;
    if (!closing && name === 'meta') {
      const meta = attributes(attrs);
      const content = (meta.get('content') || '').trim().toLowerCase();
      if ((meta.get('name') || '').toLowerCase() === 'generator' && (content === 'astratra' || content === 'humalis')) return input;
    }
    position += token.length;
    if (!closing && RAW_TEXT.has(name)) {
      const end = new RegExp(`</${name}[\\s/>]`, 'gi');
      end.lastIndex = position;
      const close = end.exec(input);
      if (!close) return input;
      position = close.index;
    }
  }
  return isPage ? input.slice(0, position) + GENERATOR_TAG + input.slice(position) : input;
}

function cleanHtml(html, { origin, siteUrl }) {
  let output = String(html).replaceAll(origin, siteUrl);
  if (!output.includes('data-astratra-prerendered=')) {
    output = output.replace(/<html(\s|>)/i, '<html data-astratra-prerendered="true"$1');
  }
  return signHtml(output);
}

function assertFreshShell(html) {
  if (String(html).includes('data-astratra-prerendered="true"')) {
    throw new Error('dist/index.html is already prerendered. Run a fresh Vite build first.');
  }
}

module.exports = { cleanHtml, signHtml, assertFreshShell };
