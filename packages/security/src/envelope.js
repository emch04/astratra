/**
 * L'enveloppe signée, versionnée et agile.
 *
 * Une signature qui ne dit ni son format, ni son algorithme, ni sa clé ne peut jamais changer : ni de clé (une
 * rotation coupe tout), ni d'algorithme (le jour où un algorithme tombe, tout casse d'un coup). L'enveloppe dit tout :
 *
 *   <en-tête>.<corps>.<signature 1>[.<signature 2>…]      (chaque partie en base64url)
 *
 * - l'en-tête (JSON) : { v: version du format, u: usage, alg: [algorithmes], kid: [identifiant de chaque clé] } ;
 * - le corps : les octets signés ;
 * - une signature par algorithme, dans l'ordre de l'en-tête, chacune sur « astratra-envelope\0<usage>\0<en-tête>.<corps> ».
 *
 * Aucune rétrogradation : ce qu'on accepte (usage, algorithmes, clés, politique) vient seulement de la configuration
 * de confiance donnée à createEnvelope, jamais de l'en-tête reçu. L'en-tête doit annoncer exactement les algorithmes
 * configurés, dans cet ordre, et chacune de leurs signatures doit tenir : retirer une signature, réécrire « alg »,
 * abaisser la version ou changer l'usage fait refuser l'enveloppe. L'en-tête est lui-même signé, et l'usage fait partie
 * de ce qui est signé (séparation des domaines) : une enveloppe d'un usage ne vaut jamais pour un autre.
 *
 * Politiques :
 * - `classique` : algorithmes classiques seuls (aujourd'hui ES256) ; l'ancien format de l'application est refusé ;
 * - `transition` : le nouveau format est toujours écrit ; l'ancien format de l'application reste lu jusqu'à
 *   `transitionUntil`, et seulement avec les clés marquées `legacy` (voir legacyKeys) ;
 * - `hybride` : au moins un algorithme classique et un algorithme post-quantique, tous exigés. Le registre de cette
 *   version n'a pas encore d'algorithme post-quantique (ML-DSA-65 viendra) : `hybride` est refusée à la création.
 *
 * Le registre des algorithmes est fermé : tout ce qui n'y est pas est refusé.
 */
const crypto = require('crypto');

const VERSION = 1;
const USAGE = /^[a-z][a-z0-9-]{0,31}$/;
const BASE64URL = /^[A-Za-z0-9_-]+$/;
const KEY_ID = /^[A-Za-z0-9_-]{1,64}$/;
const DEFAULT_MAX_LENGTH = 1024 * 1024;
const POLICIES = ['classique', 'transition', 'hybride'];

/** Le registre fermé : nom JOSE → famille, contrôle de la clé, signature, vérification. */
const ENVELOPE_ALGORITHMS = Object.freeze({
  ES256: Object.freeze({ family: 'classique', signatureLength: 64 })
});

const IMPLEMENTATIONS = {
  ES256: {
    check(key) {
      if (key.asymmetricKeyType !== 'ec' || key.asymmetricKeyDetails.namedCurve !== 'prime256v1') throw new Error('createEnvelope: ES256 needs an EC P-256 key.');
    },
    sign: (input, key) => crypto.sign('sha256', input, { key, dsaEncoding: 'ieee-p1363' }),
    verify: (input, key, signature) => signature.length === 64 && crypto.verify('sha256', input, { key, dsaEncoding: 'ieee-p1363' }, signature)
  }
};

const toPublicKey = (key) => {
  if (key && typeof key === 'object' && key.type === 'public') return key;
  if (key && typeof key === 'object' && key.type === 'private') return crypto.createPublicKey(key);
  return crypto.createPublicKey(key);
};

const toPrivateKey = (key) => (key && typeof key === 'object' && key.type === 'private' ? key : crypto.createPrivateKey(key));

/** L'identifiant d'une clé : l'empreinte SHA-256 de sa clé publique (SPKI, DER), en base64url, tronquée à 96 bits. */
const envelopeKeyIdOf = (key) => crypto.createHash('sha256').update(toPublicKey(key).export({ type: 'spki', format: 'der' })).digest('base64url').slice(0, 16);

const decodePart = (part) => {
  if (!BASE64URL.test(part)) return null;
  const bytes = Buffer.from(part, 'base64url');
  return bytes.toString('base64url') === part ? bytes : null;
};

const signingInput = (usage, header, body) => Buffer.from(`astratra-envelope\0${usage}\0${header}.${body}`, 'utf8');

const sameList = (a, b) => Array.isArray(a) && a.length === b.length && a.every((x, i) => x === b[i]);

function parseDate(value) {
  const ms = value instanceof Date ? value.getTime() : typeof value === 'number' ? value : typeof value === 'string' ? Date.parse(value) : NaN;
  if (!Number.isFinite(ms)) throw new Error('createEnvelope: policy "transition" needs options.transitionUntil (a date after which the legacy format is refused).');
  return ms;
}

/**
 * @param {object} options
 * @param {string} options.usage            l'étiquette de l'usage (par exemple "service", "jeton", "micrologiciel").
 * @param {string} options.policy           "classique", "transition" ou "hybride".
 * @param {string[]} options.algorithms     les algorithmes exigés, dans l'ordre (registre fermé).
 * @param {Record<string, unknown>} [options.signingKeys]  la clé privée de chaque algorithme, pour sceller.
 * @param {{alg: string, key: unknown, id?: string, legacy?: boolean}[]} options.verificationKeys  les clés publiques acceptées.
 * @param {string[]} [options.revokedKeyIds]  les identifiants refusés, même encore listés.
 * @param {Date|number|string} [options.transitionUntil]  obligatoire en transition.
 * @param {number} [options.maxLength]
 * @param {() => number} [options.now]
 */
function createEnvelope(options = {}) {
  const usage = options.usage;
  if (typeof usage !== 'string' || !USAGE.test(usage)) throw new Error('createEnvelope requires options.usage: lowercase letters, digits and "-" (for example "service").');
  const policy = options.policy;
  if (!POLICIES.includes(policy)) throw new Error('createEnvelope requires options.policy: "classique", "transition" or "hybride".');
  const algorithms = options.algorithms;
  if (!Array.isArray(algorithms) || algorithms.length === 0) throw new Error('createEnvelope requires at least one algorithm in options.algorithms.');
  for (const alg of algorithms) {
    if (!Object.prototype.hasOwnProperty.call(ENVELOPE_ALGORITHMS, alg)) throw new Error(`createEnvelope: the algorithm "${alg}" is not in the registry (${Object.keys(ENVELOPE_ALGORITHMS).join(', ')}).`);
  }
  if (new Set(algorithms).size !== algorithms.length) throw new Error('createEnvelope: an algorithm is listed twice.');
  const families = algorithms.map((alg) => ENVELOPE_ALGORITHMS[alg].family);
  if (policy === 'hybride' && !(families.includes('classique') && families.includes('post-quantique'))) {
    throw new Error('createEnvelope: policy "hybride" needs a classical and a post-quantum algorithm; this version has no post-quantum algorithm yet.');
  }
  if (policy !== 'hybride' && families.includes('post-quantique')) throw new Error(`createEnvelope: policy "${policy}" takes classical algorithms only; use "hybride".`);
  const transitionUntil = policy === 'transition' ? parseDate(options.transitionUntil) : null;
  const revoked = new Set(options.revokedKeyIds || []);
  const now = options.now || Date.now;
  const maxLength = options.maxLength || DEFAULT_MAX_LENGTH;

  /** alg → (kid → { key, legacy }) */
  const keys = new Map(algorithms.map((alg) => [alg, new Map()]));
  for (const entry of options.verificationKeys || []) {
    if (!entry || !keys.has(entry.alg)) throw new Error(`createEnvelope: a verification key names an algorithm that is not configured (${entry && entry.alg}).`);
    const key = toPublicKey(entry.key);
    IMPLEMENTATIONS[entry.alg].check(key);
    const id = entry.id !== undefined ? entry.id : envelopeKeyIdOf(key);
    if (typeof id !== 'string' || !KEY_ID.test(id)) throw new Error('createEnvelope: a key id is letters, digits, "-" or "_" (1 to 64).');
    keys.get(entry.alg).set(id, { key, legacy: entry.legacy === true });
  }

  /** alg → { id, key } pour sceller. */
  let signers = null;
  if (options.signingKeys) {
    signers = algorithms.map((alg) => {
      const given = options.signingKeys[alg];
      if (!given) throw new Error(`createEnvelope: options.signingKeys has no key for ${alg}.`);
      const key = toPrivateKey(given);
      IMPLEMENTATIONS[alg].check(key);
      const id = envelopeKeyIdOf(key);
      if (revoked.has(id)) throw new Error(`createEnvelope: the signing key "${id}" is revoked.`);
      return { alg, id, key };
    });
  }

  function seal(body) {
    if (!signers) throw new Error('createEnvelope: options.signingKeys is needed to seal.');
    const bytes = Buffer.isBuffer(body) ? body : Buffer.from(String(body), 'utf8');
    const header = Buffer.from(JSON.stringify({ v: VERSION, u: usage, alg: algorithms, kid: signers.map((s) => s.id) }), 'utf8').toString('base64url');
    const encodedBody = bytes.toString('base64url');
    const input = signingInput(usage, header, encodedBody);
    const signatures = signers.map((s) => IMPLEMENTATIONS[s.alg].sign(input, s.key).toString('base64url'));
    return [header, encodedBody, ...signatures].join('.');
  }

  const refuse = (reason) => ({ valid: false, reason });

  function open(envelope) {
    if (typeof envelope !== 'string' || envelope.length === 0) return refuse('malformed');
    if (envelope.length > maxLength) return refuse('too-long');
    const parts = envelope.split('.');
    if (parts.length !== 2 + algorithms.length) return refuse('malformed');
    const [encodedHeader, encodedBody, ...encodedSignatures] = parts;
    const headerBytes = decodePart(encodedHeader);
    // Un corps vide s'écrit vide : c'est la seule partie qui peut l'être.
    const body = encodedBody === '' ? Buffer.alloc(0) : decodePart(encodedBody);
    if (!headerBytes || !body) return refuse('malformed');
    let header;
    try {
      header = JSON.parse(headerBytes.toString('utf8'));
    } catch {
      return refuse('malformed');
    }
    if (!header || typeof header !== 'object' || Array.isArray(header)) return refuse('malformed');
    if (!sameList(Object.keys(header).sort(), ['alg', 'kid', 'u', 'v'])) return refuse('malformed');
    if (header.v !== VERSION) return refuse('version');
    if (header.u !== usage) return refuse('usage');
    // Exactement les algorithmes de la configuration, dans son ordre : ni un de moins, ni un autre.
    if (!sameList(header.alg, algorithms)) return refuse('algorithm');
    if (!Array.isArray(header.kid) || header.kid.length !== algorithms.length || !header.kid.every((k) => typeof k === 'string' && KEY_ID.test(k))) return refuse('malformed');
    const chosen = [];
    for (let i = 0; i < algorithms.length; i++) {
      const id = header.kid[i];
      if (revoked.has(id)) return refuse('key-revoked');
      const known = keys.get(algorithms[i]).get(id);
      if (!known) return refuse('key-unknown');
      chosen.push(known.key);
    }
    const input = signingInput(usage, encodedHeader, encodedBody);
    for (let i = 0; i < algorithms.length; i++) {
      const signature = decodePart(encodedSignatures[i]);
      if (!signature) return refuse('malformed');
      let good = false;
      try {
        good = IMPLEMENTATIONS[algorithms[i]].verify(input, chosen[i], signature);
      } catch {
        good = false;
      }
      if (!good) return refuse('bad-signature');
    }
    return { valid: true, body, keyIds: header.kid.slice(), algorithms: header.alg.slice() };
  }

  /**
   * Les clés avec lesquelles l'ancien format de l'application peut encore être vérifié, maintenant : seulement en
   * transition, avant la date de fin, et seulement les clés marquées `legacy` (jamais une clé révoquée).
   */
  function legacyKeys() {
    if (policy !== 'transition' || now() > transitionUntil) return [];
    const found = [];
    for (const [alg, byId] of keys) {
      for (const [id, entry] of byId) if (entry.legacy && !revoked.has(id)) found.push({ alg, id, key: entry.key });
    }
    return found;
  }

  return { seal, open, legacyKeys, policy, usage, algorithms: algorithms.slice(), transitionUntil };
}

module.exports = { createEnvelope, envelopeKeyIdOf, ENVELOPE_ALGORITHMS };
