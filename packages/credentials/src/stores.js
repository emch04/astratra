const { normalizeScope, sameScope, rowId } = require('./context');
/**
 * Persistence adapters.
 *
 * The vault never talks to a database itself — it talks to one of these, or to
 * whatever you write instead. Two contracts, both tiny:
 *
 *   credential store : findAll() -> rows, upsert(row)
 *   challenge store  : find(subjectId) -> record|null, save(subjectId, record),
 *                      spendAttempt(subjectId) -> number|null (optional: attempts + 1 in ONE statement, returns the
 *                      new count; needed for the attempt limit to hold across several processes)
 *
 * A credential row is { key, value, secret, updatedAt, updatedBy }. `value` is
 * already encrypted when `secret` is true — encryption happens in the vault, so
 * an adapter never sees a plaintext secret it might log by accident.
 */

function clone(value) {
  return value == null ? value : JSON.parse(JSON.stringify(value));
}

/** In-process adapter for tests and local development. Not persistent. */
function createMemoryCredentialStore(initialRows = []) {
  const rows = new Map(initialRows.map((row) => [rowId(row.key, normalizeScope(row.tenant == null && row.environment == null ? undefined : row)), { ...row }]));

  return {
    supportsScopes: true,
    async findAll(scope) {
      scope = normalizeScope(scope);
      return [...rows.values()].filter(row => sameScope(row, scope)).map((row) => ({ ...row }));
    },
    async upsert(row) {
      const id = rowId(row.key, normalizeScope(row.tenant == null && row.environment == null ? undefined : row));
      rows.set(id, { ...rows.get(id), ...row, updatedAt: row.updatedAt || new Date() });
    }
  };
}

/** In-process adapter for unlock challenges. Not persistent. */
function createMemoryChallengeStore() {
  const records = new Map();

  return {
    async find(subjectId) {
      return clone(records.get(String(subjectId))) || null;
    },
    async save(subjectId, record) {
      records.set(String(subjectId), clone(record));
    },
    /* Compte un essai et rend le nouveau compte, sans attente entre la lecture et l'écriture. */
    async spendAttempt(subjectId) {
      const record = records.get(String(subjectId));
      if (!record) return null;
      record.attempts = (record.attempts || 0) + 1;
      return record.attempts;
    }
  };
}

/**
 * MongoDB adapter over a driver collection — `db.collection('credentials')`,
 * or `mongooseConnection.collection('credentials')`. No mongoose import, no
 * schema, no model registration.
 *
 * `isReady` matters more than it looks. Mongoose queues queries while it is
 * disconnected: without this guard a read would hang instead of falling back
 * to the environment — a frozen payment rather than a working one.
 *
 * @param {object} options
 * @param {object} options.collection  a MongoDB driver collection.
 * @param {Function} [options.isReady] () => boolean, checked before each read.
 * @param {number} [options.maxTimeMS] server-side cap on the read. Default 3000.
 */
function createMongoCredentialStore(options = {}) {
  const collection = options.collection;
  if (!collection || typeof collection.find !== 'function') {
    throw new Error('createMongoCredentialStore requires options.collection.');
  }
  const isReady = options.isReady || (() => true);
  const maxTimeMS = options.maxTimeMS || 3000;

  return {
    supportsScopes: true,
    async findAll(scope, { strict = false } = {}) {
      scope = normalizeScope(scope);
      if (!isReady()) {
        if (strict) throw new Error('Credential store unavailable.');
        return [];
      }
      const cursor = collection.find(
        scope || { tenant: null, environment: null },
        { projection: { key: 1, value: 1, secret: 1, updatedAt: 1, updatedBy: 1, tenant: 1, environment: 1, version: 1 } }
      );
      const capped = typeof cursor.maxTimeMS === 'function' ? cursor.maxTimeMS(maxTimeMS) : cursor;
      return capped.toArray();
    },
    async upsert(row) {
      await collection.updateOne(
        { key: row.key, ...(normalizeScope(row.tenant == null && row.environment == null ? undefined : row) || { tenant: null, environment: null }) },
        { $set: { ...row, updatedAt: row.updatedAt || new Date() } },
        { upsert: true }
      );
    }
  };
}

/** MongoDB adapter for unlock challenges, over a driver collection. */
function createMongoChallengeStore(options = {}) {
  const collection = options.collection;
  if (!collection || typeof collection.findOne !== 'function') {
    throw new Error('createMongoChallengeStore requires options.collection.');
  }

  return {
    async find(subjectId) {
      return collection.findOne({ subject: String(subjectId) });
    },
    async save(subjectId, record) {
      await collection.updateOne(
        { subject: String(subjectId) },
        { $set: { ...record, subject: String(subjectId), updatedAt: new Date() } },
        { upsert: true }
      );
    },
    /* Compte un essai d'un seul geste ($inc) et rend le nouveau compte : plusieurs processus sur la même collection
       ne comparent pas, à eux tous, plus d'essais que la limite. */
    async spendAttempt(subjectId) {
      const result = await collection.findOneAndUpdate(
        { subject: String(subjectId) },
        { $inc: { attempts: 1 } },
        { returnDocument: 'after' }
      );
      /* Le pilote rend le document (version 6 et suivantes) ou { value: document } (versions d'avant). */
      const record = result && result.subject === undefined && result.value !== undefined ? result.value : result;
      return record ? record.attempts : null;
    }
  };
}

module.exports = {
  createMemoryCredentialStore,
  createMemoryChallengeStore,
  createMongoCredentialStore,
  createMongoChallengeStore
};
