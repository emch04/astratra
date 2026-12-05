/*
 * Attaque : passer au travers d'une validation qui n'a jamais lieu.
 *
 * Depuis core 1.3.0, la validation n'est plus celle d'express-validator. Une application montée avec une version
 * antérieure garde ses règles écrites avec express-validator et les passe toujours à validateMiddleware : chaque règle
 * avait bien une méthode run(req), qui s'exécutait, mais rangeait ses erreurs là où le validationResult de core ne
 * regarde pas. Résultat vide, next() : plus AUCUNE validation, sans erreur ni avertissement. À la connexion, une
 * adresse envoyée en tableau ou un champ absent arrivaient jusqu'au gestionnaire.
 *
 * express-validator n'est plus une dépendance : les règles étrangères ci-dessous en reprennent la forme (une fonction
 * middleware avec run(req) et builder, un tableau pour checkSchema, un run seul pour oneOf). Vérifié aussi à la main
 * avec express-validator 7.3.2 : les trois laissaient passer la requête.
 *
 * L'essai monte une application Express 5 et envoie de vraies requêtes HTTP.
 *
 * Rejouer : pnpm --filter @astratra/core exec jest __tests__/attaque-validation-etrangere.test.js
 */
const express = require('express');
const { body, check, validateMiddleware, errorMiddleware } = require('../src');

/** Une règle à la manière d'express-validator : elle refuse tout, mais range ses erreurs à sa propre place. */
function regleEtrangere() {
  const run = async (req) => {
    const contexts = req['express-validator#contexts'] || [];
    req['express-validator#contexts'] = [...contexts, { errors: [{ type: 'field', msg: 'Invalid value', path: 'email' }] }];
  };
  const chain = (req, _res, next) => run(req).then(() => next(), next);
  return Object.assign(chain, { run, builder: { build: () => ({ fields: ['email'], locations: ['body'], stack: [] }) } });
}

const FORMES = [
  ['une chaîne (body, check…)', () => [regleEtrangere()]],
  ['le tableau de checkSchema, passé tel quel', () => Object.assign([regleEtrangere()], { run: async () => [] })],
  ['le tableau de checkSchema, rangé dans la liste', () => [[regleEtrangere()]]],
  ['oneOf : une fonction avec un run seul', () => [Object.assign(() => {}, { run: async () => {} })]],
  ['une règle étrangère après des chaînes de core', () => [body('email').isString(), regleEtrangere()]],
  ['un objet qui n’a que run', () => [{ run: async () => {} }]],
  ['une chaîne seule, hors tableau', () => regleEtrangere()],
  ['une règle absente (condition fausse)', () => [body('email').isString(), false]],
  ['un trou dans la liste', () => [body('email').isString(), , body('email').isEmail()]], // eslint-disable-line no-sparse-arrays
];

async function monter(preparer) {
  const app = express();
  app.use(express.json());
  const atteint = [];
  preparer(app, (req, res) => {
    atteint.push(req.body);
    res.json({ session: 'ouverte' });
  });
  app.use(errorMiddleware);
  const serveur = await new Promise((resolve) => { const s = app.listen(0, '127.0.0.1', () => resolve(s)); });
  const envoyer = async (corps) => {
    const r = await globalThis.fetch(`http://127.0.0.1:${serveur.address().port}/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(corps) });
    return { status: r.status, texte: await r.text() };
  };
  return { envoyer, atteint, fermer: () => new Promise((resolve) => serveur.close(resolve)) };
}

describe('règles qui ne viennent pas de core', () => {
  test.each(FORMES)('%s : refusé au montage, aucune requête ne passe sans validation', async (_forme, regles) => {
    let refus = null;
    const app = await monter((a, gestionnaire) => {
      try {
        a.post('/login', validateMiddleware(regles()), gestionnaire);
      } catch (error) {
        refus = error;
      }
    });
    const reponse = await app.envoyer({ email: ['pas une adresse'] });
    await app.fermer();

    expect(app.atteint).toEqual([]);
    expect(reponse.status).not.toBe(200);
    expect(refus).toBeInstanceOf(TypeError);
    expect(refus.message).toMatch(/validateMiddleware/);
    expect(refus.message).toMatch(/@astratra\/core/);
  });

  test('le message dit quelle règle et quoi faire', () => {
    expect(() => validateMiddleware([body('email'), regleEtrangere()])).toThrow(/rule 1\b.*express-validator.*body.*from @astratra\/core/s);
  });

  test('une règle étrangère ajoutée à la liste après le montage ne laisse rien passer non plus', async () => {
    const regles = [body('email').isString()];
    const erreurs = jest.spyOn(console, 'error').mockImplementation(() => {});
    const app = await monter((a, gestionnaire) => a.post('/login', validateMiddleware(regles), gestionnaire));
    regles.push(regleEtrangere());
    const reponse = await app.envoyer({ email: 'a@b.fr' });
    await app.fermer();
    erreurs.mockRestore();

    expect(app.atteint).toEqual([]);
    expect(reponse.status).toBe(500);
  });
});

describe('les chaînes de core passent comme avant', () => {
  test('chaînes de tous les lieux, avec leurs réglages : 400 si invalide, 200 si valide', async () => {
    const regles = [
      body('email').trim().isString().bail().isEmail(),
      body('age').optional().not().isIn(['0']).isInt({ min: 13 }).toInt(),
      check('jeton').if(body('email').exists()).optional().hide(),
    ];
    const app = await monter((a, gestionnaire) => a.post('/login', validateMiddleware(regles), gestionnaire));
    expect((await app.envoyer({ email: ['pas une adresse'] })).status).toBe(400);
    expect((await app.envoyer({ email: ' a@b.fr ', age: '30' })).status).toBe(200);
    await app.fermer();
    expect(app.atteint).toEqual([{ email: 'a@b.fr', age: 30 }]);
  });

  test('sans règle, ou avec une liste vide, la requête passe', async () => {
    for (const middleware of [validateMiddleware(), validateMiddleware([])]) {
      const app = await monter((a, gestionnaire) => a.post('/login', middleware, gestionnaire));
      expect((await app.envoyer({})).status).toBe(200);
      await app.fermer();
    }
  });

  test('des chaînes d’une autre copie de core (un pack avec sa propre installation) sont acceptées', async () => {
    let autre;
    jest.isolateModules(() => { autre = require('../src'); });
    expect(autre.body).not.toBe(body);
    const app = await monter((a, gestionnaire) => a.post('/login', validateMiddleware([autre.body('email').isEmail()]), gestionnaire));
    expect((await app.envoyer({ email: 'non' })).status).toBe(400);
    expect((await app.envoyer({ email: 'a@b.fr' })).status).toBe(200);
    await app.fermer();
  });
});
