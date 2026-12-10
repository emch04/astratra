'use strict';
/*
 * Magasin d'accords SQLite pour la file d'accords (createApprovalQueue), le pendant de createPostgresApprovalStore
 * pour un serveur seul. Aucune dépendance : la base est donnée, soit une base `node:sqlite` (DatabaseSync), soit un
 * objet `query(sql, params)` qui exécute du SQLite avec des paramètres $1, $2… (l'enveloppe d'une application qui fait
 * passer ses requêtes une à une, transactions comprises).
 *
 * Chaque transition (réserver, finir, revenir, refuser, expirer) est UNE instruction UPDATE conditionnelle avec
 * RETURNING : SQLite l'exécute d'un seul tenant, verrou d'écriture compris, même entre plusieurs connexions ou
 * plusieurs processus sur le même fichier. Deux décisions simultanées ne peuvent donc pas gagner toutes les deux, et
 * un accord expiré ne se décide plus. Les instants sont des millisecondes (INTEGER), les valeurs du JSON (TEXT).
 */
const STATUSES = ['pending', 'approved', 'rejected', 'expired'];
const DEFAULT_TABLE = 'astratra_agent_approvals';

function tableName(options) {
  const value = options?.table ?? DEFAULT_TABLE;
  if (typeof value !== 'string' || !/^[a-zA-Z_][a-zA-Z0-9_]{0,47}$/.test(value)) throw new Error('table must be a plain SQL identifier of at most 48 characters.');
  return value;
}
function schemaStatements(table) {
  return [
    `CREATE TABLE IF NOT EXISTS "${table}" (
  id TEXT PRIMARY KEY,
  type TEXT NOT NULL,
  input TEXT NOT NULL,
  requested_by TEXT NOT NULL,
  meta TEXT,
  status TEXT NOT NULL CHECK (status IN ('${STATUSES.join("', '")}')),
  created_at INTEGER NOT NULL,
  expires_at INTEGER,
  decided_by TEXT,
  decided_at INTEGER,
  executed_at INTEGER,
  result TEXT,
  reason TEXT,
  refusal TEXT,
  decision_input TEXT
)`,
    `CREATE INDEX IF NOT EXISTS "${table}_status_idx" ON "${table}" (status, created_at DESC)`
  ];
}
/** Le schéma (idempotent) de la table des accords. createSqliteApprovalStore le crée lui-même, sauf `createTable: false`. */
function sqliteApprovalSchema(options) {
  return `${schemaStatements(tableName(options)).join(';\n')};`;
}

const toMs = (value) => (value instanceof Date ? value.getTime() : value);
const json = (value) => (value == null ? null : JSON.stringify(value));
const parse = (value) => (value == null ? null : JSON.parse(value));
const time = (value) => (value == null ? null : Number(value));
const text = (value) => (value == null ? null : String(value));
/** Un instant en millisecondes : un entier sûr. Rien d'autre n'entre dans une requête. */
function instant(value, name) {
  const ms = toMs(value);
  if (!Number.isSafeInteger(ms)) throw new TypeError(`${name} must be a time in milliseconds (an integer) or a Date.`);
  return ms;
}

/* Les deux formes de base, ramenées à une seule : run(sql, params) → lignes. */
function runnerFor(db) {
  if (db && typeof db.prepare === 'function' && typeof db.exec === 'function') {
    const statements = new Map();
    return {
      sync: true,
      exec: (sql) => db.exec(sql),
      async run(sql, params) {
        let statement = statements.get(sql);
        if (!statement) { statement = db.prepare(sql); statements.set(sql, statement); }
        // node:sqlite refuse un paramètre nommé absent de la requête : seuls ceux qui y figurent sont liés.
        const bound = {};
        params.forEach((value, index) => { if (new RegExp(`\\$${index + 1}(?!\\d)`).test(sql)) bound[`$${index + 1}`] = value; });
        return statement.all(bound);
      }
    };
  }
  if (db && typeof db.query === 'function') {
    return {
      sync: false,
      exec: null,
      async run(sql, params) { const answer = await db.query(sql, params); return (answer && answer.rows) || []; }
    };
  }
  throw new Error('A node:sqlite database (DatabaseSync) or an object with query(sql, params) is required.');
}

const isDuplicate = (error) => /UNIQUE constraint failed|PRIMARY KEY/i.test(String(error && error.message));

/**
 * @param {object} db une base node:sqlite (DatabaseSync), ou `{ query(sql, params) }` (SQLite, paramètres $1…).
 * @param {{ table?: string, createTable?: boolean }} [options]
 */
function createSqliteApprovalStore(db, options = {}) {
  const runner = runnerFor(db);
  const table = tableName(options);
  const t = `"${table}"`;
  // Une base node:sqlite : la table est créée tout de suite. Une base derrière query() : une fois, au premier appel.
  if (options.createTable !== false && runner.sync) runner.exec(sqliteApprovalSchema(options));
  let ready = null;
  const prepare = () => {
    if (options.createTable === false || runner.sync) return null;
    ready ??= (async () => { for (const statement of schemaStatements(table)) await runner.run(statement, []); })()
      .catch((error) => { ready = null; throw error; });
    return ready;
  };
  const rows = async (sql, params) => { await prepare(); return runner.run(sql, params); };
  const toAction = (row) => (row ? {
    id: String(row.id),
    type: String(row.type),
    input: parse(row.input),
    requestedBy: String(row.requested_by),
    meta: parse(row.meta),
    status: String(row.status),
    createdAt: time(row.created_at),
    expiresAt: time(row.expires_at),
    decidedBy: text(row.decided_by),
    decidedAt: time(row.decided_at),
    executedAt: time(row.executed_at),
    result: parse(row.result),
    reason: text(row.reason),
    refusal: parse(row.refusal),
    decisionInput: parse(row.decision_input)
  } : null);
  const one = async (sql, params) => toAction((await rows(sql, params))[0]);
  const all = async (sql, params) => (await rows(sql, params)).map(toAction);

  return {
    async create(a) {
      try {
        return await one(`INSERT INTO ${t} (id, type, input, requested_by, meta, status, created_at, expires_at) VALUES ($1, $2, $3, $4, $5, 'pending', $6, $7) RETURNING *`,
          [String(a.id), String(a.type), JSON.stringify(a.input ?? null), String(a.requestedBy), json(a.meta), instant(a.createdAt, 'createdAt'), a.expiresAt == null ? null : instant(a.expiresAt, 'expiresAt')]);
      } catch (error) {
        if (isDuplicate(error)) throw new Error('Action already exists.', { cause: error });
        throw error;
      }
    },
    async get(id) {
      return one(`SELECT * FROM ${t} WHERE id = $1`, [String(id)]);
    },
    async list({ status, type, requestedBy, limit = 50, before } = {}) {
      const count = Number(limit);
      if (!Number.isSafeInteger(count) || count < 0) throw new TypeError('limit must be a non-negative integer.');
      const params = [];
      const where = [];
      const add = (clause, value) => { params.push(value); where.push(clause.replace('?', `$${params.length}`)); };
      if (status) add('status = ?', String(status));
      if (type) add('type = ?', String(type));
      if (requestedBy) add('requested_by = ?', String(requestedBy));
      if (before != null) add('created_at < ?', instant(before, 'before'));
      params.push(count);
      return all(`SELECT * FROM ${t}${where.length ? ` WHERE ${where.join(' AND ')}` : ''} ORDER BY created_at DESC, id ASC LIMIT $${params.length}`, params);
    },
    // Chaque transition ci-dessous est une seule instruction : elle rend l'accord, ou null quand la condition ne tient plus.
    async reserve(id, decidedBy, at, decisionInput = null) {
      return one(`UPDATE ${t} SET status = 'approved', decided_by = $2, decided_at = $3, executed_at = NULL, decision_input = $4 WHERE id = $1 AND status = 'pending' AND (expires_at IS NULL OR expires_at > $3) RETURNING *`,
        [String(id), String(decidedBy), instant(at, 'at'), json(decisionInput)]);
    },
    async finish(id, result, at) {
      return one(`UPDATE ${t} SET executed_at = $2, result = $3 WHERE id = $1 AND status = 'approved' AND executed_at IS NULL RETURNING *`,
        [String(id), instant(at, 'at'), JSON.stringify(result ?? null)]);
    },
    async revert(id, decidedBy, refusal) {
      return one(`UPDATE ${t} SET status = 'pending', decided_by = NULL, decided_at = NULL, decision_input = NULL, refusal = $3 WHERE id = $1 AND status = 'approved' AND decided_by = $2 AND executed_at IS NULL RETURNING *`,
        [String(id), String(decidedBy), json(refusal)]);
    },
    async close(id, decidedBy, refusal, at) {
      return one(`UPDATE ${t} SET status = 'rejected', decided_at = $3, reason = $4, refusal = $5 WHERE id = $1 AND status = 'approved' AND decided_by = $2 AND executed_at IS NULL RETURNING *`,
        [String(id), String(decidedBy), instant(at, 'at'), refusal?.reason == null ? null : String(refusal.reason), json(refusal)]);
    },
    async reject(id, decidedBy, reason, at) {
      return one(`UPDATE ${t} SET status = 'rejected', decided_by = $2, decided_at = $3, reason = $4 WHERE id = $1 AND status = 'pending' AND (expires_at IS NULL OR expires_at > $3) RETURNING *`,
        [String(id), String(decidedBy), instant(at, 'at'), reason == null ? null : String(reason)]);
    },
    async expire(at) {
      return all(`UPDATE ${t} SET status = 'expired', decided_at = $1 WHERE status = 'pending' AND expires_at IS NOT NULL AND expires_at <= $1 RETURNING *`, [instant(at, 'at')]);
    },
    /** Supprime les accords expirés avant `before` (ms ou Date) ; rend leur nombre. Les autres accords restent. */
    async purgeExpired(before) {
      return (await rows(`DELETE FROM ${t} WHERE status = 'expired' AND decided_at < $1 RETURNING id`, [instant(before, 'before')])).length;
    }
  };
}

module.exports = { sqliteApprovalSchema, createSqliteApprovalStore };
