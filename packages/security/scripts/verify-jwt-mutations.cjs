'use strict';

/*
 * Les mutations du module de jetons : chaque cas casse un endroit qui protège (algorithme, signature, échéance,
 * audience, clé…) et lance les essais. Chaque mutation doit être tuée. Lancé à la main (npm run verify:mutations).
 */
const path = require('node:path');
const { runMutations } = require('@astratra/testkit/security');

const file = 'src/jwt.js';
const cases = [
  { name: 'algorithme hors de la liste accepté', before: "if (typeof header.alg !== 'string' || !algorithms.includes(header.alg))", after: "if (typeof header.alg !== 'string')" },
  { name: 'signature HMAC jamais comparée', before: 'return signature.length === expected.length && crypto.timingSafeEqual(signature, expected);', after: 'return true;' },
  { name: 'clé publique acceptée comme secret HMAC', before: "if (typeof key === 'string' && looksLikePem(key)) throw new JsonWebTokenError(`secretOrPublicKey must be a symmetric key when using ${alg}`);", after: '' },
  { name: 'échéance ignorée', before: "if (now >= payload.exp + tolerance) throw new TokenExpiredError('jwt expired', new Date(payload.exp * 1000));", after: '' },
  { name: '« pas avant » ignoré', before: "if (payload.nbf > now + tolerance) throw new NotBeforeError('jwt not active', new Date(payload.nbf * 1000));", after: '' },
  { name: 'audience ignorée', before: 'if (!match) throw new JsonWebTokenError(`jwt audience invalid.', after: 'if (false) throw new JsonWebTokenError(`jwt audience invalid.' },
  { name: 'émetteur ignoré', before: "if (typeof payload.iss !== 'string' || !wanted.includes(payload.iss)) throw", after: 'if (false) throw' },
  { name: 'base64url non canonique accepté', before: "return bytes.toString('base64url') === segment ? bytes : null;", after: 'return bytes;' },
  { name: 'courbe EC non vérifiée', before: 'keyObject.asymmetricKeyDetails.namedCurve !== EC_CURVE[alg]', after: 'false' },
  { name: 'clé RSA courte acceptée', before: 'keyObject.asymmetricKeyDetails.modulusLength < 2048', after: 'keyObject.asymmetricKeyDetails.modulusLength < 1024' },
  { name: 'en-tête crit accepté', before: "if (header.crit !== undefined) throw new JsonWebTokenError('unsupported critical header');", after: '' },
  { name: 'charge non objet acceptée', before: "  const payload = parseJsonSegment(parts[1]);\n  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) throw new JsonWebTokenError('invalid token');", after: '  const payload = parseJsonSegment(parts[1]);' },
  { name: 'jeton immense accepté', before: 'if (token.length > (options.maxTokenLength || DEFAULT_MAX_TOKEN_LENGTH))', after: 'if (false)' },
  // Post-quantique (PQ2) : ML-DSA-65 et le composite ML-DSA-65-ES256.
  { name: 'partie ECDSA du composite jamais vérifiée', before: "\n    && crypto.verify(spec.ecHash, mPrime, { key: key.ecdsa, dsaEncoding: 'ieee-p1363' }, raw);", after: ';' },
  { name: 'partie ML-DSA du composite jamais vérifiée', before: "return crypto.verify(null, mPrime, { key: key.mldsa, context: spec.label }, signature.subarray(0, MLDSA65.signatureLength))\n    && ", after: 'return ' },
  { name: "l'étiquette du composite n'est plus le contexte de ML-DSA", before: '{ key: key.mldsa, context: spec.label }, signature.subarray', after: '{ key: key.mldsa }, signature.subarray' },
  { name: 'DER non canonique accepté (zéro de tête)', before: 'if (value[0] === 0x00 && (length === 1 || value[1] < 0x80)) return null;', after: '' },
  { name: 'octets après la signature ECDSA acceptés', before: 'return at === der.length ? Buffer.concat(values) : null;', after: 'return Buffer.concat(values);' },
  { name: 'ECPrivateKey non conforme acceptée', before: "throw new JsonWebTokenError(`the ECPrivateKey of the ${alg} key is not encoded as the draft requires`);", after: '' },
  { name: 'parties privées et publiques du composite non comparées', before: "throw new JsonWebTokenError(`the \"pub\" and \"priv\" of the ${alg} key do not match`);", after: '' },
  { name: 'révision du composite non vérifiée', before: "if (typeof revision !== 'string' || !accepted.includes(revision) || !COMPOSITE_REVISIONS.includes(revision)) throw", after: 'if (false) throw' },
  { name: 'clé révoquée acceptée dans un jeu de clés', before: "if (revoked.has(header.kid)) throw new JsonWebTokenError('the key of this token is revoked');", after: '' },
  { name: 'kid en double dans un jeu de clés accepté', before: "if (found.length !== 1) throw new JsonWebTokenError(found.length ? 'the key set has the same kid twice' : 'unknown key (kid)');", after: "if (found.length === 0) throw new JsonWebTokenError('unknown key (kid)');" },
  { name: "l'alg de la clé d'un jeu n'est pas comparé à l'en-tête", before: 'if (found[0].alg !== undefined && found[0].alg !== header.alg) throw', after: 'if (false) throw' },
  { name: "une clé AKP d'un autre algorithme acceptée pour ML-DSA-65", before: "if (given.kty !== 'AKP' || given.alg !== 'ML-DSA-65') throw", after: "if (given.kty !== 'AKP') throw" },
].map((c) => ({ ...c, file }));

const report = runMutations({
  cwd: path.resolve(__dirname, '..'),
  cases,
  command: ['npx', ['jest', '__tests__/jwt.test.js', '__tests__/jwtPq.test.js', '__tests__/jwtAuth.test.js', '__tests__/idTokens.test.js', '__tests__/securityKit.test.js', '--testTimeout=20000']],
  onResult: (r) => process.stdout.write(`${r.killed ? 'tuée    ' : 'SURVIT  '} ${r.name}\n`),
});
if (!report.allKilled) {
  process.stderr.write(`${report.survivors.length} mutation(s) ont survécu.\n`);
  process.exit(1);
}
process.stdout.write(`${report.results.length} mutations, toutes tuées.\n`);
