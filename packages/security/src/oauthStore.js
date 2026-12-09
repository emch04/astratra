/**
 * Une ligne par demande puis par famille. La version rend indivisibles la
 * décision, l'échange, la rotation et la révocation, même entre processus.
 */
function createMemoryOAuthStore({ maxEntries = 100_000, now = Date.now } = {}) {
  if (!Number.isSafeInteger(maxEntries) || maxEntries < 1) throw new RangeError('Capacité OAuth invalide.');
  const rows = new Map();
  const purge = (before) => {
    let count = 0;
    for (const [id, row] of rows) {
      if (row.expiresAt <= before) {
        rows.delete(id);
        count += 1;
      }
    }
    return count;
  };
  return {
    async insert(row) {
      if (rows.size >= maxEntries) purge(now());
      if (rows.has(row.id)) return false;
      if (rows.size >= maxEntries) throw new Error('Magasin OAuth plein.');
      rows.set(row.id, globalThis.structuredClone(row));
      return true;
    },
    async read(id) {
      return globalThis.structuredClone(rows.get(id) ?? null);
    },
    async replace(row, previousVersion) {
      if (rows.get(row.id)?.version !== previousVersion) return false;
      rows.set(row.id, globalThis.structuredClone(row));
      return true;
    },
    async listActive(issuer, subject, now) {
      return [...rows.values()]
        .filter((row) => row.issuer === issuer && row.subject === subject && ['code', 'active'].includes(row.stage) && row.expiresAt > now)
        .map((row) => globalThis.structuredClone(row));
    },
    async purgeExpired(before) {
      return purge(before);
    }
  };
}

function tableName(table) {
  if (typeof table !== 'string' || !/^[a-z_][a-z0-9_]{0,47}$/.test(table)) throw new TypeError('Nom de table OAuth invalide.');
  return '"' + table + '"';
}

function postgresOAuthSchema({ table = 'oauth_authorizations' } = {}) {
  const name = tableName(table);
  return `CREATE TABLE IF NOT EXISTS ${name} (
  id text PRIMARY KEY,
  version integer NOT NULL,
  issuer text NOT NULL,
  subject text NOT NULL,
  stage text NOT NULL,
  expires_at bigint NOT NULL,
  data jsonb NOT NULL
);
CREATE INDEX IF NOT EXISTS ${table}_personne ON ${name} (issuer, subject, stage, expires_at);
CREATE INDEX IF NOT EXISTS ${table}_expiration ON ${name} (expires_at);`;
}

function createPostgresOAuthStore(db, { table = 'oauth_authorizations' } = {}) {
  if (typeof db?.query !== 'function') throw new TypeError('Le magasin OAuth attend db.query.');
  const name = tableName(table);
  const fields = (row) => [row.id, row.version, row.issuer, row.subject, row.stage, row.expiresAt, JSON.stringify(row)];
  return {
    async insert(row) {
      const result = await db.query(
        `INSERT INTO ${name} (id, version, issuer, subject, stage, expires_at, data)
         VALUES ($1, $2, $3, $4, $5, $6, $7) ON CONFLICT (id) DO NOTHING RETURNING id`, fields(row));
      return result.rows.length === 1;
    },
    async read(id) {
      const { rows } = await db.query(`SELECT data FROM ${name} WHERE id = $1`, [id]);
      return rows[0]?.data ?? null;
    },
    async replace(row, previousVersion) {
      const result = await db.query(
        `UPDATE ${name} SET version = $2, issuer = $3, subject = $4, stage = $5, expires_at = $6, data = $7
         WHERE id = $1 AND version = $8 RETURNING id`, [...fields(row), previousVersion]);
      return result.rows.length === 1;
    },
    async listActive(issuer, subject, now) {
      const { rows } = await db.query(
        `SELECT data FROM ${name} WHERE issuer = $1 AND subject = $2 AND stage IN ('code', 'active') AND expires_at > $3`,
        [issuer, subject, now]);
      return rows.map(({ data }) => data);
    },
    async purgeExpired(before) {
      const { rowCount } = await db.query(`DELETE FROM ${name} WHERE expires_at <= $1`, [before]);
      return rowCount ?? 0;
    }
  };
}

module.exports = { createMemoryOAuthStore, createPostgresOAuthStore, postgresOAuthSchema };
