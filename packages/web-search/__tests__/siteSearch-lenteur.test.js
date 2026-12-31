/* La description de recherche vient du site visité : 100 Ko piégés ne doivent pas occuper le processus. */
const { performance } = require('node:perf_hooks');
const { openSearchUrl } = require('../src');

const contexte = { query: 'pain', pageUrl: 'https://exemple.fr/' };
const long = (piece) => piece.repeat(Math.ceil(95_000 / piece.length));

test.each([
  ['noms sans valeur', `<Url ${long('a:')}>`],
  ['balises jamais fermées', long('<Url ')],
  ['accolades jamais fermées', `<Url type="text/html" template="https://exemple.fr/?q={searchTerms}${long('{')}">`]
])('%s', (_nom, xml) => {
  const debut = performance.now();
  expect(openSearchUrl(xml, contexte)).toBeNull();
  expect(performance.now() - debut).toBeLessThan(1000);
});

test('une description ordinaire donne toujours son adresse', () => {
  expect(openSearchUrl('<Url type="text/html" template="https://exemple.fr/?q={searchTerms}"/>', contexte)).toBe('https://exemple.fr/?q=pain');
});
