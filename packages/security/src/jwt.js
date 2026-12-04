const crypto = require('node:crypto');

/*
 * Les jetons JWT (RFC 7519) signés en JWS compact (RFC 7515), écrits ici avec node:crypto (ils remplacent
 * jsonwebtoken). Même forme de jeton, mêmes revendications, mêmes noms d'erreur (JsonWebTokenError, TokenExpiredError,
 * NotBeforeError) : comparé à jsonwebtoken 9 sur des centaines de vecteurs enregistrés avant son retrait.
 *
 * Plus strict là où c'est sans regret :
 *   - la liste des algorithmes est obligatoire à la vérification, et « none » n'existe pas ;
 *   - une clé ne sert qu'à sa famille : un secret HMAC ne peut pas être une clé publique (confusion d'algorithme), une
 *     clé EC doit être de la courbe de l'algorithme, une clé RSA d'au moins 2 048 bits ;
 *   - chaque morceau doit être du base64url exact (pas de remplissage, pas d'autre alphabet), la signature HMAC est
 *     comparée en temps constant, un en-tête « crit » est refusé (aucune extension n'est comprise) ;
 *   - la charge doit être un objet JSON, et le jeton ne dépasse pas `maxTokenLength` (16 Kio par défaut) ;
 *   - toute entrée abîmée est refusée par une JsonWebTokenError, jamais par une autre exception.
 *
 * Post-quantique (PQ2) :
 *   - ML-DSA-65 selon la RFC 9964 (ML-DSA dans JOSE) : clé AKP (« pub » la clé publique de FIPS 204, « priv » la graine
 *     de 32 octets), contexte vide, signature de 3 309 octets ;
 *   - le composite ML-DSA-65-ES256 selon draft-ietf-jose-pq-composite-sigs-07, qui renvoie à la RFC 10073 :
 *       M' = Prefix || Label || 0x00 (contexte vide) || SHA-512(entrée signée)
 *       signature = ML-DSA-65.Sign(M', contexte = Label) || ECDSA P-256 / SHA-256 (M') en DER (Ecdsa-Sig-Value)
 *     clé AKP : « pub » = clé ML-DSA || point X9.62 non compressé, « priv » = graine || ECPrivateKey exacte (sans
 *     publicKey). Les deux signatures sont exigées ; la partie ECDSA doit être en DER canonique. La révision suivie est
 *     écrite dans l'en-tête signé (« pqrev ») : on pourra suivre la version finale sans casser les jetons d'avant ;
 *   - le registre est fermé : ni ML-DSA-44, ni ML-DSA-87, ni les autres composites ;
 *   - une clé peut être un jeu de clés JWK ({ keys: [...] }) : le « kid » de l'en-tête choisit la clé (rotation sans
 *     coupure), un « kid » absent ou inconnu est refusé ; `revokedKeyIds` refuse une clé compromise.
 */

class JsonWebTokenError extends Error {
  constructor(message) {
    super(message);
    this.name = 'JsonWebTokenError';
  }
}
class TokenExpiredError extends JsonWebTokenError {
  constructor(message, expiredAt) {
    super(message);
    this.name = 'TokenExpiredError';
    this.expiredAt = expiredAt;
  }
}
class NotBeforeError extends JsonWebTokenError {
  constructor(message, date) {
    super(message);
    this.name = 'NotBeforeError';
    this.date = date;
  }
}

const HASH = { 256: 'sha256', 384: 'sha384', 512: 'sha512' };
const EC_CURVE = { ES256: 'prime256v1', ES384: 'secp384r1', ES512: 'secp521r1' };
const EC_SIGNATURE_LENGTH = { ES256: 64, ES384: 96, ES512: 132 };
const ALGORITHMS = ['HS256', 'HS384', 'HS512', 'RS256', 'RS384', 'RS512', 'PS256', 'PS384', 'PS512', 'ES256', 'ES384', 'ES512', 'ML-DSA-65', 'ML-DSA-65-ES256'];
/** La révision du brouillon des signatures composites JOSE suivie par ce paquet (écrite dans l'en-tête « pqrev »). */
const COMPOSITE_REVISION = 'draft-ietf-jose-pq-composite-sigs-07';
const COMPOSITE_REVISIONS = [COMPOSITE_REVISION];
const MLDSA65 = { publicLength: 1952, signatureLength: 3309, seedLength: 32 };
/** Le composite de la RFC 10073, tel que le brouillon JOSE -07 l'enregistre (tableaux 4 et 6). */
const COMPOSITE = {
  'ML-DSA-65-ES256': {
    prefix: Buffer.from('CompositeAlgorithmSignatures2025', 'ascii'),
    label: Buffer.from('COMPSIG-MLDSA65-ECDSA-P256-SHA512', 'ascii'),
    preHash: 'sha512',
    ecHash: 'sha256',
    curve: 'P-256',
    coordinate: 32,
    // ECPrivateKey de P-256 (RFC 5915), sans le champ publicKey : octets avant et après d (brouillon -07, tableau 3).
    ecPrivatePrefix: Buffer.from('30310201010420', 'hex'),
    ecPrivateSuffix: Buffer.from('a00a06082a8648ce3d030107', 'hex')
  }
};
const DEFAULT_MAX_TOKEN_LENGTH = 16 * 1024;
const BASE64URL = /^[A-Za-z0-9_-]*$/;

const family = (alg) => (alg === 'ML-DSA-65' ? 'ML' : COMPOSITE[alg] ? 'CM' : alg.slice(0, 2));
const hashOf = (alg) => HASH[alg.slice(2)];

/* Les durées écrites comme jsonwebtoken les lisait (module ms) : un nombre de secondes, ou un texte « 15m », « 2 days »,
   « 1.5h » ; un texte sans unité compte en millisecondes. */
const UNITS = {
  ms: 1, msec: 1, msecs: 1, millisecond: 1, milliseconds: 1,
  s: 1000, sec: 1000, secs: 1000, second: 1000, seconds: 1000,
  m: 60_000, min: 60_000, mins: 60_000, minute: 60_000, minutes: 60_000,
  h: 3_600_000, hr: 3_600_000, hrs: 3_600_000, hour: 3_600_000, hours: 3_600_000,
  d: 86_400_000, day: 86_400_000, days: 86_400_000,
  w: 604_800_000, week: 604_800_000, weeks: 604_800_000,
  y: 31_557_600_000, yr: 31_557_600_000, yrs: 31_557_600_000, year: 31_557_600_000, years: 31_557_600_000,
};
function timespan(value, timestamp) {
  if (typeof value === 'number' && Number.isFinite(value)) return Math.floor(timestamp + value);
  if (typeof value === 'string' && value.length <= 100) {
    // Sans ambiguïté : les chiffres avant la virgule ne peuvent être pris que d'une façon. L'expression du module ms
    // (« (?:\d+)?\.?\d+ ») s'emballait sur une longue suite de chiffres (trouvé par assertSafeRegex).
    const match = /^(-?(?:\d+(?:\.\d+)?|\.\d+)) *([a-z]+)?$/i.exec(value);
    if (match) {
      const unit = UNITS[(match[2] || 'ms').toLowerCase()];
      if (unit) return Math.floor(timestamp + (Number(match[1]) * unit) / 1000);
    }
  }
  return undefined;
}

const encodeJson = (value) => Buffer.from(JSON.stringify(value)).toString('base64url');

/** Une partie base64url exacte, décodée ; null si elle ne l'est pas (remplissage, autre alphabet, écriture non canonique). */
function decodeSegment(segment) {
  if (typeof segment !== 'string' || !BASE64URL.test(segment) || segment.length % 4 === 1) return null;
  const bytes = Buffer.from(segment, 'base64url');
  return bytes.toString('base64url') === segment ? bytes : null;
}

function parseJsonSegment(segment) {
  const bytes = decodeSegment(segment);
  if (!bytes) return undefined;
  try {
    return JSON.parse(bytes.toString('utf8'));
  } catch {
    return undefined;
  }
}

/** Le jeton découpé sans rien vérifier ({ header, payload, signature }), ou null. */
function decodeJwt(token, { complete = false } = {}) {
  if (typeof token !== 'string') return null;
  const parts = token.split('.');
  if (parts.length !== 3) return null;
  const header = parseJsonSegment(parts[0]);
  const payload = parseJsonSegment(parts[1]);
  if (!header || typeof header !== 'object' || Array.isArray(header) || payload === undefined) return null;
  return complete ? { header, payload, signature: parts[2] } : payload;
}

const looksLikePem = (text) => /-----BEGIN [A-Z ]*KEY-----/.test(text) || /-----BEGIN CERTIFICATE-----/.test(text);

/* ───────────── Post-quantique : clés AKP (RFC 9964), composite (RFC 10073 / brouillon JOSE -07), jeux de clés ───────────── */

const isJwk = (key) => Boolean(key) && typeof key === 'object' && !Buffer.isBuffer(key) && typeof key.type !== 'string' && typeof key.kty === 'string';

/** Une clé JWK donnée en texte (variable d'environnement) : l'objet ; sinon la valeur telle quelle. */
function jwkFromText(key) {
  if (typeof key !== 'string' || !key.trimStart().startsWith('{')) return key;
  try {
    return JSON.parse(key);
  } catch {
    throw new JsonWebTokenError('the JWK cannot be read');
  }
}

/** Un champ base64url exact d'une clé, de la longueur attendue (ou entre deux longueurs). */
function keyBytes(jwk, name, min, max = min) {
  const bytes = decodeSegment(jwk[name]);
  if (!bytes || bytes.length < min || bytes.length > max) throw new JsonWebTokenError(`the "${name}" of the ${jwk.alg} key is malformed`);
  return bytes;
}

const pqUnavailable = () => new JsonWebTokenError('ML-DSA needs Node.js 24.8 or later (node:crypto with OpenSSL 3.5)');

/** Une clé ML-DSA-65 : AKP (RFC 9964), PEM/DER (SPKI, PKCS #8) ou KeyObject ; jamais une clé d'une autre famille. */
function mldsaKey(key, usage) {
  const given = jwkFromText(key);
  let keyObject;
  if (isJwk(given)) {
    if (given.kty !== 'AKP' || given.alg !== 'ML-DSA-65') throw new JsonWebTokenError('"alg" parameter "ML-DSA-65" requires an AKP key for ML-DSA-65');
    const pub = keyBytes(given, 'pub', MLDSA65.publicLength);
    try {
      if (usage === 'sign') {
        const seed = keyBytes(given, 'priv', MLDSA65.seedLength);
        keyObject = crypto.createPrivateKey({ key: { kty: 'AKP', alg: 'ML-DSA-65', pub: pub.toString('base64url'), priv: seed.toString('base64url') }, format: 'jwk' });
        // RFC 9964, 7.4 : une clé publique qui ne va pas avec la graine est refusée.
        if (crypto.createPublicKey(keyObject).export({ format: 'jwk' }).pub !== pub.toString('base64url')) throw new JsonWebTokenError('the "pub" and "priv" of the ML-DSA-65 key do not match');
      } else {
        keyObject = crypto.createPublicKey({ key: { kty: 'AKP', alg: 'ML-DSA-65', pub: pub.toString('base64url') }, format: 'jwk' });
      }
    } catch (error) {
      if (error instanceof JsonWebTokenError) throw error;
      throw typeof crypto.generateKeyPairSync !== 'function' ? pqUnavailable() : new JsonWebTokenError('the key cannot be read for ML-DSA-65');
    }
  } else {
    try {
      if (given && typeof given === 'object' && typeof given.type === 'string' && !Buffer.isBuffer(given)) keyObject = given;
      else if (usage === 'sign') keyObject = crypto.createPrivateKey(given);
      else keyObject = crypto.createPublicKey(given);
    } catch {
      throw new JsonWebTokenError('the key cannot be read for ML-DSA-65');
    }
  }
  if (keyObject.type === 'secret' || keyObject.asymmetricKeyType !== 'ml-dsa-65') throw new JsonWebTokenError('"alg" parameter "ML-DSA-65" requires an ML-DSA-65 key');
  if (usage === 'sign' && keyObject.type !== 'private') throw new JsonWebTokenError('a private key is needed to sign with ML-DSA-65');
  if (usage === 'verify' && keyObject.type === 'private') keyObject = crypto.createPublicKey(keyObject);
  return keyObject;
}

/**
 * Une clé composite : seulement une clé AKP de cet algorithme (brouillon -07, 4.1). « pub » : la clé ML-DSA (1 952
 * octets) puis le point X9.62 non compressé (65 octets) ; « priv » : la graine (32 octets) puis l'ECPrivateKey exacte
 * (51 octets, sans publicKey : toute autre écriture est refusée, 4.2.2). Les deux parties privées doivent aller avec les
 * deux parties publiques.
 */
function compositeKey(alg, key, usage) {
  const spec = COMPOSITE[alg];
  const jwk = jwkFromText(key);
  if (!isJwk(jwk) || jwk.kty !== 'AKP' || jwk.alg !== alg) throw new JsonWebTokenError(`"alg" parameter "${alg}" requires an AKP key for ${alg}`);
  const pointLength = 1 + 2 * spec.coordinate;
  const pub = keyBytes(jwk, 'pub', MLDSA65.publicLength + pointLength);
  const point = pub.subarray(MLDSA65.publicLength);
  if (point[0] !== 0x04) throw new JsonWebTokenError(`the ECDSA public key of the ${alg} key must be an uncompressed point`);
  const x = point.subarray(1, 1 + spec.coordinate).toString('base64url');
  const y = point.subarray(1 + spec.coordinate).toString('base64url');
  const mldsaPub = pub.subarray(0, MLDSA65.publicLength).toString('base64url');
  try {
    if (usage === 'sign') {
      const priv = keyBytes(jwk, 'priv', MLDSA65.seedLength + spec.ecPrivatePrefix.length + spec.coordinate + spec.ecPrivateSuffix.length);
      const ec = priv.subarray(MLDSA65.seedLength);
      if (!ec.subarray(0, spec.ecPrivatePrefix.length).equals(spec.ecPrivatePrefix) || !ec.subarray(ec.length - spec.ecPrivateSuffix.length).equals(spec.ecPrivateSuffix)) {
        throw new JsonWebTokenError(`the ECPrivateKey of the ${alg} key is not encoded as the draft requires`);
      }
      const d = ec.subarray(spec.ecPrivatePrefix.length, spec.ecPrivatePrefix.length + spec.coordinate).toString('base64url');
      const mldsa = crypto.createPrivateKey({ key: { kty: 'AKP', alg: 'ML-DSA-65', pub: mldsaPub, priv: priv.subarray(0, MLDSA65.seedLength).toString('base64url') }, format: 'jwk' });
      const ecdsa = crypto.createPrivateKey({ key: { kty: 'EC', crv: spec.curve, x, y, d }, format: 'jwk' });
      const derivedEc = crypto.createPublicKey(ecdsa).export({ format: 'jwk' });
      if (crypto.createPublicKey(mldsa).export({ format: 'jwk' }).pub !== mldsaPub || derivedEc.x !== x || derivedEc.y !== y) {
        throw new JsonWebTokenError(`the "pub" and "priv" of the ${alg} key do not match`);
      }
      return { composite: alg, mldsa, ecdsa };
    }
    return {
      composite: alg,
      mldsa: crypto.createPublicKey({ key: { kty: 'AKP', alg: 'ML-DSA-65', pub: mldsaPub }, format: 'jwk' }),
      ecdsa: crypto.createPublicKey({ key: { kty: 'EC', crv: spec.curve, x, y }, format: 'jwk' })
    };
  } catch (error) {
    if (error instanceof JsonWebTokenError) throw error;
    throw new JsonWebTokenError(`the key cannot be read for ${alg}`);
  }
}

/** M' de la RFC 10073 (3.2) : Prefix || Label || len(ctx) || ctx || PH(M), le contexte vide (brouillon -07, 4.1). */
const messageRepresentative = (spec, input) => Buffer.concat([spec.prefix, spec.label, Buffer.from([0]), crypto.createHash(spec.preHash).update(input).digest()]);

/**
 * Ecdsa-Sig-Value lue exactement comme le brouillon -07 l'écrit (4.2.1) : SEQUENCE de deux INTEGER, longueurs sur un
 * octet, aucun zéro de tête en trop, aucun entier négatif, rien après. Rend r || s (P1363), ou null.
 */
function ecdsaSigValueToRaw(der, size) {
  if (der.length < 8 || der.length > 2 * (size + 3) + 2 || der[0] !== 0x30 || der[1] !== der.length - 2) return null;
  const values = [];
  let at = 2;
  for (let n = 0; n < 2; n += 1) {
    if (der[at] !== 0x02) return null;
    const length = der[at + 1];
    if (length < 1 || length > size + 1 || at + 2 + length > der.length) return null;
    const value = der.subarray(at + 2, at + 2 + length);
    if (value[0] >= 0x80) return null;
    if (value[0] === 0x00 && (length === 1 || value[1] < 0x80)) return null;
    const trimmed = value[0] === 0x00 ? value.subarray(1) : value;
    if (trimmed.length > size) return null;
    values.push(Buffer.concat([Buffer.alloc(size - trimmed.length), trimmed]));
    at += 2 + length;
  }
  return at === der.length ? Buffer.concat(values) : null;
}

function compositeSign(alg, input, key) {
  const spec = COMPOSITE[alg];
  const mPrime = messageRepresentative(spec, Buffer.from(input));
  const mldsaSignature = crypto.sign(null, mPrime, { key: key.mldsa, context: spec.label });
  const ecdsaSignature = crypto.sign(spec.ecHash, mPrime, { key: key.ecdsa, dsaEncoding: 'der' });
  return Buffer.concat([mldsaSignature, ecdsaSignature]);
}

/** Vrai seulement si les deux parties sont bonnes (RFC 10073, 3.3). Une partie mal formée suffit à refuser. */
function compositeVerify(alg, input, signature, key) {
  const spec = COMPOSITE[alg];
  if (signature.length < MLDSA65.signatureLength + 8 || signature.length > MLDSA65.signatureLength + 2 * (spec.coordinate + 3) + 2) return false;
  const raw = ecdsaSigValueToRaw(signature.subarray(MLDSA65.signatureLength), spec.coordinate);
  if (!raw) return false;
  const mPrime = messageRepresentative(spec, Buffer.from(input));
  return crypto.verify(null, mPrime, { key: key.mldsa, context: spec.label }, signature.subarray(0, MLDSA65.signatureLength))
    && crypto.verify(spec.ecHash, mPrime, { key: key.ecdsa, dsaEncoding: 'ieee-p1363' }, raw);
}

/** L'empreinte JWK de la RFC 7638 (les membres exigés, dans l'ordre, sans blanc ; SHA-256 ; base64url). */
const THUMBPRINT_MEMBERS = { AKP: ['alg', 'kty', 'pub'], EC: ['crv', 'kty', 'x', 'y'], RSA: ['e', 'kty', 'n'], OKP: ['crv', 'kty', 'x'], oct: ['k', 'kty'] };
function jwkThumbprint(jwk) {
  const given = jwkFromText(jwk);
  const members = isJwk(given) && THUMBPRINT_MEMBERS[given.kty];
  if (!members || !members.every((m) => typeof given[m] === 'string')) throw new JsonWebTokenError('jwkThumbprint needs a JWK with its required members');
  const canonical = `{${members.map((m) => `${JSON.stringify(m)}:${JSON.stringify(given[m])}`).join(',')}}`;
  return crypto.createHash('sha256').update(canonical, 'utf8').digest('base64url');
}

/**
 * Une paire de clés neuve en JWK, « kid » = empreinte RFC 7638 : ES256, ML-DSA-65 ou ML-DSA-65-ES256 (les deux parties
 * tirées ensemble, jamais reprises d'une autre clé : RFC 10073, 3.1). La clé publique n'a jamais « priv » ni « d ».
 */
function generateJwtKeyPair(alg) {
  let privateJwk;
  if (alg === 'ES256') {
    const { privateKey } = crypto.generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
    privateJwk = { ...privateKey.export({ format: 'jwk' }), alg };
  } else if (alg === 'ML-DSA-65') {
    let pair;
    try {
      pair = crypto.generateKeyPairSync('ml-dsa-65');
    } catch {
      throw pqUnavailable();
    }
    const exported = pair.privateKey.export({ format: 'jwk' });
    privateJwk = { kty: 'AKP', alg, pub: exported.pub, priv: exported.priv };
  } else if (COMPOSITE[alg]) {
    const spec = COMPOSITE[alg];
    let mldsa;
    try {
      mldsa = crypto.generateKeyPairSync('ml-dsa-65').privateKey.export({ format: 'jwk' });
    } catch {
      throw pqUnavailable();
    }
    const ec = crypto.generateKeyPairSync('ec', { namedCurve: 'prime256v1' }).privateKey.export({ format: 'jwk' });
    const pub = Buffer.concat([Buffer.from(mldsa.pub, 'base64url'), Buffer.from([0x04]), Buffer.from(ec.x, 'base64url'), Buffer.from(ec.y, 'base64url')]);
    const priv = Buffer.concat([Buffer.from(mldsa.priv, 'base64url'), spec.ecPrivatePrefix, Buffer.from(ec.d, 'base64url'), spec.ecPrivateSuffix]);
    privateJwk = { kty: 'AKP', alg, pub: pub.toString('base64url'), priv: priv.toString('base64url') };
  } else {
    throw new JsonWebTokenError('generateJwtKeyPair takes ES256, ML-DSA-65 or ML-DSA-65-ES256');
  }
  privateJwk.kid = jwkThumbprint(privateJwk);
  const publicJwk = Object.fromEntries(Object.entries(privateJwk).filter(([member]) => member !== 'priv' && member !== 'd'));
  return { privateJwk, publicJwk };
}

/**
 * La clé de vérification d'un jeton. Un jeu de clés ({ keys: [...] }) : le « kid » de l'en-tête choisit, il doit y être
 * une seule fois, et l'« alg » de la clé (s'il est écrit) doit être celui de l'en-tête. Une clé révoquée est refusée.
 */
function verificationKeyFor(header, key, options) {
  const revoked = new Set(options.revokedKeyIds || []);
  const given = jwkFromText(key);
  if (given && typeof given === 'object' && !Buffer.isBuffer(given) && Array.isArray(given.keys)) {
    if (typeof header.kid !== 'string' || !header.kid) throw new JsonWebTokenError('the token names no key (kid) for this key set');
    if (revoked.has(header.kid)) throw new JsonWebTokenError('the key of this token is revoked');
    const found = given.keys.filter((k) => k && typeof k === 'object' && k.kid === header.kid);
    if (found.length !== 1) throw new JsonWebTokenError(found.length ? 'the key set has the same kid twice' : 'unknown key (kid)');
    if (found[0].alg !== undefined && found[0].alg !== header.alg) throw new JsonWebTokenError('the key of this kid is for another algorithm');
    return found[0].kty === 'AKP' || family(header.alg) === 'CM' ? found[0] : crypto.createPublicKey({ key: found[0], format: 'jwk' });
  }
  const ownKid = isJwk(given) && typeof given.kid === 'string' ? given.kid : undefined;
  if (ownKid !== undefined && typeof header.kid === 'string' && header.kid !== ownKid) throw new JsonWebTokenError('unknown key (kid)');
  if ((typeof header.kid === 'string' && revoked.has(header.kid)) || (ownKid !== undefined && revoked.has(ownKid))) throw new JsonWebTokenError('the key of this token is revoked');
  if (isJwk(given) && given.kty !== 'AKP' && family(header.alg) !== 'HS') {
    try {
      return crypto.createPublicKey({ key: given, format: 'jwk' });
    } catch {
      throw new JsonWebTokenError(`the key cannot be read for ${header.alg}`);
    }
  }
  return given;
}

/** Vrai si la partie privée d'une JWK EC ou RSA est bien celle de sa partie publique. */
function privateJwkMatches(jwk, keyObject) {
  try {
    if (jwk.kty === 'EC') {
      const ecdh = crypto.createECDH(keyObject.asymmetricKeyDetails.namedCurve);
      ecdh.setPrivateKey(Buffer.from(jwk.d, 'base64url'));
      const point = ecdh.getPublicKey();
      const size = (point.length - 1) / 2;
      return point.subarray(1, 1 + size).equals(Buffer.from(jwk.x, 'base64url')) && point.subarray(1 + size).equals(Buffer.from(jwk.y, 'base64url'));
    }
    if (jwk.kty === 'RSA') {
      const probe = Buffer.from('astratra-jwk-probe');
      const publicKey = crypto.createPublicKey({ key: { kty: 'RSA', n: jwk.n, e: jwk.e }, format: 'jwk' });
      return crypto.verify('sha256', probe, publicKey, crypto.sign('sha256', probe, keyObject));
    }
    return true;
  } catch {
    return false;
  }
}

/** La clé pour l'algorithme, vérifiée : une clé d'une autre famille est refusée (pas de confusion d'algorithme). */
function keyFor(alg, key, usage) {
  if (family(alg) === 'ML') return mldsaKey(key, usage);
  if (family(alg) === 'CM') return compositeKey(alg, key, usage);
  if (family(alg) === 'HS') {
    if (key && typeof key === 'object' && typeof key.type === 'string' && !Buffer.isBuffer(key)) {
      if (key.type !== 'secret') throw new JsonWebTokenError(`secretOrPublicKey must be a symmetric key when using ${alg}`);
      return key;
    }
    if (typeof key === 'string' && looksLikePem(key)) throw new JsonWebTokenError(`secretOrPublicKey must be a symmetric key when using ${alg}`);
    if ((typeof key !== 'string' && !Buffer.isBuffer(key)) || key.length === 0) throw new JsonWebTokenError('secret or public key must be provided');
    return crypto.createSecretKey(Buffer.isBuffer(key) ? key : Buffer.from(key, 'utf8'));
  }
  let keyObject;
  // Une clé JWK (celle que rend generateJwtKeyPair, en objet ou en texte) : son « alg », s'il est écrit, doit être celui
  // demandé ; une JWK sans « d » est une clé publique, qui ne signe pas.
  if (isJwk(key) && key.alg !== undefined && key.alg !== alg) throw new JsonWebTokenError(`this JWK is for ${key.alg}, not ${alg}`);
  try {
    if (key && typeof key === 'object' && typeof key.type === 'string' && !Buffer.isBuffer(key)) keyObject = key;
    else if (isJwk(key)) keyObject = usage === 'sign' && key.d !== undefined ? crypto.createPrivateKey({ key, format: 'jwk' }) : crypto.createPublicKey({ key, format: 'jwk' });
    else if (usage === 'sign') keyObject = crypto.createPrivateKey(key);
    else keyObject = crypto.createPublicKey(key);
  } catch {
    throw new JsonWebTokenError(`the key cannot be read for ${alg}`);
  }
  // Une JWK privée dont la partie privée n'est pas celle de sa partie publique est refusée : Node la lit sans rien dire
  // et garde « x », « y » tels quels. Le point public est recalculé depuis « d » ; une clé RSA signe un essai.
  if (isJwk(key) && keyObject.type === 'private' && !privateJwkMatches(key, keyObject)) throw new JsonWebTokenError(`the private and public parts of the ${alg} JWK do not match`);
  if (keyObject.type === 'secret') throw new JsonWebTokenError(`a symmetric key cannot be used for ${alg}`);
  if (usage === 'sign' && keyObject.type !== 'private') throw new JsonWebTokenError(`a private key is needed to sign with ${alg}`);
  if (usage === 'verify' && keyObject.type === 'private') keyObject = crypto.createPublicKey(keyObject);
  const type = keyObject.asymmetricKeyType;
  if (family(alg) === 'ES') {
    if (type !== 'ec' || keyObject.asymmetricKeyDetails.namedCurve !== EC_CURVE[alg]) throw new JsonWebTokenError(`"alg" parameter "${alg}" requires curve "${EC_CURVE[alg]}"`);
  } else {
    if (type !== 'rsa' && !(family(alg) === 'PS' && type === 'rsa-pss')) throw new JsonWebTokenError(`"alg" parameter for "${type}" key type must be one of: ${type === 'ec' ? 'ES256, ES384, ES512' : 'RS256, RS384, RS512, PS256, PS384, PS512'}.`);
    if (keyObject.asymmetricKeyDetails.modulusLength < 2048) throw new JsonWebTokenError(`${alg} requires a key size of 2048 bits or larger`);
  }
  return keyObject;
}

function signatureOf(alg, input, key) {
  if (family(alg) === 'ML') return crypto.sign(null, Buffer.from(input), key);
  if (family(alg) === 'CM') return compositeSign(alg, input, key);
  const hash = hashOf(alg);
  if (family(alg) === 'HS') return crypto.createHmac(hash, key).update(input).digest();
  if (family(alg) === 'ES') return crypto.sign(hash, Buffer.from(input), { key, dsaEncoding: 'ieee-p1363' });
  if (family(alg) === 'PS') return crypto.sign(hash, Buffer.from(input), { key, padding: crypto.constants.RSA_PKCS1_PSS_PADDING, saltLength: crypto.constants.RSA_PSS_SALTLEN_DIGEST });
  return crypto.sign(hash, Buffer.from(input), key);
}

function signatureMatches(alg, input, signature, key) {
  if (family(alg) === 'ML') {
    try {
      return signature.length === MLDSA65.signatureLength && crypto.verify(null, Buffer.from(input), key, signature);
    } catch {
      return false;
    }
  }
  if (family(alg) === 'CM') {
    try {
      return compositeVerify(alg, input, signature, key);
    } catch {
      return false;
    }
  }
  const hash = hashOf(alg);
  if (family(alg) === 'HS') {
    const expected = crypto.createHmac(hash, key).update(input).digest();
    return signature.length === expected.length && crypto.timingSafeEqual(signature, expected);
  }
  try {
    if (family(alg) === 'ES') {
      if (signature.length !== EC_SIGNATURE_LENGTH[alg]) return false;
      return crypto.verify(hash, Buffer.from(input), { key, dsaEncoding: 'ieee-p1363' }, signature);
    }
    if (family(alg) === 'PS') return crypto.verify(hash, Buffer.from(input), { key, padding: crypto.constants.RSA_PKCS1_PSS_PADDING, saltLength: crypto.constants.RSA_PSS_SALTLEN_DIGEST }, signature);
    return crypto.verify(hash, Buffer.from(input), key, signature);
  } catch {
    return false;
  }
}

const CLAIM_OPTIONS = { audience: 'aud', issuer: 'iss', subject: 'sub', jwtid: 'jti' };

/**
 * Signe un jeton. Options : algorithm (HS256 par défaut), expiresIn, notBefore, audience, issuer, subject, jwtid,
 * keyid, header, noTimestamp. Une revendication donnée deux fois (dans la charge et en option) est refusée.
 */
function signJwt(payload, key, options = {}) {
  const alg = options.algorithm || 'HS256';
  if (!ALGORITHMS.includes(alg)) throw new JsonWebTokenError('"algorithm" must be a valid string enum value');
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) throw new JsonWebTokenError('payload must be a plain object');
  const claims = { ...payload };
  const timestamp = typeof claims.iat === 'number' ? claims.iat : Math.floor(Date.now() / 1000);
  if (options.noTimestamp) delete claims.iat;
  else claims.iat = timestamp;
  if (options.notBefore !== undefined) {
    if (claims.nbf !== undefined) throw new JsonWebTokenError('Bad "options.notBefore" option the payload already has an "nbf" property.');
    claims.nbf = timespan(options.notBefore, timestamp);
    if (claims.nbf === undefined) throw new JsonWebTokenError('"notBefore" should be a number of seconds or string representing a timespan eg: "1d", "20h", 60');
  }
  if (options.expiresIn !== undefined) {
    if (claims.exp !== undefined) throw new JsonWebTokenError('Bad "options.expiresIn" option the payload already has an "exp" property.');
    claims.exp = timespan(options.expiresIn, timestamp);
    if (claims.exp === undefined) throw new JsonWebTokenError('"expiresIn" should be a number of seconds or string representing a timespan eg: "1d", "20h", 60');
  }
  for (const [option, claim] of Object.entries(CLAIM_OPTIONS)) {
    if (options[option] === undefined) continue;
    if (claims[claim] !== undefined) throw new JsonWebTokenError(`Bad "options.${option}" option. The payload already has an "${claim}" property.`);
    claims[claim] = options[option];
  }
  // « kid » : celui demandé, sinon celui de la clé JWK (une clé neuve de generateJwtKeyPair en a toujours un).
  const given = jwkFromText(key);
  const keyid = options.keyid !== undefined ? options.keyid : isJwk(given) && typeof given.kid === 'string' ? given.kid : undefined;
  const header = { alg, typ: 'JWT', ...(keyid !== undefined ? { kid: keyid } : {}), ...(COMPOSITE[alg] ? { pqrev: COMPOSITE_REVISION } : {}), ...(options.header || {}) };
  header.alg = alg;
  const input = `${encodeJson(header)}.${encodeJson(claims)}`;
  return `${input}.${signatureOf(alg, input, keyFor(alg, given, 'sign')).toString('base64url')}`;
}

/**
 * Vérifie une signature JWS compacte et rend { header, payload (octets), signature } sans rien lire de la charge.
 * Options : algorithms (obligatoire), maxTokenLength, revokedKeyIds, compositeRevisions (les révisions du brouillon des
 * composites acceptées ; par défaut celle de ce paquet). La clé peut être un jeu de clés JWK ({ keys: [...] }).
 */
function verifyJws(token, key, options = {}) {
  const algorithms = options.algorithms;
  if (!Array.isArray(algorithms) || !algorithms.length || !algorithms.every((a) => ALGORITHMS.includes(a))) {
    throw new JsonWebTokenError('verifyJwt needs options.algorithms (one or more of ' + ALGORITHMS.join(', ') + ')');
  }
  if (typeof token !== 'string' || !token) throw new JsonWebTokenError('jwt must be provided');
  if (token.length > (options.maxTokenLength || DEFAULT_MAX_TOKEN_LENGTH)) throw new JsonWebTokenError('jwt too long');
  const parts = token.split('.');
  if (parts.length !== 3) throw new JsonWebTokenError('jwt malformed');
  const header = parseJsonSegment(parts[0]);
  if (!header || typeof header !== 'object' || Array.isArray(header)) throw new JsonWebTokenError('invalid token');
  if (header.crit !== undefined) throw new JsonWebTokenError('unsupported critical header');
  if (typeof header.alg !== 'string' || !algorithms.includes(header.alg)) throw new JsonWebTokenError('invalid algorithm');
  if (!parts[2]) throw new JsonWebTokenError('jwt signature is required');
  const signature = decodeSegment(parts[2]);
  if (!signature) throw new JsonWebTokenError('invalid signature');
  if (COMPOSITE[header.alg]) {
    // La révision vient de l'en-tête signé ; celles qu'on accepte viennent de la configuration (et de ce paquet).
    const revision = header.pqrev === undefined ? COMPOSITE_REVISION : header.pqrev;
    const accepted = options.compositeRevisions || COMPOSITE_REVISIONS;
    if (typeof revision !== 'string' || !accepted.includes(revision) || !COMPOSITE_REVISIONS.includes(revision)) throw new JsonWebTokenError('unsupported composite revision');
  }
  const verificationKey = keyFor(header.alg, verificationKeyFor(header, key, options), 'verify');
  if (!signatureMatches(header.alg, `${parts[0]}.${parts[1]}`, signature, verificationKey)) throw new JsonWebTokenError('invalid signature');
  return { header, payload: decodeSegment(parts[1]) || Buffer.alloc(0), signature: parts[2] };
}

/**
 * Vérifie un jeton et rend sa charge. Options : algorithms (obligatoire), issuer (texte ou liste), audience (texte,
 * expression ou liste), subject, jwtid, clockTolerance (secondes), clockTimestamp, maxAge, maxTokenLength, complete,
 * revokedKeyIds, compositeRevisions. La clé peut être un jeu de clés JWK ({ keys: [...] }) : le « kid » choisit.
 */
function verifyJwt(token, key, options = {}) {
  const { header } = verifyJws(token, key, options);
  const parts = token.split('.');
  const payload = parseJsonSegment(parts[1]);
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) throw new JsonWebTokenError('invalid token');
  const now = options.clockTimestamp !== undefined ? options.clockTimestamp : Math.floor(Date.now() / 1000);
  const tolerance = options.clockTolerance || 0;

  if (payload.nbf !== undefined && !options.ignoreNotBefore) {
    if (typeof payload.nbf !== 'number') throw new JsonWebTokenError('invalid nbf value');
    if (payload.nbf > now + tolerance) throw new NotBeforeError('jwt not active', new Date(payload.nbf * 1000));
  }
  if (payload.exp !== undefined && !options.ignoreExpiration) {
    if (typeof payload.exp !== 'number') throw new JsonWebTokenError('invalid exp value');
    if (now >= payload.exp + tolerance) throw new TokenExpiredError('jwt expired', new Date(payload.exp * 1000));
  }
  if (options.audience !== undefined) {
    const wanted = Array.isArray(options.audience) ? options.audience : [options.audience];
    const given = Array.isArray(payload.aud) ? payload.aud : [payload.aud];
    const match = given.some((aud) => wanted.some((w) => (w instanceof RegExp ? typeof aud === 'string' && w.test(aud) : w === aud)));
    if (!match) throw new JsonWebTokenError(`jwt audience invalid. expected: ${wanted.join(' or ')}`);
  }
  if (options.issuer !== undefined) {
    const wanted = Array.isArray(options.issuer) ? options.issuer : [options.issuer];
    if (typeof payload.iss !== 'string' || !wanted.includes(payload.iss)) throw new JsonWebTokenError(`jwt issuer invalid. expected: ${wanted.join(',')}`);
  }
  if (options.subject !== undefined && payload.sub !== options.subject) throw new JsonWebTokenError(`jwt subject invalid. expected: ${options.subject}`);
  if (options.jwtid !== undefined && payload.jti !== options.jwtid) throw new JsonWebTokenError(`jwt jwtid invalid. expected: ${options.jwtid}`);
  if (options.maxAge !== undefined) {
    if (typeof payload.iat !== 'number') throw new JsonWebTokenError('iat required when maxAge is specified');
    const limit = timespan(options.maxAge, payload.iat);
    if (limit === undefined) throw new JsonWebTokenError('"maxAge" should be a number of seconds or string representing a timespan eg: "1d", "20h", 60');
    if (now >= limit + tolerance) throw new TokenExpiredError('maxAge exceeded', new Date(limit * 1000));
  }
  return options.complete ? { header, payload, signature: parts[2] } : payload;
}

module.exports = { signJwt, verifyJwt, verifyJws, decodeJwt, generateJwtKeyPair, jwkThumbprint, JsonWebTokenError, TokenExpiredError, NotBeforeError, JWT_ALGORITHMS: ALGORITHMS, COMPOSITE_REVISION };
