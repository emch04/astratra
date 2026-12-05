/*
 * Attaque : bloquer le serveur avec un document à indexer.
 *
 * Avant d'indexer un document, le pack le découpe en blocs (titres, paragraphes). Le découpage du HTML et du Markdown
 * cherchait « une ouverture, n'importe quoi, une fermeture » à partir de chaque ouverture : un document fait
 * d'ouvertures sans fermeture (« [ » répété, « <p » répété, « <nav> » répété) relisait toute la suite à chaque fois.
 * 200 Ko occupaient le processus de onze à quinze secondes, un méga-octet plusieurs minutes, pendant lesquelles il ne
 * répondait à personne. Tout produit qui indexe les documents de ses utilisateurs était exposé.
 *
 * L'essai monte une route de dépôt comme une application (Express 5, vraies requêtes HTTP) : un client dépose le
 * document, un autre demande l'état du service pendant ce temps.
 *
 * Rejouer : pnpm --filter @astratra/rag exec jest __tests__/attaque-document-lent.test.js
 */
const http = require('node:http');
const { normalizeDocument, htmlBlocks, markdownBlocks } = require('../src');

jest.setTimeout(180000);

/* Le pack n'a pas Express dans ses dépendances : la route est écrite sur node:http, comme le ferait une application. */
async function monter() {
  const serveur = http.createServer((req, res) => {
    if (req.url === '/sante') { res.end('ok'); return; }
    const morceaux = [];
    req.on('data', (m) => morceaux.push(m));
    req.on('end', () => {
      const depot = JSON.parse(Buffer.concat(morceaux).toString('utf8'));
      const document = normalizeDocument({ id: 'depot', format: depot.format, content: depot.content });
      res.setHeader('content-type', 'application/json');
      res.end(JSON.stringify({ blocs: document.blocks.length }));
    });
  });
  await new Promise((resolve) => serveur.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${serveur.address().port}`;
  const chrono = async (travail) => { const debut = Date.now(); await travail(); return Date.now() - debut; };
  return {
    deposer: (format, content) => chrono(async () => (await globalThis.fetch(`${base}/documents`, { method: 'POST', body: JSON.stringify({ format, content }) })).json()),
    sante: () => chrono(async () => (await globalThis.fetch(`${base}/sante`)).text()),
    fermer: () => new Promise((resolve) => serveur.close(resolve))
  };
}

const N = 200000;
const rep = (motif) => motif.repeat(Math.ceil(N / motif.length));
const HOSTILES = [
  ['markdown', 'des crochets ouvrants', rep('[')],
  ['markdown', 'des débuts d’image', rep('![')],
  ['markdown', 'des débuts de lien', rep('[a](')],
  ['html', 'des « <p » jamais fermés', rep('<p ')],
  ['html', 'des paragraphes jamais fermés', rep('<p>')],
  ['html', 'des titres jamais fermés', rep('<h1>')],
  ['html', 'des éléments de liste jamais fermés', rep('<li>x')],
  ['html', 'des « <nav » jamais fermés', rep('<nav ')],
  ['html', 'des scripts jamais fermés', rep('<script>')],
  ['html', 'un paragraphe plein de « < »', `<p>${rep('<')}</p>`],
  ['html', 'un paragraphe plein de « <br »', `<p>${rep('<br ')}</p>`]
];

test.each(HOSTILES)('un document %s de 200 Ko (%s) est découpé tout de suite', async (format, _nom, contenu) => {
  const s = await monter();
  try {
    const [depot, attente] = await Promise.all([
      s.deposer(format, contenu),
      new Promise((resolve) => setTimeout(resolve, 30)).then(() => s.sante())
    ]);
    expect(depot).toBeLessThan(1000);
    expect(attente).toBeLessThan(1000);
  } finally {
    await s.fermer();
  }
});

/* Les découpages d'origine, gardés ici comme référence : mêmes blocs, à la lettre. */
const decodeEntities = (value) => String(value).replace(/&(#(?:x[0-9a-f]+|\d+)|amp|lt|gt|quot|apos|nbsp);/gi, (whole, entity) => {
  const named = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' };
  if (named[entity.toLowerCase()]) return named[entity.toLowerCase()];
  const code = entity[1]?.toLowerCase() === 'x' ? parseInt(entity.slice(2), 16) : Number(entity.slice(1));
  return Number.isInteger(code) && code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : whole;
});
const clean = (text) => decodeEntities(text).replace(/[\u200b\u00ad]/g, '').replace(/\s+/g, ' ').trim();
function htmlBlocksOrigine(html) {
  const body = String(html ?? '').replace(/<(script|style|aside|nav|form|textarea)\b[^>]*>[\s\S]*?<\/\1>/gi, '');
  const blocks = [];
  for (const [, tag, attributes, content] of body.matchAll(/<(h[1-6]|p|li|blockquote)\b([^>]*)>([\s\S]*?)<\/\1>/gi)) {
    const text = clean(content.replace(/<br\b[^>]*\/?\s*>/gi, ' ').replace(/<[^>]*>/g, ''));
    if (!text) continue;
    const number = /data-(?:pnum|paragraph)=["'](\d+)["']/.exec(attributes)?.[1];
    const kind = /^h/.test(tag) ? 'heading' : /\bquestion\b|\bqu\b/.test(attributes) ? 'question' : 'paragraph';
    blocks.push({ kind, text, ...(number ? { number: Number(number) } : {}) });
  }
  return blocks;
}
function markdownBlocksOrigine(markdown) {
  return String(markdown ?? '').replace(/```[\s\S]*?```/g, '').split(/\n\s*\n/).flatMap((part) => {
    const lines = part.trim().split('\n');
    if (!lines[0]) return [];
    const heading = /^#{1,6}\s+(.+)$/.exec(lines[0]);
    const text = clean(lines.map((line) => line.replace(/^\s*(?:[-*+] |\d+[.)] )/, '').replace(/!?\[([^\]]+)\]\([^)]*\)/g, '$1').replace(/[*_`~]/g, '')).join(' '));
    return [{ kind: heading ? 'heading' : 'paragraph', text: heading ? clean(heading[1]) : text }];
  }).filter((block) => block.text);
}

let graine = 20261205;
const hasard = (n) => { graine = (graine * 1103515245 + 12345) % 2147483648; return graine % n; };
const tirer = (morceaux, max) => { let texte = ''; for (let i = hasard(max); i >= 0; i -= 1) texte += morceaux[hasard(morceaux.length)]; return texte; };

test('négatif : vingt mille documents HTML tirés au hasard donnent les mêmes blocs qu’avant', () => {
  const morceaux = ['<p>', '</p>', '<P>', '</P>', '<p class="question" data-pnum="12">', '<h2>', '</h2>', '</H2>', '<li>', '</li>', '<blockquote>', '</blockquote>',
    '<script>', '</script>', '</SCRIPT>', '<nav class="x">', '</nav>', '<style>', '</style>', '<br>', '<br/>', '<BR >', '<br', '<b>', '</b>', '<', '>', '<<', 'İ', 'texte ', 'un mot', ' ', '\n', '&amp;', '&#233;', '<pre>', '<p', ' qu ', '</', '/>'];
  for (let tour = 0; tour < 20000; tour += 1) {
    const html = tirer(morceaux, 16);
    expect([html, htmlBlocks(html)]).toEqual([html, htmlBlocksOrigine(html)]);
  }
});

test('négatif : vingt mille documents Markdown tirés au hasard donnent les mêmes blocs qu’avant', () => {
  const morceaux = ['[', ']', '(', ')', '!', '![', '](', '[a]', '[lien](https://example.test)', '![image](a.png)', '[]', 'texte ', '# ', '## Titre', '- ', '1. ', '*', '_', '`', '```', '\n', '\n\n', ' ', 'mot', '~', '[[', ']]', '))'];
  for (let tour = 0; tour < 20000; tour += 1) {
    const markdown = tirer(morceaux, 16);
    expect([markdown, markdownBlocks(markdown)]).toEqual([markdown, markdownBlocksOrigine(markdown)]);
  }
});

test('négatif : un document ordinaire garde ses titres, ses paragraphes numérotés et ses questions', () => {
  const html = '<nav><p>menu</p></nav><h1>Titre &amp; sous-titre</h1><p data-pnum="3">Un <b>paragraphe</b><br/>sur deux lignes.</p><p class="qu">Une question ?</p><script>var p = "<p>non</p>";</script><li>Un point</li>';
  expect(htmlBlocks(html)).toEqual([
    { kind: 'heading', text: 'Titre & sous-titre' },
    { kind: 'paragraph', text: 'Un paragraphe sur deux lignes.', number: 3 },
    { kind: 'question', text: 'Une question ?' },
    { kind: 'paragraph', text: 'Un point' }
  ]);
  expect(markdownBlocks('# Titre\n\nVoir [la doc](https://example.test) et ![un schéma](s.png).\n\n- un *point*\n- deux\n\n```\ncode [ignoré](x)\n```')).toEqual([
    { kind: 'heading', text: 'Titre' },
    { kind: 'paragraph', text: 'Voir la doc et un schéma.' },
    { kind: 'paragraph', text: 'un point deux' }
  ]);
});
