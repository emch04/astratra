const crypto = require('crypto');

/**
 * Les sessions côté serveur : un jeton trop gros pour un cookie (un jeton composite ML-DSA-65-ES256 fait environ 5 ko,
 * un cookie au plus 4 096 octets) reste sur le serveur ; le navigateur, ou l'application, ne garde qu'un identifiant
 * court et opaque (32 octets tirés au hasard, 64 caractères hexadécimaux : jamais un « -- » que le pare-feu
 * applicatif lirait comme un commentaire SQL, où qu'il voyage).
 *
 * Ce que le magasin garde ne sert à rien seul :
 *   - la clé de la ligne est l'empreinte de l'identifiant (SHA-256 étiquetée), jamais l'identifiant ;
 *   - le jeton est chiffré (AES-256-GCM) avec une clé tirée de l'identifiant (HKDF-SHA-256), l'empreinte en données
 *     associées : une ligne recopiée sous une autre empreinte, ou altérée, ne s'ouvre pas.
 * Une table de sessions qui fuit ne donne donc ni identifiant à présenter, ni jeton.
 *
 * Le magasin : { save(record), find(key), delete(key), deleteForUser?(userId) }, record = { key, userId, sealed,
 * expiresAt (ms) }. Un service qui ne garde pas les sessions peut lire celles d'un autre avec un `find` qui l'appelle :
 * il ne transmet que l'empreinte, et ne reçoit que le contenu chiffré, qu'il ouvre avec l'identifiant qu'il a reçu.
 */

const ID_BYTES = 32;
const SESSION_ID = /^[0-9a-f]{64}$/;
const IV_LENGTH = 12;
const TAG_LENGTH = 16;

const isServerSessionId = (value) => typeof value === 'string' && SESSION_ID.test(value);

const fingerprintOf = (id) => crypto.createHash('sha256').update('astratra-server-session\0').update(id, 'utf8').digest('hex');

const keyOf = (id) => Buffer.from(crypto.hkdfSync('sha256', Buffer.from(id, 'hex'), Buffer.alloc(0), 'astratra-server-session-token', 32));

function seal(id, key, token) {
  const iv = crypto.randomBytes(IV_LENGTH);
  const cipher = crypto.createCipheriv('aes-256-gcm', keyOf(id), iv, { authTagLength: TAG_LENGTH });
  cipher.setAAD(Buffer.from(key, 'utf8'));
  const ciphertext = Buffer.concat([cipher.update(token, 'utf8'), cipher.final()]);
  return Buffer.concat([iv, cipher.getAuthTag(), ciphertext]).toString('base64url');
}

function unseal(id, key, sealed) {
  if (typeof sealed !== 'string') return null;
  const bytes = Buffer.from(sealed, 'base64url');
  if (bytes.length <= IV_LENGTH + TAG_LENGTH) return null;
  try {
    const decipher = crypto.createDecipheriv('aes-256-gcm', keyOf(id), bytes.subarray(0, IV_LENGTH), { authTagLength: TAG_LENGTH });
    decipher.setAAD(Buffer.from(key, 'utf8'));
    decipher.setAuthTag(bytes.subarray(IV_LENGTH, IV_LENGTH + TAG_LENGTH));
    return Buffer.concat([decipher.update(bytes.subarray(IV_LENGTH + TAG_LENGTH)), decipher.final()]).toString('utf8');
  } catch {
    return null;
  }
}

/**
 * @param {object} options
 * @param {{save: Function, find: Function, delete: Function, deleteForUser?: Function}} options.store
 * @param {() => number} [options.now]
 */
function createServerSessions(options = {}) {
  const store = options.store;
  if (!store || typeof store.save !== 'function' || typeof store.find !== 'function' || typeof store.delete !== 'function') {
    throw new Error('createServerSessions requires options.store with save, find and delete.');
  }
  const now = options.now || Date.now;

  return {
    /** Garde le jeton et rend l'identifiant à donner (cookie, ou « token » pour une application). */
    async open({ token, userId, expiresAt } = {}) {
      if (typeof token !== 'string' || token.length === 0) throw new Error('createServerSessions.open requires a token.');
      if (typeof expiresAt !== 'number' || !Number.isFinite(expiresAt)) throw new Error('createServerSessions.open requires expiresAt (ms): a session ends with its token.');
      const id = crypto.randomBytes(ID_BYTES).toString('hex');
      const key = fingerprintOf(id);
      await store.save({ key, userId: userId === undefined || userId === null ? null : String(userId), sealed: seal(id, key, token), expiresAt });
      return id;
    },

    /** Le jeton de cet identifiant ; null s'il est inconnu, mal formé, échu, fermé ou altéré. */
    async resolve(id) {
      if (!isServerSessionId(id)) return null;
      const key = fingerprintOf(id);
      const record = await store.find(key);
      if (!record || typeof record !== 'object') return null;
      if (typeof record.expiresAt !== 'number' || now() >= record.expiresAt) {
        await store.delete(key);
        return null;
      }
      return unseal(id, key, record.sealed);
    },

    async close(id) {
      if (isServerSessionId(id)) await store.delete(fingerprintOf(id));
    },

    async closeAllForUser(userId) {
      if (typeof store.deleteForUser === 'function') await store.deleteForUser(String(userId));
    }
  };
}

/** Le magasin en mémoire (développement, essais) : un redémarrage ferme toutes les sessions. */
function createMemoryServerSessionStore() {
  const byKey = new Map();
  return {
    async save(record) {
      byKey.set(record.key, { ...record });
    },
    async find(key) {
      const record = byKey.get(key);
      return record ? { ...record } : null;
    },
    async delete(key) {
      byKey.delete(key);
    },
    async deleteForUser(userId) {
      for (const [key, record] of byKey) if (record.userId === userId) byKey.delete(key);
    },
    /** Pour les essais : les lignes telles qu'elles sont gardées. */
    dump() {
      return [...byKey.values()].map((record) => ({ ...record }));
    }
  };
}

module.exports = { createServerSessions, createMemoryServerSessionStore, isServerSessionId };
