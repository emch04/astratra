const { createCsrfMiddleware, createCsrfCookiePrimer } = require('../src');

const createRes = () => {
  const headers = {};
  return {
    headers,
    status: jest.fn(() => ({
      json: jest.fn((payload) => {
        headers.body = payload;
      })
    })),
    setHeader: jest.fn((name, value) => {
      headers[name.toLowerCase()] = value;
    }),
    getHeader: jest.fn((name) => headers[name.toLowerCase()])
  };
};

describe('csrf', () => {
  test('returns 403 when a mutating request has no CSRF token', () => {
    const res = createRes();
    const next = jest.fn();

    createCsrfMiddleware()({ method: 'POST', cookies: {}, headers: {} }, res, next);

    expect(res.status).toHaveBeenCalledWith(403);
    expect(next).not.toHaveBeenCalled();
    expect(res.headers.body).toEqual({ success: false, message: 'Invalid CSRF token.' });
  });

  test('returns 403 when the header token differs from the cookie token', () => {
    const res = createRes();
    const next = jest.fn();

    createCsrfMiddleware()({
      method: 'DELETE',
      cookies: { astratra_csrf: 'cookie-token' },
      headers: { 'x-csrf-token': 'header-token' }
    }, res, next);

    expect(res.status).toHaveBeenCalledWith(403);
    expect(next).not.toHaveBeenCalled();
  });

  test('allows mutating requests when the header token matches the cookie token', () => {
    const res = createRes();
    const next = jest.fn();

    createCsrfMiddleware()({
      method: 'PATCH',
      cookies: { astratra_csrf: 'same-token' },
      headers: { 'x-csrf-token': 'same-token' }
    }, res, next);

    expect(next).toHaveBeenCalledTimes(1);
    expect(res.status).not.toHaveBeenCalled();
  });

  test('compares the tokens in constant time', () => {
    const crypto = require('crypto');
    const spy = jest.spyOn(crypto, 'timingSafeEqual');
    const next = jest.fn();
    try {
      createCsrfMiddleware()({
        method: 'POST',
        cookies: { astratra_csrf: 'same-token' },
        headers: { 'x-csrf-token': 'same-token' }
      }, createRes(), next);
      expect(spy).toHaveBeenCalledTimes(1);
      expect(next).toHaveBeenCalledTimes(1);
    } finally {
      spy.mockRestore();
    }
  });

  test.each([
    ['a token of another length', 'cookie-token-x'],
    ['a token of the same length with one character changed', 'cookie-tokeN'],
    ['an empty header', ''],
    ['a repeated header (array)', ['cookie-token', 'cookie-token']],
    ['a non-ASCII token of the same character count', 'cookie-tokén']
  ])('returns 403 for %s', (_label, header) => {
    const res = createRes();
    const next = jest.fn();

    createCsrfMiddleware()({
      method: 'PATCH',
      cookies: { astratra_csrf: 'cookie-token' },
      headers: { 'x-csrf-token': header }
    }, res, next);

    expect(res.status).toHaveBeenCalledWith(403);
    expect(next).not.toHaveBeenCalled();
  });

  test('allows GET requests and sets a readable CSRF cookie when absent', () => {
    const res = createRes();
    const next = jest.fn();

    createCsrfMiddleware()({ method: 'GET', cookies: {}, headers: {} }, res, next);

    expect(next).toHaveBeenCalledTimes(1);
    expect(res.headers['set-cookie']).toMatch(/^astratra_csrf=[a-f0-9]{64}; Path=\/; Secure; SameSite=Lax$/);
    expect(res.headers['set-cookie']).not.toContain('HttpOnly');
  });

  test('skip allows excluded routes without requiring a token', () => {
    const res = createRes();
    const next = jest.fn();

    createCsrfMiddleware({ skip: (req) => req.path === '/webhook' })(
      { method: 'POST', path: '/webhook', cookies: {}, headers: {} },
      res,
      next
    );

    expect(next).toHaveBeenCalledTimes(1);
    expect(res.status).not.toHaveBeenCalled();
  });
});

describe('createCsrfCookiePrimer', () => {
  test('sets the CSRF cookie on a GET request when absent', () => {
    const res = createRes();
    const next = jest.fn();

    createCsrfCookiePrimer()({ method: 'GET', cookies: {}, headers: {} }, res, next);

    expect(next).toHaveBeenCalledTimes(1);
    expect(res.headers['set-cookie']).toMatch(/^astratra_csrf=[a-f0-9]{64}; Path=\/; Secure; SameSite=Lax$/);
  });

  test('does not overwrite an existing CSRF cookie', () => {
    const res = createRes();
    const next = jest.fn();

    createCsrfCookiePrimer()({ method: 'HEAD', cookies: { astratra_csrf: 'existing-token' }, headers: {} }, res, next);

    expect(next).toHaveBeenCalledTimes(1);
    expect(res.setHeader).not.toHaveBeenCalled();
  });

  test('never validates or rejects a mutating request — that stays createCsrfMiddleware\'s job', () => {
    const res = createRes();
    const next = jest.fn();

    createCsrfCookiePrimer()({ method: 'POST', cookies: {}, headers: {} }, res, next);

    expect(next).toHaveBeenCalledTimes(1);
    expect(res.status).not.toHaveBeenCalled();
  });

  test('respects skip', () => {
    const res = createRes();
    const next = jest.fn();

    createCsrfCookiePrimer({ skip: (req) => req.path === '/health' })(
      { method: 'GET', path: '/health', cookies: {}, headers: {} },
      res,
      next
    );

    expect(next).toHaveBeenCalledTimes(1);
    expect(res.setHeader).not.toHaveBeenCalled();
  });
});

describe('jetons CSRF tirés par lots', () => {
  const crypto = require('crypto');
  const tokenOf = (res) => /astratra_csrf=([^;]+)/.exec(String(res.headers['set-cookie']))[1];

  afterEach(() => jest.restoreAllMocks());

  test('des jetons de 64 caractères hexadécimaux, tous différents, sur plusieurs lots', () => {
    const primer = createCsrfCookiePrimer();
    const vus = new Set();
    for (let i = 0; i < 1000; i++) {
      const res = createRes();
      primer({ method: 'GET', cookies: {}, headers: {} }, res, jest.fn());
      const token = tokenOf(res);
      expect(token).toMatch(/^[0-9a-f]{64}$/);
      vus.add(token);
    }
    expect(vus.size).toBe(1000);
  });

  test('un tirage du générateur sûr sert 128 jetons, au lieu d’un tirage par jeton', () => {
    const unParUn = jest.spyOn(crypto, 'randomBytes');
    const parLots = jest.spyOn(crypto, 'randomFillSync');
    const primer = createCsrfCookiePrimer();
    for (let i = 0; i < 256; i++) primer({ method: 'GET', cookies: {}, headers: {} }, createRes(), jest.fn());
    expect(unParUn).not.toHaveBeenCalled();
    expect(parLots.mock.calls.length).toBeLessThanOrEqual(3);
  });

  test('le jeton remis à la connexion et celui de la garde viennent aussi des lots', () => {
    const unParUn = jest.spyOn(crypto, 'randomBytes');
    const { rotateCsrfCookie } = require('../src/csrf');
    const res = createRes();
    const token = rotateCsrfCookie(res);
    expect(token).toMatch(/^[0-9a-f]{64}$/);
    const garde = createRes();
    createCsrfMiddleware()({ method: 'GET', cookies: {}, headers: {} }, garde, jest.fn());
    expect(tokenOf(garde)).toMatch(/^[0-9a-f]{64}$/);
    expect(tokenOf(garde)).not.toBe(token);
    expect(unParUn).not.toHaveBeenCalled();
  });
});
