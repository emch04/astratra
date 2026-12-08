'use strict';
// Bases SQLite pour les essais : node:sqlite quand Node l'a (22.13 et plus), rien sinon (les essais sont alors sautés).
let sqlite = null;
try { sqlite = require('node:sqlite'); } catch (_error) { /* Node sans node:sqlite. */ }

/** Une base node:sqlite (en mémoire par défaut). */
const openDatabase = (file = ':memory:') => {
  const db = new sqlite.DatabaseSync(file);
  if (file !== ':memory:') db.exec('PRAGMA journal_mode = WAL; PRAGMA busy_timeout = 5000;');
  return db;
};

/**
 * Une base derrière `query(sql, params)` asynchrone à paramètres $1, $2… (la forme d'une enveloppe d'application qui
 * fait passer ses requêtes une à une). Chaque requête attend un tour de boucle avant de s'exécuter, comme une vraie
 * base distante : les décisions simultanées s'entremêlent vraiment.
 */
function queryAdapter(db) {
  return {
    async query(sql, params = []) {
      await new Promise((resolve) => setImmediate(resolve));
      const bound = {};
      params.forEach((value, index) => { if (new RegExp(`\\$${index + 1}(?!\\d)`).test(sql)) bound[`$${index + 1}`] = value; });
      const statement = db.prepare(sql);
      if (/^\s*SELECT\b/i.test(sql) || /\bRETURNING\b/i.test(sql)) return { rows: statement.all(bound).map((row) => ({ ...row })) };
      return { rows: [], rowCount: Number(statement.run(bound).changes) };
    }
  };
}

module.exports = { sqlite, openDatabase, queryAdapter };
