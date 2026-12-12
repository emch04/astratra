// Revue 4.1.0, essai d'attaque sur un vrai serveur (127.0.0.1) : le paramètre state n'emporte que des caractères visibles.
const { randomBytes } = require('node:crypto');
const { createMemoryOAuthStore, createPostgresOAuthStore, postgresOAuthSchema } = require('../src');
const { monter, fermer } = require('./helpers/oauthReel');

afterEach(fermer);

describe('le paramètre state', () => {
  test.each([['un octet nul', 'a\u0000b'], ['un retour à la ligne', 'a\nb'], ['un caractère hors ASCII', 'état'], ['un effacement', 'a\u007fb']])(
    'avec %s, il est refusé avant le magasin', async (_nom, state) => {
      const store = createMemoryOAuthStore();
      const insert = jest.spyOn(store, 'insert');
      const s = await monter({ store });
      const reponse = await s.demander('alice', { state });
      expect(reponse.status).toBe(400);
      expect(await reponse.json()).toEqual({ error: 'invalid_request' });
      expect(insert).not.toHaveBeenCalled();
    }
  );

  test('tous les caractères visibles de la RFC 6749 (VSCHAR) passent et reviennent tels quels', async () => {
    const s = await monter();
    const state = Array.from({ length: 0x7e - 0x20 + 1 }, (_v, i) => String.fromCharCode(0x20 + i)).join('');
    const view = await (await s.demander('alice', { state })).json();
    const decision = await s.post(s.issuer + '/authorize', { request_id: view.requestId, csrf_token: view.csrfToken, decision: 'deny' }, 'alice');
    expect(decision.status).toBe(303);
    expect(new URL(decision.headers.get('location')).searchParams.get('state')).toBe(state);
  });

  const pgReel = process.env.SECURITY_TEST_DATABASE_URL;
  const pgReelSur = typeof pgReel === 'string' && /_test(\?|$)/.test(new URL(pgReel).pathname);
  (pgReelSur ? test : test.skip)('vrai PostgreSQL (SECURITY_TEST_DATABASE_URL) : un octet nul ne donne plus une panne 500', async () => {
    const { Pool } = require('../../store-postgres/node_modules/pg');
    const pool = new Pool({ connectionString: pgReel, max: 4 });
    const table = 'oauth_revue_' + randomBytes(6).toString('hex');
    try {
      await pool.query(postgresOAuthSchema({ table }));
      const s = await monter({ store: createPostgresOAuthStore(pool, { table }) });
      expect((await s.demander('alice', { state: 'a\u0000b' })).status).toBe(400);
      expect((await pool.query('SELECT count(*)::int AS n FROM "' + table + '"')).rows[0].n).toBe(0);
      expect((await s.demander('alice')).status).toBe(200);
    } finally {
      await pool.query('DROP TABLE IF EXISTS "' + table + '"');
      await pool.end();
    }
  });
});
