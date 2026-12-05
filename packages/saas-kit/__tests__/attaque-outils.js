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

/* ------------------------------------------------------------------------------------------------------------------
 * Un authentificateur logiciel (clé d'accès ES256, attestation « none ») : il produit de vraies réponses WebAuthn,
 * vérifiées par le vrai SimpleWebAuthn du paquet security. C'est ce que n'importe qui peut écrire : l'attestation
 * « none » (celle que demande createWebauthnService) ne prouve rien de l'appareil.
 * ---------------------------------------------------------------------------------------------------------------- */
const crypto = require('node:crypto');

function cbor(valeur) {
  const tete = (majeur, n) => {
    if (n < 24) return Buffer.from([(majeur << 5) | n]);
    if (n < 256) return Buffer.from([(majeur << 5) | 24, n]);
    if (n < 65536) { const b = Buffer.alloc(3); b[0] = (majeur << 5) | 25; b.writeUInt16BE(n, 1); return b; }
    const b = Buffer.alloc(5); b[0] = (majeur << 5) | 26; b.writeUInt32BE(n, 1); return b;
  };
  if (Buffer.isBuffer(valeur)) return Buffer.concat([tete(2, valeur.length), valeur]);
  if (typeof valeur === 'number') return valeur >= 0 ? tete(0, valeur) : tete(1, -1 - valeur);
  if (typeof valeur === 'string') { const b = Buffer.from(valeur); return Buffer.concat([tete(3, b.length), b]); }
  if (valeur instanceof Map) {
    return Buffer.concat([tete(5, valeur.size), ...[...valeur].flatMap(([k, v]) => [cbor(k), cbor(v)])]);
  }
  throw new TypeError('cbor : type non pris en charge');
}

const b64u = (b) => Buffer.from(b).toString('base64url');
const sha256 = (b) => crypto.createHash('sha256').update(b).digest();

/* Un identifiant dont le base64url ne contient pas « -- » : le pare-feu applicatif du paquet (createWafMiddleware) lit
   « -- » comme un commentaire SQL et bloque la requête (voir REVUE-Z13.md, défauts de fonctionnement). */
const identifiantSansTirets = () => {
  for (;;) {
    const id = crypto.randomBytes(16);
    if (!b64u(id).includes('--')) return id;
  }
};

function authentificateur({ rpID = 'localhost', origin = 'http://localhost:3000', credentialId: impose } = {}) {
  /* L'objet d'attestation dépend de la clé ET de l'identifiant : s'il contenait « -- » en base64url, le pare-feu
     bloquerait chaque enregistrement. On tire une autre clé, et un autre identifiant quand il n'est pas imposé (sinon
     un identifiant dont les octets donnent « -- » à cet endroit faisait tourner la boucle sans fin). */
  let privateKey;
  let attestationObject;
  let credentialId;
  let essais = 0;
  do {
    if (++essais > 1000) throw new Error('authentificateur : aucune attestation sans « -- » en 1000 essais');
    credentialId = impose || identifiantSansTirets();
    const paire = crypto.generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
    privateKey = paire.privateKey;
    const jwk = paire.publicKey.export({ format: 'jwk' });
    const cle = cbor(new Map([[1, 2], [3, -7], [-1, 1], [-2, Buffer.from(jwk.x, 'base64url')], [-3, Buffer.from(jwk.y, 'base64url')]]));
    const idLongueur = Buffer.alloc(2); idLongueur.writeUInt16BE(credentialId.length);
    const authData = Buffer.concat([sha256(rpID), Buffer.from([0x45]), Buffer.alloc(4), Buffer.alloc(16), idLongueur, credentialId, cle]);
    attestationObject = cbor(new Map([['fmt', 'none'], ['attStmt', new Map()], ['authData', authData]]));
  } while (b64u(attestationObject).includes('--'));
  let compteur = 0;
  const donneesClient = (type, challenge, origine = origin) => Buffer.from(JSON.stringify({ type, challenge, origin: origine, crossOrigin: false }));
  return {
    credentialId,
    id: b64u(credentialId),
    /** La réponse à navigator.credentials.create() pour ces options (« origine » : le site où la réponse est signée). */
    enregistrer(options, { origine } = {}) {
      return {
        id: b64u(credentialId), rawId: b64u(credentialId), type: 'public-key', clientExtensionResults: {},
        response: { clientDataJSON: b64u(donneesClient('webauthn.create', options.challenge, origine)), attestationObject: b64u(attestationObject), transports: ['internal'] }
      };
    },
    /** La réponse à navigator.credentials.get() pour ces options. */
    signer(options, { origine } = {}) {
      compteur += 1;
      const c = Buffer.alloc(4); c.writeUInt32BE(compteur);
      const authenticatorData = Buffer.concat([sha256(rpID), Buffer.from([0x05]), c]);
      const clientDataJSON = donneesClient('webauthn.get', options.challenge, origine);
      const signature = crypto.sign('sha256', Buffer.concat([authenticatorData, sha256(clientDataJSON)]), privateKey);
      return {
        id: b64u(credentialId), rawId: b64u(credentialId), type: 'public-key', clientExtensionResults: {},
        response: { clientDataJSON: b64u(clientDataJSON), authenticatorData: b64u(authenticatorData), signature: b64u(signature) }
      };
    }
  };
}

/** Recommence une cérémonie que le pare-feu applicatif a bloquée (« -- » tiré au hasard dans du base64url). */
async function sansBlocageDuPareFeu(ceremonie) {
  for (let essai = 0; ; essai++) {
    const r = await ceremonie();
    const bloquee = r.status === 403 && r.body && r.body.message === 'Request blocked by security policy.';
    if (!bloquee || essai === 20) return r;
  }
}

module.exports.authentificateur = authentificateur;
module.exports.sansBlocageDuPareFeu = sansBlocageDuPareFeu;
