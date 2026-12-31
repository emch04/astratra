export interface RequestLike {
  body?: Record<string, unknown>;
  connection?: { remoteAddress?: string };
  cookies?: Record<string, string | undefined>;
  headers?: Record<string, string | undefined>;
  humanVerification?: HumanVerificationDetails;
  ip?: string;
  path?: string;
  query?: Record<string, unknown>;
  user?: Record<string, unknown>;
  [key: string]: unknown;
}

export interface ResponseLike {
  getHeader?(name: string): unknown;
  setHeader?(name: string, value: unknown): unknown;
  status(statusCode: number): {
    json(payload: unknown): unknown;
  };
}

export type NextFunction = (error?: unknown) => unknown;
export type RequestHandler = (req: RequestLike, res: ResponseLike, next: NextFunction) => unknown;
export type Awaitable<T> = T | Promise<T>;

export type HumanVerificationFailureReason =
  | 'missing-token' | 'invalid-token' | 'rejected' | 'hostname-mismatch'
  | 'action-mismatch' | 'stale' | 'replayed' | 'unavailable';

export interface HumanVerificationDetails {
  hostname: string | undefined;
  action: string | undefined;
  challengeTs: string;
}

export type HumanVerificationResult =
  | ({ ok: true } & HumanVerificationDetails)
  | { ok: false; reason: HumanVerificationFailureReason };

export interface HumanVerificationReplayStore {
  /** Réserve atomiquement l'empreinte SHA-256 pour la durée donnée. Renvoie false si elle est déjà réservée. */
  markUsed(key: string, ttlSeconds: number): Promise<boolean>;
}

export interface HumanVerificationOptions {
  /** Adresse HTTPS. HTTP est admis pour localhost et 127.0.0.1. */
  verifyUrl: string;
  secret: string;
  /** Domaines acceptés, comparés sans tenir compte de la casse. */
  expectedHostnames?: readonly string[];
  expectedAction?: string;
  /** Durée maximale de validité en secondes. Par défaut, 300. */
  maxAgeSeconds?: number;
  /** Délai maximal en millisecondes. Par défaut, 5000. */
  timeoutMs?: number;
  fetch?: typeof globalThis.fetch;
  replayStore?: HumanVerificationReplayStore;
}

export interface HumanVerificationRequest extends Pick<RequestLike, 'body' | 'ip' | 'humanVerification'> {
  headers?: Record<string, string | string[] | undefined>;
  get?(name: string): string | undefined;
}

export interface HumanVerification {
  verify(token: unknown, context?: { remoteIp?: string }): Promise<HumanVerificationResult>;
  /** Place les détails de la vérification sur req.humanVerification et retire le jeton du corps en cas de succès. */
  middleware(options?: { field?: string; header?: string }): (
    req: HumanVerificationRequest, res: ResponseLike, next: NextFunction
  ) => Promise<unknown>;
}

export function createHumanVerification(options: HumanVerificationOptions): HumanVerification;
/** Magasin local au processus, plafonné à 10 000 empreintes. Lève une erreur s'il est saturé d'entrées actives. */
export function createMemoryReplayStore(): HumanVerificationReplayStore;

export interface CreateRandomCodeOptions {
  /** Préfixe librement défini par le projet consommateur (lettres/chiffres uniquement, tronqué à 12). */
  prefix?: string;
  /** Nombre d'octets aléatoires du token (hex, donc 2x plus de caractères). Défaut 5. */
  tokenBytes?: number;
}

/** Génère un code à usage unique (`PREFIX-A1B2C3D4E5`), via crypto.randomBytes. */
export function createRandomCode(options?: CreateRandomCodeOptions): string;

export interface GenerateUniqueCodesOptions extends CreateRandomCodeOptions {
  /** Nombre de codes à générer. */
  quantity: number;
  /**
   * Reçoit les codes candidats et renvoie les codes déjà pris parmi eux
   * (Set<string> ou équivalent avec .has()). Optionnel : sans lui, seule
   * l'unicité au sein du lot généré est garantie.
   */
  isTaken?: (candidates: string[]) => Awaitable<{ has(code: string): boolean }>;
  /** Nombre de tentatives avant d'abandonner. Défaut 5. */
  maxAttempts?: number;
}

/** Génère `quantity` codes uniques, vérifiés avant tout retour (jamais après une tentative d'insertion). */
export function generateUniqueCodes(options: GenerateUniqueCodesOptions): Promise<string[]>;

export interface CorsMiddlewareOptions {
  /** Explicit list of allowed origins (exact match on the Origin header). */
  allowedOrigins?: string[];
  /** Allow http(s)://127.0.0.1|localhost:* outside NODE_ENV=production. Default true. */
  allowDevOrigins?: boolean;
  /** Sets Access-Control-Allow-Credentials: true. Default true (matches cookie-based sessions). */
  credentials?: boolean;
  allowedHeaders?: string;
  allowedMethods?: string;
}

/**
 * Astratra has no fixed opinion on which origins to allow — that's
 * project-specific — but leaves this primitive available rather than
 * making every consumer hand-roll it. Mount first, ahead of every other
 * middleware, so CORS headers apply to the preflight OPTIONS response too.
 */
export function createCorsMiddleware(options?: CorsMiddlewareOptions): RequestHandler;

export interface SecurityHeadersOptions {
  /** X-Frame-Options value, or false to omit. Defaults to "DENY". */
  frameOptions?: string | false;
  /** Sets X-Content-Type-Options: nosniff. Defaults to true. */
  contentTypeOptions?: boolean;
  /** Referrer-Policy value, or false to omit. Defaults to "strict-origin-when-cross-origin". */
  referrerPolicy?: string | false;
  /** Permissions-Policy value, or false to omit. Defaults to a minimal deny-list (geolocation, camera, microphone, payment). */
  permissionsPolicy?: string | false;
  /** Strict-Transport-Security: true/false, or { maxAge, includeSubDomains } to customize. Defaults to true only when NODE_ENV=production (HSTS on plain HTTP dev breaks things). */
  hsts?: boolean | { maxAge?: number; includeSubDomains?: boolean };
}

/**
 * The standard header-hardening set beyond CSP: clickjacking (X-Frame-Options),
 * MIME sniffing (X-Content-Type-Options), referrer leakage (Referrer-Policy),
 * browser feature access (Permissions-Policy), HTTP downgrade (HSTS), and the
 * `X-Generator: Astratra` framework signature (always active, version-free,
 * never overwriting a non-empty `X-Generator` already set by the application).
 * Every option has a safe universal default, so createSaasApp mounts this
 * unconditionally.
 */
export function createSecurityHeadersMiddleware(options?: SecurityHeadersOptions): RequestHandler;

export interface SecurityEvent {
  status: number;
  method: string;
  path: string;
  ip: string | undefined;
  requestId: string | undefined;
  timestamp: string;
}

export interface SecurityAuditLoggerOptions {
  /** Response status codes that trigger a log line. Defaults to [401, 403, 429]. */
  statusCodes?: number[];
  /** Custom sink, e.g. (message, event) => yourLogger.warn(message, event). Defaults to @astratra/core's createLogger('astratra-security-audit').warn. */
  log?: (message: string, event: SecurityEvent) => void;
}

/**
 * Logs a structured event for any request whose response lands on one of
 * statusCodes (401/403/429 by default) — auth failures, CSRF/WAF blocks,
 * and rate limiting all end up here without each layer needing its own
 * logging call, since this observes the response rather than the
 * middleware that produced it.
 */
export function createSecurityAuditLogger(options?: SecurityAuditLoggerOptions): RequestHandler;

export interface PasswordHashOptions {
  /** scrypt cost factor (N), must be a power of 2. Defaults to 16384. */
  cost?: number;
  /** scrypt block size (r). Defaults to 8. */
  blockSize?: number;
  /** scrypt parallelization (p). Defaults to 1. */
  parallelization?: number;
}

/** Hashes a password with scrypt (Node built-in, no bcrypt/argon2 dependency). The salt and cost factor travel with the returned string. */
export function hashPassword(password: string, options?: PasswordHashOptions): Promise<string>;
/** Verifies a password against a hash from hashPassword(). Constant-time; returns false (never throws) for a wrong password or a malformed/foreign hash. */
export function verifyPasswordHash(password: string, hash: string): Promise<boolean>;

export interface PasswordStrengthOptions {
  /** Minimum length. Defaults to 8. */
  minLength?: number;
  /** Require at least one A-Z character. Defaults to true. */
  requireUppercase?: boolean;
  /** Require at least one a-z character. Defaults to true. */
  requireLowercase?: boolean;
  /** Require at least one 0-9 character. Defaults to true. */
  requireDigit?: boolean;
  /** Require at least one non-alphanumeric character. Defaults to true. */
  requireSpecial?: boolean;
}

/** Checks password strength (length + character categories) — a policy Astratra never enforced before, left entirely to each consumer app. */
export function isStrongPassword(password: string, options?: PasswordStrengthOptions): boolean;
export const DEFAULT_PASSWORD_MIN_LENGTH: number;

export interface MongoSanitizeOptions {
  /** Which request properties to clean. Defaults to ['body', 'query', 'params']. */
  targets?: Array<'body' | 'query' | 'params'>;
  /** If set, a stripped key is kept under this renamed key instead of being dropped silently — useful for logging what was blocked. */
  replaceWith?: string;
}

/**
 * Strips `$`-prefixed and dotted keys (Mongo operator injection, e.g.
 * `?date[$gt]=` via Express's bracket-notation query parsing) from
 * req.body/req.query/req.params before a route can pass them into a
 * database filter. Mutates in place — never reassigns req.query, which is
 * getter-only on some Express/router setups.
 */
export function createMongoSanitizeMiddleware(options?: MongoSanitizeOptions): RequestHandler;

/** The authenticated context: a text ("table.field"), or an object of simple values (as @astratra/credentials passes), canonical. */
export type FieldCipherContext = string | object;

export interface FieldCipherKey {
  /** A 32-byte AES-256 key, as a Buffer or a base64/hex-encoded string. */
  key: Buffer | string;
  /** Its name in the v2 format; by default a truncated, labelled SHA-256 fingerprint of the key (fieldKeyIdOf). */
  id?: string;
}

export interface FieldCipherOptions {
  /** A 32-byte AES-256 key, as a Buffer or a base64/hex-encoded string. Either key or keys. */
  key?: Buffer | string;
  /** Several keys, for rotation without downtime: the first encrypts, all decrypt. */
  keys?: FieldCipherKey[];
  /** Keys refused even when still listed (a compromised key). */
  revokedKeyIds?: string[];
  /**
   * The legacy three-part format (iv.tag.ciphertext) is read only until this date, like the "transition" policy of
   * envelopes; without it, or after it, it is refused. Rewrite old values with reencrypt before.
   */
  legacyUntil?: Date | number | string;
  /** true requires legacyUntil; false refuses the legacy format (and cannot go with legacyUntil). */
  acceptLegacy?: boolean;
  /**
   * Called once per cipher, on the first read of a legacy value (never with the value). Without it, a console.warn.
   * Without legacyUntil nor acceptLegacy, the legacy format is read until DEFAULT_LEGACY_UNTIL (2027-06-01).
   */
  onLegacy?: (info: { until: Date }) => void;
  /** For tests: the clock (ms). */
  now?: () => number;
  /** Authenticated context for every call (for example "table.field"); a per-call context overrides it. */
  context?: string;
}

export interface FieldCipher {
  /** The id of the key that encrypts. */
  readonly currentKeyId: string;
  /** Encrypts a value (AES-256-GCM) as v2.<key>.<iv>.<tag>.<ciphertext>; version, key id and context are authenticated. */
  encrypt(plaintext: string | number, context?: FieldCipherContext): string;
  /** Decrypts a value produced by encrypt() (or the legacy format). Throws if the key is wrong, unknown, revoked, or the payload was tampered with. */
  decrypt(payload: string, context?: FieldCipherContext): string;
  /** True for a legacy value, or one encrypted by another key than the current one. */
  needsReencrypt(payload: string): boolean;
  /** Decrypts then encrypts again with the current key. */
  reencrypt(payload: string, context?: FieldCipherContext): string;
}

/**
 * Field-level encryption for values written to a store you control — Astratra
 * doesn't sit between your app and your database, so nothing upstream
 * encrypts data for you. Generate a key with generateFieldEncryptionKey()
 * once and keep it as a secret. To rotate it, put the new key first in
 * `keys` and keep the old one until needsReencrypt() finds nothing.
 */
/** The end of the default transition: the legacy format is read until then without any setting (2027-06-01, UTC). */
export const DEFAULT_LEGACY_UNTIL: number;
export function createFieldCipher(options: FieldCipherOptions): FieldCipher;
export function generateFieldEncryptionKey(): string;
/** The v2 id of a key: a labelled SHA-256 fingerprint, truncated to 96 bits. */
export function fieldKeyIdOf(key: Buffer | string): string;

export type EnvelopePolicy = 'classique' | 'transition' | 'hybride';

export interface EnvelopeVerificationKey {
  alg: string;
  /** A public key (PEM, DER or KeyObject); a private key is accepted and reduced to its public half. */
  key: unknown;
  /** By default envelopeKeyIdOf(key). */
  id?: string;
  /** Marked old: the application's legacy format may still be verified with it, in transition and before transitionUntil. */
  legacy?: boolean;
}

export interface EnvelopeOptions {
  /** The usage label, signed with every envelope (domain separation): "service", "jeton", "micrologiciel"… */
  usage: string;
  policy: EnvelopePolicy;
  /** The algorithms every envelope must carry, in order (closed registry: ENVELOPE_ALGORITHMS). */
  algorithms: string[];
  /** The private key of each algorithm, to seal. */
  signingKeys?: Record<string, unknown>;
  verificationKeys?: EnvelopeVerificationKey[];
  revokedKeyIds?: string[];
  /** Required in transition: after it, the legacy format is refused. */
  transitionUntil?: Date | number | string;
  maxLength?: number;
  now?: () => number;
}

export type EnvelopeRefusal = 'malformed' | 'too-long' | 'version' | 'usage' | 'algorithm' | 'key-unknown' | 'key-revoked' | 'bad-signature';

export type EnvelopeVerdict =
  | { valid: true; body: Buffer; keyIds: string[]; algorithms: string[]; /** A classical envelope read during a transition to hybride (legacy key). */ classical?: true }
  | { valid: false; reason: EnvelopeRefusal };

export interface Envelope {
  /** header.body.signature… : the header (version, usage, algorithms, key ids) is signed with the body. */
  seal(body: string | Buffer): string;
  /** Accepted only if the header names exactly the configured usage and algorithms, known keys, and every signature holds. */
  open(envelope: unknown): EnvelopeVerdict;
  /** The keys the application's legacy format may still be verified with, right now (transition only). */
  legacyKeys(): { alg: string; id: string; key: import('crypto').KeyObject }[];
  /** During a transition to hybride only: the same body in the classical format, for a service not yet updated. */
  sealClassical?: (body: string | Buffer) => string;
  readonly policy: EnvelopePolicy;
  readonly usage: string;
  readonly algorithms: string[];
  readonly transitionUntil: number | null;
}

/** A signed, versioned envelope: what is accepted comes from these options only, never from the received header. */
export function createEnvelope(options: EnvelopeOptions): Envelope;
/** The id of a key: SHA-256 of its public key (SPKI, DER), base64url, truncated to 96 bits. */
export function envelopeKeyIdOf(key: unknown): string;
export const ENVELOPE_ALGORITHMS: Readonly<Record<string, Readonly<{ family: 'classique' | 'post-quantique'; signatureLength: number; standard?: string }>>>;

export interface AuthMiddlewareOptions<TDecoded = Record<string, unknown>> {
  /** A secret (HS*), a key, a JWK, or a JWK Set ({ keys }) chosen by "kid". */
  secret: JwtKey;
  /** Key ids refused even when still configured (a compromised key). */
  revokedKeyIds?: string[];
  /** The accepted revisions of the JOSE composite draft (default: COMPOSITE_REVISION). */
  compositeRevisions?: string[];
  legacySecret?: string;
  algorithms?: string[];
  issuer?: string;
  audience?: string | string[];
  clockTolerance?: number;
  maxAge?: string | number;
  message?: unknown;
  extractToken?: (req: RequestLike) => Awaitable<string | null | undefined>;
  /** Vérification de l'application, faite APRÈS le magasin de révocation (elle ne le remplace pas). */
  verifySession?: (decoded: TDecoded) => Awaitable<boolean>;
  revocationStore?: RevocationStore;
}

export function createAuthMiddleware<TDecoded = Record<string, unknown>>(options: AuthMiddlewareOptions<TDecoded>): RequestHandler;
export function authorizeRoles(...roles: string[]): RequestHandler;

/**
 * Thrown by the default token extractor — and passed to `next(error)`,
 * never swallowed into a 401 — when `req.cookies` is `undefined` (no
 * cookie parser mounted) and no token was found by any other means either.
 */
export class AuthConfigurationError extends Error {}

export interface RevocationStore {
  revoke(jti: string, expiresAt: number): Awaitable<void>;
  isRevoked(jti?: string): Awaitable<boolean>;
  revokeAllForUser?(userId: string, revokedBeforeMs: number): Awaitable<void>;
  /** issuedAtSeconds is undefined for a token without iat: after logout-all, answer true (revoked). */
  isRevokedForUser?(userId: string, issuedAtSeconds: number | undefined): Awaitable<boolean>;
}

export function createMemoryRevocationStore(): RevocationStore;

export interface SessionCookieOptions {
  name?: string;
  sameSite?: 'lax' | 'strict' | 'none' | string;
  secure?: boolean;
  path?: string;
  domain?: string;
  maxAgeMs?: number;
}

export const DEFAULT_SESSION_COOKIE_NAME: string;
export function parseCookieHeader(header?: string): Record<string, string>;
export function cookieParserMiddleware(): RequestHandler;
export function setSessionCookie(res: ResponseLike, token: string, options?: SessionCookieOptions): unknown;
export function clearSessionCookie(res: ResponseLike, options?: SessionCookieOptions): unknown;

export interface CsrfMiddlewareOptions {
  name?: string;
  headerName?: string;
  sameSite?: 'lax' | 'strict' | 'none' | string;
  secure?: boolean;
  path?: string;
  domain?: string;
  skip?: (req: RequestLike) => boolean;
}

export function createCsrfMiddleware(options?: CsrfMiddlewareOptions): RequestHandler;

/**
 * Issues the CSRF cookie on safe requests (GET/HEAD/OPTIONS) without ever
 * validating a token. Mount once, globally, ahead of all routes so the
 * double-submit cookie exists before a client's first mutating request —
 * see createCsrfMiddleware's README section on double-submit CSRF.
 */
export function createCsrfCookiePrimer(options?: Pick<CsrfMiddlewareOptions, 'name' | 'sameSite' | 'secure' | 'path' | 'domain' | 'skip'>): RequestHandler;
/**
 * Tire un jeton CSRF neuf et le pose, même si le navigateur en présente déjà un. À appeler à l'ouverture d'une
 * session : un jeton posé avant la connexion ne doit pas devenir celui de la session. Rend le jeton.
 */
export function rotateCsrfCookie(res: ResponseLike, options?: Pick<CsrfMiddlewareOptions, 'name' | 'sameSite' | 'secure' | 'path' | 'domain'>): string;

export interface RateLimitStore {
  /** Reçoit la fenêtre du limiteur ({ windowMs }) à sa création. */
  init?(options: { windowMs: number }): unknown;
  /** Compte une requête pour la clé : le nombre dans la fenêtre et sa fin. */
  increment(key: string): Awaitable<{ totalHits: number; resetTime?: Date }>;
  decrement?(key: string): unknown;
  resetKey?(key: string): unknown;
  resetAll?(): unknown;
  get?(key: string): Awaitable<{ totalHits: number; resetTime?: Date } | undefined>;
  shutdown?(): unknown;
  localKeys?: boolean;
  prefix?: string;
}

export interface RateLimitInfo { limit: number; used: number; remaining: number; resetTime: Date; key: string }

export interface RateLimitOptions {
  windowMs?: number;
  max?: number;
  skip?: (req: RequestLike, res?: ResponseLike) => boolean | Promise<boolean>;
  standardHeaders?: boolean | string;
  legacyHeaders?: boolean;
  /** Sans effet depuis la 1.15.1 (le limiteur n'est plus express-rate-limit) ; accepté pour ne rien casser. */
  validate?: Record<string, unknown> | boolean;
  message?: unknown;
  store?: RateLimitStore;
  redisUrl?: string;
}

/** Le limiteur lui-même (sans dépendance) : fenêtre fixe par clé, magasin interchangeable, en-têtes RateLimit-*. */
export interface CreateRateLimitOptions {
  windowMs?: number;
  limit?: number | ((req: any, res: any) => number | Promise<number>);
  max?: number | ((req: any, res: any) => number | Promise<number>);
  keyGenerator?: (req: any, res: any) => string | Promise<string>;
  skip?: (req: any, res: any) => boolean | Promise<boolean>;
  message?: unknown | ((req: any, res: any) => unknown);
  statusCode?: number;
  handler?: (req: any, res: any, next: (error?: unknown) => void, options: CreateRateLimitOptions & { statusCode: number; limit: number; windowMs: number }) => unknown;
  standardHeaders?: boolean;
  legacyHeaders?: boolean;
  store?: RateLimitStore;
  /** Faux par défaut : un magasin en panne donne next(erreur), jamais un passage sans compter. */
  passOnStoreError?: boolean;
  requestPropertyName?: string;
  skipSuccessfulRequests?: boolean;
  skipFailedRequests?: boolean;
  requestWasSuccessful?: (req: any, res: any) => boolean;
  /** Le bloc IPv6 qui compte pour une seule adresse (56 par défaut) ; false pour l'adresse exacte. */
  ipv6Subnet?: number | false;
}
export type RateLimitMiddleware = RequestHandler & {
  resetKey(key: string): unknown;
  getKey(key: string): unknown;
  store: RateLimitStore;
};
export function createRateLimit(options?: CreateRateLimitOptions): RateLimitMiddleware;
export function createMemoryRateLimitStore(options?: { maxKeys?: number }): RateLimitStore;
/** La clé d'une adresse : IPv4 telle quelle (même écrite en IPv6), IPv6 par bloc (/56 par défaut). */
export function rateLimitKeyForIp(address: string, subnet?: number | false): string;

export interface RedisRateLimitStoreOptions {
  /** URL de connexion Redis (le paquet `redis` doit être installé). */
  redisUrl?: string;
  /** Préfixe Redis librement défini par le projet (« rl: » par défaut). */
  prefix?: string;
  /** Une connexion du projet : sendCommand(['EVAL', …]) (node-redis : client.sendCommand ; ioredis : (args) => client.call(...args)). */
  sendCommand?: (args: string[]) => Promise<unknown>;
  /** Un client node-redis du projet. */
  client?: { sendCommand(args: string[]): Promise<unknown> };
  /** Clés hachées en SHA-256 (vrai par défaut) : ni adresse ni e-mail en clair dans Redis. */
  hashKeys?: boolean;
  /** Au-delà, une commande compte comme une panne (1 000 ms par défaut). */
  commandTimeoutMs?: number;
  /** Après une panne, compte en mémoire pendant ce temps avant de réessayer Redis (2 000 ms par défaut). */
  retryAfterMs?: number;
}

/**
 * Crée un magasin Redis (compteur et expiration en une seule opération, clés hachées). Tant que Redis ne répond pas,
 * le compte se fait en mémoire de ce serveur : la limite reste appliquée.
 */
export function createRedisRateLimitStore(options?: RedisRateLimitStoreOptions): RateLimitStore | undefined;

export interface LoginBlockedContext {
  ip: string;
  req: RequestLike;
}

export interface AccountBlockedContext extends LoginBlockedContext {
  identifier: unknown;
}

export interface LoginLimiterOptions extends RateLimitOptions {
  onBlocked?: (context: LoginBlockedContext) => Awaitable<void>;
}

export interface AccountLimiterOptions extends RateLimitOptions {
  keyGenerator?: (req: RequestLike) => string;
  onBlocked?: (context: AccountBlockedContext) => Awaitable<void>;
}

/** Un compteur à part pour une zone de l'application ; `max` remplace la limite générale. */
export interface RateLimitArea { name: string; max?: number }
export function createApiLimiter(options?: RateLimitOptions & { area?: (req: any) => RateLimitArea | null | undefined }): RequestHandler;
export function createLoginLimiter(options?: LoginLimiterOptions): RequestHandler;
export function createAccountLimiter(options?: AccountLimiterOptions): RequestHandler;
export function skipLocalhost(req: RequestLike): boolean;

export interface WafOptions {
  message?: unknown;
  patterns?: RegExp[];
}

export function createWafMiddleware(options?: WafOptions): RequestHandler;

export type CspDirectives = Record<string, string[]>;

export interface CspOptions {
  directives?: CspDirectives;
  reportOnly?: boolean;
}

export function createCspMiddleware(options?: CspOptions): RequestHandler;
export const DEFAULT_CSP_DIRECTIVES: CspDirectives;
export const WAF_PATTERNS: RegExp[];

export const CHALLENGE_TTL_MS: number;
export const RECOVERY_CODE_COUNT: number;

export interface WebauthnOptions {
  allowedOrigins?: string | string[];
  challengeTtlMs?: number;
  clientUrl?: string;
  recoveryCodeCount?: number;
  recoveryCodeSecret?: string;
  rpName?: string;
  /** Refuse every classical passkey: only hybrid ones (ES256 + ML-DSA-65, extension astratraPq) register and sign in. */
  requirePostQuantum?: boolean;
}

/** The name of the hybrid passkey extension ("astratraPq"), in registration options and client extension results. */
export const WEBAUTHN_PQ_EXTENSION: 'astratraPq';
/** The closed registry of post-quantum algorithms for hybrid passkeys. */
export const WEBAUTHN_PQ_ALGORITHMS: readonly ['ML-DSA-65'];

export interface WebauthnCredential {
  id?: string;
  credentialID?: string;
  publicKey: string | Uint8Array;
  counter: number;
  transports?: string[];
  deviceName?: string;
  [key: string]: unknown;
}

export interface WebauthnCredentialToSave {
  credentialID: string;
  publicKey: string;
  counter: number;
  transports: string[];
  deviceName: string;
  /** Hybrid passkeys only: the post-quantum algorithm and public key (base64url); both signatures are then required. */
  pqAlg?: 'ML-DSA-65';
  pqPublicKey?: string;
}

export type WebauthnChallengeType = 'registration' | 'authentication';

export interface WebauthnChallengeMetadata {
  rpID: string;
  origin: string;
  expiresAt: Date;
}

export interface WebauthnPendingChallenge {
  challenge: string;
  origin?: string;
  rpID?: string;
  metadata?: Partial<WebauthnChallengeMetadata>;
}

export interface WebauthnStore {
  getCredentialsForUser(userId: string): Awaitable<WebauthnCredential[]>;
  saveCredential(userId: string, credential: WebauthnCredentialToSave): Awaitable<void>;
  getCredentialById(credentialId: string): Awaitable<WebauthnCredential | null | undefined>;
  updateCredentialCounter(credentialId: string, counter: number): Awaitable<void>;
  saveChallenge(userId: string, challenge: string, type: WebauthnChallengeType, metadata: WebauthnChallengeMetadata): Awaitable<void>;
  consumeChallenge(userId: string, type: WebauthnChallengeType): Awaitable<WebauthnPendingChallenge | null | undefined>;
  saveRecoveryCodes?(userId: string, hashes: string[]): Awaitable<void>;
  consumeRecoveryCode?(userId: string, hash: string): Awaitable<boolean>;
}

export interface RpConfig {
  rpName: string;
  rpID: string;
  origin: string;
}

export interface WebauthnService {
  getRegistrationOptions(req: RequestLike, userId: string, userName: string): Promise<unknown>;
  verifyRegistration(userId: string, response: unknown, deviceName?: string): Promise<{
    verified: true;
    isFirstDevice: boolean;
    recoveryCodes: string[] | null;
  }>;
  getAuthenticationOptions(req: RequestLike, userId: string): Promise<unknown>;
  verifyAuthentication(userId: string, response: { id: string; [key: string]: unknown }): Promise<true>;
  hasCredentials(userId: string): Promise<boolean>;
  generateRecoveryCodes(userId: string): Promise<string[]>;
  verifyRecoveryCode(userId: string, code: string): Promise<boolean>;
  hashRecoveryCode(code: string): string;
  rpConfigForRequest(req: RequestLike): RpConfig;
}

export function createWebauthnService(store: WebauthnStore, options?: WebauthnOptions): WebauthnService;
export function rpConfigForRequest(req: RequestLike, options?: WebauthnOptions): RpConfig;
export function hashRecoveryCode(code: string, secret: string): string;

/**
 * Reference in-memory WebauthnStore implementation. Fine for local dev and
 * tests — credentials are lost on restart, so this is not a production
 * credential store.
 */
export function createMemoryWebauthnStore(): WebauthnStore;

/**
 * A serialisation two machines agree on: keys sorted, so a signature or a hash
 * does not depend on the order an object happened to be built in.
 */
export function stableStringify(value: unknown): string;

export type SignatureFailure = 'missing' | 'bad-signature' | 'expired' | 'malformed';

export interface SignedPayload {
  payload: string;
  signature: string;
  issuedAt: number;
}

export type VerificationResult<T = unknown> =
  | { valid: true; value: T; issuedAt: number }
  | { valid: false; reason: SignatureFailure };

export interface ServiceSigner {
  sign(value: unknown): SignedPayload;
  /** Checks the signature BEFORE parsing the payload. */
  verify<T = unknown>(payload: string | null | undefined, signature: string | null | undefined): VerificationResult<T>;
  headers(value: unknown, names?: { payload?: string; signature?: string }): Record<string, string>;
  verifyHeaders<T = unknown>(
    headers: Record<string, unknown>,
    names?: { payload?: string; signature?: string }
  ): VerificationResult<T>;
}

export function createServiceSigner(options: {
  secret: string;
  algorithm?: string;
  /** Without it, a captured payload can be replayed forever. Set it. */
  maxAgeMs?: number;
  now?: () => number;
}): ServiceSigner;

export interface AuditEntry {
  type?: string;
  actor?: string;
  target?: string;
  level?: string;
  message?: string;
  meta?: Record<string, unknown>;
  context?: Record<string, unknown>;
  previousHash: string;
  recordedAt: string;
  hash: string;
  [key: string]: unknown;
}

export interface AuditStore {
  last(): Promise<AuditEntry | null> | AuditEntry | null;
  append(entry: AuditEntry): Promise<AuditEntry> | AuditEntry;
  list?(): Promise<AuditEntry[]> | AuditEntry[];
}

export interface AuditVerification {
  intact: boolean;
  checked: number;
  failure?: {
    /** 'altered': content no longer matches its hash. 'broken': an entry was removed or inserted. */
    reason: 'altered' | 'broken';
    index: number;
    entry: AuditEntry;
    detail: string;
  };
}

export interface AuditChain {
  /** Never throws: an audit write must not take down what it was recording. */
  record(event?: Record<string, unknown>): Promise<AuditEntry | null>;
  verify(events?: AuditEntry[]): Promise<AuditVerification>;
  hashEvent(event: Record<string, unknown>): string;
  GENESIS_HASH: string;
}

export function createAuditChain(options: {
  store: AuditStore;
  now?: () => Date;
  logger?: { error?(message: string): void };
  onRecordFailed?: (error: unknown, event: Record<string, unknown>) => void;
}): AuditChain;

export function createMemoryAuditStore(): AuditStore & {
  list(): Promise<AuditEntry[]>;
  entries: AuditEntry[];
};

export function hashEvent(event: Record<string, unknown>): string;
export const GENESIS_HASH: string;

/* ────────────────────────── Refresh tokens ────────────────────────── */

export type RefreshTokenErrorCode =
  | 'REFRESH_TOKEN_INVALID'
  | 'REFRESH_TOKEN_EXPIRED'
  | 'REFRESH_TOKEN_REUSED';

export class RefreshTokenError extends Error {
  name: 'RefreshTokenError';
  code: RefreshTokenErrorCode;
  constructor(message: string, code: RefreshTokenErrorCode);
}

export interface RefreshTokenRecord {
  id: string;
  familyId: string;
  userId: string;
  /** SHA-256 of the token. The token itself is never stored. */
  hash: string;
  createdAt: number;
  expiresAt: number;
  consumedAt: number | null;
  revokedAt: number | null;
}

export interface RefreshTokenStore {
  save(record: RefreshTokenRecord): Promise<unknown>;
  findByHash(hash: string): Promise<RefreshTokenRecord | null>;
  /** false si le jeton était déjà consommé (comparer puis écrire d'un seul geste) ; un magasin qui ne rend rien reste accepté. */
  markConsumed(id: string, at: number): Promise<boolean | void>;
  revokeFamily(familyId: string, at: number): Promise<unknown>;
  /** True as soon as one row of the family is revoked. Give it with any shared database: without it, a renewal in progress can escape a revocation. */
  isFamilyRevoked?(familyId: string): Promise<boolean>;
  revokeAllForUser(userId: string, at: number): Promise<unknown>;
  deleteExpired?(before: number): Promise<number>;
}

export function createMemoryRefreshTokenStore(): RefreshTokenStore & {
  all(): Promise<RefreshTokenRecord[]>;
};

export interface IssuedRefreshToken {
  /** Hand this to the client. It is never stored, and never seen again. */
  token: string;
  id: string;
  familyId: string;
  userId: string;
  expiresAt: number;
}

export interface RefreshTokenService {
  issue(input: { userId: string }): Promise<IssuedRefreshToken>;
  /** Spends the token and returns the next one. Replay revokes the family. */
  rotate(token: string | null | undefined): Promise<IssuedRefreshToken>;
  revokeFamily(familyId: string): Promise<void>;
  revokeAllForUser(userId: string): Promise<void>;
  prune(): Promise<number>;
  fingerprint(token: string): string;
}

export function createRefreshTokenService(options: {
  store: RefreshTokenStore;
  ttlMs?: number;
  now?: () => number;
  randomToken?: () => string;
}): RefreshTokenService;

/* ─────────────────────── Private file links ─────────────────────── */

export type PrivateFileLinkFailure =
  | 'missing'
  | 'malformed'
  | 'bad-signature'
  | 'expired'
  | 'wrong-file'
  | 'unknown-account'
  | 'revoked';

export interface PrivateFileReader {
  id?: unknown;
  _id?: unknown;
  /** Session version; a pass signed under an older one is refused. */
  version?: number;
  tokenVersion?: number;
  [key: string]: unknown;
}

export interface SignedFileLink {
  /** Hex only: a WAF never reads it as an SQL comment. */
  ticket: string;
  url: string;
  issuedAt: number;
  expiresAt: number;
}

export type PrivateFileLinkCheck =
  | { valid: true; accountId: string; version: number; expiresAt: number }
  | { valid: false; reason: PrivateFileLinkFailure };

export interface PrivateFileLinks {
  readonly stepSeconds: number;
  readonly ticketParam: string;
  /** A pass for ONE reader and ONE file, identical within a time step. */
  sign(input: { kind: string; fileId: unknown; accountId: unknown; version?: number }): SignedFileLink;
  /** The reader's own link, or null without a reader. */
  linkFor(kind: string, fileId: unknown, reader: PrivateFileReader | null | undefined): string | null;
  /** The address with no pass — the only form a broadcast may carry. */
  pathFor(kind: string, fileId: unknown): string;
  verify(ticket: string | null | undefined, target: { kind: string; fileId: unknown }): Promise<PrivateFileLinkCheck>;
}

export function createPrivateFileLinks(options: {
  /** Dedicated to file links, at least 32 characters. */
  secret: string;
  stepSeconds?: number;
  basePath?: string;
  ticketParam?: string;
  /** Current session version of an account, null once it no longer exists. */
  accountVersion?: (accountId: string) => Awaitable<number | null | undefined>;
  now?: () => number;
}): PrivateFileLinks;

export interface FileFieldOptions {
  /** Kind of the file, or a function of the record. */
  kind: string | ((record: Record<string, unknown>) => string);
  field?: string;
  idField?: string;
  deletedField?: string;
  /** Fields nulled on a deleted record — a thumbnail, a quoted text. */
  clearWhenDeleted?: string[];
}

/** For a response to ONE reader: every file address becomes that reader's link. */
export function serializeForReader<T>(value: T, options: FileFieldOptions & { links: PrivateFileLinks; reader: PrivateFileReader | null | undefined }): T;
/** For anything sent to several people: the path only. */
export function serializeForBroadcast<T>(value: T, options: FileFieldOptions & { links: PrivateFileLinks }): T;
/** A bare stored name resolved strictly inside root, or null. */
export function resolveStoredFile(root: string, name: string): string | null;
export function privateFileHeaders(file: { mime?: string; fileName?: string }): Record<string, string>;

export interface PrivateFileRequest extends RequestLike {
  params?: { kind?: string; id?: string; [key: string]: string | undefined };
}

export function createPrivateFileHandler<TFile = unknown, TReader extends PrivateFileReader = PrivateFileReader>(options: {
  links: PrivateFileLinks;
  /** Your session middleware; must set req.user. */
  authenticate: RequestHandler;
  loadFile: (kind: string, id: string) => Awaitable<TFile | null | undefined>;
  canRead: (reader: TReader, kind: string, file: TFile) => Awaitable<boolean>;
  /** The reader behind a valid pass. */
  loadReader: (accountId: string) => Awaitable<TReader | null | undefined>;
  send: (file: TFile, req: PrivateFileRequest, res: ResponseLike) => Awaitable<unknown>;
}): (req: PrivateFileRequest, res: ResponseLike, next: NextFunction) => Promise<unknown>;

export const PRIVATE_FILE_STEP_SECONDS: number;

/* ─────────────────────── Sign-in devices and change alerts ─────────────────────── */

/** /16 in IPv4, /48 in IPv6 (expanded first), 'unknown' otherwise. */
export function ipFamily(ip: string | null | undefined): string;

export interface LoginDeviceStore {
  /** Must be atomic: exactly one `inserted: true` per new (account, fingerprint). */
  upsert(accountId: string, fingerprint: string, at: number): Awaitable<{ inserted: boolean }>;
  count(accountId: string): Awaitable<number>;
  keepMostRecent?(accountId: string, keep: number): Awaitable<unknown>;
}

export interface LoginDeviceRow {
  accountId: string;
  fingerprint: string;
  firstSeenAt: number;
  lastSeenAt: number;
}

export function createMemoryLoginDeviceStore(): LoginDeviceStore & { all(): Promise<LoginDeviceRow[]> };

export interface LoginDeviceAccount {
  id?: unknown;
  _id?: unknown;
  [key: string]: unknown;
}

export interface LoginDeviceResult {
  isNew: boolean;
  firstDevice: boolean;
  notified: boolean;
  error?: true;
}

export interface LoginDeviceTracker {
  /** Never throws: call it after the session is granted. */
  record(account: LoginDeviceAccount, context?: { ip?: string; userAgent?: string }): Promise<LoginDeviceResult>;
  fingerprint(context?: { ip?: string; userAgent?: string }): string;
}

export function createLoginDeviceTracker<TAccount extends LoginDeviceAccount = LoginDeviceAccount>(options: {
  store: LoginDeviceStore;
  secret: string;
  notify: (account: TAccount, event: { type: 'new-login-device'; at: number }) => Awaitable<unknown>;
  maxDevices?: number;
  onError?: (error: unknown) => void;
  now?: () => number;
}): LoginDeviceTracker;

export const DEFAULT_MAX_LOGIN_DEVICES: number;

export type ChangeType =
  | 'password'
  | 'email'
  | 'factor-added'
  | 'factor-removed'
  | 'recovery-codes'
  | 'trusted-device';

export const CHANGE_TYPES: readonly ChangeType[];

export interface ChangeAlertMessage<TAccount = unknown> {
  to: string;
  /** `${keyPrefix}.${change}` — render it from your own catalogue. */
  key: string;
  locale?: string;
  change: ChangeType;
  detail?: string;
  account: TAccount;
}

export interface ChangeAlerts<TAccount = unknown> {
  /** Never throws on a failed send; resolves whether the alert was handed over. */
  alert(account: TAccount, change: ChangeType, input?: {
    to?: string;
    previousEmail?: string;
    newEmail?: string;
    detail?: string;
  }): Promise<boolean>;
  readonly CHANGE_TYPES: readonly ChangeType[];
}

export function createChangeAlerts<TAccount = unknown>(options: {
  send: (message: ChangeAlertMessage<TAccount>) => Awaitable<unknown>;
  keyPrefix?: string;
  localeOf?: (account: TAccount) => string | undefined;
  onError?: (error: unknown, change: ChangeType) => void;
}): ChangeAlerts<TAccount>;

export type AlertLevel = 'INFO' | 'WARN' | 'ERROR' | 'FATAL';
export const ALERT_LEVELS: readonly AlertLevel[];

export interface OperatorAlert {
  level: AlertLevel;
  type: string;
  subject: string;
  message?: string;
  meta: Record<string, unknown>;
  timestamp: string;
}

export function createSecurityAlerter(options?: {
  channels?: Array<(alert: OperatorAlert) => Awaitable<unknown>>;
  log?: (line: string, alert: OperatorAlert) => void;
  now?: () => number;
}): {
  /** True when at least one channel delivered. Never throws. */
  send(alert?: { level?: string; type?: string; subject?: string; message?: string; meta?: Record<string, unknown> }): Promise<boolean>;
};

/* ─────────────────────── Trusted devices ─────────────────────── */

export type TrustedDeviceErrorCode =
  | 'TRUSTED_DEVICE_REJECTED'
  | 'TRUSTED_DEVICE_THROTTLED'
  | 'SECOND_FACTOR_REQUIRED';

export class TrustedDeviceError extends Error {
  name: 'TrustedDeviceError';
  code: TrustedDeviceErrorCode;
  statusCode: 401 | 403 | 429;
  retryAfterMs?: number;
  constructor(code: TrustedDeviceErrorCode, extra?: Record<string, unknown>);
}

export interface TrustedDeviceRecord {
  id: string;
  accountId: string;
  deviceId: string;
  secretHash: string;
  previousHashes: string[];
  secondFactorVerified: boolean;
  credentialBinding: string;
  deviceName: string;
  platform: 'ios' | 'android' | 'web' | 'other';
  createdAt: number;
  lastUsedAt: number;
  expiresAt: number;
  revokedAt: number | null;
  revokedReason: string | null;
}

export interface TrustedDeviceFilter {
  id?: string | string[];
  accountId?: string;
  deviceId?: string;
  secretHash?: string;
}

export interface TrustedDeviceStore {
  create(record: Omit<TrustedDeviceRecord, 'previousHashes'>): Awaitable<unknown>;
  findByDeviceId(deviceId: string): Awaitable<TrustedDeviceRecord | null>;
  /** Atomic compare-and-swap on secretHash. */
  consume(id: string, expectedHash: string, next: { secretHash: string; lastUsedAt: number; expiresAt: number; keep: number }): Awaitable<boolean>;
  /** Revokes the non-revoked rows matching filter; returns how many. */
  revoke(filter: TrustedDeviceFilter, reason: string, at: number, keepUntil: number): Awaitable<number>;
  listActive(accountId: string): Awaitable<TrustedDeviceRecord[]>;
}

export function createMemoryTrustedDeviceStore(): TrustedDeviceStore & { all(): Promise<TrustedDeviceRecord[]> };

export interface AttemptCounter {
  hit(key: string, windowMs: number, at: number): Awaitable<{ count: number; resetAt: number }>;
}

export function createMemoryAttemptCounter(): AttemptCounter;

export interface TrustedDeviceProof {
  deviceId: string;
  secret: string;
}

export interface EnrolledTrustedDevice extends TrustedDeviceProof {
  id: string;
  expiresAt: number;
}

export interface TrustedDeviceExchange extends TrustedDeviceProof {
  id: string;
  accountId: string;
  secondFactorVerified: boolean;
  expiresAt: number;
}

export interface TrustedDeviceSummary {
  id: string;
  deviceName: string;
  platform: string;
  createdAt: number;
  lastUsedAt: number;
  expiresAt: number;
}

export interface TrustedDeviceService {
  enroll(input: {
    accountId: string;
    /** Changes whenever the password changes — the stored password hash. */
    credentialStamp: string;
    requireSecondFactor?: boolean;
    secondFactorVerified?: boolean;
    deviceName?: string;
    platform?: string;
  }): Promise<EnrolledTrustedDevice>;
  exchange(
    proof: Partial<TrustedDeviceProof> | null | undefined,
    context: { loadAccount: (accountId: string) => Awaitable<{ credentialStamp: unknown; disabled?: boolean } | null | undefined> }
  ): Promise<TrustedDeviceExchange>;
  forget(proof: Partial<TrustedDeviceProof> | null | undefined): Promise<void>;
  list(accountId: string): Promise<TrustedDeviceSummary[]>;
  remove(accountId: string, id: string): Promise<boolean>;
  revokeAll(accountId: string, reason?: string): Promise<number>;
  revoke(id: string, reason?: string): Promise<number>;
  fingerprint(secret: string): string;
}

export function createTrustedDeviceService(options: {
  store: TrustedDeviceStore;
  pepper: string;
  attempts?: AttemptCounter;
  maxAttempts?: number;
  attemptWindowMs?: number;
  idleTtlMs?: number;
  maxDevices?: number;
  keptFingerprints?: number;
  retentionAfterRevokeMs?: number;
  onReplay?: (event: { accountId: string; id: string; at: number }) => Awaitable<unknown>;
  onError?: (error: unknown) => void;
  now?: () => number;
}): TrustedDeviceService;

export const TRUSTED_DEVICE_ID_PATTERN: RegExp;
export const TRUSTED_DEVICE_SECRET_PATTERN: RegExp;

export const DEFAULT_PERMISSIONS_POLICY: 'geolocation=(), camera=(), microphone=(), payment=()';
export const DEFAULT_CSRF_COOKIE_NAME: 'astratra_csrf';

/* ────────────────────────── Jetons d'identité (OpenID Connect) ────────────────────────── */

export type IdTokenErrorCode = 'malformed' | 'unknown_key' | 'keys_unavailable' | 'expired' | 'invalid' | 'nonce_mismatch';
export const ID_TOKEN_ERROR_CODES: IdTokenErrorCode[];

export class IdTokenError extends Error {
  name: 'IdTokenError';
  code: IdTokenErrorCode;
  /** 503 quand les clés du fournisseur sont injoignables, 401 sinon. */
  statusCode: 401 | 503;
  constructor(code: IdTokenErrorCode, message?: string);
}

export interface IdTokenProfile {
  /** Le `sub` : le seul lien durable entre un compte et le fournisseur. */
  subject: string;
  /** En minuscules, ou null. */
  email: string | null;
  /** Vrai seulement si le fournisseur affirme avoir vérifié l'adresse. */
  emailVerified: boolean;
  /** Adresse relais d'Apple (« Masquer mon adresse »). */
  relayEmail: boolean;
  /** Le client pour lequel le jeton a été émis. */
  audience: string;
  claims: Record<string, unknown>;
}

export interface IdTokenVerifierOptions {
  jwksUrl: string;
  issuers: string[];
  audiences: string[];
  fetch?: (url: string, init?: { signal?: AbortSignal }) => Promise<{ ok: boolean; status?: number; json(): Promise<unknown> }>;
  now?: () => number;
  cacheMs?: number;
  minRefreshMs?: number;
  timeoutMs?: number;
  clockToleranceSec?: number;
}

export type IdTokenVerifier = (idToken: string, expected?: { nonce?: string | string[] | null }) => Promise<IdTokenProfile>;

export function createIdTokenVerifier(options: IdTokenVerifierOptions): IdTokenVerifier;
export function createGoogleIdTokenVerifier(options: Omit<IdTokenVerifierOptions, 'jwksUrl' | 'issuers'>): IdTokenVerifier;
export function createAppleIdTokenVerifier(options: Omit<IdTokenVerifierOptions, 'jwksUrl' | 'issuers'>): IdTokenVerifier;
/** SHA-256 en hexadécimal, comme Apple place le nonce dans le jeton. */
export function hashNonce(rawNonce: string): string;
export const GOOGLE_JWKS_URL: string;
export const GOOGLE_ISSUERS: string[];
export const APPLE_JWKS_URL: string;
export const APPLE_ISSUERS: string[];

/** One enrolled phone: public keys only, never a private key. */
export interface EnrolledDevice {
  id: string;
  publicKey: string;
  biometricPublicKey: string | null;
  label: string | null;
  enrolledAt: number;
  revokedAt: number | null;
}
export interface DeviceStore {
  getDevice(id: string): Promise<EnrolledDevice | null>;
  /** Devices not revoked. */
  countDevices(): Promise<number>;
  /** false when the id already exists. */
  addDevice(device: EnrolledDevice): Promise<boolean>;
  revokeDevice(id: string, at: number): Promise<boolean>;
  /** MUST be atomic: false when this nonce was already spent by this device. */
  spendNonce(deviceId: string, nonce: string, expiresAt: number): Promise<boolean>;
}
export interface SignedDeviceRequest {
  method: string;
  path: string;
  headers: Record<string, string | string[] | undefined>;
  /** The RAW body bytes. */
  body?: string | Buffer;
}
export type DeviceSignatureErrorCode = 'unknown_device' | 'revoked' | 'stale' | 'bad_nonce' | 'replay' | 'bad_signature' | 'biometric_required' | 'closed' | 'exists' | 'bad_key' | 'bad_request';
export class DeviceSignatureError extends Error { code: DeviceSignatureErrorCode; }
export interface DeviceSignatureVerifier {
  verify(request: SignedDeviceRequest, rules?: { requireBiometric?: boolean }): Promise<{ device: { id: string; label: string | null }; biometric: boolean }>;
  enroll(request: SignedDeviceRequest, enrolment: { id: string; publicKey: string; biometricPublicKey?: string; biometricSignature?: string; label?: string }): Promise<{ id: string }>;
  enrollmentOpen(): Promise<boolean>;
  /** Sets req.device and req.deviceBiometric; needs the raw body (express.raw or req.rawBody). */
  middleware(options?: { requireBiometric?: boolean; rejectStatus?: number }): RequestHandler;
  revoke(id: string): Promise<boolean>;
}
export function createDeviceSignatureVerifier(options: { store: DeviceStore; maxSkewMs?: number; maxDevices?: number | null; now?: () => number }): DeviceSignatureVerifier;
export function createMemoryDeviceStore(): DeviceStore;
export function canonicalDeviceRequest(parts: { method: string; path: string; time: number | string; nonce: string; body?: string | Buffer | null }): string;
/** Raw 65-byte point (base64), SPKI DER (base64) or PEM, P-256 only; returns the SPKI PEM. */
export function importDevicePublicKey(value: string): string;
export const DEVICE_SIGNATURE_HEADERS: { device: string; time: string; nonce: string; signature: string; key: string };

/** Les jetons JWT (JWS compact), sans jsonwebtoken. */
export type JwtAlgorithm = 'HS256' | 'HS384' | 'HS512' | 'RS256' | 'RS384' | 'RS512' | 'PS256' | 'PS384' | 'PS512' | 'ES256' | 'ES384' | 'ES512' | 'ML-DSA-65' | 'ML-DSA-65-ES256';
/** A JWK: AKP for ML-DSA-65 (RFC 9964) and ML-DSA-65-ES256 (draft-ietf-jose-pq-composite-sigs-07), EC, RSA… */
export interface Jwk { kty: string; alg?: string; kid?: string; pub?: string; priv?: string; [member: string]: unknown }
export interface JwkSet { keys: Jwk[] }
export type JwtKey = string | Buffer | import('node:crypto').KeyObject | Jwk | JwkSet;
export interface SignJwtOptions {
  algorithm?: JwtAlgorithm;
  /** Secondes, ou durée « 15m », « 2 days » (sans unité : millisecondes). */
  expiresIn?: number | string;
  notBefore?: number | string;
  audience?: string | string[];
  issuer?: string;
  subject?: string;
  jwtid?: string;
  keyid?: string;
  header?: Record<string, unknown>;
  noTimestamp?: boolean;
}
export interface VerifyJwtOptions {
  /** Obligatoire : les algorithmes acceptés. */
  algorithms: JwtAlgorithm[];
  issuer?: string | string[];
  audience?: string | RegExp | Array<string | RegExp>;
  subject?: string;
  jwtid?: string;
  clockTolerance?: number;
  clockTimestamp?: number;
  maxAge?: number | string;
  /** 16 Kio par défaut. */
  maxTokenLength?: number;
  ignoreExpiration?: boolean;
  ignoreNotBefore?: boolean;
  complete?: boolean;
  /** Key ids refused even when still in the key set (a compromised key). */
  revokedKeyIds?: string[];
  /** The accepted revisions of the JOSE composite draft, read from the signed "pqrev" header (default: COMPOSITE_REVISION). */
  compositeRevisions?: string[];
}
export function signJwt(payload: Record<string, unknown>, key: JwtKey, options?: SignJwtOptions): string;
export function verifyJwt<T = Record<string, unknown>>(token: string, key: JwtKey, options: VerifyJwtOptions): T;
export function decodeJwt(token: string, options?: { complete?: boolean }): unknown;
/** A compact JWS, verified, its payload left as bytes. */
export function verifyJws(token: string, key: JwtKey, options: Pick<VerifyJwtOptions, 'algorithms' | 'maxTokenLength' | 'revokedKeyIds' | 'compositeRevisions'>): { header: Record<string, unknown>; payload: Buffer; signature: string };
/** A new key pair as JWKs, kid = RFC 7638 thumbprint; the composite's two parts are generated together. */
export function generateJwtKeyPair(alg: 'ES256' | 'ML-DSA-65' | 'ML-DSA-65-ES256'): { privateJwk: Jwk; publicJwk: Jwk };
/** The RFC 7638 JWK thumbprint (AKP: alg, kty, pub). */
export function jwkThumbprint(jwk: Jwk | string): string;
/** The revision of the JOSE composite signatures draft this package follows (written in the "pqrev" header). */
export const COMPOSITE_REVISION: string;

/** Server-side sessions: a token too big for a cookie stays on the server; the client keeps a short opaque id. */
export interface ServerSessionRecord { key: string; userId: string | null; sealed: string; expiresAt: number }
export interface ServerSessionStore {
  save(record: ServerSessionRecord): Awaitable<void>;
  find(key: string): Awaitable<ServerSessionRecord | null>;
  delete(key: string): Awaitable<void>;
  deleteForUser?(userId: string): Awaitable<void>;
}
export interface ServerSessions {
  open(session: { token: string; userId?: string | number | null; expiresAt: number }): Promise<string>;
  resolve(id: unknown): Promise<string | null>;
  close(id: unknown): Promise<void>;
  closeAllForUser(userId: string | number): Promise<void>;
}
export function createServerSessions(options: { store: ServerSessionStore; now?: () => number }): ServerSessions;
export function createMemoryServerSessionStore(): ServerSessionStore & { dump(): ServerSessionRecord[] };
export function isServerSessionId(value: unknown): boolean;
export class JsonWebTokenError extends Error {}
export class TokenExpiredError extends JsonWebTokenError { expiredAt: Date }
export class NotBeforeError extends JsonWebTokenError { date: Date }
export const JWT_ALGORITHMS: JwtAlgorithm[];

/** La double authentification par code à six chiffres (TOTP, RFC 6238), sans otplib. */
export interface TotpOptions { digits?: number; algorithm?: 'sha1' | 'sha256' | 'sha512'; period?: number }
export function generateTotpSecret(options?: { bytes?: number }): string;
export function hotp(secret: string | Buffer, counter: number, options?: TotpOptions): string;
export function totp(secret: string | Buffer, options?: TotpOptions & { epoch?: number }): string;
export function verifyTotp(options: TotpOptions & {
  secret: string | Buffer;
  token: unknown;
  /** Secondes ; maintenant par défaut. */
  epoch?: number;
  /** Secondes de décalage admises (30 par défaut : un pas avant ou après). */
  epochTolerance?: number;
  /** Le timeStep du dernier code accepté : un pas égal ou antérieur est refusé (code rejoué). */
  afterStep?: number | null;
}): { valid: true; delta: number; timeStep: number; epoch: number } | { valid: false; reason: 'format' | 'mismatch' | 'replay'; timeStep?: number };
export function totpUri(options: TotpOptions & { issuer: string; label: string; secret: string | Buffer }): string;
export function base32Encode(buffer: Buffer): string;
export function base32Decode(text: string): Buffer;
export class TotpError extends Error {}

export interface OAuthClientMetadata {
  clientId: string;
  redirectUris: string[];
  clientName?: string;
}

export function createOAuthClientMetadataReader(options?: {
  maxBytes?: number;
  timeoutMs?: number;
  maxEntries?: number;
  ttlMs?: number;
  maxConcurrent?: number;
  now?: () => number;
}): (clientId: string) => Promise<OAuthClientMetadata>;

export interface OAuthConsent {
  requestId: string;
  csrfToken: string;
  action: string;
  clientId: string;
  clientHostname: string;
  clientName?: string;
  resource: string;
  scopes: string[];
}

export interface OAuthStoreRow {
  id: string;
  version: number;
  issuer: string;
  subject: string;
  clientId: string;
  redirectUri: string;
  challenge: string;
  resource: string;
  scopes: string[];
  stage: 'pending' | 'denied' | 'code' | 'active' | 'revoked';
  expiresAt: number;
  state?: string | null;
  binding?: string | null;
  csrfHash?: string | null;
  codeHash?: string;
  generation?: number;
  grantedAt?: number;
}

export interface OAuthStore {
  insert(row: OAuthStoreRow): Awaitable<boolean>;
  read(id: string): Awaitable<OAuthStoreRow | null>;
  /** Remplace la ligne entière seulement si la version précédente correspond encore. */
  replace(row: OAuthStoreRow, previousVersion: number): Awaitable<boolean>;
  /** Accords acceptés, en attente d'échange ou actifs, appartenant à la personne. */
  listActive(issuer: string, subject: string, now: number): Awaitable<OAuthStoreRow[]>;
  purgeExpired(before: number): Awaitable<number>;
}

export function createMemoryOAuthStore(options?: { maxEntries?: number; now?: () => number }): OAuthStore;
export function postgresOAuthSchema(options?: { table?: string }): string;
export function createPostgresOAuthStore(db: {
  query(sql: string, values: unknown[]): Awaitable<{ rows: Array<Record<string, unknown>>; rowCount: number | null }>;
}, options?: { table?: string }): OAuthStore;

export interface OAuthVerifiedToken {
  subject: string;
  issuer: string;
  audience: string;
  exp: number;
  scopes: string[];
  clientId: string;
}

export interface OAuthAuthorizationOptions<Req, Res> {
  issuer: string;
  resources: Readonly<Record<string, readonly string[]>>;
  store: OAuthStore;
  secret: Buffer;
  identify(req: Req): Awaitable<{ subject: string; sessionId: string } | null | undefined>;
  renderConsent(req: Req, res: Res, view: OAuthConsent): Awaitable<unknown>;
  readClient?(clientId: string): Awaitable<OAuthClientMetadata>;
  revocationStore?: Pick<RevocationStore, 'isRevoked' | 'isRevokedForUser'>;
  rateLimitStore?: RateLimitStore;
  rateLimit?: number;
  now?: () => number;
  consentTtl?: number;
  codeTtl?: number;
  accessTtl?: number;
  grantTtl?: number;
  /** Le nombre d'autorisations en cours par personne (50 par défaut, 1000 au plus) : au-delà, les plus anciennes sont retirées. */
  maxGrantsPerSubject?: number;
}

export function createOAuthAuthorizationServer<Req = RequestLike, Res = ResponseLike>(
  options: OAuthAuthorizationOptions<Req, Res>
): {
  mount(app: { get(path: string, ...handlers: unknown[]): unknown; post(path: string, ...handlers: unknown[]): unknown },
    express: { text(options: { type: string; limit: string; inflate: boolean }): unknown }): void;
  verifyToken(audience: string, options?: { requiredScopes?: readonly string[] }): (token: string) => Promise<OAuthVerifiedToken | null>;
  /** Retire toutes les autorisations de cette personne pour cet émetteur ; rend leur nombre. */
  revokeSubject(subject: string): Promise<number>;
};
