/*
 * Une clé d'accès ne se crée et ne signe que pour les adresses de l'application. Les adresses de développement
 * (http://localhost:5173, 5174, 3000) restaient permises en production : un programme local servi à l'une d'elles parlait au
 * vrai serveur comme une page de l'application, et un serveur sans adresse réglée publiait « localhost » comme domaine.
 */
const { rpConfigForRequest } = require('../src/webauthn');

const LOCALES = ['http://localhost:5173', 'http://localhost:5174', 'http://localhost:3000'];
const APP = 'https://app.example.com';
const garde = {};

beforeEach(() => {
  for (const nom of ['NODE_ENV', 'WEBAUTHN_ALLOWED_ORIGINS', 'CLIENT_URL']) { garde[nom] = process.env[nom]; delete process.env[nom]; }
});
afterEach(() => {
  for (const [nom, valeur] of Object.entries(garde)) { if (valeur === undefined) delete process.env[nom]; else process.env[nom] = valeur; }
});

describe('en production', () => {
  beforeEach(() => { process.env.NODE_ENV = 'production'; });

  test.each(LOCALES)('%s est refusée, même à côté d’une vraie adresse', (origin) => {
    expect(() => rpConfigForRequest({ headers: { origin } }, { allowedOrigins: APP })).toThrow(expect.objectContaining({ statusCode: 403 }));
  });

  test('sans adresse réglée : une erreur qui dit quoi régler, jamais « localhost »', () => {
    expect(() => rpConfigForRequest({ headers: {} })).toThrow(/WEBAUTHN_ALLOWED_ORIGINS/);
    expect(() => rpConfigForRequest({ headers: { origin: LOCALES[0] } })).toThrow(/WEBAUTHN_ALLOWED_ORIGINS/);
  });

  test('une application de bureau qui écrit son adresse locale la garde', () => {
    expect(rpConfigForRequest({ headers: { origin: LOCALES[2] } }, { allowedOrigins: [LOCALES[2]] })).toMatchObject({ rpID: 'localhost', origin: LOCALES[2] });
  });

  test('la vraie adresse marche, par l’option, par WEBAUTHN_ALLOWED_ORIGINS et par CLIENT_URL', () => {
    const attendu = { rpID: 'app.example.com', origin: APP };
    expect(rpConfigForRequest({ headers: { origin: APP } }, { allowedOrigins: APP })).toMatchObject(attendu);
    process.env.WEBAUTHN_ALLOWED_ORIGINS = APP;
    expect(rpConfigForRequest({ headers: {} })).toMatchObject(attendu);
    delete process.env.WEBAUTHN_ALLOWED_ORIGINS;
    process.env.CLIENT_URL = APP;
    expect(rpConfigForRequest({ headers: { origin: APP } })).toMatchObject(attendu);
  });
});

test.each(LOCALES)('hors production, %s marche sans rien régler', (origin) => {
  expect(rpConfigForRequest({ headers: { origin } })).toMatchObject({ rpID: 'localhost', origin });
});

test.each(['', 'production'])('une adresse réglée illisible est une erreur, pas « localhost » (NODE_ENV=%s)', (env) => {
  process.env.NODE_ENV = env;
  expect(() => rpConfigForRequest({ headers: {} }, { allowedOrigins: 'app.example.com' })).toThrow(/app\.example\.com/);
});
