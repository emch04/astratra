/* Une déconnexion pendant une lecture ou un renouvellement : les anciens jetons ne reviennent pas. */
const { createSecureSession } = require('../src/session');
const { createMemoryKeystore } = require('../src/keystore');
const { createApiClient } = require('../src/api');
const { createMediaCache } = require('../src/mediaCache');

const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const slow = (keystore, ms = 10) => Object.fromEntries(['getItemAsync', 'setItemAsync', 'deleteItemAsync'].map((name) => [name, async (...args) => {
  if (name === 'getItemAsync') { const value = await keystore[name](...args); await wait(ms); return value; }
  if (name === 'setItemAsync') await wait(ms);
  return keystore[name](...args);
}]));

function setup(refresh) {
  const keystore = createMemoryKeystore();
  const session = createSecureSession({ keystore });
  const expired = jest.fn();
  const sent = [];
  const client = createApiClient({
    baseUrl: 'https://x.test/api', session, onSessionExpired: expired,
    fetch: async (_url, init) => {
      const token = init.headers.get('Authorization');
      sent.push(token);
      return token === 'Bearer vieux' ? new Response('{}', { status: 401 }) : new Response('{"data":1}');
    },
    refresh: (help) => refresh(session, help)
  });
  return { keystore, session, client, expired, sent };
}

test('lecture en cours : le jeton lu avant la déconnexion n’est pas gardé', async () => {
  const keystore = createMemoryKeystore();
  await keystore.setItemAsync('app.auth.token', 'vieux');
  const session = createSecureSession({ keystore: slow(keystore) });
  const reading = session.getAccessToken();
  await session.clear();
  expect(await reading).toBeNull();
  expect(await session.getAccessToken()).toBeNull();
});

test('écriture en cours : elle ne passe pas après l’effacement', async () => {
  const keystore = createMemoryKeystore();
  const session = createSecureSession({ keystore: slow(keystore) });
  const saving = session.save({ accessToken: 'a', refreshToken: 'r' });
  await session.clear();
  await saving;
  expect(await keystore.getItemAsync('app.auth.token')).toBeNull();
  expect(await keystore.getItemAsync('app.auth.refreshToken')).toBeNull();
});

const direct = async (session) => { await wait(20); await session.save({ accessToken: 'neuf', refreshToken: 'neuf' }); };
const guarded = async (_session, { save }) => { await wait(20); await save({ accessToken: 'neuf', refreshToken: 'neuf' }); };

test.each([['session.save', direct], ['le save reçu', guarded]])('renouvellement en cours (%s) : la session reste fermée', async (_name, refresh) => {
  const { keystore, session, client, expired, sent } = setup(refresh);
  await session.save({ accessToken: 'vieux', refreshToken: 'r' });
  const asking = client.request('/moi').catch((error) => error.name);
  await wait(5);
  await session.clear();
  expect(await asking).toBe('SessionExpiredError');
  expect(await session.getAccessToken()).toBeNull();
  expect(await keystore.getItemAsync('app.auth.refreshToken')).toBeNull();
  expect(expired).not.toHaveBeenCalled();
  expect(sent).toEqual(['Bearer vieux']);
});

test('une autre personne connectée entre-temps garde sa session', async () => {
  const { session, client, expired } = setup(guarded);
  await session.save({ accessToken: 'vieux', refreshToken: 'r' });
  const asking = client.request('/moi').catch(() => null);
  await wait(5);
  await session.clear();
  await session.save({ accessToken: 'autre', refreshToken: 'autre' });
  await asking;
  expect(await session.getAccessToken()).toBe('autre');
  expect(await session.getRefreshToken()).toBe('autre');
  expect(expired).not.toHaveBeenCalled();
});

test('sans déconnexion, le renouvellement par le save reçu fonctionne', async () => {
  const { session, client } = setup(guarded);
  await session.save({ accessToken: 'vieux', refreshToken: 'r' });
  expect(await client.request('/moi')).toBe(1);
  expect(await session.getAccessToken()).toBe('neuf');
});

test('médias : vidés à la déconnexion, téléchargement en cours compris', async () => {
  const files = new Map();
  const fs = {
    makeDirectoryAsync: async () => {}, readDirectoryAsync: async () => [...files.keys()].map((uri) => uri.slice(2)),
    getInfoAsync: async (uri) => ({ exists: uri === 'd/' || files.has(uri), size: 1, modificationTime: 1 }),
    moveAsync: async ({ from, to }) => { files.set(to, files.get(from)); files.delete(from); },
    deleteAsync: async (uri) => { for (const name of [...files.keys()]) if (name.startsWith(uri)) files.delete(name); }
  };
  const cache = createMediaCache({ fs, directory: 'd', extensions: ['mp3'] });
  await cache.store('un', 'mp3', async (uri) => files.set(uri, 1));
  const late = cache.store('deux', 'mp3', async (uri) => { await wait(20); files.set(uri, 1); }).catch((error) => error.message);
  await cache.clear();
  expect(await late).toBe('MEDIA_CACHE_CLEARED');
  expect([...files.keys()]).toEqual([]);
});

test('images : vidées à la déconnexion, téléchargement en cours compris', async () => {
  const { createPictureSources, createPictureFiles } = require('../src/pictureSource');
  const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0, 0, 0, 0, 0]).toString('base64');
  const files = new Map();
  const fs = {
    makeDirectoryAsync: async () => {}, readDirectoryAsync: async () => [],
    getInfoAsync: async (uri) => ({ exists: files.has(uri), size: 1, modificationTime: 1 }),
    readAsStringAsync: async () => png,
    downloadAsync: async (uri, to) => { if (uri.endsWith('lente')) await wait(20); files.set(to, 1); return { status: 200 }; },
    moveAsync: async ({ from, to }) => { files.set(to, 1); files.delete(from); },
    deleteAsync: async (uri) => { for (const name of [...files.keys()]) if (name.startsWith(uri)) files.delete(name); }
  };
  const pictures = createPictureFiles({ sources: createPictureSources({ appUrl: 'https://x.test' }), fs, directory: 'd/' });
  await pictures.original('/rapide');
  expect(files.size).toBe(1);
  const late = pictures.original('/lente').catch((error) => error.reason || error.code);
  await pictures.clear();
  expect(await late).toBe('cleared');
  expect(files.size).toBe(0);
});
