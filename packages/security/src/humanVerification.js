const { createHash } = require('node:crypto');
const { URLSearchParams } = require('node:url');
const { TextDecoder } = require('node:util');

const MAX_RESPONSE_BYTES = 64 * 1024;
const MAX_REPLAY_ENTRIES = 10_000;
const FUTURE_TOLERANCE_MS = 60_000;

function createMemoryReplayStore() {
  const entries = new Map();
  let nextExpiry = Infinity;

  return {
    async markUsed(key, ttlSeconds) {
      const now = Date.now();
      if (entries.get(key) > now) return false;

      // À saturation, seules les entrées expirées peuvent libérer de la place.
      if (entries.size >= MAX_REPLAY_ENTRIES && nextExpiry <= now) {
        nextExpiry = Infinity;
        for (const [storedKey, expiry] of entries) {
          if (expiry <= now) entries.delete(storedKey);
          else nextExpiry = Math.min(nextExpiry, expiry);
        }
      }
      if (entries.size >= MAX_REPLAY_ENTRIES) {
        throw new Error('The replay store is full.');
      }
      const expiry = now + ttlSeconds * 1000;
      if (!Number.isFinite(expiry) || expiry <= now) {
        throw new TypeError('ttlSeconds must be a positive, finite duration.');
      }
      entries.set(key, expiry);
      nextExpiry = Math.min(nextExpiry, expiry);
      return true;
    }
  };
}

function parseVerifyUrl(value) {
  if (typeof value !== 'string' || !/^https?:\/\//i.test(value)) {
    throw new TypeError('verifyUrl must be an absolute HTTPS URL.');
  }
  const url = URL.parse(value);
  if (!url || url.username || url.password || url.hash) {
    throw new TypeError('verifyUrl must be a valid verification URL.');
  }
  if (url.protocol === 'http:' && (
    !/^http:\/\/(?:localhost|127\.0\.0\.1)(?=[:/?]|$)/i.test(value)
    || (url.hostname !== 'localhost' && url.hostname !== '127.0.0.1')
  )) {
    throw new TypeError('verifyUrl requires HTTPS outside local tests.');
  }
  return url.href;
}

async function readVerificationResponse(response, signal) {
  if (response.status !== 200 || !response.body) {
    throw new Error('Verification response unavailable.');
  }

  const reader = response.body.getReader();
  const cancel = () => { void reader.cancel().catch(() => {}); };
  signal.addEventListener('abort', cancel, { once: true });
  const decoder = new TextDecoder('utf-8', { fatal: true });
  let bytes = 0;
  let text = '';
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) return JSON.parse(text + decoder.decode());
      bytes += value.byteLength;
      if (bytes > MAX_RESPONSE_BYTES) throw new Error('Verification response too large.');
      text += decoder.decode(value, { stream: true });
    }
  } catch (error) {
    cancel();
    throw error;
  } finally {
    signal.removeEventListener('abort', cancel);
    reader.releaseLock();
  }
}

function readChallengeTime(value) {
  if (typeof value !== 'string') return NaN;
  // Un horodatage avec une heure doit préciser son fuseau.
  const date = /^(\d{4}-\d{2}-\d{2})(?:T\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:?\d{2}))?$/i.exec(value)?.[1];
  if (!date) return NaN;
  const day = new Date(date);
  if (!Number.isFinite(day.getTime()) || day.toISOString().slice(0, 10) !== date) return NaN;
  return Date.parse(value);
}

function failure(reason) {
  return { ok: false, reason };
}

function createHumanVerification(options = {}) {
  if (!options || typeof options !== 'object') throw new TypeError('Invalid human verification options.');
  const {
    verifyUrl, secret, expectedHostnames, expectedAction, maxAgeSeconds = 300,
    timeoutMs = 5000, fetch: fetchImpl = globalThis.fetch, replayStore
  } = options;

  const url = parseVerifyUrl(verifyUrl);
  if (typeof secret !== 'string' || !secret.trim()) throw new TypeError('A verification secret is required.');
  if (expectedHostnames !== undefined && (!Array.isArray(expectedHostnames)
    || Array.from(expectedHostnames).some((host) => typeof host !== 'string' || !host.trim()))) {
    throw new TypeError('expectedHostnames must be a list of hostnames.');
  }
  if (expectedAction !== undefined && typeof expectedAction !== 'string') {
    throw new TypeError('expectedAction must be a string.');
  }
  if (!Number.isFinite(maxAgeSeconds) || maxAgeSeconds <= 0 || maxAgeSeconds * 1000 > Number.MAX_SAFE_INTEGER) {
    throw new TypeError('maxAgeSeconds must be a positive, finite duration.');
  }
  if (!Number.isInteger(timeoutMs) || timeoutMs <= 0 || timeoutMs > 2_147_483_647) {
    throw new TypeError('timeoutMs must be a valid integer number of milliseconds.');
  }
  if (typeof fetchImpl !== 'function') throw new TypeError('fetch must be a function.');
  if (replayStore !== undefined && (!replayStore || typeof replayStore.markUsed !== 'function')) {
    throw new TypeError('replayStore must provide markUsed.');
  }
  const hostnames = expectedHostnames && new Set(expectedHostnames.map((host) => host.toLowerCase()));

  async function check(token, remoteIp, signal) {
    const body = new URLSearchParams({ secret, response: token });
    if (typeof remoteIp === 'string' && remoteIp) body.set('remoteip', remoteIp);
    const response = await fetchImpl(url, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      redirect: 'error',
      body,
      signal
    });
    signal.throwIfAborted();
    const result = await readVerificationResponse(response, signal);
    signal.throwIfAborted();
    if (!result || !Object.hasOwn(result, 'success') || result.success !== true) return failure('rejected');

    const hostname = Object.hasOwn(result, 'hostname') && typeof result.hostname === 'string' ? result.hostname : undefined;
    const action = Object.hasOwn(result, 'action') && typeof result.action === 'string' ? result.action : undefined;
    const challengeTs = Object.hasOwn(result, 'challenge_ts') ? result.challenge_ts : undefined;
    if (hostnames && (!hostname || !hostnames.has(hostname.toLowerCase()))) return failure('hostname-mismatch');
    if (expectedAction !== undefined && action !== expectedAction) return failure('action-mismatch');

    const time = readChallengeTime(challengeTs);
    const now = Date.now();
    const expiry = time + maxAgeSeconds * 1000;
    if (!Number.isFinite(time) || expiry < now || time > now + FUTURE_TOLERANCE_MS) return failure('stale');

    if (replayStore) {
      const key = createHash('sha256').update(token, 'utf8').digest('hex');
      // L'entrée couvre aussi la dernière milliseconde où le défi est accepté.
      const ttlSeconds = Math.floor((expiry - now) / 1000) + 1;
      const marked = await replayStore.markUsed(key, ttlSeconds);
      if (marked === false) return failure('replayed');
      if (marked !== true) return failure('unavailable');
      if (Date.now() > expiry) return failure('stale');
    }

    return { ok: true, hostname, action, challengeTs };
  }

  async function verify(token, context = {}) {
    if (token == null) return failure('missing-token');
    if (typeof token !== 'string' || token.length > 2048 || !token.trim()) return failure('invalid-token');

    const controller = new globalThis.AbortController();
    let timer;
    try {
      const deadline = new Promise((resolve) => {
        timer = setTimeout(() => {
          controller.abort();
          resolve(failure('unavailable'));
        }, timeoutMs);
      });
      return await Promise.race([check(token, context?.remoteIp, controller.signal), deadline]);
    } catch {
      controller.abort();
      return failure('unavailable');
    } finally {
      clearTimeout(timer);
    }
  }

  function middleware({ field = 'humanToken', header = 'x-human-token' } = {}) {
    const headerName = header.toLowerCase();
    return async (req, res, next) => {
      let result;
      try {
        const body = req.body;
        const hasField = body != null && Object.hasOwn(body, field);
        const bodyToken = hasField ? body[field] : undefined;
        const token = bodyToken ?? (typeof req.get === 'function' ? req.get(headerName) : req.headers?.[headerName]);
        result = await verify(token, { remoteIp: req.ip });
        if (result.ok) {
          if (hasField && !Reflect.deleteProperty(body, field)) throw new Error('The token cannot be removed from the body.');
          const { hostname, action, challengeTs } = result;
          req.humanVerification = { hostname, action, challengeTs };
        }
      } catch {
        result = failure('unavailable');
      }

      if (result.ok) return next();
      const { reason } = result;
      let status = 403;
      if (reason === 'missing-token' || reason === 'invalid-token') status = 400;
      if (reason === 'unavailable') status = 503;
      return res.status(status).json({ error: 'human_verification_failed', reason });
    };
  }

  return { verify, middleware };
}

module.exports = { createHumanVerification, createMemoryReplayStore };
