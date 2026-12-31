const { createResponseCleaner } = require('../src');

/* Une réponse d'IA est du texte libre : quelques centaines de caractères bien choisis (un objet JSON jamais refermé,
   demandé par la personne qui parle) bloquaient tout le serveur, le temps doublant à chaque clé de plus. */
const cleaner = createResponseCleaner({ shared: { payloadKeys: ['answer'], titleKeys: ['title'], closingPhrases: ['voilà'], openers: ['Bonjour'] } });
const quick = (text, ms = 400) => {
  const started = Date.now();
  const out = cleaner.clean(text);
  expect(Date.now() - started).toBeLessThan(ms);
  return out;
};

describe('le nettoyage reste rapide sur un objet JSON jamais refermé', () => {
  test.each([
    ['listes', `Voici {${'"a":[],'.repeat(60)} fin`],
    ['objets', `Voici {${'"a":{},'.repeat(60)} fin`],
    ['débuts répétés', `Voici ${'{"a":[1,'.repeat(4000)} fin`],
    ['espaces', `Voici {"a":1${' '.repeat(6000)}x`],
    ['lignes vides', `Voici${'\n'.repeat(60_000)}x`],
    ['lignes vides et espaces', `Voici${'\n '.repeat(30_000)}x`]
  ])('%s', (_name, text) => { expect(quick(text)).toContain('Voici'); });
});

describe('les objets bien formés sont toujours convertis', () => {
  test('au milieu d’une phrase', () => {
    expect(cleaner.clean('Voici {"title":"Loi", "text":"Une règle", "n":[1,2]} pour toi')).toBe('Voici **Loi**\n\nUne règle\n\n- 1\n- 2 pour toi');
  });
  test('une accolade dans un texte ne ferme pas l’objet, une seule clé ne compte pas', () => {
    expect(cleaner.clean('x {"a":"}","b":"c"} y')).toBe('x }\n\nc y');
    expect(cleaner.clean('x {"a":"b"} y')).toBe('x {"a":"b"} y');
  });
  test('après une courte introduction', () => {
    expect(cleaner.clean('Réponse :\n\n{"answer":"Oui, demain."}')).toBe('Réponse :\n\nOui, demain.');
  });
});
