const { createHash } = require('node:crypto');
const { ReadableStream } = require('node:stream/web');
const { createHumanVerification, createMemoryReplayStore } = require('../src');

const verifyUrl = 'https://verification.exemple.test/siteverify';
const secret = 'clé fictive +&=';
const token = 'jeton fictif +&=';
const now = Date.parse('2026-12-04T12:00:00Z');
const iso = (offsetMs = 0) => new Date(now + offsetMs).toISOString();
const payload = {
  success: true,
  hostname: 'formulaire.exemple.test',
  action: 'contact',
  challenge_ts: iso()
};
const details = { hostname: payload.hostname, action: payload.action, challengeTs: payload.challenge_ts };

function setup(options = {}) {
  const fetch = jest.fn(async () => globalThis.Response.json(payload));
  const verification = createHumanVerification({ verifyUrl, secret, fetch, ...options });
  return { ...verification, fetch };
}

function response() {
  const json = jest.fn();
  return { json, status: jest.fn(() => ({ json })) };
}

beforeEach(() => {
  jest.useFakeTimers({ doNotFake: ['nextTick', 'queueMicrotask', 'setImmediate'] });
  jest.setSystemTime(now);
});

afterEach(() => {
  jest.useRealTimers();
  jest.restoreAllMocks();
});

describe('vérification du jeton', () => {
  test('renvoie les détails du défi accepté', async () => {
    const { verify } = setup();
    await expect(verify(token)).resolves.toEqual({ ok: true, ...details });
  });

  test('accepte une réponse sans domaine ni action si aucune contrainte ne les exige', async () => {
    const { verify, fetch } = setup();
    fetch.mockResolvedValue(globalThis.Response.json({ success: true, challenge_ts: iso() }));
    await expect(verify(token)).resolves.toStrictEqual({
      ok: true, hostname: undefined, action: undefined, challengeTs: iso()
    });
  });

  test.each([false, 'true', 1, undefined])('refuse success = %p', async (success) => {
    const { verify, fetch } = setup();
    fetch.mockResolvedValue(globalThis.Response.json({ ...payload, success, 'error-codes': [secret] }));
    await expect(verify(token)).resolves.toEqual({ ok: false, reason: 'rejected' });
  });

  test.each(['autre.exemple.test', 'sous.formulaire.exemple.test', 'formulaire.exemple.test.', undefined])(
    'refuse le domaine %p hors de la liste exacte',
    async (hostname) => {
      const { verify, fetch } = setup({ expectedHostnames: [payload.hostname] });
      fetch.mockResolvedValue(globalThis.Response.json({ ...payload, hostname }));
      await expect(verify(token)).resolves.toEqual({ ok: false, reason: 'hostname-mismatch' });
    }
  );

  test('compare les domaines sans tenir compte de la casse et conserve la valeur reçue', async () => {
    const { verify, fetch } = setup({ expectedHostnames: ['autre.exemple.test', 'FORMULAIRE.Exemple.Test'] });
    const hostname = 'Formulaire.EXEMPLE.test';
    fetch.mockResolvedValue(globalThis.Response.json({ ...payload, hostname }));
    await expect(verify(token)).resolves.toEqual({ ok: true, ...details, hostname });
  });

  test.each(['autre', 'CONTACT', undefined])('refuse une action différente ou absente (%p)', async (action) => {
    const { verify, fetch } = setup({ expectedAction: 'contact' });
    fetch.mockResolvedValue(globalThis.Response.json({ ...payload, action }));
    await expect(verify(token)).resolves.toEqual({ ok: false, reason: 'action-mismatch' });
  });

  test.each([
    ['absent', undefined],
    ['trop ancien', iso(-300_001)],
    ['trop avancé', iso(60_001)],
    ['illisible', 'hier'],
    ['numérique', now],
    ['date impossible', '2026-02-30T12:00:00Z'],
    ['sans fuseau', '2026-12-04T12:00:00']
  ])('refuse un horodatage %s', async (_label, challenge_ts) => {
    const { verify, fetch } = setup();
    fetch.mockResolvedValue(globalThis.Response.json({ ...payload, challenge_ts }));
    await expect(verify(token)).resolves.toEqual({ ok: false, reason: 'stale' });
  });

  test.each([iso(-300_000), iso(60_000), '2026-12-04T13:00:00+01:00'])(
    'accepte un horodatage valide à la limite ou avec décalage (%s)',
    async (challenge_ts) => {
      const { verify, fetch } = setup();
      fetch.mockResolvedValue(globalThis.Response.json({ ...payload, challenge_ts }));
      await expect(verify(token)).resolves.toEqual({ ok: true, ...details, challengeTs: challenge_ts });
    }
  );

  test('applique une durée de validité personnalisée', async () => {
    const { verify, fetch } = setup({ maxAgeSeconds: 30 });
    fetch.mockResolvedValue(globalThis.Response.json({ ...payload, challenge_ts: iso(-30_001) }));
    await expect(verify(token)).resolves.toEqual({ ok: false, reason: 'stale' });
  });

  test.each([
    [undefined, 'missing-token'], [null, 'missing-token'], ['', 'invalid-token'],
    [' \t', 'invalid-token'], [42, 'invalid-token'], [['jeton'], 'invalid-token'],
    ['a'.repeat(2049), 'invalid-token']
  ])('refuse un jeton mal fourni (%#) avant tout appel', async (value, reason) => {
    const { verify, fetch } = setup();
    await expect(verify(value)).resolves.toEqual({ ok: false, reason });
    expect(fetch).not.toHaveBeenCalled();
  });

  test('accepte un jeton de 2048 caractères', async () => {
    const { verify } = setup();
    await expect(verify('a'.repeat(2048))).resolves.toEqual({ ok: true, ...details });
  });

  test('envoie un formulaire encodé et interdit les redirections', async () => {
    const { verify, fetch } = setup();
    await verify(token, { remoteIp: '2001:db8::1' });
    const [url, request] = fetch.mock.calls[0];
    expect(url).toBe(verifyUrl);
    expect(request).toMatchObject({
      method: 'POST',
      redirect: 'error',
      headers: { 'content-type': 'application/x-www-form-urlencoded' }
    });
    const [encodedSecret, encodedToken, encodedIp] = request.body.toString().split('&');
    expect(encodedSecret === 'secret=cl%C3%A9+fictive+%2B%26%3D').toBe(true);
    expect(encodedToken).toBe('response=jeton+fictif+%2B%26%3D');
    expect(encodedIp).toBe('remoteip=2001%3Adb8%3A%3A1');

    await verify(token);
    expect(fetch.mock.calls[1][1].body.has('remoteip')).toBe(false);
  });
});

describe('indisponibilité du service de vérification', () => {
  const unavailable = { ok: false, reason: 'unavailable' };

  test('masque les détails sensibles d’une erreur réseau', async () => {
    const { verify, fetch } = setup();
    fetch.mockRejectedValue(new Error(secret));
    await expect(verify(token)).resolves.toEqual(unavailable);
  });

  test.each([500, 201, 302])('refuse le statut HTTP %i', async (status) => {
    const { verify, fetch } = setup();
    fetch.mockResolvedValue(globalThis.Response.json(payload, { status }));
    await expect(verify(token)).resolves.toEqual(unavailable);
  });

  test('refuse le JSON illisible sans renvoyer le corps', async () => {
    const { verify, fetch } = setup();
    fetch.mockResolvedValue(new globalThis.Response('{' + secret));
    await expect(verify(token)).resolves.toEqual(unavailable);
  });

  test('refuse un corps trop gros en octets, même sans longueur annoncée', async () => {
    const { verify, fetch } = setup();
    const cancel = jest.fn();
    const encoder = new globalThis.TextEncoder();
    const stream = new ReadableStream({
      start(controller) {
        controller.enqueue(encoder.encode('{"success":true,"challenge_ts":"' + iso() + '","extra":"'));
        controller.enqueue(encoder.encode('é'.repeat(32_768) + '"}'));
      },
      cancel
    });
    fetch.mockResolvedValue(new globalThis.Response(stream));
    const result = verify(token);
    await jest.advanceTimersByTimeAsync(0);
    expect(cancel).toHaveBeenCalledTimes(1);
    await expect(result).resolves.toEqual(unavailable);
  });

  test('accepte un corps de 64 Kio exactement', async () => {
    const { verify, fetch } = setup();
    const text = JSON.stringify(payload);
    fetch.mockResolvedValue(new globalThis.Response(text.padEnd(64 * 1024)));
    await expect(verify(token)).resolves.toEqual({ ok: true, ...details });
  });

  test('abandonne au bout de 5000 ms même si le transport ignore le signal', async () => {
    const { verify, fetch } = setup();
    fetch.mockReturnValue(new Promise(() => {}));
    const result = verify(token);
    const { signal } = fetch.mock.calls[0][1];
    await jest.advanceTimersByTimeAsync(4999);
    expect(signal.aborted).toBe(false);
    await jest.advanceTimersByTimeAsync(1);
    expect(signal.aborted).toBe(true);
    await expect(result).resolves.toEqual(unavailable);
  });

  test('le délai personnalisé couvre également la lecture du corps', async () => {
    const { verify, fetch } = setup({ timeoutMs: 20 });
    const cancel = jest.fn();
    fetch.mockResolvedValue(new globalThis.Response(new ReadableStream({ cancel })));
    const result = verify(token);
    await jest.advanceTimersByTimeAsync(20);
    await expect(result).resolves.toEqual(unavailable);
    expect(cancel).toHaveBeenCalledTimes(1);
  });
});

describe('protection contre le rejeu', () => {
  test('deux vérifications simultanées du même jeton ne donnent qu’un seul succès', async () => {
    const replayStore = createMemoryReplayStore();
    const markUsed = jest.spyOn(replayStore, 'markUsed');
    const { verify, fetch } = setup({ replayStore });
    fetch.mockImplementation(async () => globalThis.Response.json({ ...payload, challenge_ts: iso(60_000) }));

    const results = await Promise.all([verify(token), verify(token)]);
    expect(results).toContainEqual({ ok: true, ...details, challengeTs: iso(60_000) });
    expect(results).toContainEqual({ ok: false, reason: 'replayed' });
    const hash = createHash('sha256').update(token).digest('hex');
    expect(markUsed.mock.calls).toEqual([[hash, 361], [hash, 361]]);
  });

  test('ne réserve une empreinte qu’après les contrôles du défi', async () => {
    const replayStore = { markUsed: jest.fn(async () => true) };
    const { verify, fetch } = setup({ replayStore });
    fetch.mockResolvedValue(globalThis.Response.json({ ...payload, challenge_ts: iso(-300_001) }));
    await expect(verify(token)).resolves.toEqual({ ok: false, reason: 'stale' });
    expect(replayStore.markUsed).not.toHaveBeenCalled();
  });

  test('refuse si le magasin échoue ou renvoie autre chose qu’un booléen', async () => {
    const replayStore = { markUsed: jest.fn().mockRejectedValueOnce(new Error(secret)).mockResolvedValueOnce('true') };
    const { verify, fetch } = setup({ replayStore });
    fetch.mockImplementation(async () => globalThis.Response.json(payload));
    await expect(verify(token)).resolves.toEqual({ ok: false, reason: 'unavailable' });
    await expect(verify(token)).resolves.toEqual({ ok: false, reason: 'unavailable' });
  });

  test('le magasin mémoire expire ses réservations et préserve les entrées actives à saturation', async () => {
    const store = createMemoryReplayStore();
    await store.markUsed('courte', 1);
    for (let i = 1; i < 10_000; i++) await store.markUsed('active-' + i, 60);
    await expect(store.markUsed('nouvelle', 1)).rejects.toThrow('full');
    await expect(store.markUsed('active-1', 1)).resolves.toBe(false);

    jest.setSystemTime(now + 1000);
    await expect(store.markUsed('courte', 1)).resolves.toBe(true);
    await expect(store.markUsed('active-1', 1)).resolves.toBe(false);
  });
});

describe('configuration du service', () => {
  test.each([
    ['secret absent', { secret: undefined }], ['secret vide', { secret: ' ' }],
    ['adresse absente', { verifyUrl: undefined }],
    ['HTTP hors boucle locale', { verifyUrl: verifyUrl.replace('https:', 'http:') + '?test=parametre-confidentiel' }],
    ['adresse mal formée', { verifyUrl: 'https://' }],
    ['adresse trompeuse', { verifyUrl: 'http://localhost:80@exemple.test/siteverify' }],
    ['autre notation IPv4', { verifyUrl: 'http://127.1/siteverify' }],
    ['domaines invalides', { expectedHostnames: [null] }],
    ['action invalide', { expectedAction: true }],
    ['âge invalide', { maxAgeSeconds: Infinity }], ['délai invalide', { timeoutMs: 0 }],
    ['transport invalide', { fetch: null }], ['magasin invalide', { replayStore: {} }]
  ])('refuse la configuration (%s) sans exposer de valeur sensible', (_label, options) => {
    expect(() => {
      try {
        setup(options);
      } catch (error) {
        expect(error.message.includes(secret)).toBe(false);
        expect(error.message.includes('parametre-confidentiel')).toBe(false);
        throw error;
      }
    }).toThrow(TypeError);
  });

  test.each(['localhost', '127.0.0.1'])('accepte HTTP local sur %s', async (hostname) => {
    const url = 'http://' + hostname + ':8900/siteverify';
    const { verify, fetch } = setup({ verifyUrl: url });
    await expect(verify(token)).resolves.toEqual({ ok: true, ...details });
    expect(fetch.mock.calls[0][0]).toBe(url);
  });

  test('utilise le transport global quand aucun transport n’est injecté', async () => {
    const fetch = jest.spyOn(globalThis, 'fetch').mockResolvedValue(globalThis.Response.json(payload));
    const { verify } = createHumanVerification({ verifyUrl, secret });
    await expect(verify(token)).resolves.toEqual({ ok: true, ...details });
    expect(fetch).toHaveBeenCalledTimes(1);
  });
});

describe('middleware Express', () => {
  test.each([
    ['absence du jeton', undefined, 400, 'missing-token'],
    ['jeton invalide', '', 400, 'invalid-token'],
    ['jeton refusé', token, 403, 'rejected'],
    ['service indisponible', token, 503, 'unavailable']
  ])('répond avec le statut attendu en cas de %s', async (_label, humanToken, status, reason) => {
    const { middleware, fetch } = setup();
    if (status === 503) fetch.mockRejectedValue(new Error(secret));
    else fetch.mockResolvedValue(globalThis.Response.json({ success: false }));
    const req = { body: { humanToken } };
    const res = response();
    const next = jest.fn();
    await middleware()(req, res, next);
    expect(res.status).toHaveBeenCalledWith(status);
    expect(res.json).toHaveBeenCalledWith({ error: 'human_verification_failed', reason });
    expect(next).not.toHaveBeenCalled();
    expect(req.humanVerification).toBeUndefined();
  });

  test('dans next, le jeton du corps a été retiré et les détails sont accessibles', async () => {
    const { middleware, fetch } = setup({ expectedAction: 'contact' });
    const req = { body: { humanToken: token, message: 'Bonjour' }, headers: { 'x-human-token': 'ignoré' }, ip: '203.0.113.7' };
    const res = response();
    const next = jest.fn(() => {
      expect(req.body).toEqual({ message: 'Bonjour' });
      expect(req.humanVerification).toEqual(details);
    });
    await middleware()(req, res, next);
    const form = fetch.mock.calls[0][1].body;
    expect(form.get('remoteip')).toBe(req.ip);
    expect(form.get('response')).toBe(token);
    expect(next).toHaveBeenCalledTimes(1);
    expect(res.status).not.toHaveBeenCalled();
  });

  test('accepte l’en-tête par défaut sans corps', async () => {
    const { middleware, fetch } = setup();
    const req = { headers: { 'x-human-token': token } };
    const next = jest.fn();
    await middleware()(req, response(), next);
    expect(fetch.mock.calls[0][1].body.get('response')).toBe(token);
    expect(req.humanVerification).toEqual(details);
    expect(next).toHaveBeenCalledTimes(1);
  });

  test('utilise le champ et l’en-tête personnalisés', async () => {
    const { middleware, fetch } = setup();
    const req = { body: { preuve: null }, get: jest.fn(() => token) };
    const next = jest.fn();
    await middleware({ field: 'preuve', header: 'X-Preuve' })(req, response(), next);
    expect(req.get).toHaveBeenCalledWith('x-preuve');
    expect(fetch.mock.calls[0][1].body.get('response')).toBe(token);
    expect(req.body).toEqual({});
    expect(next).toHaveBeenCalledTimes(1);
  });

  test('refuse de poursuivre si le champ du jeton ne peut pas être retiré', async () => {
    const { middleware } = setup();
    const req = { body: Object.freeze({ humanToken: token }) };
    const res = response();
    const next = jest.fn();
    await middleware()(req, res, next);
    expect(next).not.toHaveBeenCalled();
    expect(res.status).toHaveBeenCalledWith(503);
  });
});
