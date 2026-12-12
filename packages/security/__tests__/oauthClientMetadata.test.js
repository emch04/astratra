const { PassThrough } = require('node:stream');
const { EventEmitter } = require('node:events');
const dns = require('node:dns/promises');
const https = require('node:https');
const { createOAuthClientMetadataReader } = require('../src');

const id = 'https://client.example.test/metadata.json';
const document = { client_id: id, redirect_uris: ['https://client.example.test/callback', 'http://127.0.0.1:3456/retour'] };

function simuler({ addresses = [{ address: '93.184.216.34', family: 4 }], body = JSON.stringify(document), status = 200, headers = {}, stall = false } = {}) {
  jest.spyOn(dns, 'lookup').mockResolvedValue(addresses);
  return jest.spyOn(https, 'request').mockImplementation((url, options, response) => {
    const request = new EventEmitter();
    request.destroy = jest.fn();
    request.end = () => {
      options.lookup(url.hostname, { all: true }, (error, records) => {
        if (error) return request.emit('error', error);
        expect(records).toEqual(addresses.slice(0, 1));
        const stream = new PassThrough();
        stream.statusCode = status;
        stream.headers = { 'content-type': 'application/json', ...headers };
        response(stream);
        if (!stall) stream.end(body);
      });
    };
    return request;
  });
}
afterEach(() => jest.restoreAllMocks());

test.each(['https://127.0.0.1/metadata', 'https://10.1.2.3/metadata', 'https://[::1]/metadata', 'http://client.example.test/metadata'])(
  'refuse %s avant le transport', async (url) => {
    const request = simuler();
    await expect(createOAuthClientMetadataReader()(url)).rejects.toThrow();
    expect(request).not.toHaveBeenCalled();
  }
);

test.each(['10.1.2.3', '127.0.0.1', '::ffff:7f00:1', '169.254.169.254', '3fff::1'])(
  'refuse toute réponse DNS contenant %s', async (address) => {
    const request = simuler({ addresses: [{ address: '93.184.216.34', family: 4 }, { address, family: address.includes(':') ? 6 : 4 }] });
    await expect(createOAuthClientMetadataReader()(id)).rejects.toThrow();
    expect(request).not.toHaveBeenCalled();
  }
);

test('refuse la réponse de redirection et ne suit pas Location', async () => {
  const request = simuler({ status: 302, headers: { location: 'https://127.0.0.1/interne' } });
  await expect(createOAuthClientMetadataReader()(id)).rejects.toThrow();
  expect(request).toHaveBeenCalledTimes(1);
});

test('taille et délai bornés sur les en-têtes, le flux et le DNS', async () => {
  simuler({ body: 'x'.repeat(300) });
  await expect(createOAuthClientMetadataReader({ maxBytes: 256 })(id)).rejects.toThrow();
  simuler({ headers: { 'content-length': '300' }, stall: true });
  await expect(createOAuthClientMetadataReader({ maxBytes: 256 })(id)).rejects.toThrow();
  simuler({ stall: true });
  await expect(createOAuthClientMetadataReader({ timeoutMs: 20 })(id)).rejects.toThrow();
  dns.lookup.mockImplementation(() => new Promise(() => {}));
  await expect(createOAuthClientMetadataReader({ timeoutMs: 20 })(id)).rejects.toThrow();
});

test.each([
  { client_id: id + '/autre' }, { redirect_uris: ['http://client.example.test/callback'] },
  { redirect_uris: ['https://client.example.test/callback#fragment'] }, { token_endpoint_auth_method: 'private_key_jwt' }
])('refuse un document incompatible %j', async (change) => {
  simuler({ body: JSON.stringify({ ...document, ...change }) });
  await expect(createOAuthClientMetadataReader()(id)).rejects.toThrow();
});

test('cache borné et expirant, résultats indépendants des mutations de l’appelant', async () => {
  let now = 0;
  const request = simuler();
  const lire = createOAuthClientMetadataReader({ maxEntries: 1, ttlMs: 20, now: () => now });
  const first = await lire(id);
  expect(first).toMatchObject({ clientId: id, redirectUris: document.redirect_uris });
  first.redirectUris.pop();
  expect((await lire(id)).redirectUris).toEqual(document.redirect_uris);
  expect(request).toHaveBeenCalledTimes(1);
  now = 21;
  await lire(id);
  expect(request).toHaveBeenCalledTimes(2);
  const other = id + '/autre';
  simuler({ body: JSON.stringify({ ...document, client_id: other }) });
  await lire(other);
  simuler();
  await lire(id);
  expect(request).toHaveBeenCalledTimes(4);
});

test('respecte no-store et mutualise les lectures simultanées d’un même document', async () => {
  const request = simuler({ headers: { 'cache-control': 'no-store' } });
  const read = createOAuthClientMetadataReader();
  await Promise.all([read(id), read(id)]);
  expect(request).toHaveBeenCalledTimes(1);
  await read(id);
  expect(request).toHaveBeenCalledTimes(2);
});

test('l’URL du document exige un chemin stable et la comparaison garde les octets du retour', async () => {
  const request = simuler();
  const read = createOAuthClientMetadataReader();
  for (const url of ['https://client.example.test/', id + '?entree=1', id + '#fragment', 'https://client.example.test/a/../metadata.json']) {
    await expect(read(url)).rejects.toThrow();
  }
  expect(request).not.toHaveBeenCalled();
});

// Revue 4.1.0 : le nom que le client se donne est affiché à la personne, à côté de l'hôte. Un nom à caractères de
// contrôle ou d'inversion d'écriture est écarté (le client reste lisible par son hôte), jamais transmis.
test.each(['Agent\u202E tnega', 'Agent\u2067', 'Agent\u0000', 'Agent\nligne', 'Agent\u2028', 'Age\u200Bnt', 'Agent\uD800'])(
  'le document garde ses retours mais perd un nom trompeur (%j)', async (clientName) => {
    simuler({ body: JSON.stringify({ ...document, client_name: clientName }) });
    const client = await createOAuthClientMetadataReader()(id);
    expect(client).toEqual({ clientId: id, redirectUris: document.redirect_uris });
  }
);

test('le document garde un nom lisible, accents et autres écritures compris', async () => {
  simuler({ body: JSON.stringify({ ...document, client_name: 'Agent de réservation 助手' }) });
  expect((await createOAuthClientMetadataReader()(id)).clientName).toBe('Agent de réservation 助手');
});
