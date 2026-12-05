/**
 * Attaque : figer l'écran avec une réponse d'assistant.
 *
 * MarkdownView découpe chaque paragraphe en fragments (gras, italique, code, liens). Un délimiteur qui ne se ferme
 * jamais était relu jusqu'au bout du paragraphe, et cela à partir de chaque délimiteur : une réponse faite de « [ »
 * ou de « **a » répétés coûtait le carré de sa longueur. 40 000 caractères prenaient 0,7 seconde sur un ordinateur,
 * 200 000 plus de quinze, et bien davantage sur un téléphone : l'écran restait figé. Un contenu piégé peut faire
 * écrire une telle réponse à un assistant.
 *
 * L'essai monte le vrai composant et mesure l'analyse de la même réponse.
 *
 * Rejouer : pnpm --filter @astratra/native-ui exec jest __tests__/attaque-markdown-lent.render.test.js
 */
require('../test/dom');

jest.mock('react-native', () => require('../test/rn').reactNative(), { virtual: true });
jest.mock('react-native-reanimated', () => require('../test/rn').reanimated(), { virtual: true });
jest.mock('expo-glass-effect', () => require('../test/rn').glassEffect(), { virtual: true });
jest.mock('expo-blur', () => require('../test/rn').blur(), { virtual: true });
jest.mock('expo-linear-gradient', () => require('../test/rn').linearGradient(), { virtual: true });

globalThis.__platform = 'ios';

const React = require('react');
const { render, cleanup } = require('@testing-library/react');
const ui = require('../src');
const { parseInline, parseMarkdown } = require('../src/logic/markdown');

jest.setTimeout(180000);
afterEach(cleanup);

const N = 120000;
const rep = (motif) => motif.repeat(Math.ceil(N / motif.length));
const HOSTILES = {
  'des crochets ouvrants': rep('['),
  'des débuts d’image': rep('!['),
  'des débuts de lien': rep('[a]('),
  'du gras jamais fermé': rep('**a '),
  'du gras souligné jamais fermé': rep('__a '),
  'des crochets et un seul fermant': `${rep('[')}]`
};

test.each(Object.entries(HOSTILES))('une réponse de 120 000 caractères (%s) est découpée tout de suite', (_nom, reponse) => {
  const debut = Date.now();
  const blocs = parseMarkdown(reponse);
  expect(Date.now() - debut).toBeLessThan(1000);
  expect(blocs.length).toBeGreaterThan(0);
});

test('le composant affiche une telle réponse sans se figer', () => {
  const debut = Date.now();
  const { container } = render(React.createElement(ui.MarkdownView, { content: `Bonjour.\n\n${'**a '.repeat(8000)}` }));
  expect(Date.now() - debut).toBeLessThan(3000);
  expect(container.textContent).toContain('Bonjour.');
});

/* Le découpage d'origine, gardé ici comme référence : mêmes fragments, à la lettre. */
function parseInlineOrigine(source) {
  const text = String(source ?? '');
  const inlines = [];
  let plain = '';

  const flush = () => {
    if (plain) inlines.push({ kind: 'text', text: plain });
    plain = '';
  };

  let index = 0;
  while (index < text.length) {
    const rest = text.slice(index);

    const code = /^`([^`\n]+)`/.exec(rest);
    if (code) {
      flush();
      inlines.push({ kind: 'code', text: code[1] });
      index += code[0].length;
      continue;
    }

    const bold = /^(\*\*|__)(?=\S)([\s\S]*?\S)\1/.exec(rest);
    if (bold) {
      flush();
      inlines.push({ kind: 'bold', text: bold[2] });
      index += bold[0].length;
      continue;
    }

    /* Italic is recognised by the star only: a lone underscore appears in
       identifiers (`final_grade`) far more often than as a style intent, and
       taking it for a delimiter ate the word. */
    const italic = /^\*(?=[^\s*])([^*\n]*[^\s*])\*/.exec(rest);
    if (italic) {
      flush();
      inlines.push({ kind: 'italic', text: italic[1] });
      index += italic[0].length;
      continue;
    }

    const link = /^\[([^\]\n]*)\]\(([^)\s]+)\)/.exec(rest);
    if (link) {
      flush();
      inlines.push({ kind: 'link', text: link[1] || link[2], href: link[2] });
      index += link[0].length;
      continue;
    }

    plain += text[index];
    index += 1;
  }

  flush();
  return inlines;
}

test('négatif : deux cent mille paragraphes tirés au hasard sont découpés exactement comme avant', () => {
  let graine = 20261207;
  const hasard = (n) => { graine = (graine * 1103515245 + 12345) % 2147483648; return graine % n; };
  const morceaux = ['\n', ' ', '  ', '\t', '*', '**', '***', '_', '__', '`', '``', '[', ']', '(', ')', '](', '[a](b)', '[lien](https://x.test)', '[](x)', '[a]( b)', 'a', 'mot', 'mot ', ' mot',
    'é', '😀', 'x*', '*x', '**x', 'x**', '__x', 'x__', '`x', 'x`', '!', '\u00a0', '\u2028', '\r', '#', '-'];
  for (let tour = 0; tour < 200000; tour += 1) {
    let texte = '';
    for (let i = hasard(14); i >= 0; i -= 1) texte += morceaux[(hasard(977) + tour) % morceaux.length];
    expect([texte, parseInline(texte)]).toEqual([texte, parseInlineOrigine(texte)]);
  }
});

test('négatif : une réponse ordinaire garde son gras, son italique, son code et ses liens', () => {
  expect(parseInline('Un **mot** en *italique*, du `code` et [un lien](https://example.test), puis une * étoile seule.')).toEqual([
    { kind: 'text', text: 'Un ' }, { kind: 'bold', text: 'mot' }, { kind: 'text', text: ' en ' }, { kind: 'italic', text: 'italique' },
    { kind: 'text', text: ', du ' }, { kind: 'code', text: 'code' }, { kind: 'text', text: ' et ' },
    { kind: 'link', text: 'un lien', href: 'https://example.test' }, { kind: 'text', text: ', puis une * étoile seule.' }
  ]);
});
