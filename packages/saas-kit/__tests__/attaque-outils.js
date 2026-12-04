/*
 * Outils des essais d'attaque : l'application montée comme en production (Express 5, vrai serveur HTTP sur un port
 * libre, vraies requêtes fetch) et de vrais magasins SQLite en mémoire (node:sqlite).
 *
 * Les magasins SQLite laissent la main avant chaque requête, le temps d'un aller-retour réseau vers une base (2 ms),
 * comme le fait un vrai pilote (pg, mysql2, ou SQLite derrière un pool) : sans cela, une base synchrone sérialiserait
 * d'elle-même des requêtes simultanées, et masquerait les courses qu'un serveur en production subit.
 */
const { DatabaseSync } = require('node:sqlite');
const { TEST_PASSWORD_HASH } = require('./fixtures');

const tour = () => new Promise((resolve) => setTimeout(resolve, 2));

async function demarrer(app) {
  const serveur = await new Promise((resolve) => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s));
  });
  const base = `http://127.0.0.1:${serveur.address().port}`;
  return {
    base,
    fermer: () => new Promise((resolve) => serveur.close(() => resolve()))
  };
}

async function requete(base, method, chemin, { body, token, cookie, headers = {} } = {}) {
  const reponse = await fetch(base + chemin, {
    method,
    headers: {
      ...(body !== undefined ? { 'content-type': 'application/json' } : {}),
      ...(token ? { authorization: `Bearer ${token}` } : {}),
      ...(cookie ? { cookie } : {}),
      ...headers
    },
    body: body !== undefined ? JSON.stringify(body) : undefined
  });
  const texte = await reponse.text();
  let corps = texte;
  try {
    corps = JSON.parse(texte);
  } catch {
    /* une réponse qui n'est pas du JSON reste du texte */
  }
  return { status: reponse.status, body: corps, headers: reponse.headers };
}

function baseSqlite() {
  return new DatabaseSync(':memory:');
}

/** Les comptes, avec des identifiants ENTIERS (INTEGER PRIMARY KEY), comme toute table SQL ordinaire. */
function magasinComptesSqlite(db, comptes = []) {
  db.exec('CREATE TABLE comptes (id INTEGER PRIMARY KEY, email TEXT UNIQUE, role TEXT, passwordHash TEXT, password TEXT, name TEXT)');
  const inserer = db.prepare('INSERT INTO comptes (email, role, passwordHash) VALUES (?, ?, ?)');
  for (const compte of comptes) inserer.run(compte.email, compte.role, compte.passwordHash || TEST_PASSWORD_HASH);
  const ligne = (r) => (r ? { ...r } : null);
  return {
    async findByEmail(email) {
      await tour();
      return ligne(db.prepare('SELECT * FROM comptes WHERE lower(email) = lower(?)').get(String(email)));
    },
    async findById(id) {
      await tour();
      return ligne(db.prepare('SELECT * FROM comptes WHERE id = ?').get(Number(id)));
    },
    async create(data) {
      await tour();
      const r = db.prepare('INSERT INTO comptes (email, role, name) VALUES (?, ?, ?)').run(data.email, data.role || 'member', data.name || null);
      return ligne(db.prepare('SELECT * FROM comptes WHERE id = ?').get(Number(r.lastInsertRowid)));
    },
    async list({ limit = 50, offset = 0 } = {}) {
      await tour();
      return db.prepare('SELECT * FROM comptes LIMIT ? OFFSET ?').all(limit, offset).map(ligne);
    },
    async update(id, patch) {
      await tour();
      const champs = Object.keys(patch).filter((c) => ['email', 'role', 'name', 'password', 'passwordHash'].includes(c));
      if (champs.length) {
        db.prepare(`UPDATE comptes SET ${champs.map((c) => `${c} = ?`).join(', ')} WHERE id = ?`).run(...champs.map((c) => patch[c]), Number(id));
      }
      return ligne(db.prepare('SELECT * FROM comptes WHERE id = ?').get(Number(id)));
    }
  };
}

/**
 * Les jetons de renouvellement en SQLite. markConsumed est écrit comme il se doit en SQL : UPDATE … WHERE
 * consumedAt IS NULL, et rend vrai seulement si c'est cette requête-ci qui a consommé la ligne.
 */
function magasinRenouvellementSqlite(db) {
  db.exec(`CREATE TABLE renouvellement (id TEXT PRIMARY KEY, familyId TEXT, userId TEXT, hash TEXT UNIQUE,
    createdAt INTEGER, expiresAt INTEGER, consumedAt INTEGER, revokedAt INTEGER)`);
  return {
    async save(r) {
      await tour();
      db.prepare('INSERT INTO renouvellement VALUES (?, ?, ?, ?, ?, ?, ?, ?)').run(r.id, r.familyId, r.userId, r.hash, r.createdAt, r.expiresAt, r.consumedAt, r.revokedAt);
      return { ...r };
    },
    async findByHash(hash) {
      await tour();
      const r = db.prepare('SELECT * FROM renouvellement WHERE hash = ?').get(hash);
      return r ? { ...r } : null;
    },
    async markConsumed(id, at) {
      await tour();
      return db.prepare('UPDATE renouvellement SET consumedAt = ? WHERE id = ? AND consumedAt IS NULL').run(at, id).changes === 1;
    },
    async revokeFamily(familyId, at) {
      await tour();
      db.prepare('UPDATE renouvellement SET revokedAt = coalesce(revokedAt, ?) WHERE familyId = ?').run(at, familyId);
    },
    async revokeAllForUser(userId, at) {
      await tour();
      db.prepare('UPDATE renouvellement SET revokedAt = coalesce(revokedAt, ?) WHERE userId = ?').run(at, userId);
    },
    async deleteExpired(before) {
      await tour();
      return db.prepare('DELETE FROM renouvellement WHERE expiresAt <= ?').run(before).changes;
    }
  };
}

/** Les liens de réinitialisation en SQLite (empreintes seulement). */
function magasinReinitialisationSqlite(db) {
  db.exec('CREATE TABLE reinitialisation (hash TEXT PRIMARY KEY, userId TEXT, expiresAt INTEGER)');
  return {
    async save(r) {
      await tour();
      db.prepare('INSERT INTO reinitialisation VALUES (?, ?, ?)').run(r.hash, r.userId, r.expiresAt);
    },
    async find(hash) {
      await tour();
      const r = db.prepare('SELECT * FROM reinitialisation WHERE hash = ?').get(hash);
      return r ? { ...r } : null;
    },
    async consume(hash) {
      await tour();
      const r = db.prepare('DELETE FROM reinitialisation WHERE hash = ? RETURNING *').get(hash);
      return r ? { ...r } : null;
    },
    async deleteForUser(userId) {
      await tour();
      db.prepare('DELETE FROM reinitialisation WHERE userId = ?').run(String(userId));
    }
  };
}

module.exports = { demarrer, requete, baseSqlite, magasinComptesSqlite, magasinRenouvellementSqlite, magasinReinitialisationSqlite, tour };
