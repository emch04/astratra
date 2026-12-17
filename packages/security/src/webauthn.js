const crypto = require('crypto');
const {
  generateRegistrationOptions,
  verifyRegistrationResponse,
  generateAuthenticationOptions,
  verifyAuthenticationResponse
} = require('@simplewebauthn/server');

const CHALLENGE_TTL_MS = 5 * 60 * 1000;
const RECOVERY_CODE_COUNT = 10;
const LOCALHOST_ORIGINS = [
  'http://localhost:5173',
  'http://localhost:5174',
  'http://localhost:3000'
];

const requiredStoreMethods = [
  'getCredentialsForUser',
  'saveCredential',
  'getCredentialById',
  'updateCredentialCounter',
  'saveChallenge',
  'consumeChallenge'
];

const optionalRecoveryStoreMethods = [
  'saveRecoveryCodes',
  'consumeRecoveryCode'
];

/*
 * Les clés d'accès hybrides (post-quantique). WebAuthn ne connaît pas encore de signature post-quantique : une clé
 * d'accès signe en ES256 (ou RS256, EdDSA), et SimpleWebAuthn la vérifie. Un appareil qui sait faire mieux (l'application
 * de bureau sur un Mac à Secure Enclave ML-DSA) présente, à côté, une seconde clé dans l'extension « astratraPq » :
 *
 * - options d'enregistrement : extensions.astratraPq = { version: 1, algorithms: ['ML-DSA-65'] } ;
 * - enregistrement : clientExtensionResults.astratraPq = { alg, publicKey, signature }, la signature portant sur
 *   l'objet d'attestation (donc la clé ES256 et son identifiant) suivi de SHA-256(clientDataJSON) (donc le défi),
 *   avec le contexte ML-DSA « astratra-webauthn-pq-v1 create » : la possession de la seconde clé, liée à celle-ci ;
 * - connexion : clientExtensionResults.astratraPq = { alg, signature }, sur les octets mêmes que signe
 *   l'authentificateur (authenticatorData || SHA-256(clientDataJSON)), contexte « astratra-webauthn-pq-v1 get ».
 *
 * Une clé enregistrée avec sa seconde clé exige toujours les deux signatures (aucune rétrogradation) ; une extension
 * présente mais fausse est refusée, jamais lue comme une clé classique. Le registre est fermé (ML-DSA-65, RFC 9964 :
 * clé de 1 952 octets, signature de 3 309). requirePostQuantum refuse en plus toute clé classique.
 */
const WEBAUTHN_PQ_EXTENSION = 'astratraPq';
const WEBAUTHN_PQ_VERSION = 1;
const PQ_REGISTRY = { 'ML-DSA-65': { publicKeyLength: 1952, signatureLength: 3309 } };
const WEBAUTHN_PQ_ALGORITHMS = Object.keys(PQ_REGISTRY);
const PQ_CONTEXT = {
  create: Buffer.from('astratra-webauthn-pq-v1 create'),
  get: Buffer.from('astratra-webauthn-pq-v1 get')
};
const BASE64URL = /^[A-Za-z0-9_-]+$/;

const sha256 = (data) => crypto.createHash('sha256').update(data).digest();

/** Un morceau base64url canonique, ou null. */
const decodeCanonical = (text) => {
  if (typeof text !== 'string' || !BASE64URL.test(text)) return null;
  const bytes = Buffer.from(text, 'base64url');
  return bytes.toString('base64url') === text ? bytes : null;
};

/** L'extension reçue, ou null si l'appareil n'en a pas envoyé. */
const pqExtensionOf = (response) => {
  const results = response && response.clientExtensionResults;
  if (!results || typeof results !== 'object' || results[WEBAUTHN_PQ_EXTENSION] === undefined) return null;
  return results[WEBAUTHN_PQ_EXTENSION];
};

/** Vrai si la signature ML-DSA est bonne. Une forme fausse rend faux, jamais une exception. */
const pqSignatureMatches = (alg, publicKey, signed, signature, context) => {
  const spec = PQ_REGISTRY[alg];
  if (!spec || !Buffer.isBuffer(publicKey) || publicKey.length !== spec.publicKeyLength || !Buffer.isBuffer(signature) || signature.length !== spec.signatureLength) return false;
  let key;
  try {
    key = crypto.createPublicKey({ key: { kty: 'AKP', alg, pub: publicKey.toString('base64url') }, format: 'jwk' });
  } catch {
    throw new Error('ML-DSA-65 needs Node 24.8 or newer (node:crypto with ML-DSA and its context).');
  }
  try {
    return crypto.verify(null, signed, { key, context }, signature);
  } catch {
    return false;
  }
};

const isResponseObject = (response) => Boolean(response) && typeof response === 'object' && !Array.isArray(response);

const createError = (message, statusCode) => {
  const error = new Error(message);
  error.statusCode = statusCode;
  return error;
};

const unique = (items) => [...new Set(items.filter(Boolean))];

/* Les adresses de développement ne valent que hors production : sur un vrai serveur, un programme local servi à l'une
   d'elles passerait pour l'application. Une application de bureau qui vit à une adresse locale l'écrit dans ses réglages. */
const allowedOrigins = (options = {}) => {
  const configured = options.allowedOrigins || process.env.WEBAUTHN_ALLOWED_ORIGINS || '';
  const extra = Array.isArray(configured)
    ? configured
    : configured.split(',').map((origin) => origin.trim());
  const clientUrl = options.clientUrl || process.env.CLIENT_URL;
  return unique([...extra, clientUrl, ...(process.env.NODE_ENV === 'production' ? [] : LOCALHOST_ORIGINS)]);
};

const rpConfigForRequest = (req, options = {}) => {
  const requestOrigin = req?.headers?.origin;
  const candidates = allowedOrigins(options);
  const origin = requestOrigin && candidates.includes(requestOrigin) ? requestOrigin : candidates[0];

  if (!origin) {
    throw createError('No WebAuthn origin configured: set options.allowedOrigins, WEBAUTHN_ALLOWED_ORIGINS or CLIENT_URL.', 500);
  }

  if (requestOrigin && !candidates.includes(requestOrigin)) {
    throw createError(`WebAuthn origin is not allowed: ${requestOrigin}`, 403);
  }

  let rpID;
  try {
    rpID = new URL(origin).hostname;
  } catch (_error) {
    throw createError(`The configured WebAuthn origin is not an address (https://app.example.com expected): ${origin}`, 500);
  }

  return {
    rpName: options.rpName || process.env.WEBAUTHN_RP_NAME || 'Astratra',
    rpID,
    origin
  };
};

const assertStore = (store) => {
  for (const method of requiredStoreMethods) {
    if (!store || typeof store[method] !== 'function') {
      throw new Error(`createWebauthnService requires store.${method}.`);
    }
  }
};

const assertRecoveryStore = (store) => {
  for (const method of optionalRecoveryStoreMethods) {
    if (typeof store[method] !== 'function') {
      throw new Error(`Recovery codes require store.${method}.`);
    }
  }
};

const normalizeChallenge = (pending) => {
  if (!pending) return null;
  return {
    challenge: pending.challenge,
    origin: pending.origin || pending.metadata?.origin,
    rpID: pending.rpID || pending.metadata?.rpID,
    expiresAt: pending.expiresAt || pending.metadata?.expiresAt
  };
};

const isExpiredChallenge = (pending) => {
  if (!pending?.expiresAt) return false;
  const expiresAt = new Date(pending.expiresAt).getTime();
  return Number.isFinite(expiresAt) && expiresAt <= Date.now();
};

const publicKeyToBase64Url = (publicKey) => {
  if (Buffer.isBuffer(publicKey)) return publicKey.toString('base64url');
  if (publicKey instanceof Uint8Array) return Buffer.from(publicKey).toString('base64url');
  return String(publicKey);
};

const publicKeyFromBase64Url = (publicKey) => {
  if (Buffer.isBuffer(publicKey)) return publicKey;
  if (publicKey instanceof Uint8Array) return Buffer.from(publicKey);
  return Buffer.from(String(publicKey), 'base64url');
};

const formatRecoveryCode = () => {
  const raw = crypto.randomBytes(4).toString('hex');
  return `${raw.slice(0, 4)}-${raw.slice(4)}`;
};

const hashRecoveryCode = (code, secret) => {
  if (!secret) {
    throw new Error('Recovery code hashing requires options.recoveryCodeSecret.');
  }

  return crypto.createHash('sha256').update(`${secret}:${String(code).trim().toLowerCase()}`).digest('hex');
};

const createWebauthnService = (store, options = {}) => {
  assertStore(store);

  const challengeTtlMs = options.challengeTtlMs || CHALLENGE_TTL_MS;
  const recoveryCodeCount = options.recoveryCodeCount || RECOVERY_CODE_COUNT;

  const service = {
    async getRegistrationOptions(req, userId, userName) {
      const { rpName, rpID, origin } = rpConfigForRequest(req, options);
      const existing = await store.getCredentialsForUser(userId);

      const registrationOptions = await generateRegistrationOptions({
        rpName,
        rpID,
        userName,
        userID: Buffer.from(String(userId)),
        attestationType: 'none',
        authenticatorSelection: {
          residentKey: 'preferred',
          userVerification: 'required',
          authenticatorAttachment: 'platform'
        },
        excludeCredentials: existing.map((credential) => ({
          id: credential.credentialID || credential.id,
          transports: credential.transports || []
        })),
        // Ignorée par un navigateur ; l'application de bureau y lit qu'elle peut présenter sa clé post-quantique.
        extensions: { [WEBAUTHN_PQ_EXTENSION]: { version: WEBAUTHN_PQ_VERSION, algorithms: WEBAUTHN_PQ_ALGORITHMS } }
      });

      await store.saveChallenge(userId, registrationOptions.challenge, 'registration', {
        rpID,
        origin,
        expiresAt: new Date(Date.now() + challengeTtlMs)
      });

      return registrationOptions;
    },

    async verifyRegistration(userId, response, deviceName) {
      const pending = normalizeChallenge(await store.consumeChallenge(userId, 'registration'));
      if (!pending) {
        throw createError('No pending WebAuthn registration challenge.', 400);
      }
      if (isExpiredChallenge(pending)) {
        throw createError('Expired WebAuthn registration challenge.', 400);
      }

      /* La bibliothèque lève une erreur ordinaire dès que la réponse n'est pas celle attendue (autre défi, autre
         site, réponse mal formée) : c'est un refus (400), pas une panne du serveur (500 et un rapport d'erreur à
         chaque essai). */
      const verification = isResponseObject(response)
        ? await verifyRegistrationResponse({
          response,
          expectedChallenge: pending.challenge,
          expectedOrigin: pending.origin,
          expectedRPID: pending.rpID
        }).catch(() => null)
        : null;

      if (!verification || !verification.verified || !verification.registrationInfo) {
        throw createError('WebAuthn registration verification failed.', 400);
      }

      // La seconde clé (post-quantique) : présente, elle doit être juste ; absente, la clé reste classique.
      const extension = pqExtensionOf(response);
      let pq = null;
      if (extension !== null) {
        const alg = extension && extension.alg;
        const publicKey = decodeCanonical(extension && extension.publicKey);
        const signature = decodeCanonical(extension && extension.signature);
        const attestationObject = decodeCanonical(response.response && response.response.attestationObject);
        const clientDataJSON = decodeCanonical(response.response && response.response.clientDataJSON);
        const signed = attestationObject && clientDataJSON ? Buffer.concat([attestationObject, sha256(clientDataJSON)]) : null;
        if (!PQ_REGISTRY[alg] || !signed || !pqSignatureMatches(alg, publicKey, signed, signature, PQ_CONTEXT.create)) {
          throw createError('WebAuthn post-quantum key verification failed.', 400);
        }
        pq = { pqAlg: alg, pqPublicKey: publicKey.toString('base64url') };
      } else if (options.requirePostQuantum) {
        throw createError('This server requires a post-quantum (hybrid) passkey.', 400);
      }

      const existing = await store.getCredentialsForUser(userId);
      const isFirstDevice = existing.length === 0;
      const { credential } = verification.registrationInfo;

      /* Un identifiant de clé déjà enregistré, pour ce compte ou pour un autre, est refusé (WebAuthn niveau 3, 7.1,
         étape 26). L'attestation « none » ne prouve rien de l'appareil : n'importe qui fabrique une réponse avec
         l'identifiant de son choix et sa propre clé publique. Accepté, il écrasait la clé de la victime dans le
         magasin, rangée par identifiant, et sa clé d'accès ne marchait plus. */
      if (await store.getCredentialById(credential.id)) {
        throw createError('This passkey is already registered.', 400);
      }

      await store.saveCredential(userId, {
        credentialID: credential.id,
        publicKey: publicKeyToBase64Url(credential.publicKey),
        counter: credential.counter,
        transports: credential.transports || [],
        deviceName: deviceName || 'Device',
        ...(pq || {})
      });

      const recoveryCodes = isFirstDevice ? await service.generateRecoveryCodes(userId) : null;
      return { verified: true, isFirstDevice, recoveryCodes };
    },

    async getAuthenticationOptions(req, userId) {
      const { rpID, origin } = rpConfigForRequest(req, options);
      const credentials = await store.getCredentialsForUser(userId);
      if (credentials.length === 0) {
        throw createError('No WebAuthn credentials registered.', 400);
      }

      const authenticationOptions = await generateAuthenticationOptions({
        rpID,
        allowCredentials: credentials.map((credential) => ({
          id: credential.credentialID || credential.id,
          transports: credential.transports || []
        })),
        userVerification: 'required'
      });

      await store.saveChallenge(userId, authenticationOptions.challenge, 'authentication', {
        rpID,
        origin,
        expiresAt: new Date(Date.now() + challengeTtlMs)
      });

      return authenticationOptions;
    },

    async verifyAuthentication(userId, response) {
      const pending = normalizeChallenge(await store.consumeChallenge(userId, 'authentication'));
      if (!pending) {
        throw createError('No pending WebAuthn authentication challenge.', 400);
      }
      if (isExpiredChallenge(pending)) {
        throw createError('Expired WebAuthn authentication challenge.', 400);
      }

      if (!isResponseObject(response)) {
        throw createError('WebAuthn authentication verification failed.', 401);
      }

      const stored = await store.getCredentialById(response.id);
      if (!stored) {
        throw createError('Unknown WebAuthn credential.', 401);
      }
      if (String(stored.userId) !== String(userId)) {
        throw createError('WebAuthn credential does not belong to this user.', 401);
      }

      const credentialID = stored.credentialID || stored.id;
      /* Comme à l'enregistrement : une réponse signée pour un autre défi ou un autre site est un refus (401). */
      const verification = await verifyAuthenticationResponse({
        response,
        expectedChallenge: pending.challenge,
        expectedOrigin: pending.origin,
        expectedRPID: pending.rpID,
        credential: {
          id: credentialID,
          publicKey: publicKeyFromBase64Url(stored.publicKey),
          counter: stored.counter,
          transports: stored.transports || []
        }
      }).catch(() => null);

      if (!verification || !verification.verified) {
        throw createError('WebAuthn authentication verification failed.', 401);
      }

      // Une clé enregistrée hybride exige aussi sa signature post-quantique, de l'algorithme enregistré.
      if (stored.pqPublicKey !== undefined && stored.pqPublicKey !== null) {
        const extension = pqExtensionOf(response);
        const authenticatorData = decodeCanonical(response.response && response.response.authenticatorData);
        const clientDataJSON = decodeCanonical(response.response && response.response.clientDataJSON);
        const signature = decodeCanonical(extension && extension.signature);
        const signed = authenticatorData && clientDataJSON ? Buffer.concat([authenticatorData, sha256(clientDataJSON)]) : null;
        if (!extension || extension.alg !== stored.pqAlg || !signed || !pqSignatureMatches(stored.pqAlg, publicKeyFromBase64Url(stored.pqPublicKey), signed, signature, PQ_CONTEXT.get)) {
          throw createError('WebAuthn post-quantum signature verification failed.', 401);
        }
      } else if (options.requirePostQuantum) {
        throw createError('This server requires a post-quantum (hybrid) passkey.', 401);
      }

      await store.updateCredentialCounter(credentialID, verification.authenticationInfo.newCounter);
      return true;
    },

    async hasCredentials(userId) {
      const credentials = await store.getCredentialsForUser(userId);
      return credentials.length > 0;
    },

    async generateRecoveryCodes(userId) {
      assertRecoveryStore(store);

      const codes = Array.from({ length: recoveryCodeCount }, formatRecoveryCode);
      const hashes = codes.map((code) => hashRecoveryCode(code, options.recoveryCodeSecret));
      await store.saveRecoveryCodes(userId, hashes);
      return codes;
    },

    async verifyRecoveryCode(userId, code) {
      assertRecoveryStore(store);

      const hash = hashRecoveryCode(code, options.recoveryCodeSecret);
      return store.consumeRecoveryCode(userId, hash);
    },

    hashRecoveryCode(code) {
      return hashRecoveryCode(code, options.recoveryCodeSecret);
    },

    rpConfigForRequest(req) {
      return rpConfigForRequest(req, options);
    }
  };

  return service;
};

/**
 * Reference in-memory implementation of the WebauthnStore contract required
 * by createWebauthnService — matches every method assertStore() checks for,
 * same pattern as createMemoryUsersStore/createMemorySettingsStore in
 * @astratra/saas-kit. Fine for local dev and tests; credentials vanish on
 * restart, so swap in your own persistent store (a real database) before
 * production — this only removes the "no default at all" gap, it isn't a
 * production-ready credential store.
 */
const createMemoryWebauthnStore = () => {
  const credentialsByUser = new Map();
  const credentialsById = new Map();
  const challenges = new Map();
  const recoveryCodesByUser = new Map();

  return {
    async getCredentialsForUser(userId) {
      return [...(credentialsByUser.get(String(userId)) || [])];
    },

    async saveCredential(userId, credential) {
      const record = { ...credential, userId: String(userId), id: credential.credentialID };
      const list = credentialsByUser.get(String(userId)) || [];
      list.push(record);
      credentialsByUser.set(String(userId), list);
      credentialsById.set(credential.credentialID, record);
    },

    async getCredentialById(credentialId) {
      return credentialsById.get(credentialId) || null;
    },

    async updateCredentialCounter(credentialId, counter) {
      const record = credentialsById.get(credentialId);
      if (record) record.counter = counter;
    },

    async saveChallenge(userId, challenge, type, metadata = {}) {
      challenges.set(`${userId}:${type}`, { challenge, ...metadata });
    },

    async consumeChallenge(userId, type) {
      const key = `${userId}:${type}`;
      const pending = challenges.get(key) || null;
      challenges.delete(key);
      return pending;
    },

    async saveRecoveryCodes(userId, hashes) {
      recoveryCodesByUser.set(String(userId), [...hashes]);
    },

    async consumeRecoveryCode(userId, hash) {
      const codes = recoveryCodesByUser.get(String(userId)) || [];
      const index = codes.indexOf(hash);
      if (index === -1) return false;
      codes.splice(index, 1);
      recoveryCodesByUser.set(String(userId), codes);
      return true;
    }
  };
};

module.exports = {
  createWebauthnService,
  createMemoryWebauthnStore,
  rpConfigForRequest,
  hashRecoveryCode,
  WEBAUTHN_PQ_EXTENSION,
  WEBAUTHN_PQ_ALGORITHMS,
  CHALLENGE_TTL_MS,
  RECOVERY_CODE_COUNT
};
