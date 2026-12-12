const crypto = require('crypto');

const ALGORITHM = 'aes-256-gcm';
const KEY_LENGTH = 32;
const IV_LENGTH = 12;
const AUTH_TAG_LENGTH = 16;
const VERSION = 'v2';
const KEY_ID = /^[A-Za-z0-9_-]{1,64}$/;
const BASE64URL = /^[A-Za-z0-9_-]+$/;

const normalizeKey = (key) => {
  if (Buffer.isBuffer(key)) {
    if (key.length !== KEY_LENGTH) {
      throw new Error(`createFieldCipher requires a ${KEY_LENGTH}-byte key, got ${key.length} bytes.`);
    }
    return key;
  }

  if (typeof key === 'string') {
    const base64Decoded = Buffer.from(key, 'base64');
    if (base64Decoded.length === KEY_LENGTH) return base64Decoded;
    const hexDecoded = Buffer.from(key, 'hex');
    if (hexDecoded.length === KEY_LENGTH) return hexDecoded;
    throw new Error(`createFieldCipher requires a ${KEY_LENGTH}-byte key encoded as base64 or hex (got a string that decodes to neither length).`);
  }

  throw new Error('createFieldCipher requires options.key as a Buffer or a base64/hex string.');
};

/**
 * L'identifiant d'une clé de chiffrement : une empreinte SHA-256 (étiquetée, tronquée à 96 bits) de la clé. Il dit
 * quelle clé a chiffré, sans rien dire de la clé elle-même.
 */
const fieldKeyIdOf = (key) => crypto.createHash('sha256').update('astratra-field-key-id\0').update(normalizeKey(key)).digest('base64url').slice(0, 16);

/** Les données associées d'AES-GCM : la version, la clé annoncée et le contexte sont authentifiés avec le contenu. */
const associatedData = (keyId, context) => Buffer.from(`astratra-field\0${VERSION}\0${keyId}\0${context}`, 'utf8');

/** Un morceau base64url canonique : aucun autre texte ne doit décoder vers les mêmes octets. */
const decodePart = (part) => {
  if (!BASE64URL.test(part)) return null;
  const bytes = Buffer.from(part, 'base64url');
  return bytes.toString('base64url') === part ? bytes : null;
};

/** Le chiffré : comme decodePart, mais vide pour une valeur vide (AES-GCM ne produit alors que l'étiquette). */
const decodeCiphertext = (part) => (part === '' ? Buffer.alloc(0) : decodePart(part));

const malformed = () => new Error('createFieldCipher.decrypt received a malformed payload.');

/**
 * Le contexte authentifié : un texte (« table.champ »), ou un objet de valeurs simples (celui que @astratra/credentials
 * passe à son coffre : { tenant, environment, name, version }), écrit de façon canonique (propriétés triées) et
 * étiqueté, pour qu'un objet ne soit jamais confondu avec un texte.
 */
const contextOf = (context) => {
  if (context === undefined || context === null) return '';
  if (typeof context === 'string') return context;
  if (typeof context === 'object' && !Array.isArray(context) && Object.getPrototypeOf(context) === Object.prototype) {
    const entries = Object.keys(context).sort().map((name) => {
      const value = context[name];
      if (value !== null && !['string', 'number', 'boolean'].includes(typeof value)) throw new Error('createFieldCipher: a context object holds simple values only (text, number, boolean, null).');
      return [name, value];
    });
    return `\0object\0${JSON.stringify(entries)}`;
  }
  throw new Error('createFieldCipher: the context must be a string (for example "table.field") or an object of simple values.');
};

/**
 * Field-level encryption for values you write to a store yourself —
 * Astratra never touches your data on its way to a database, so nothing
 * upstream of this can encrypt it for you. AES-256-GCM, authenticated
 * (tamper-evident: a modified ciphertext or wrong key fails to decrypt
 * rather than silently returning garbage).
 *
 * Format v2 : « v2.<clé>.<iv>.<étiquette>.<chiffré> ». La version, l'identifiant de la clé et le contexte (par exemple
 * « table.champ ») entrent dans les données associées : annoncer une autre clé, une autre version, ou recopier la
 * valeur dans un autre champ fait échouer le déchiffrement. L'iv (96 bits) est tiré au hasard à chaque chiffrement :
 * au-delà de 2³² valeurs chiffrées avec une même clé (NIST SP 800-38D), changez de clé.
 *
 * Plusieurs clés (rotation sans coupure) : la première de `keys` chiffre, toutes déchiffrent ce qu'elles ont chiffré.
 * `needsReencrypt` et `reencrypt` réécrivent peu à peu les anciennes valeurs ; ensuite l'ancienne clé se retire.
 * L'ancien format à trois parties (`iv.étiquette.chiffré`, sans clé nommée ni données associées) n'est lu que pendant
 * une transition qui a une fin, comme la politique `transition` des signatures : jusqu'à `legacyUntil` (une date),
 * essayé avec chaque clé ; après elle, il est refusé (réécrivez-le avant avec `reencrypt`). Sans réglage, la transition
 * va jusqu'au 1er juin 2027 (DEFAULT_LEGACY_UNTIL) : une simple mise à jour ne rend jamais illisibles les valeurs déjà
 * écrites. Chaque chiffreur signale la première lecture de l'ancien format (`onLegacy`, sinon console.warn), sans
 * jamais montrer la valeur. `acceptLegacy: false` le refuse dès maintenant, une fois la base réécrite.
 * `revokedKeyIds` refuse une clé compromise même encore listée.
 *
 * Generate a key once: generateFieldEncryptionKey(), store it as a secret
 * (env var), never in the repo.
 *
 * const cipher = createFieldCipher({ keys: [{ key: process.env.FIELD_KEY_2027 }, { key: process.env.FIELD_KEY_2026 }] });
 * const stored = cipher.encrypt('4242-4242-4242-4242', 'cards.number');
 * const plain = cipher.decrypt(stored, 'cards.number');
 */
/** La fin de la transition par défaut : l'ancien format se lit encore jusque-là, sans réglage. */
const DEFAULT_LEGACY_UNTIL = Date.parse('2027-06-01T00:00:00Z');

const createFieldCipher = (options = {}) => {
  if (options.key !== undefined && options.keys !== undefined) {
    throw new Error('createFieldCipher takes either options.key or options.keys, not both.');
  }
  const given = options.keys !== undefined ? options.keys : [{ key: options.key }];
  if (!Array.isArray(given) || given.length === 0) throw new Error('createFieldCipher requires at least one key.');
  const revoked = new Set(options.revokedKeyIds || []);
  const keys = new Map();
  for (const entry of given) {
    const key = normalizeKey(entry && entry.key);
    const id = entry.id !== undefined ? entry.id : fieldKeyIdOf(key);
    if (typeof id !== 'string' || !KEY_ID.test(id)) throw new Error('createFieldCipher: a key id is letters, digits, "-" or "_" (1 to 64).');
    if (keys.has(id)) throw new Error(`createFieldCipher: the key id "${id}" is given twice.`);
    keys.set(id, key);
  }
  const [currentKeyId, currentKey] = keys.entries().next().value;
  if (revoked.has(currentKeyId)) throw new Error(`createFieldCipher: the current key "${currentKeyId}" is revoked; put a new key first.`);
  /* L'ancien format : jamais sans fin. `legacyUntil` dit jusqu'à quand il est lu ; `acceptLegacy: true` l'exige ;
     `acceptLegacy: false` avec une date est contradictoire. */
  if (options.acceptLegacy === false && options.legacyUntil !== undefined) {
    throw new Error('createFieldCipher: acceptLegacy: false and legacyUntil contradict each other; give one of them.');
  }
  let legacyUntil = null;
  if (options.legacyUntil !== undefined) {
    const ms = options.legacyUntil instanceof Date ? options.legacyUntil.getTime() : typeof options.legacyUntil === 'number' ? options.legacyUntil : Date.parse(options.legacyUntil);
    if (!Number.isFinite(ms)) throw new Error('createFieldCipher: legacyUntil must be a date (for example "2027-03-01").');
    legacyUntil = ms;
  } else if (options.acceptLegacy === true) {
    throw new Error('createFieldCipher: acceptLegacy: true needs legacyUntil, the date after which the legacy format is refused.');
  } else if (options.acceptLegacy !== false) {
    legacyUntil = DEFAULT_LEGACY_UNTIL;
  }
  if (options.onLegacy !== undefined && typeof options.onLegacy !== 'function') {
    throw new Error('createFieldCipher: onLegacy must be a function.');
  }
  let legacySignale = false;
  const signalerLegacy = () => {
    if (legacySignale) return;
    legacySignale = true;
    const until = new Date(legacyUntil);
    if (options.onLegacy) {
      options.onLegacy({ until });
      return;
    }
    console.warn(`[@astratra/security] createFieldCipher read a value in the legacy format (iv.tag.ciphertext). It will be refused after ${until.toISOString().slice(0, 10)}: reencrypt the old values before (needsReencrypt finds them).`);
  };
  const now = options.now || Date.now;
  const fixedContext = contextOf(options.context);

  const decryptWith = (key, iv, authTag, ciphertext, aad) => {
    const decipher = crypto.createDecipheriv(ALGORITHM, key, iv, { authTagLength: AUTH_TAG_LENGTH });
    if (aad) decipher.setAAD(aad);
    decipher.setAuthTag(authTag);
    return Buffer.concat([decipher.update(ciphertext), decipher.final()]).toString('utf8');
  };

  /** Les parties décodées, ou une erreur : jamais une lecture à moitié. */
  const parse = (payload) => {
    if (typeof payload !== 'string') throw malformed();
    const parts = payload.split('.');
    if (parts.length === 3) {
      const [iv, authTag] = parts.slice(0, 2).map(decodePart);
      const ciphertext = decodeCiphertext(parts[2]);
      if (!iv || !authTag || !ciphertext || iv.length !== IV_LENGTH || authTag.length !== AUTH_TAG_LENGTH) throw malformed();
      return { legacy: true, iv, authTag, ciphertext };
    }
    if (parts.length !== 5) throw malformed();
    if (parts[0] !== VERSION) throw new Error('createFieldCipher.decrypt received an unknown version.');
    const keyId = parts[1];
    if (!KEY_ID.test(keyId)) throw malformed();
    const [iv, authTag] = parts.slice(2, 4).map(decodePart);
    const ciphertext = decodeCiphertext(parts[4]);
    // Étiquette de 16 octets exactement : GCM accepte sinon une étiquette raccourcie (4 octets), bien plus facile à forger.
    if (!iv || !authTag || !ciphertext || iv.length !== IV_LENGTH || authTag.length !== AUTH_TAG_LENGTH) throw malformed();
    return { legacy: false, keyId, iv, authTag, ciphertext };
  };

  const cipher = {
    currentKeyId,

    encrypt(plaintext, context) {
      if (plaintext === null || plaintext === undefined) {
        throw new Error('createFieldCipher.encrypt requires a non-null value.');
      }
      const ctx = context === undefined ? fixedContext : contextOf(context);
      const iv = crypto.randomBytes(IV_LENGTH);
      const c = crypto.createCipheriv(ALGORITHM, currentKey, iv, { authTagLength: AUTH_TAG_LENGTH });
      c.setAAD(associatedData(currentKeyId, ctx));
      const ciphertext = Buffer.concat([c.update(String(plaintext), 'utf8'), c.final()]);
      return [VERSION, currentKeyId, iv.toString('base64url'), c.getAuthTag().toString('base64url'), ciphertext.toString('base64url')].join('.');
    },

    decrypt(payload, context) {
      const ctx = context === undefined ? fixedContext : contextOf(context);
      const parsed = parse(payload);
      if (parsed.legacy) {
        if (legacyUntil === null || now() > legacyUntil) {
          throw new Error('createFieldCipher.decrypt: the legacy format (iv.tag.ciphertext) is no longer read: give legacyUntil (a date) for a transition, and reencrypt the old values before it.');
        }
        // L'ancien format ne nomme pas sa clé : chaque clé non révoquée est essayée. Il n'a ni version ni contexte.
        for (const [id, key] of keys) {
          if (revoked.has(id)) continue;
          let clair;
          try {
            clair = decryptWith(key, parsed.iv, parsed.authTag, parsed.ciphertext, null);
          } catch {
            continue; /* la clé suivante */
          }
          signalerLegacy();
          return clair;
        }
        throw new Error('createFieldCipher.decrypt: no key decrypts this legacy payload (wrong key, or tampered).');
      }
      if (revoked.has(parsed.keyId)) throw new Error(`createFieldCipher.decrypt: the key "${parsed.keyId}" is revoked.`);
      const key = keys.get(parsed.keyId);
      if (!key) throw new Error(`createFieldCipher.decrypt: unknown key "${parsed.keyId}".`);
      return decryptWith(key, parsed.iv, parsed.authTag, parsed.ciphertext, associatedData(parsed.keyId, ctx));
    },

    /** Vrai pour une valeur de l'ancien format, ou chiffrée par une autre clé que la clé courante. */
    needsReencrypt(payload) {
      const parsed = parse(payload);
      return parsed.legacy || parsed.keyId !== currentKeyId;
    },

    /** Déchiffre puis chiffre de nouveau avec la clé courante (même contexte). */
    reencrypt(payload, context) {
      return cipher.encrypt(cipher.decrypt(payload, context), context);
    }
  };
  return cipher;
};

const generateFieldEncryptionKey = () => crypto.randomBytes(KEY_LENGTH).toString('base64');

module.exports = {
  DEFAULT_LEGACY_UNTIL,
  createFieldCipher,
  generateFieldEncryptionKey,
  fieldKeyIdOf
};
