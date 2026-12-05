/*
 * Attaque : bloquer le serveur avec une réponse de modèle, un titre de résultat de recherche ou un texte à lire.
 *
 * plainText et tidyMarkdown nettoient ce qu'un modèle a écrit avant de l'afficher ou de le dire. Quatre de leurs
 * recherches repartaient de chaque caractère d'une longue suite (sauts de ligne, blancs, « [ ») et relisaient la suite
 * à chaque fois : 100 000 caractères occupaient le processus de quatre à dix secondes. Un modèle qu'un contenu piégé
 * fait répéter un caractère, ou un fournisseur qui renvoie une réponse démesurée, suffisait.
 *
 * L'essai monte une route comme une application (Express 5, vraies requêtes HTTP) qui nettoie un texte, pendant qu'un
 * autre client demande l'état du service.
 *
 * Rejouer : pnpm --filter @astratra/ai exec jest __tests__/attaque-mise-en-forme-lente.test.js
 */
/* Express est une dépendance de @astratra/core, dont ce pack dépend : on prend le sien. */
const express = require(require.resolve('express', { paths: [require.resolve('@astratra/core')] }));
const { plainText, tidyMarkdown } = require('../src');

jest.setTimeout(180000);

async function monter() {
  const app = express();
  app.use(express.json({ limit: '2mb' }));
  app.post('/nettoyer', (req, res) => res.json({ simple: plainText(req.body.texte).length, propre: tidyMarkdown(req.body.texte).length }));
  app.get('/sante', (req, res) => res.json({ ok: true }));
  const serveur = await new Promise((resolve) => { const s = app.listen(0, '127.0.0.1', () => resolve(s)); });
  const base = `http://127.0.0.1:${serveur.address().port}`;
  const chrono = async (travail) => { const debut = Date.now(); await travail(); return Date.now() - debut; };
  return {
    nettoyer: (texte) => chrono(async () => (await globalThis.fetch(`${base}/nettoyer`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ texte }) })).json()),
    sante: () => chrono(async () => (await globalThis.fetch(`${base}/sante`)).json()),
    fermer: () => new Promise((resolve) => serveur.close(resolve))
  };
}

const N = 100000;
const rep = (motif) => motif.repeat(Math.ceil(N / motif.length));
const HOSTILES = {
  'des sauts de ligne': rep('\n'),
  'des blancs avant un mot': `${rep(' ')}x`,
  'des tabulations avant un mot': `${rep('\t')}x`,
  'des crochets ouvrants': rep('['),
  'des débuts de lien': rep('[a]('),
  'des lignes de blancs': rep(' \n')
};

test.each(Object.entries(HOSTILES))('un texte de 100 000 caractères (%s) est nettoyé tout de suite', async (_nom, texte) => {
  const s = await monter();
  try {
    const [nettoyage, attente] = await Promise.all([s.nettoyer(texte), new Promise((resolve) => setTimeout(resolve, 30)).then(() => s.sante())]);
    expect(nettoyage).toBeLessThan(1000);
    expect(attente).toBeLessThan(1000);
  } finally {
    await s.fermer();
  }
});

/* Les deux fonctions d'origine, gardées ici comme référence : même texte rendu, à la lettre. */
function plainTextOrigine(text) {
  return String(text === null || text === undefined ? '' : text)
    .replace(/^#{1,6}\s+/gm, '')
    .replace(/^>\s?/gm, '')
    .replace(/^\s*[-*•]\s+/gm, '')
    .replace(/\*\*([^*]+)\*\*/g, '$1')
    .replace(/__([^_]+)__/g, '$1')
    .replace(/\*([^*\s][^*]*)\*/g, '$1')
    .replace(/`([^`]+)`/g, '$1')
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    .replace(/ ?\*+ ?/g, ' ')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

function tidyMarkdownOrigine(text, options = {}) {
  let out = String(text === null || text === undefined ? '' : text)
    .replace(/```\w*\n?/g, '')
    /* A rule drawn across ("---", "***") is only a pause: a blank line. */
    .replace(/^[ \t]*([-*_])(?:[ \t]*\1){2,}[ \t]*$/gm, '')
    /* Tables: the separator row goes, each row becomes "a · b · c". */
    .replace(/^[ \t]*\|[ \t:|-]+\|[ \t]*(\n|$)/gm, '')
    .replace(/^[ \t]*\|(.*)\|[ \t]*$/gm, (_row, cells) => cells.split('|').map((cell) => cell.trim()).filter(Boolean).join(' · '))
    .replace(/^#{1,6}\s+(.+)$/gm, '### $1')
    .replace(/^(\s*)[*•]\s+/gm, '$1- ')
    .replace(/__([^_\n]+)__/g, '**$1**')
    .replace(/(^|[^*])\*(?!\*)([^*\n]+?)\*(?!\*)/g, '$1$2')
    .replace(/(^|[^*])\*(?!\*)/g, '$1')
    .replace(/`([^`]+)`/g, '$1')
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1');
  for (const pattern of options.remove || []) {
    if (!(pattern instanceof RegExp) || !pattern.global) throw new Error('tidyMarkdown: every options.remove entry must be a global RegExp.');
    out = out.replace(pattern, '');
  }
  if (options.removeEmoji) {
    out = out.replace(/[\p{Extended_Pictographic}\p{Emoji_Modifier}\u{FE0F}\u{200D}]/gu, '');
  }
  return out
    .replace(/(\S)[ \t]{2,}/g, '$1 ')
    .replace(/[ \t]+$/gm, '')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}


test('négatif : cent mille textes tirés au hasard sont nettoyés exactement comme avant', () => {
  let graine = 20261206;
  const hasard = (n) => { graine = (graine * 1103515245 + 12345) % 2147483648; return graine % n; };
  const morceaux = ['\n', '\n', '\n\n', ' ', '  ', '\t', '- ', '* ', '• ', '-', '*', '**', '__', '_', '`', '[', ']', '(', ')', '[a](b)', '[lien](https://x.test)', '# ', '## Titre', '> ', '|',
    '| a | b |', '|---|---|', '```', 'mot', 'mot ', 'x', 'é', '😀', '---', '***', '1. ', '\r', '\u2028', '\u00a0'];
  for (let tour = 0; tour < 100000; tour += 1) {
    let texte = '';
    for (let i = hasard(18); i >= 0; i -= 1) texte += morceaux[(hasard(977) + tour) % morceaux.length];
    expect([texte, plainText(texte)]).toEqual([texte, plainTextOrigine(texte)]);
    expect([texte, tidyMarkdown(texte)]).toEqual([texte, tidyMarkdownOrigine(texte)]);
  }
});

test('négatif : une réponse ordinaire garde ses titres, ses listes et le texte de ses liens', () => {
  const reponse = '## Résumé\n\n* Premier **point** avec [un lien](https://example.test)\n* Second point   \n\n| Plan | Prix |\n|---|---|\n| Base | 19 |';
  expect(tidyMarkdown(reponse)).toBe('### Résumé\n\n- Premier **point** avec un lien\n- Second point\n\nPlan · Prix\nBase · 19');
  expect(plainText(reponse)).toBe(plainTextOrigine(reponse));
});
