/*
 * Une ligne de journal est écrite par celui qui envoie la requête. 100 Ko de « a-a-a- » occupaient le processus dix
 * secondes. Le nettoyage se fait en une lecture, et trouve exactement les mêmes choses (comparé sur 7,7 millions de textes).
 */
const { performance } = require('node:perf_hooks');
const { createRedactor } = require('../src');

const { redact, inspect } = createRedactor();
const long = (piece) => piece.repeat(Math.ceil(100_000 / piece.length));

test.each(['a-', 'a', 'a.', '1', 'a@', 'x@a.', 'a:', 'a://', 'eyJaaaaa-', 'eyJaaaaa.', '-----BEGIN PRIVATE KEY-----', 'secret ', 'token', 'secret-'])('100 Ko de %j sont lus sans attendre', (piece) => {
  const start = performance.now();
  redact({ message: long(piece) });
  expect(performance.now() - start).toBeLessThan(1000);
});

test.each([
  ['a@b.com-x@y.fr', '[EMAIL][EMAIL]'],
  ['id-eyJaaaaa.eyJbbbbb.c', 'id-[JWT]'],
  ['x.eyJaaaaa.eyJbbbbb.c', 'x.[JWT]'],
  ['9+https://moi:motdepasse@hote/', '9+https://[REDACTED]@hote/'],
  ['my-api_key="abc"', 'my-api_key="[REDACTED]"']
])('%j', (text, expected) => {
  expect(redact(text)).toBe(expected);
});

test('un secret au milieu d’un long texte est retiré, et compté', () => {
  const { value, found } = inspect(`${long('a-')} moi@exemple.fr`);
  expect(value.endsWith('[EMAIL]')).toBe(true);
  expect(found.email).toBe(1);
});
