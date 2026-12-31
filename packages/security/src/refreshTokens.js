/**
 * Staying signed in, without leaving a skeleton key lying around.
 *
 * An access token is deliberately short-lived — that brevity is what limits
 * the damage of a theft. The price is that something has to renew it, and that
 * something is a long-lived credential. Get it wrong and you have replaced a
 * one-hour risk with a one-month one.
 *
 * Four decisions carry this module.
 *
 * IT IS NOT A JWT. A refresh token proves nothing by itself and carries no
 * claims: it is an opaque random string, meaningful only as a row in a store.
 * That is what makes it REVOCABLE — a signed token is valid until it expires,
 * whatever you would prefer.
 *
 * IT IS STORED AS A FINGERPRINT, NEVER IN THE CLEAR. A stolen database then
 * yields no sessions at all. The token has full entropy, so a plain SHA-256 is
 * the right hash here: there is nothing to brute-force, and a slow hash on
 * every refresh would only be a denial-of-service surface.
 *
 * IT ROTATES ON EVERY USE. The token presented is SPENT, and a new one takes
 * its place. A token seen twice is therefore an anomaly, not a normal case —
 * which is the whole point of the next rule.
 *
 * A REPLAY KILLS THE FAMILY. When a spent token comes back, someone kept a
 * copy: the legitimate client has already moved on. Refusing just that one
 * token would leave the thief holding the CURRENT one, so the entire chain
 * descending from that sign-in is revoked. The real person signs in again —
 * an inconvenience that is the correct price for a stolen session.
 */

const crypto = require('crypto');

const DEFAULT_TTL_MS = 30 * 24 * 60 * 60 * 1000;

class RefreshTokenError extends Error {
  /**
   * @param {string} message
   * @param {'REFRESH_TOKEN_INVALID'|'REFRESH_TOKEN_EXPIRED'|'REFRESH_TOKEN_REUSED'} code
   */
  constructor(message, code) {
    super(message);
    this.name = 'RefreshTokenError';
    this.code = code;
  }
}

function fingerprint(token) {
  return crypto.createHash('sha256').update(String(token)).digest('hex');
}

/**
 * The store contract, in memory. Dev and tests only: sessions vanish on
 * restart, which means everyone is signed out by a deploy.
 */
function createMemoryRefreshTokenStore() {
  const records = new Map();

  return {
    async save(record) {
      records.set(record.id, { ...record });
      return { ...record };
    },
    async findByHash(hash) {
      for (const record of records.values()) {
        if (record.hash === hash) return { ...record };
      }
      return null;
    },
    /** Rend vrai seulement si c'est cet appel qui consomme le jeton (comparer puis écrire, d'un seul geste). */
    async markConsumed(id, at) {
      const record = records.get(id);
      if (!record || record.consumedAt) return false;
      record.consumedAt = at;
      return true;
    },
    async revokeFamily(familyId, at) {
      for (const record of records.values()) {
        if (record.familyId === familyId) record.revokedAt = record.revokedAt || at;
      }
    },
    async isFamilyRevoked(familyId) {
      for (const record of records.values()) {
        if (record.familyId === familyId && record.revokedAt) return true;
      }
      return false;
    },
    async revokeAllForUser(userId, at) {
      for (const record of records.values()) {
        if (record.userId === userId) record.revokedAt = record.revokedAt || at;
      }
    },
    async deleteExpired(before) {
      let removed = 0;
      for (const [id, record] of records) {
        if (record.expiresAt <= before) {
          records.delete(id);
          removed += 1;
        }
      }
      return removed;
    },
    /** Test and inspection helper — not part of the contract adapters must meet. */
    async all() {
      return [...records.values()].map((record) => ({ ...record }));
    }
  };
}

/**
 * @param {object} options
 * @param {object} options.store  save/findByHash/markConsumed/revokeFamily/
 *   revokeAllForUser/deleteExpired. The memory one above, or your database.
 *   markConsumed(id, at) doit consommer d'un seul geste et rendre false si le
 *   jeton l'était déjà (en SQL : UPDATE … SET consumedAt = ? WHERE id = ? AND
 *   consumedAt IS NULL, puis « une ligne changée ? »). Un magasin qui ne rend
 *   rien reste accepté : la course est alors fermée dans ce processus seulement.
 *   isFamilyRevoked(familyId), to give with any shared database: true as soon as ONE row of the family is revoked
 *   (SELECT 1 … WHERE familyId = ? AND revokedAt IS NOT NULL). See rotateOnce.
 * @param {number} [options.ttlMs]  Lifetime of each token. Default 30 days.
 * @param {Function} [options.now]  Clock, for tests.
 * @param {Function} [options.randomToken]  Token factory, for tests.
 */
function createRefreshTokenService(options = {}) {
  const store = options.store;
  if (!store || typeof store.findByHash !== 'function' || typeof store.save !== 'function') {
    throw new Error('createRefreshTokenService requires options.store.');
  }

  const ttlMs = options.ttlMs || DEFAULT_TTL_MS;
  const now = options.now || Date.now;
  /*
   * HEX, not base64url — and this cost a real bug to learn.
   *
   * base64url contains '-', so roughly one token in 130 carried a '--'
   * somewhere. The WAF reads '--' in a request body as an SQL comment and
   * answers 403, so that session could NEVER be renewed: the client retries
   * the same token, gets blocked again, and the person is signed out for
   * reasons nobody can reproduce.
   *
   * A credential must never be readable as content. Hex has no character any
   * filter takes an interest in, and 32 random bytes carry the same entropy
   * whichever alphabet prints them.
   */
  const randomToken = options.randomToken || (() => crypto.randomBytes(32).toString('hex'));

  async function mint({ userId, familyId }) {
    const token = randomToken();
    const issuedAt = now();
    const record = {
      id: crypto.randomUUID(),
      familyId: familyId || crypto.randomUUID(),
      userId: String(userId),
      hash: fingerprint(token),
      createdAt: issuedAt,
      /* Counted from NOW on every rotation: an active session should not die
         because it was first opened a month ago. */
      expiresAt: issuedAt + ttlMs,
      consumedAt: null,
      revokedAt: null
    };
    await store.save(record);
    return { token, id: record.id, familyId: record.familyId, userId: record.userId, expiresAt: record.expiresAt };
  }

  /** A fresh sign-in: a new family of its own. */
  async function issue({ userId } = {}) {
    if (!userId) throw new Error('issue requires userId.');
    return mint({ userId });
  }

  /*
   * Le même jeton présenté deux fois EN MÊME TEMPS (le voleur et le client légitime) : les deux requêtes lisaient la
   * ligne avant que l'une ne la marque consommée, et chacune recevait un jeton neuf, sans que le rejeu soit jamais vu.
   * Deux verrous : dans ce processus, les rotations d'un même jeton passent l'une après l'autre (la seconde voit le
   * jeton consommé : c'est un rejeu) ; entre processus, markConsumed compare et écrit d'un seul geste, et un « false »
   * vaut rejeu.
   */
  const rotationsEnCours = new Map();

  /**
   * Exchange a token for the next one.
   * @throws {RefreshTokenError} invalid, expired, or replayed.
   */
  async function rotate(token) {
    if (typeof token !== 'string' || !token) {
      throw new RefreshTokenError('Unknown refresh token.', 'REFRESH_TOKEN_INVALID');
    }
    const hash = fingerprint(token);
    const precedente = rotationsEnCours.get(hash) || Promise.resolve();
    let liberer;
    const celleCi = new Promise((resolve) => { liberer = resolve; });
    const file = precedente.then(() => celleCi);
    rotationsEnCours.set(hash, file);
    await precedente;
    try {
      return await rotateOnce(hash);
    } finally {
      liberer();
      if (rotationsEnCours.get(hash) === file) rotationsEnCours.delete(hash);
    }
  }

  /*
   * ONE REVOKED ROW CONDEMNS THE FAMILY. "Revoke everything" updates the rows it sees when it starts; in a database, a
   * token saved while it runs is not one of them, and the update itself is invisible until it commits. A thief renewing
   * without pause always had such a token, and kept the session through a new password. The older rows of the chain,
   * though, ARE revoked: asking for the family, not for the row, closes the gap whatever the order.
   */
  const familyRevoked = async (familyId) => (typeof store.isFamilyRevoked === 'function' ? Boolean(await store.isFamilyRevoked(familyId)) : false);

  async function rotateOnce(hash) {
    const record = await store.findByHash(hash);
    if (!record) throw new RefreshTokenError('Unknown refresh token.', 'REFRESH_TOKEN_INVALID');

    if (record.revokedAt || await familyRevoked(record.familyId)) {
      throw new RefreshTokenError('This session has been revoked.', 'REFRESH_TOKEN_INVALID');
    }

    /* Checked BEFORE expiry: a replayed token that also happens to have
       expired is still a theft, and must still kill the family. */
    if (record.consumedAt) {
      await store.revokeFamily(record.familyId, now());
      throw new RefreshTokenError(
        'Refresh token replayed — every session from this sign-in has been revoked.',
        'REFRESH_TOKEN_REUSED'
      );
    }

    if (record.expiresAt <= now()) {
      throw new RefreshTokenError('This session has expired.', 'REFRESH_TOKEN_EXPIRED');
    }

    if ((await store.markConsumed(record.id, now())) === false) {
      /* Un autre processus l'a consommé entre la lecture et l'écriture : c'est un rejeu, traité comme tel. */
      await store.revokeFamily(record.familyId, now());
      throw new RefreshTokenError(
        'Refresh token replayed — every session from this sign-in has been revoked.',
        'REFRESH_TOKEN_REUSED'
      );
    }
    const next = await mint({ userId: record.userId, familyId: record.familyId });
    /* Revoked between the read above and this save: the new token is refused at once rather than at its next use. The
       spent row says it too, for a store without isFamilyRevoked. */
    const spent = await store.findByHash(hash);
    if ((spent && spent.revokedAt) || await familyRevoked(record.familyId)) {
      await store.revokeFamily(record.familyId, now());
      throw new RefreshTokenError('This session has been revoked.', 'REFRESH_TOKEN_INVALID');
    }
    return next;
  }

  /** Sign out one device: that chain, and nothing else. */
  async function revokeFamily(familyId) {
    await store.revokeFamily(familyId, now());
  }

  /** Password changed, account recovered: everything this person holds dies. */
  async function revokeAllForUser(userId) {
    await store.revokeAllForUser(String(userId), now());
  }

  /** Housekeeping — call it on a timer. Returns how many rows were dropped. */
  async function prune() {
    if (typeof store.deleteExpired !== 'function') return 0;
    return store.deleteExpired(now());
  }

  return { issue, rotate, revokeFamily, revokeAllForUser, prune, fingerprint };
}

module.exports = {
  RefreshTokenError,
  createMemoryRefreshTokenStore,
  createRefreshTokenService
};
