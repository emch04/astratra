/*
 * Un serveur MCP hostile envoie un événement fait de milliers de lignes « data: » vides : la taille de l'événement
 * était recomptée en entier à chaque ligne, et 0,6 Mo occupait le processus près de deux secondes (16 Mo permis).
 */
const { performance } = require('node:perf_hooks');
const { ReadableStream } = require('node:stream/web');
const { readServerSentEvents } = require('../src/transports');

const flux = (texte, morceau = 65_536) => {
  const octets = Buffer.from(texte);
  let i = 0;
  return new ReadableStream({ pull(c) { if (i >= octets.length) return c.close(); c.enqueue(octets.subarray(i, i += morceau)); return undefined; } });
};
const lire = async (corps, options) => { const lus = []; for await (const e of readServerSentEvents(corps, options)) lus.push(e); return lus; };

test('chaque ligne compte dans la taille : un événement de lignes vides est refusé', async () => {
  await expect(lire(flux('data:\n'.repeat(5000)), { maxEventBytes: 1000 })).rejects.toThrow('event larger than 1000 bytes');
});

test('deux millions de lignes vides ne figent pas le processus', async () => {
  const debut = performance.now();
  await lire(flux('data:\n'.repeat(2_000_000)));
  expect(performance.now() - debut).toBeLessThan(8000);
}, 60_000);

test('un événement de plusieurs lignes est toujours lu, et le compte repart à zéro au suivant', async () => {
  const lus = await lire(flux('data: ab\ndata: cd\n\ndata: ef\ndata: gh\n\n'), { maxEventBytes: 6 });
  expect(lus.map((e) => e.data)).toEqual(['ab\ncd', 'ef\ngh']);
});
