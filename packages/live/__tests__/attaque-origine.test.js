/*
 * Attaque : ouvrir un appel au nom de quelqu'un depuis la page d'un autre site.
 *
 * Un navigateur joint ses cookies à l'ouverture d'un WebSocket, y compris depuis une autre origine du même site (un
 * sous-domaine voisin, une page de contenu d'utilisateurs), et rien n'empêche une page de l'ouvrir : pas de requête
 * préalable, pas de règle de même origine. attachLive laissait l'authentification décider seule : avec une session
 * par cookie, la page d'un autre site ouvrait un appel au nom de la victime (ses minutes, ses outils, sa voix).
 * La seule défense est de regarder l'en-tête Origin, que le navigateur écrit et qu'une page ne peut pas changer.
 *
 * L'essai monte le service sur un vrai serveur HTTP avec un vrai serveur WebSocket ; l'attaquant se connecte comme le
 * ferait le navigateur de la victime (cookie de session, Origin de la page de l'attaquant).
 *
 * Rejouer : pnpm --filter @astratra/live exec jest __tests__/attaque-origine.test.js
 */
const http = require('node:http');
const { WebSocket, WebSocketServer } = require('ws');
const { attachLive } = require('../src');

async function monter(options = {}) {
  const ouverts = [];
  const serveur = http.createServer((req, res) => res.end('ok'));
  const live = attachLive({
    httpServer: serveur,
    websocketServer: new WebSocketServer({ noServer: true }),
    /* La session vient du cookie, comme pour une application web. */
    authenticate: async (request) => (/(^|;\s*)session=alice(;|$)/.test(request.headers.cookie || '') ? { userId: 'alice' } : null),
    createSession: ({ context }) => { ouverts.push(context.userId); return { start: async () => {}, receive: async () => {}, close: async () => {} }; },
    ...options
  });
  await new Promise((resolve) => serveur.listen(0, '127.0.0.1', resolve));
  const port = serveur.address().port;
  /* Rend le code de fermeture, ou « ouvert » si l'appel tient encore après un instant. */
  const appeler = (entetes) => new Promise((resolve) => {
    const client = new WebSocket(`ws://127.0.0.1:${port}/live`, { headers: entetes });
    let fini = false;
    const rendre = (valeur) => { if (!fini) { fini = true; resolve(valeur); } };
    client.on('close', (code) => rendre(code));
    client.on('error', () => rendre('refusé'));
    client.on('open', () => setTimeout(() => { rendre('ouvert'); client.close(); }, 150));
  });
  const fermer = async () => { live.close(); await new Promise((resolve) => serveur.close(resolve)); };
  return { appeler, ouverts, port, fermer };
}

test('la page d’un autre site, avec le cookie de la victime, n’ouvre pas d’appel', async () => {
  const s = await monter();
  try {
    for (const origine of ['https://pirate.example.test', `http://127.0.0.1:${s.port + 1}`, 'null', 'https://127.0.0.1.pirate.example.test']) {
      const issue = await s.appeler({ cookie: 'session=alice', origin: origine });
      expect([origine, issue]).not.toEqual([origine, 'ouvert']);
    }
    expect(s.ouverts).toEqual([]);
  } finally {
    await s.fermer();
  }
});

test('négatifs : la page du même site, une application sans Origin et une origine permise ouvrent leur appel', async () => {
  const s = await monter();
  try {
    expect(await s.appeler({ cookie: 'session=alice', origin: `http://127.0.0.1:${s.port}` })).toBe('ouvert');
    /* Une application mobile ou un serveur n'envoient pas d'Origin : seule l'authentification compte. */
    expect(await s.appeler({ cookie: 'session=alice' })).toBe('ouvert');
    expect(await s.appeler({ origin: `http://127.0.0.1:${s.port}` })).not.toBe('ouvert');
    expect(s.ouverts).toEqual(['alice', 'alice']);
  } finally {
    await s.fermer();
  }
  const permis = await monter({ allowedOrigins: ['https://app.example.test'] });
  try {
    expect(await permis.appeler({ cookie: 'session=alice', origin: 'https://app.example.test' })).toBe('ouvert');
    expect(await permis.appeler({ cookie: 'session=alice', origin: 'https://pirate.example.test' })).not.toBe('ouvert');
  } finally {
    await permis.fermer();
  }
  const sansControle = await monter({ allowedOrigins: false });
  try {
    expect(await sansControle.appeler({ cookie: 'session=alice', origin: 'https://ailleurs.example.test' })).toBe('ouvert');
  } finally {
    await sansControle.fermer();
  }
});
