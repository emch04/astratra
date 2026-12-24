/*
 * La session d'un navigateur se renouvelle tant que la personne s'en sert, et s'arrête sinon.
 *
 * Le jeton d'accès vit une heure : sans renouvellement, une personne au travail était déconnectée en pleine action.
 * POST /auth/renew rend un jeton neuf contre un jeton ENCORE BON, jusqu'à une durée maximale depuis la connexion.
 * Les attaques : rouvrir une session fermée avec une ancienne copie, dépasser la durée maximale, passer outre le CSRF.
 *
 * Rejouer : pnpm --filter @astratra/saas-kit exec node --test __tests__/session-renouvelee.test.js
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const { decodeJwt, createMemoryServerSessionStore } = require('@astratra/security');
const { createSaasApp, createMemoryUsersStore } = require('../src');
const { TEST_PASSWORD, testUser, verifyTestPassword } = require('./fixtures');
const { demarrer, requete } = require('./attaque-outils');

const attendre = (ms) => new Promise((fini) => { setTimeout(fini, ms); });

async function monter(options = {}) {
  const usersStore = createMemoryUsersStore({ users: [testUser('owner', 'owner@example.test', 'owner'), testUser('alice', 'alice@example.test', 'member')] });
  const app = createSaasApp({
    jwtSecret: 'secret-des-essais-de-session',
    usersStore,
    verifyPassword: verifyTestPassword,
    notify: async () => ({ sent: true }),
    sessionRenewal: { enabled: true },
    ...options
  });
  const serveur = await demarrer(app);
  /* Un navigateur : ses cookies, et le jeton CSRF relu dans le sien. */
  const navigateur = (depart = {}) => {
    const pot = { ...depart };
    const aller = async (methode, chemin, { csrf = true, body, headers = {} } = {}) => {
      const cookie = Object.entries(pot).map(([n, v]) => `${n}=${v}`).join('; ');
      const r = await requete(serveur.base, methode, chemin, { cookie, body, headers: { ...(csrf && pot.astratra_csrf ? { 'x-csrf-token': decodeURIComponent(pot.astratra_csrf) } : {}), ...headers } });
      for (const ligne of r.headers.getSetCookie()) {
        const [paire, ...reste] = ligne.split(';');
        const i = paire.indexOf('=');
        if (reste.some((x) => /^\s*max-age=0\s*$/i.test(x))) delete pot[paire.slice(0, i)];
        else pot[paire.slice(0, i)] = paire.slice(i + 1);
      }
      return { ...r, cookies: r.headers.getSetCookie() };
    };
    return { pot, aller, copie: () => navigateur(pot), jeton: () => decodeURIComponent(pot.astratra_session) };
  };
  const connecte = async (email = 'alice@example.test') => {
    const n = navigateur();
    const r = await n.aller('POST', '/auth/login', { body: { email, password: TEST_PASSWORD } });
    assert.equal(r.status, 200);
    return n;
  };
  return { ...serveur, usersStore, navigateur, connecte };
}
const avec = async (options, essai) => { const s = await monter(options); try { await essai(s); } finally { await s.fermer(); } };

test('éteint par défaut : la route de renouvellement n’existe pas', () => avec({ sessionRenewal: undefined }, async (s) => {
  const n = await s.connecte();
  assert.equal((await n.aller('POST', '/auth/renew')).status, 404);
  assert.equal(decodeJwt(n.jeton()).sid, undefined);
}));

test('une session ouverte se renouvelle : un jeton neuf, qui expire plus tard, le même compte', () => avec({}, async (s) => {
  const n = await s.connecte();
  const avant = decodeJwt(n.jeton());
  await attendre(1100);
  const r = await n.aller('POST', '/auth/renew');
  assert.equal(r.status, 200);
  const apres = decodeJwt(n.jeton());
  assert.ok(apres.exp > avant.exp);
  assert.notEqual(apres.jti, avant.jti);
  assert.equal(apres.id, 'alice');
  assert.equal(r.body.data.expiresAt, apres.exp * 1000);
  assert.equal(r.body.data.token, undefined, 'le jeton ne sort que dans le cookie HttpOnly');
  assert.match(r.cookies.find((c) => c.startsWith('astratra_session=')), /HttpOnly/i);
  assert.equal((await n.aller('GET', '/auth/me')).status, 200);
}));

test('le jeton CSRF ne change pas au renouvellement : un autre onglet garde le sien', () => avec({}, async (s) => {
  const n = await s.connecte();
  const csrf = n.pot.astratra_csrf;
  await n.aller('POST', '/auth/renew');
  assert.equal(n.pot.astratra_csrf, csrf);
}));

test('attaque : sans jeton CSRF, aucun renouvellement', () => avec({}, async (s) => {
  const n = await s.connecte();
  assert.equal((await n.aller('POST', '/auth/renew', { csrf: false })).status, 403);
}));

test('une session expirée ne se renouvelle pas : une heure sans rien faire déconnecte', () => avec({ jwtExpiresIn: '1s' }, async (s) => {
  const n = await s.connecte();
  await attendre(2100);
  assert.equal((await n.aller('POST', '/auth/renew')).status, 401);
}));

test('attaque : la durée maximale compte depuis la connexion, les renouvellements ne la repoussent pas', () => avec({ sessionRenewal: { enabled: true, maxMs: 3000 } }, async (s) => {
  const n = await s.connecte();
  const debut = decodeJwt(n.jeton()).auth_time;
  await attendre(1100);
  assert.equal((await n.aller('POST', '/auth/renew')).status, 200);
  const jeton = decodeJwt(n.jeton());
  assert.equal(jeton.auth_time, debut);
  assert.ok(jeton.exp <= debut + 3, 'le jeton neuf ne vit pas au-delà de la durée maximale');
  await attendre(3000);
  assert.equal((await n.aller('POST', '/auth/renew')).status, 401);
  assert.equal((await n.aller('GET', '/auth/me')).status, 401);
}));

test('attaque : après « se déconnecter », une copie plus ancienne de la session ne rouvre rien', () => avec({}, async (s) => {
  const n = await s.connecte();
  const vole = n.copie();
  assert.equal((await n.aller('POST', '/auth/renew')).status, 200);
  assert.equal((await n.aller('POST', '/auth/logout')).status, 200);
  assert.equal((await vole.aller('GET', '/auth/me')).status, 401);
  assert.equal((await vole.aller('POST', '/auth/renew')).status, 401);
}));

test('attaque : fermer la session avec l’ancien jeton ferme aussi le plus récent', () => avec({}, async (s) => {
  const n = await s.connecte();
  const ancien = n.copie();
  assert.equal((await n.aller('POST', '/auth/renew')).status, 200);
  assert.equal((await ancien.aller('POST', '/auth/logout')).status, 200);
  assert.equal((await n.aller('GET', '/auth/me')).status, 401);
}));

test('se déconnecter d’un navigateur ne touche pas à une autre session du même compte', () => avec({}, async (s) => {
  const a = await s.connecte();
  const b = await s.connecte();
  await a.aller('POST', '/auth/logout');
  assert.equal((await b.aller('GET', '/auth/me')).status, 200);
  assert.equal((await b.aller('POST', '/auth/renew')).status, 200);
}));

test('attaque : « déconnecter partout » ferme aussi les sessions renouvelées', () => avec({}, async (s) => {
  const a = await s.connecte();
  const b = await s.connecte();
  await b.aller('POST', '/auth/renew');
  await attendre(1100);
  assert.equal((await a.aller('POST', '/auth/logout-all')).status, 200);
  assert.equal((await b.aller('POST', '/auth/renew')).status, 401);
  assert.equal((await b.aller('GET', '/auth/me')).status, 401);
}));

test('le compte est relu : un rôle retiré l’est au renouvellement, un compte disparu ne se renouvelle pas', () => avec({}, async (s) => {
  const n = await s.connecte('owner@example.test');
  await s.usersStore.update('owner', { role: 'member' });
  assert.equal((await n.aller('POST', '/auth/renew')).status, 200);
  assert.equal(decodeJwt(n.jeton()).role, 'member');
  s.usersStore.findById = async () => null;
  assert.equal((await n.aller('POST', '/auth/renew')).status, 401);
}));

test('attaque : un jeton porteur (une application) ne se renouvelle pas ici, même volé et présenté dans l’en-tête', () => avec({}, async (s) => {
  const n = await s.connecte();
  const r = await requete(s.base, 'POST', '/auth/renew', { token: n.jeton() });
  assert.equal(r.status, 401);
  assert.equal(r.headers.getSetCookie().some((c) => c.startsWith('astratra_session=')), false);
}));

test('attaque : le corps de la demande ne choisit ni le compte ni la durée', () => avec({}, async (s) => {
  const n = await s.connecte();
  const r = await n.aller('POST', '/auth/renew', { body: { id: 'owner', role: 'owner', auth_time: 9999999999, sid: 'x', maxMs: 1e15 } });
  assert.equal(r.status, 200);
  const jeton = decodeJwt(n.jeton());
  assert.equal(jeton.id, 'alice');
  assert.equal(jeton.role, 'member');
  assert.ok(jeton.auth_time <= Math.floor(Date.now() / 1000));
}));

test('un jeton d’avant l’activation (sans début de session) reste valable mais ne se renouvelle pas', async () => {
  const usersStore = createMemoryUsersStore({ users: [testUser('alice', 'alice@example.test', 'member')] });
  await avec({ sessionRenewal: undefined, usersStore }, async (ancien) => {
    const n = await ancien.connecte();
    await avec({ usersStore }, async (neuf) => {
      const suite = neuf.navigateur(n.pot);
      assert.equal((await suite.aller('GET', '/auth/me')).status, 200);
      assert.equal((await suite.aller('POST', '/auth/renew')).status, 401);
    });
  });
});

test('avec une session côté serveur, le renouvellement et la fermeture marchent pareil', () => avec({ serverSessions: { store: createMemoryServerSessionStore() } }, async (s) => {
  const n = await s.connecte();
  const ancien = n.copie();
  assert.equal((await n.aller('POST', '/auth/renew')).status, 200);
  assert.notEqual(n.pot.astratra_session, ancien.pot.astratra_session);
  assert.equal((await n.aller('GET', '/auth/me')).status, 200);
  await n.aller('POST', '/auth/logout');
  assert.equal((await ancien.aller('GET', '/auth/me')).status, 401);
}));

test('une durée maximale qui n’en est pas une est refusée au démarrage', () => {
  for (const maxMs of [0, -1, Number.NaN, '12h']) {
    assert.throws(() => createSaasApp({ jwtSecret: 'x', verifyPassword: verifyTestPassword, notify: async () => ({}), sessionRenewal: { enabled: true, maxMs } }), /sessionRenewal\.maxMs/);
  }
});
