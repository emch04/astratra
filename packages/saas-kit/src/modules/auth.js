const express = require('express');
const crypto = require('crypto');
const { performance } = require('node:perf_hooks');
const { signJwt, decodeJwt, hashPassword: defaultHashPassword } = require('@astratra/security');
const { apiResponse, AppError, asyncHandler, validateMiddleware, body } = require('@astratra/core');
const { DEFAULT_SESSION_COOKIE_NAME, clearSessionCookie, createWebauthnService, rotateCsrfCookie, setSessionCookie } = require('@astratra/security');
const { pickPublicUser } = require('../utils');

/*
 * Credentials are texts, never arrays or objects. The validation chains turn `["a@b.c"]` into the text "a@b.c"
 * before checking it (as express-validator does), so without `isString` an address sent as an array was accepted
 * here while a guard placed in front of this route by the application, reading the body as it came, saw no text
 * at all — and let the request through unchecked.
 */
const loginValidation = [
  body('email').isString().withMessage('email must be a valid email address').bail().isEmail().withMessage('email must be a valid email address'),
  body('password').isString().withMessage('password is required').bail().notEmpty().withMessage('password is required')
];

/* The longest a refused login is made to wait for the others. */
const MAX_LOGIN_COST_MS = 2000;

const JWT_EXPIRY_UNITS_MS = {
  s: 1000,
  m: 60 * 1000,
  h: 60 * 60 * 1000,
  d: 24 * 60 * 60 * 1000
};

const maxAgeMsFromJwtExpiresIn = (jwtExpiresIn) => {
  if (jwtExpiresIn === undefined || jwtExpiresIn === null) return undefined;
  if (typeof jwtExpiresIn === 'number') return jwtExpiresIn * 1000;

  const match = String(jwtExpiresIn).trim().match(/^(\d+)([smhd])$/);
  if (!match) return undefined;
  return Number(match[1]) * JWT_EXPIRY_UNITS_MS[match[2]];
};

const accessTokenLifetimeMs = (claims) => (Number.isFinite(claims.exp - claims.iat) ? (claims.exp - claims.iat) * 1000 : 0);

const cookieOptionsFrom = (options) => {
  const cookieOptions = { ...(options.cookie || {}) };
  if (cookieOptions.maxAgeMs === undefined) {
    const maxAgeMs = maxAgeMsFromJwtExpiresIn(options.jwtExpiresIn || '1h');
    if (maxAgeMs !== undefined) {
      cookieOptions.maxAgeMs = maxAgeMs;
    }
  }
  return cookieOptions;
};

function createAuthRoutes(options) {
  const router = express.Router();
  const {
    jwtSecret,
    usersStore,
    verifyPassword,
    publicUserFields,
    webauthnStore,
    webauthn,
    refreshTokenService,
    passwordResetStore,
    passwordReset,
    hashPassword,
    serverSessions,
    sessionRenewal
  } = options;
  const cookieOptions = cookieOptionsFrom(options);
  const csrfMiddleware = options.csrfMiddleware || ((req, res, next) => next());
  /* The login limiter sits on the routes where a secret is guessed, so that it counts every spelling of them the
     router serves ("/LOGIN", "/login/"), not only the one a path comparison would recognise. */
  const loginLimiter = options.loginLimiter || ((req, res, next) => next());

  /*
   * An unknown address must cost what a known one costs. Verifying a password means computing its hash; answering
   * at once when no account matches tells, by the response time alone, which addresses have an account. So the
   * application's verifyPassword is also called for an unknown address, with a decoy account whose hash is that of a
   * random password nobody knows (made by `hashPassword`, or by @astratra/security without it). Its answer is ignored.
   *
   * That is not always enough: a verifyPassword written for another hash gives up at once on the decoy, and an account
   * opened with Google or Apple has nothing to verify. So every refusal also waits until it has cost as much as the
   * slowest recent check. A login that succeeds never waits.
   */
  const makeDecoyHash = typeof hashPassword === 'function' ? hashPassword : defaultHashPassword;
  let loginCost = 0;
  const checkPassword = async (account, password) => {
    const startedAt = performance.now();
    try {
      return await verifyPassword(account, password);
    } finally {
      /* Forgotten slowly (5 % per login), so that one slow moment does not slow every refusal for ever. */
      loginCost = Math.min(MAX_LOGIN_COST_MS, Math.max(performance.now() - startedAt, loginCost * 0.95));
    }
  };
  const evenOut = async (startedAt) => {
    const missing = loginCost - (performance.now() - startedAt);
    if (missing > 1) await new Promise((done) => { setTimeout(done, missing); });
  };
  let decoyHash;
  const decoyAccount = async (email) => {
    decoyHash = decoyHash || Promise.resolve().then(() => makeDecoyHash(crypto.randomBytes(24).toString('hex')));
    const hash = await decoyHash.catch(() => undefined);
    return { id: '', email: String(email), role: '', decoy: true, ...(hash ? { passwordHash: hash, password: hash } : {}) };
  };

  /*
   * A DOOR THAT CLOSES WHILE SOMEONE IS WALKING THROUGH IT. Checking a password takes a tenth of a second: a sign-in with
   * the OLD password, begun before a reset and finished after it, opened a session dated after the revocation, hence
   * alive. So every way in asks, once its session exists, whether the account was revoked since it began. The same
   * second counts as revoked, as for any token.
   */
  const endTokens = options.endTokens;
  const startedNow = () => Math.floor(Date.now() / 1000);
  const revokedSince = async (userId, startedAt) => Boolean(options.revocationStore && typeof options.revocationStore.isRevokedForUser === 'function'
    && await options.revocationStore.isRevokedForUser(userId, startedAt));
  /* A token carries whole seconds, so one minted in the second of a revocation is born dead: the next second is waited for. */
  const secondAfter = async (startedAt) => {
    while (startedNow() <= startedAt) await new Promise((done) => { setTimeout(done, 1000 - (Date.now() % 1000) + 1); });
    return startedNow();
  };

  /**
   * One place that mints an access token, because two would drift: the refresh
   * route must produce a token indistinguishable from the login one.
   */
  const signAccessToken = (publicUser, claims = {}, expiresIn = options.jwtExpiresIn || '1h') => signJwt(
    { ...publicUser, jti: crypto.randomUUID(), ...claims },
    jwtSecret,
    {
      expiresIn,
      algorithm: options.jwtAlgorithms[0],
      ...(options.jwtKeyId !== undefined ? { keyid: options.jwtKeyId } : {}),
      ...(options.jwtIssuer ? { issuer: options.jwtIssuer } : {}),
      ...(options.jwtAudience ? { audience: options.jwtAudience } : {})
    }
  );

  /**
   * Ce que le client garde : le jeton lui-même, ou, avec une session côté serveur (jeton post-quantique, trop gros
   * pour un cookie), un identifiant court qui le redonne. Le cookie et le « token » rendu portent la même valeur.
   */
  const handOut = async (token, userId) => {
    if (!serverSessions) return token;
    const payload = decodeJwt(token);
    const expiresAt = payload && typeof payload.exp === 'number' ? payload.exp * 1000 : Date.now() + 60 * 60 * 1000;
    return serverSessions.open({ token, userId, expiresAt });
  };

  /**
   * Open a session for an account whose identity is already proven — by the
   * password here, or by the product's own route (an ID token from Google or
   * Apple, an invitation). One function, so that every way in yields exactly
   * the same session: same access token, same cookie, same refresh chain.
   * Returns the body the login route answers with.
   */
  async function issueSession(res, user) {
    if (!user || user.id === undefined || user.id === null) throw new Error('issueSession requires an account with an id.');
    const publicUser = pickPublicUser(user, publicUserFields);

    /* A refresh token is issued only when the product asked for one. The web
       client rides on an HttpOnly cookie and needs none; handing it a
       long-lived credential it never uses only widens the target. */
    let refresh = null;
    if (refreshTokenService) {
      refresh = await refreshTokenService.issue({ userId: String(user.id) });
    }

    /* The family id travels in the access token so that signing out can revoke
       the refresh chain without the client having to hand it back. */
    const token = await handOut(signAccessToken(publicUser, {
      ...(refresh ? { rfid: refresh.familyId } : {}),
      /* The sign-in this token comes from, and when it was: kept by every renewal (see /renew). */
      ...(sessionRenewal ? { sid: crypto.randomUUID(), auth_time: Math.floor(Date.now() / 1000) } : {})
    }), user.id);
    if (res) {
      setSessionCookie(res, token, cookieOptions);
      /* Un jeton CSRF neuf à chaque session ouverte : celui que le navigateur portait avant la connexion (posé par
         un sous-domaine voisin, resté sur un poste partagé) ne doit pas devenir celui de la session. */
      if (options.csrf !== false) rotateCsrfCookie(res, options.csrf || {});
    }

    return {
      token,
      user: publicUser,
      ...(refresh ? { refreshToken: refresh.token } : {})
    };
  }

  router.post('/login', loginLimiter, validateMiddleware(loginValidation), asyncHandler(async (req, res) => {
    let begunAt = startedNow();
    let user = await usersStore.findByEmail(req.body.email);
    /* Revoked in this very second, but BEFORE this sign-in: someone who has just chosen a new password. The sign-in starts
       over in the next second, and reads the account THEN: whatever is revoked from that moment on still closes the door. */
    if (user && await revokedSince(user.id, begunAt)) {
      begunAt = await secondAfter(begunAt);
      user = await usersStore.findByEmail(req.body.email);
    }
    const decoy = user ? null : await decoyAccount(req.body.email);
    const startedAt = performance.now();
    let valid = false;
    if (user) {
      valid = await checkPassword(user, req.body.password);
    } else {
      try {
        await checkPassword(decoy, req.body.password);
      } catch (_error) {
        /* The decoy is only there to spend the time; whatever it does, nobody signs in. */
      }
    }
    if (!user || !valid) {
      await evenOut(startedAt);
      throw new AppError('Invalid credentials.', 401);
    }

    if (await revokedSince(user.id, begunAt)) throw new AppError('Invalid credentials.', 401);
    const session = await issueSession(res, user);
    if (await revokedSince(user.id, begunAt)) {
      if (session.refreshToken) {
        /* Its own chain only: another device may have signed in with the new password meanwhile. */
        await refreshTokenService.rotate(session.refreshToken).then((next) => refreshTokenService.revokeFamily(next.familyId), () => {});
      }
      if (serverSessions) await serverSessions.close(session.token);
      clearSessionCookie(res, cookieOptions);
      throw new AppError('Invalid credentials.', 401);
    }
    return apiResponse(res, 200, 'Login successful', session);
  }));

  if (refreshTokenService) {
    /* No auth middleware here, deliberately: the access token is expected to
       be DEAD by the time this is called. The refresh token is the credential.
       No CSRF either — this route is for Bearer clients, which cookies-based
       CSRF does not apply to, and a cookie client never needs it. */
    router.post('/refresh', asyncHandler(async (req, res) => {
      const begunAt = startedNow();
      let rotated;
      try {
        rotated = await refreshTokenService.rotate(req.body && req.body.refreshToken);
      } catch (_error) {
        /* Invalid, expired, replayed: the client is told the same thing in all
           three cases. Which one it was is our business, not an attacker's. */
        throw new AppError('Session expired. Please sign in again.', 401);
      }

      const user = await usersStore.findById(rotated.userId);
      if (!user) throw new AppError('Session expired. Please sign in again.', 401);

      const publicUser = pickPublicUser(user, publicUserFields);
      const signed = signAccessToken(publicUser, { rfid: rotated.familyId });
      if (await revokedSince(user.id, begunAt)) throw new AppError('Session expired. Please sign in again.', 401);
      const token = await handOut(signed, user.id);
      setSessionCookie(res, token, cookieOptions);

      return apiResponse(res, 200, 'Session refreshed', {
        token,
        user: publicUser,
        refreshToken: rotated.token
      });
    }));
  }

  if (sessionRenewal) {
    const cookieName = cookieOptions.name || DEFAULT_SESSION_COOKIE_NAME;
    const accessLifetimeMs = maxAgeMsFromJwtExpiresIn(options.jwtExpiresIn || '1h');
    const ended = () => new AppError('Session expired. Please sign in again.', 401);
    /*
     * KEEPING A BROWSER SIGNED IN WHILE SOMEONE IS USING IT.
     *
     * The token presented must still be good: an hour without a renewal and the session is over, which is the point.
     * The page asks for this when the person clicks or types, never on a timer, or an abandoned tab would live on.
     *
     * Three rules make it safe. THE COOKIE ONLY: a bearer client has /refresh. THE START NEVER MOVES: `auth_time` is
     * copied from the presented token, so renewals cannot outlast maxMs, and the last token is cut to fit. ONE SESSION,
     * ONE ID: every token of a sign-in carries its `sid`, revoked at sign-out, so an older copy cannot reopen it.
     */
    router.post('/renew', (req, _res, next) => next(req.cookies && req.cookies[cookieName] ? undefined : ended()),
      options.authMiddleware, csrfMiddleware, asyncHandler(async (req, res) => {
        const { sid, auth_time: startedAt, rfid } = req.user;
        const nowSeconds = Math.floor(Date.now() / 1000);
        /* A token signed before renewal was turned on says nothing of its start: it lives its hour, no more. */
        if (typeof sid !== 'string' || !Number.isInteger(startedAt)) throw ended();
        const remaining = startedAt + Math.floor(sessionRenewal.maxMs / 1000) - nowSeconds;
        if (remaining <= 0) throw ended();

        const user = await usersStore.findById(req.user.id);
        if (!user) throw ended();

        const lifetime = accessLifetimeMs === undefined ? remaining : Math.min(remaining, Math.floor(accessLifetimeMs / 1000));
        const signed = signAccessToken(pickPublicUser(user, publicUserFields), {
          ...(rfid ? { rfid } : {}), sid, auth_time: startedAt
        }, lifetime);
        /* Signed out, everywhere or here, while the account was being read: the new token would be dated after the
           revocation and escape it. Asked again once it is dated: a later revocation covers it by its date. */
        const { revocationStore } = options;
        if (revocationStore && (await revocationStore.isRevoked(sid)
          || (typeof revocationStore.isRevokedForUser === 'function' && await revocationStore.isRevokedForUser(req.user.id, req.user.iat)))) throw ended();
        const token = await handOut(signed, user.id);
        /* The CSRF token stays: another tab of this session holds it. */
        setSessionCookie(res, token, { ...cookieOptions, maxAgeMs: Math.min(lifetime * 1000, cookieOptions.maxAgeMs === undefined ? Infinity : cookieOptions.maxAgeMs) });
        return apiResponse(res, 200, 'Session renewed', {
          expiresAt: (nowSeconds + lifetime) * 1000,
          endsAt: (startedAt + Math.floor(sessionRenewal.maxMs / 1000)) * 1000
        });
      }));
  }

  router.post('/logout', options.authMiddleware, csrfMiddleware, asyncHandler(async (req, res) => {
    if (options.revocationStore && req.user && req.user.jti) {
      await options.revocationStore.revoke(req.user.jti, req.user.exp * 1000);
    }
    /* Every other token of this sign-in, for as long as the longest of them could live. */
    if (sessionRenewal && options.revocationStore && req.user && req.user.sid) {
      await options.revocationStore.revoke(req.user.sid, Date.now() + Math.max(accessTokenLifetimeMs(req.user), maxAgeMsFromJwtExpiresIn(options.jwtExpiresIn || '1h') || 0));
    }
    /* Revoking the access token alone would leave the refresh token alive —
       the session would come back on the next renewal. */
    if (refreshTokenService && req.user && req.user.rfid) {
      await refreshTokenService.revokeFamily(req.user.rfid);
    }
    if (serverSessions && req.astratraSessionId) await serverSessions.close(req.astratraSessionId);
    clearSessionCookie(res, cookieOptions);
    return res.status(200).json({ success: true });
  }));

  router.post('/logout-all', options.authMiddleware, csrfMiddleware, asyncHandler(async (req, res) => {
    if (req.user && req.user.id !== undefined && req.user.id !== null) await endTokens(req.user.id);
    if (serverSessions && req.user && req.user.id !== undefined) await serverSessions.closeAllForUser(String(req.user.id));
    clearSessionCookie(res, cookieOptions);
    return res.status(200).json({ success: true });
  }));

  if (passwordReset && typeof passwordReset.send === 'function') {
    const resetTtlMs = passwordReset.ttlMs || 60 * 60 * 1000;
    const fingerprint = (token) => crypto.createHash('sha256').update(String(token)).digest('hex');

    /**
     * THE ANSWER NEVER DEPENDS ON WHETHER THE ADDRESS EXISTS.
     *
     * "No account with that email" turns this screen into a directory: feed it
     * a list and it tells you, for free, which addresses have accounts here.
     * So the reply, the status and the timing-free path are identical either
     * way; only the sending differs, and that is invisible from outside.
     */
    router.post('/forgot-password', loginLimiter, validateMiddleware([
      body('email').isString().withMessage('email must be a valid email address').bail().isEmail().withMessage('email must be a valid email address')
    ]), asyncHandler(async (req, res) => {
      const user = await usersStore.findByEmail(req.body.email);

      if (user) {
        /* Hex, not base64url: a '--' in the token would be read as an SQL
           comment by the WAF and blocked, making that reset link permanently
           unusable. See @astratra/security's refresh tokens for the full
           story. */
        const token = crypto.randomBytes(32).toString('hex');
        await passwordResetStore.save({
          hash: fingerprint(token),
          userId: String(user.id),
          expiresAt: Date.now() + resetTtlMs
        });
        /* The answer does not wait for the mail: a transport that takes 300 ms would say, by the response time
           alone, that this address has an account. A transport that is down must not become an oracle either:
           the caller is told the same thing as always. */
        try {
          Promise.resolve(passwordReset.send({ user: pickPublicUser(user, publicUserFields), token })).catch(() => {});
        } catch (_error) {
          /* Thrown before any promise: same silence. */
        }
      }

      return apiResponse(res, 200, 'If that address has an account, a reset link is on its way.', null);
    }));

    router.post('/reset-password', loginLimiter, validateMiddleware([
      body('token').isString().withMessage('token is required').bail().notEmpty().withMessage('token is required'),
      body('password').isString().withMessage('password is required').bail().notEmpty().withMessage('password is required')
    ]), asyncHandler(async (req, res) => {
      /* Consuming DELETES the record, so a second attempt with the same link
         finds nothing — the single-use rule needs no extra flag. */
      const record = await passwordResetStore.consume(fingerprint(req.body.token));
      if (!record || record.expiresAt <= Date.now()) {
        throw new AppError('This reset link is no longer valid.', 400);
      }

      const user = await usersStore.findById(record.userId);
      if (!user) throw new AppError('This reset link is no longer valid.', 400);

      await usersStore.update(record.userId, { password: await hashPassword(req.body.password) });

      /* The step everyone forgets. Someone resetting a password may be
         recovering a stolen account: leaving the thief's sessions alive makes
         the whole exercise pointless. */
      await endTokens(record.userId);
      await passwordResetStore.deleteForUser(record.userId);

      return apiResponse(res, 200, 'Password updated. Please sign in again.', null);
    }));
  }

  router.get('/me', options.authMiddleware, (req, res) => (
    apiResponse(res, 200, 'Current user', pickPublicUser(req.user, publicUserFields))
  ));

  if (webauthnStore) {
    router.post('/webauthn/register/options', options.authMiddleware, csrfMiddleware, asyncHandler(async (req, res) => {
      const service = createWebauthnService(webauthnStore, webauthn);
      const data = await service.getRegistrationOptions(req, req.user.id, req.user.email || req.user.id);
      return apiResponse(res, 200, 'WebAuthn registration options', data);
    }));

    router.post('/webauthn/register/verify', options.authMiddleware, csrfMiddleware, asyncHandler(async (req, res) => {
      const service = createWebauthnService(webauthnStore, webauthn);
      const data = await service.verifyRegistration(req.user.id, req.body.response, req.body.deviceName);
      return apiResponse(res, 200, 'WebAuthn registration verified', data);
    }));

    router.post('/webauthn/authenticate/options', options.authMiddleware, csrfMiddleware, asyncHandler(async (req, res) => {
      const service = createWebauthnService(webauthnStore, webauthn);
      const data = await service.getAuthenticationOptions(req, req.user.id);
      return apiResponse(res, 200, 'WebAuthn authentication options', data);
    }));

    router.post('/webauthn/authenticate/verify', options.authMiddleware, csrfMiddleware, asyncHandler(async (req, res) => {
      const service = createWebauthnService(webauthnStore, webauthn);
      const verified = await service.verifyAuthentication(req.user.id, req.body.response);
      return apiResponse(res, 200, 'WebAuthn authentication verified', { verified });
    }));
  }

  router.issueSession = issueSession;
  return router;
}

module.exports = createAuthRoutes;
