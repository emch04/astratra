// Revue 4.1.0, essai d'attaque sur un vrai serveur (127.0.0.1) : un seul compte ne remplit pas le magasin des autorisations.
const { randomBytes } = require('node:crypto');
const { createOAuthAuthorizationServer, createMemoryOAuthStore } = require('../src');
const { monter, fermer } = require('./helpers/oauthReel');

afterEach(fermer);

describe('un compte ne remplit pas le magasin des autorisations', () => {
  test('une autorisation révoquée rend sa place : Bob en crée et en révoque autant que le magasin a de places, Alice est encore servie', async () => {
    const places = 12;
    const s = await monter({ store: createMemoryOAuthStore({ maxEntries: places }) });
    for (let i = 0; i < places; i += 1) {
      const donnes = await s.jetons('bob');
      expect((await s.revoquer(donnes.refresh_token)).status).toBe(200);
      expect(await s.verifier(donnes.access_token)).toBeNull();
    }
    expect(await s.actives('bob')).toEqual([]);
    const reponse = await s.demander('alice');
    expect(reponse.status).toBe(200);
    const deAlice = await s.jetons('alice');
    expect(await s.verifier(deAlice.access_token)).toMatchObject({ subject: 'alice' });
  });

  test('retirée par la personne ou par revokeSubject : la ligne ne tient plus de place', async () => {
    const places = 6;
    const store = createMemoryOAuthStore({ maxEntries: places });
    const s = await monter({ store });
    for (let tour = 0; tour < places; tour += 1) {
      await s.jetons('bob');
      const { grants, csrfToken } = await (await s.get(s.issuer + '/grants', 'bob')).json();
      expect((await s.post(s.issuer + '/grants', { grant_id: grants[0].id, csrf_token: csrfToken }, 'bob')).status).toBe(204);
    }
    for (let tour = 0; tour < places; tour += 1) {
      await s.jetons('bob');
      expect(await s.oauth.revokeSubject('bob')).toBe(1);
    }
    expect((await s.demander('alice')).status).toBe(200);
    expect(await s.verifier((await s.jetons('alice')).access_token)).toMatchObject({ subject: 'alice' });
  });

  test('au-delà du plafond par personne, la plus ancienne autorisation est retirée, celles des autres restent', async () => {
    const s = await monter({ options: { maxGrantsPerSubject: 3 } });
    const deAlice = await s.jetons('alice');
    const deBob = [];
    for (let i = 0; i < 5; i += 1) deBob.push(await s.jetons('bob'));
    expect(await s.actives('bob')).toHaveLength(3);
    // Les deux plus anciennes de Bob sont retirées, jeton d'accès et rafraîchissement compris.
    for (const ancien of deBob.slice(0, 2)) {
      expect(await s.verifier(ancien.access_token)).toBeNull();
      expect((await s.rafraichir(ancien.refresh_token)).status).toBe(400);
    }
    // Les trois dernières marchent encore et se rafraîchissent.
    for (const recent of deBob.slice(2)) expect(await s.verifier(recent.access_token)).toMatchObject({ subject: 'bob' });
    expect((await s.rafraichir(deBob[4].refresh_token)).status).toBe(200);
    // Alice n'a rien perdu.
    expect(await s.verifier(deAlice.access_token)).toMatchObject({ subject: 'alice' });
    expect(await s.actives('alice')).toHaveLength(1);
  });

  test('le plafond par défaut tient un magasin de 100 places contre un compte qui ne révoque rien', async () => {
    const s = await monter({ store: createMemoryOAuthStore({ maxEntries: 100 }) });
    for (let i = 0; i < 110; i += 1) await s.jetons('bob');
    expect((await s.actives('bob')).length).toBeLessThanOrEqual(50);
    expect((await s.demander('alice')).status).toBe(200);
  }, 60_000);

  test.each([0, -1, 1.5, 1001, '3', null])('maxGrantsPerSubject %p est refusé à la création', (valeur) => {
    expect(() => createOAuthAuthorizationServer({
      issuer: 'https://auth.example.test/oauth', resources: { 'https://api.example.test/mcp': ['mcp'] }, secret: randomBytes(32),
      store: createMemoryOAuthStore(), identify: () => null, renderConsent: () => {}, maxGrantsPerSubject: valeur
    })).toThrow(RangeError);
  });
});
