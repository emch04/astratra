/**
 * Attaque : un lien d'une réponse d'IA ouvre n'importe quoi au toucher.
 *
 * MarkdownView affiche les réponses d'un assistant, donc un texte qu'un contenu piégé peut dicter (une page lue, un
 * document, un courriel : injection de prompt). Un lien Markdown y était rendu touchable quel que soit son schéma, et
 * le toucher appelait Linking.openURL tel quel : « [Voir le reçu](tel:+33899…) » compose un numéro surtaxé,
 * « sms: » prépare un message, un schéma d'application ouvre un lien profond (de cette application ou d'une autre)
 * avec les paramètres de l'attaquant. Le texte affiché ne dit rien de la destination.
 *
 * L'essai monte le vrai composant (React, modules natifs remplacés comme dans les autres essais de rendu) et touche
 * les liens : ce qui arrive à Linking.openURL est ce que le téléphone ouvrirait.
 *
 * Rejouer : pnpm --filter @astratra/native-ui exec jest __tests__/attaque-liens.render.test.js
 */
require('../test/dom');

jest.mock('react-native', () => require('../test/rn').reactNative(), { virtual: true });
jest.mock('react-native-reanimated', () => require('../test/rn').reanimated(), { virtual: true });
jest.mock('expo-glass-effect', () => require('../test/rn').glassEffect(), { virtual: true });
jest.mock('expo-blur', () => require('../test/rn').blur(), { virtual: true });
jest.mock('expo-linear-gradient', () => require('../test/rn').linearGradient(), { virtual: true });

globalThis.__platform = 'ios';

const React = require('react');
const { render, fireEvent, cleanup } = require('@testing-library/react');
const ui = require('../src');
const { parseMarkdown } = require('../src/logic/markdown');

const h = React.createElement;

beforeEach(() => { globalThis.__links = []; });
afterEach(cleanup);

const PIEGES = [
  'tel:+33899000000',
  'sms:+33899000000?body=OUI',
  'TEL:+33899000000',
  'facetime:quelquun@example.test',
  'banque://virement?vers=FR7600000000&montant=900',
  'intent://scan/#Intent;scheme=zxing;end',
  'file:///data/user/0/app/secrets.json',
  'javascript:alert(1)',
  'data:text/html;base64,PHNjcmlwdD4=',
  'itms-services://?action=download-manifest&url=https://example.test/app.plist'
];

test('un lien au schéma dangereux n’est pas touchable : rien n’arrive à Linking.openURL', () => {
  const contenu = PIEGES.map((href, i) => `- [Voir le reçu ${i}](${href})`).join('\n');
  const { container, queryAllByRole } = render(h(ui.MarkdownView, { content: contenu }));
  for (const lien of queryAllByRole('link')) fireEvent.click(lien);
  expect(globalThis.__links).toEqual([]);
  expect(queryAllByRole('link')).toHaveLength(0);
  /* Le texte reste lisible, sans se présenter comme un lien. */
  expect(container.textContent).toContain('Voir le reçu 0');
});

test('la fonction d’ouverture donnée par l’application ne reçoit pas non plus ces liens', () => {
  const onLinkPress = jest.fn();
  const { queryAllByRole } = render(h(ui.MarkdownView, { content: PIEGES.map((href) => `[ici](${href})`).join(' et '), onLinkPress }));
  for (const lien of queryAllByRole('link')) fireEvent.click(lien);
  expect(onLinkPress).not.toHaveBeenCalled();
});

test('négatifs : les liens web et les adresses de courriel s’ouvrent ; l’application peut permettre un schéma à elle', () => {
  const contenu = 'Voir [la doc](https://example.test/doc?a=1), [en clair](http://example.test) ou [écrire](mailto:aide@example.test).';
  const { getAllByRole } = render(h(ui.MarkdownView, { content: contenu }));
  for (const lien of getAllByRole('link')) fireEvent.click(lien);
  expect(globalThis.__links).toEqual(['https://example.test/doc?a=1', 'http://example.test', 'mailto:aide@example.test']);
  cleanup();

  const onLinkPress = jest.fn();
  const vue = render(h(ui.MarkdownView, { content: '[ouvrir la fiche](monapp://fiche/12) et [appeler](tel:+33100000000)', onLinkPress, linkSchemes: ['https', 'monapp'] }));
  for (const lien of vue.getAllByRole('link')) fireEvent.click(lien);
  expect(onLinkPress.mock.calls).toEqual([['monapp://fiche/12']]);
});

test('l’analyse garde le lien tel qu’écrit : c’est l’affichage qui décide', () => {
  const [bloc] = parseMarkdown('[x](tel:+33899000000)');
  expect(JSON.stringify(bloc)).toContain('tel:+33899000000');
});
