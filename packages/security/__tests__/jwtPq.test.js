const crypto = require('crypto');
const { execFileSync } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');
const {
  signJwt,
  verifyJwt,
  verifyJws,
  generateJwtKeyPair,
  jwkThumbprint,
  JWT_ALGORITHMS,
  COMPOSITE_REVISION,
} = require('../src');

/*
 * Les jetons post-quantiques (PQ2) : ML-DSA-65 selon la RFC 9964 (type de clé AKP, contexte vide), et le composite
 * ML-DSA-65-ES256 selon draft-ietf-jose-pq-composite-sigs-07, qui renvoie à la RFC 10073 :
 *   M' = Prefix || Label || len(ctx)=0x00 || SHA-512(entrée signée)
 *   signature = ML-DSA-65.Sign(M', ctx = Label) || ECDSA-P256-SHA256(M') en DER (Ecdsa-Sig-Value)
 * Les vecteurs viennent des annexes A.1 des deux documents (extraits tels quels, voir fixtures/vecteurs-ietf-pq.json).
 */

const VECTEURS = require('./fixtures/vecteurs-ietf-pq.json');
const vecteur = (groupe, alg) => VECTEURS[groupe].find((v) => v.jwk.alg === alg);
const MLDSA65 = vecteur('rfc9964', 'ML-DSA-65');
const MLDSA44 = vecteur('rfc9964', 'ML-DSA-44');
const COMPOSITE = vecteur('jose07', 'ML-DSA-65-ES256');
const COMPOSITE44 = vecteur('jose07', 'ML-DSA-44-ES256');

const PREFIX = Buffer.from('CompositeAlgorithmSignatures2025', 'ascii');
const LABEL = Buffer.from('COMPSIG-MLDSA65-ECDSA-P256-SHA512', 'ascii');
const sansPrive = ({ priv: _priv, ...reste }) => reste;
const b64 = (valeur) => Buffer.from(JSON.stringify(valeur)).toString('base64url');
const lire = (partie) => JSON.parse(Buffer.from(partie, 'base64url').toString('utf8'));
const parties = (jeton) => jeton.split('.');
const avecSignature = (jeton, octets) => parties(jeton).slice(0, 2).concat(Buffer.from(octets).toString('base64url')).join('.');

/** Vérification indépendante du composite, écrite à partir du texte de la RFC 10073 (et non du code du pack). */
function verifierCompositeAPart(entree, signature, publicJwk) {
  const pub = Buffer.from(publicJwk.pub, 'base64url');
  const mldsa = crypto.createPublicKey({ key: { kty: 'AKP', alg: 'ML-DSA-65', pub: pub.subarray(0, 1952).toString('base64url') }, format: 'jwk' });
  const point = pub.subarray(1952);
  const ecdsa = crypto.createPublicKey({ key: { kty: 'EC', crv: 'P-256', x: point.subarray(1, 33).toString('base64url'), y: point.subarray(33).toString('base64url') }, format: 'jwk' });
  const mPrime = Buffer.concat([PREFIX, LABEL, Buffer.from([0]), crypto.createHash('sha512').update(entree).digest()]);
  return crypto.verify(null, mPrime, { key: mldsa, context: LABEL }, signature.subarray(0, 3309))
    && crypto.verify('sha256', mPrime, { key: ecdsa, dsaEncoding: 'der' }, signature.subarray(3309));
}

describe('le registre des algorithmes des jetons', () => {
  test('ML-DSA-65 et ML-DSA-65-ES256 y sont ; ML-DSA-44, ML-DSA-87 et les autres composites n’y sont pas', () => {
    expect(JWT_ALGORITHMS).toEqual(expect.arrayContaining(['ES256', 'ML-DSA-65', 'ML-DSA-65-ES256']));
    for (const absent of ['ML-DSA-44', 'ML-DSA-87', 'ML-DSA-44-ES256', 'ML-DSA-65-ES384', 'ML-DSA-87-ES384', 'ML-DSA-44-Ed25519']) {
      expect(JWT_ALGORITHMS).not.toContain(absent);
    }
  });

  test('la révision suivie du composite est nommée', () => {
    expect(COMPOSITE_REVISION).toBe('draft-ietf-jose-pq-composite-sigs-07');
  });
});

describe('ML-DSA-65 (RFC 9964)', () => {
  test('le vecteur de la RFC 9964 se vérifie, avec la clé AKP publique', () => {
    const { header, payload } = verifyJws(MLDSA65.jws, sansPrive(MLDSA65.jwk), { algorithms: ['ML-DSA-65'] });
    expect(header.alg).toBe('ML-DSA-65');
    expect(payload.length).toBeGreaterThan(0);
  });

  test("l'empreinte (kid) de la clé du vecteur est celle de la RFC 7638 sur alg, kty, pub", () => {
    expect(jwkThumbprint(MLDSA65.jwk)).toBe(MLDSA65.jwk.kid);
  });

  test('un jeton signé ici : signature de 3 309 octets, kid rempli, vérifié par node:crypto seul (contexte vide)', () => {
    const { privateJwk, publicJwk } = generateJwtKeyPair('ML-DSA-65');
    expect(publicJwk.priv).toBeUndefined();
    expect(publicJwk.kid).toBe(jwkThumbprint(publicJwk));
    const jeton = signJwt({ sub: 'u1' }, privateJwk, { algorithm: 'ML-DSA-65', expiresIn: 60 });
    const [entete, corps, signature] = parties(jeton);
    expect(lire(entete)).toEqual({ alg: 'ML-DSA-65', typ: 'JWT', kid: publicJwk.kid });
    expect(Buffer.from(signature, 'base64url')).toHaveLength(3309);
    const cle = crypto.createPublicKey({ key: publicJwk, format: 'jwk' });
    expect(crypto.verify(null, Buffer.from(`${entete}.${corps}`), cle, Buffer.from(signature, 'base64url'))).toBe(true);
    expect(verifyJwt(jeton, publicJwk, { algorithms: ['ML-DSA-65'] }).sub).toBe('u1');
  });

  test('ML-DSA-44 est refusé : hors registre, même avec son vrai vecteur', () => {
    expect(() => verifyJws(MLDSA44.jws, sansPrive(MLDSA44.jwk), { algorithms: ['ML-DSA-44'] })).toThrow(/algorithms/);
    expect(() => verifyJws(MLDSA44.jws, sansPrive(MLDSA44.jwk), { algorithms: ['ML-DSA-65'] })).toThrow(/invalid algorithm/);
  });

  test("une clé AKP d'un autre algorithme, une graine de mauvaise longueur, une clé publique et une privée qui ne vont pas ensemble : refusées", () => {
    const { privateJwk } = generateJwtKeyPair('ML-DSA-65');
    const jeton = signJwt({ a: 1 }, privateJwk, { algorithm: 'ML-DSA-65' });
    expect(() => verifyJwt(jeton, { ...sansPrive(privateJwk), alg: 'ML-DSA-44' }, { algorithms: ['ML-DSA-65'] })).toThrow();
    expect(() => signJwt({ a: 1 }, { ...privateJwk, priv: Buffer.alloc(31).toString('base64url') }, { algorithm: 'ML-DSA-65' })).toThrow();
    const autre = generateJwtKeyPair('ML-DSA-65').privateJwk;
    expect(() => signJwt({ a: 1 }, { ...privateJwk, pub: autre.pub }, { algorithm: 'ML-DSA-65' })).toThrow();
  });

  test('une clé EC ou un secret ne servent jamais pour ML-DSA-65 (pas de confusion de famille)', () => {
    const { privateJwk, publicJwk } = generateJwtKeyPair('ML-DSA-65');
    const jeton = signJwt({ a: 1 }, privateJwk, { algorithm: 'ML-DSA-65' });
    const ec = crypto.generateKeyPairSync('ec', { namedCurve: 'P-256' });
    expect(() => verifyJwt(jeton, ec.publicKey, { algorithms: ['ML-DSA-65'] })).toThrow();
    expect(() => verifyJwt(jeton, 'un-secret-assez-long-pour-hmac-0123456789', { algorithms: ['ML-DSA-65'] })).toThrow();
    // Et l'inverse : la clé ML-DSA n'ouvre pas un jeton HS256 dont l'en-tête aurait été changé.
    const hs = signJwt({ a: 1 }, 'secret', { algorithm: 'HS256' });
    expect(() => verifyJwt(hs, publicJwk, { algorithms: ['HS256'] })).toThrow();
  });
});

describe('le composite ML-DSA-65-ES256 (draft-ietf-jose-pq-composite-sigs-07, RFC 10073)', () => {
  test('le vecteur du brouillon se vérifie ; son kid est l’empreinte RFC 7638 ; sa représentation M′ est celle de la RFC 10073', () => {
    const { header } = verifyJws(COMPOSITE.jws, sansPrive(COMPOSITE.jwk), { algorithms: ['ML-DSA-65-ES256'] });
    expect(header).toEqual({ alg: 'ML-DSA-65-ES256', kid: COMPOSITE.jwk.kid });
    expect(jwkThumbprint(COMPOSITE.jwk)).toBe(COMPOSITE.jwk.kid);
    const [entete, corps] = parties(COMPOSITE.jws);
    const mPrime = Buffer.concat([PREFIX, LABEL, Buffer.from([0]), crypto.createHash('sha512').update(`${entete}.${corps}`).digest()]);
    expect(mPrime.toString('hex')).toBe(COMPOSITE.raw_message_representative);
  });

  test('la clé privée du vecteur : graine de 32 octets puis ECPrivateKey exacte (51 octets, sans publicKey)', () => {
    const priv = Buffer.from(COMPOSITE.jwk.priv, 'base64url');
    expect(priv).toHaveLength(83);
    expect(priv.subarray(0, 32).toString('hex')).toBe(COMPOSITE.mldsa_seed);
    expect(priv.subarray(32, 39).toString('hex')).toBe('30310201010420');
    expect(priv.subarray(39, 71).toString('hex')).toBe(COMPOSITE.ecdsa_d);
    expect(priv.subarray(71).toString('hex')).toBe('a00a06082a8648ce3d030107');
  });

  test('un jeton signé ici avec la clé du vecteur se vérifie à part (texte de la RFC 10073) et par le pack ; la révision est nommée et signée', () => {
    const jeton = signJwt({ sub: 'u1' }, COMPOSITE.jwk, { algorithm: 'ML-DSA-65-ES256', expiresIn: 60 });
    const [entete, corps, signature] = parties(jeton);
    expect(lire(entete)).toEqual({ alg: 'ML-DSA-65-ES256', typ: 'JWT', kid: COMPOSITE.jwk.kid, pqrev: COMPOSITE_REVISION });
    const octets = Buffer.from(signature, 'base64url');
    expect(octets.length).toBeGreaterThanOrEqual(3309 + 8);
    expect(octets.length).toBeLessThanOrEqual(3309 + 72);
    expect(verifierCompositeAPart(`${entete}.${corps}`, octets, sansPrive(COMPOSITE.jwk))).toBe(true);
    expect(verifyJwt(jeton, sansPrive(COMPOSITE.jwk), { algorithms: ['ML-DSA-65-ES256'] }).sub).toBe('u1');
  });

  test('une clé neuve : les deux parties fraîches, la publique sans priv, le kid rempli', () => {
    const { privateJwk, publicJwk } = generateJwtKeyPair('ML-DSA-65-ES256');
    expect(Buffer.from(publicJwk.pub, 'base64url')).toHaveLength(1952 + 65);
    expect(Buffer.from(privateJwk.priv, 'base64url')).toHaveLength(32 + 51);
    expect(publicJwk.kid).toBe(jwkThumbprint(publicJwk));
    const jeton = signJwt({ a: 1 }, privateJwk, { algorithm: 'ML-DSA-65-ES256' });
    expect(lire(parties(jeton)[0]).kid).toBe(publicJwk.kid);
    expect(verifierCompositeAPart(parties(jeton).slice(0, 2).join('.'), Buffer.from(parties(jeton)[2], 'base64url'), publicJwk)).toBe(true);
  });
});

describe('attaques sur le composite : il faut les deux signatures, telles que le brouillon les écrit', () => {
  const { privateJwk, publicJwk } = generateJwtKeyPair('ML-DSA-65-ES256');
  const jeton = signJwt({ sub: 'u1', role: 'membre' }, privateJwk, { algorithm: 'ML-DSA-65-ES256', expiresIn: 600 });
  const signature = Buffer.from(parties(jeton)[2], 'base64url');
  const mldsa = signature.subarray(0, 3309);
  const ecdsa = signature.subarray(3309);
  const verifier = (j, cle = publicJwk, en = {}) => verifyJwt(j, cle, { algorithms: ['ML-DSA-65-ES256'], ...en });

  test('le jeton intact passe', () => {
    expect(verifier(jeton).sub).toBe('u1');
  });

  test('la partie ML-DSA fausse (un bit), la partie ECDSA juste : refusé', () => {
    const faux = Buffer.from(signature);
    faux[100] ^= 1;
    expect(() => verifier(avecSignature(jeton, faux))).toThrow(/invalid signature/);
  });

  test('la partie ECDSA fausse (un bit), la partie ML-DSA juste : refusé', () => {
    const faux = Buffer.from(signature);
    faux[faux.length - 3] ^= 1;
    expect(() => verifier(avecSignature(jeton, faux))).toThrow(/invalid signature/);
  });

  test('la signature ML-DSA retirée (seule la partie ECDSA reste) : refusé', () => {
    expect(() => verifier(avecSignature(jeton, ecdsa))).toThrow(/invalid signature/);
  });

  test('la signature ECDSA retirée (seule la partie ML-DSA reste) : refusé', () => {
    expect(() => verifier(avecSignature(jeton, mldsa))).toThrow(/invalid signature/);
  });

  test("la partie ML-DSA remplacée par celle d'une autre clé sur le même M′ : refusé", () => {
    const autre = generateJwtKeyPair('ML-DSA-65-ES256').privateJwk;
    const autreSignature = Buffer.from(parties(signJwt({ sub: 'u1', role: 'membre', iat: lire(parties(jeton)[1]).iat, exp: lire(parties(jeton)[1]).exp }, autre, { algorithm: 'ML-DSA-65-ES256', keyid: publicJwk.kid }))[2], 'base64url');
    expect(() => verifier(avecSignature(jeton, Buffer.concat([autreSignature.subarray(0, 3309), ecdsa])))).toThrow(/invalid signature/);
  });

  test('une partie ECDSA en DER non canonique (zéro de tête en trop, longueur en forme longue, octet de trop) : refusé', () => {
    // r et s tels qu'écrits ; puis trois réécritures que des lecteurs DER laxistes accepteraient.
    const longueurR = ecdsa[3];
    const r = ecdsa.subarray(4, 4 + longueurR);
    const s = ecdsa.subarray(4 + longueurR + 2);
    const sequence = (contenu, longue = false) => Buffer.concat([Buffer.from(longue ? [0x30, 0x81, contenu.length] : [0x30, contenu.length]), contenu]);
    const entier = (valeur) => Buffer.concat([Buffer.from([0x02, valeur.length]), valeur]);
    // Un 0x00 de plus devant r n'est jamais canonique : ni devant un r qui en avait déjà un, ni devant un r < 0x80.
    const zeroEnTrop = sequence(Buffer.concat([entier(Buffer.concat([Buffer.from([0]), r])), entier(s)]));
    const formeLongue = sequence(Buffer.concat([entier(r), entier(s)]), true);
    const octetDeTrop = Buffer.concat([ecdsa, Buffer.from([0])]);
    for (const mauvais of [zeroEnTrop, formeLongue, octetDeTrop]) {
      expect(() => verifier(avecSignature(jeton, Buffer.concat([mldsa, mauvais])))).toThrow(/invalid signature/);
    }
    // Un octet de plus à l'intérieur de la séquence (sa longueur corrigée) : rien ne doit suivre s. Il faut une partie
    // ECDSA de moins de 72 octets, sinon la borne de longueur refuse d'abord (et l'essai ne verrait pas ce contrôle).
    let court;
    for (let i = 0; i < 50 && !court; i += 1) {
      const essai = signJwt({ sub: 'u1', i }, privateJwk, { algorithm: 'ML-DSA-65-ES256' });
      const octets = Buffer.from(parties(essai)[2], 'base64url');
      if (octets.length - 3309 < 72) court = { essai, octets };
    }
    const ec2 = court.octets.subarray(3309);
    const r2 = ec2.subarray(4, 4 + ec2[3]);
    const s2 = ec2.subarray(4 + ec2[3] + 2);
    const dansLaSequence = sequence(Buffer.concat([entier(r2), entier(s2), Buffer.from([0])]));
    expect(verifier(court.essai).sub).toBe('u1');
    expect(() => verifier(avecSignature(court.essai, Buffer.concat([court.octets.subarray(0, 3309), dansLaSequence])))).toThrow(/invalid signature/);
  });

  test('« alg » substitué par ES256, avec la seule partie ECDSA en signature : refusé (ni l’algorithme, ni la clé ne vont)', () => {
    const [, corps] = parties(jeton);
    const entete = b64({ ...lire(parties(jeton)[0]), alg: 'ES256' });
    const forge = `${entete}.${corps}.${Buffer.from(ecdsa).toString('base64url')}`;
    expect(() => verifier(forge)).toThrow(/invalid algorithm/);
    expect(() => verifyJwt(forge, publicJwk, { algorithms: ['ES256', 'ML-DSA-65-ES256'] })).toThrow();
  });

  test('« alg » substitué par ML-DSA-65, avec la seule partie ML-DSA : refusé', () => {
    const [, corps] = parties(jeton);
    const entete = b64({ ...lire(parties(jeton)[0]), alg: 'ML-DSA-65' });
    const forge = `${entete}.${corps}.${Buffer.from(mldsa).toString('base64url')}`;
    expect(() => verifyJwt(forge, publicJwk, { algorithms: ['ML-DSA-65', 'ML-DSA-65-ES256'] })).toThrow();
  });

  test('un jeton composite présenté là où seul ES256 est attendu : refusé', () => {
    expect(() => verifyJwt(jeton, publicJwk, { algorithms: ['ES256'] })).toThrow(/invalid algorithm/);
  });

  test('une révision inconnue du brouillon, ou une révision non acceptée par la configuration : refusé', () => {
    const autreRevision = signJwt({ a: 1 }, privateJwk, { algorithm: 'ML-DSA-65-ES256', header: { pqrev: 'draft-ietf-jose-pq-composite-sigs-99' } });
    expect(() => verifier(autreRevision)).toThrow(/revision/);
    expect(() => verifier(jeton, publicJwk, { compositeRevisions: ['draft-ietf-jose-pq-composite-sigs-99'] })).toThrow(/revision/);
  });

  test('le vecteur ML-DSA-44-ES256 du brouillon est refusé (hors registre)', () => {
    expect(() => verifyJws(COMPOSITE44.jws, sansPrive(COMPOSITE44.jwk), { algorithms: ['ML-DSA-65-ES256'] })).toThrow(/invalid algorithm/);
  });

  test("une clé composite mal formée est refusée : autre alg, ECPrivateKey avec publicKey, parties qui ne vont pas ensemble, point compressé, longueur fausse", () => {
    expect(() => verifier(jeton, { ...publicJwk, alg: 'ML-DSA-44-ES256' })).toThrow();
    const priv = Buffer.from(privateJwk.priv, 'base64url');
    const point = Buffer.from(publicJwk.pub, 'base64url').subarray(1952);
    const ec = crypto.createPrivateKey({ key: { kty: 'EC', crv: 'P-256', d: priv.subarray(39, 71).toString('base64url'), x: point.subarray(1, 33).toString('base64url'), y: point.subarray(33).toString('base64url') }, format: 'jwk' });
    const sec1 = ec.export({ type: 'sec1', format: 'der' });
    expect(sec1.length).toBeGreaterThan(51);
    expect(() => signJwt({ a: 1 }, { ...privateJwk, priv: Buffer.concat([priv.subarray(0, 32), sec1]).toString('base64url') }, { algorithm: 'ML-DSA-65-ES256' })).toThrow();
    // La bonne longueur, mais pas les octets fixes du brouillon (version 0 au lieu de 1) : refusé.
    const versionFausse = Buffer.from(priv);
    versionFausse[32 + 4] = 0x00;
    expect(() => signJwt({ a: 1 }, { ...privateJwk, priv: versionFausse.toString('base64url') }, { algorithm: 'ML-DSA-65-ES256' })).toThrow(/ECPrivateKey/);
    const autre = generateJwtKeyPair('ML-DSA-65-ES256').privateJwk;
    expect(() => signJwt({ a: 1 }, { ...privateJwk, pub: autre.pub }, { algorithm: 'ML-DSA-65-ES256' })).toThrow();
    const pub = Buffer.from(publicJwk.pub, 'base64url');
    const compresse = Buffer.concat([pub.subarray(0, 1952), Buffer.from([0x02 | (pub[pub.length - 1] & 1)]), pub.subarray(1953, 1985)]);
    expect(() => verifier(jeton, { ...publicJwk, pub: compresse.toString('base64url') })).toThrow();
    expect(() => verifier(jeton, { ...publicJwk, pub: Buffer.concat([pub, Buffer.from([0])]).toString('base64url') })).toThrow();
  });

  test('fuzzing : deux mille signatures altérées au hasard ne passent jamais, et ne lèvent qu’une JsonWebTokenError', () => {
    let graine = 7;
    const hasard = (n) => {
      graine = (graine * 1103515245 + 12345) % 2147483648;
      return graine % n;
    };
    for (let i = 0; i < 2000; i += 1) {
      const octets = Buffer.from(signature);
      const genre = hasard(4);
      let altere;
      if (genre === 0) {
        octets[hasard(octets.length)] ^= 1 << hasard(8);
        altere = octets;
      } else if (genre === 1) altere = octets.subarray(0, hasard(octets.length));
      else if (genre === 2) altere = Buffer.concat([octets, Buffer.from([hasard(256)])]);
      else {
        const debut = hasard(octets.length);
        altere = Buffer.concat([octets.subarray(0, debut), octets.subarray(debut + 1 + hasard(8))]);
      }
      let leve;
      try {
        verifier(avecSignature(jeton, altere));
      } catch (erreur) {
        leve = erreur;
      }
      expect(leve && leve.name).toBe('JsonWebTokenError');
    }
  });
});

describe('les jeux de clés : rotation sans coupure, kid toujours exigé', () => {
  const ancienne = generateJwtKeyPair('ML-DSA-65-ES256');
  const nouvelle = generateJwtKeyPair('ML-DSA-65-ES256');
  const classique = crypto.generateKeyPairSync('ec', { namedCurve: 'P-256' });
  const classiqueJwk = { ...classique.publicKey.export({ format: 'jwk' }), alg: 'ES256', kid: 'classique-2026' };
  const jeu = { keys: [nouvelle.publicJwk, ancienne.publicJwk, classiqueJwk] };
  const algorithms = ['ML-DSA-65-ES256', 'ES256'];

  test('chaque clé du jeu ouvre les jetons qu’elle a signés (ancienne, nouvelle, et la classique pendant la transition)', () => {
    expect(verifyJwt(signJwt({ n: 1 }, nouvelle.privateJwk, { algorithm: 'ML-DSA-65-ES256' }), jeu, { algorithms }).n).toBe(1);
    expect(verifyJwt(signJwt({ n: 2 }, ancienne.privateJwk, { algorithm: 'ML-DSA-65-ES256' }), jeu, { algorithms }).n).toBe(2);
    expect(verifyJwt(signJwt({ n: 3 }, classique.privateKey, { algorithm: 'ES256', keyid: 'classique-2026' }), jeu, { algorithms }).n).toBe(3);
  });

  test('un kid inconnu, ou pas de kid du tout, est refusé', () => {
    const inconnue = generateJwtKeyPair('ML-DSA-65-ES256');
    expect(() => verifyJwt(signJwt({ n: 1 }, inconnue.privateJwk, { algorithm: 'ML-DSA-65-ES256' }), jeu, { algorithms })).toThrow(/kid/);
    expect(() => verifyJwt(signJwt({ n: 1 }, classique.privateKey, { algorithm: 'ES256' }), jeu, { algorithms })).toThrow(/kid/);
  });

  test('une clé révoquée est refusée, même encore dans le jeu ; aussi pour une clé seule', () => {
    const jeton = signJwt({ n: 1 }, ancienne.privateJwk, { algorithm: 'ML-DSA-65-ES256' });
    expect(() => verifyJwt(jeton, jeu, { algorithms, revokedKeyIds: [ancienne.publicJwk.kid] })).toThrow(/revoked/);
    expect(() => verifyJwt(jeton, ancienne.publicJwk, { algorithms, revokedKeyIds: [ancienne.publicJwk.kid] })).toThrow(/revoked/);
  });

  test("le kid d'une clé classique avec un en-tête composite (ou l'inverse) : refusé", () => {
    const composite = signJwt({ n: 1 }, nouvelle.privateJwk, { algorithm: 'ML-DSA-65-ES256', keyid: 'classique-2026' });
    expect(() => verifyJwt(composite, jeu, { algorithms })).toThrow();
    const ec = signJwt({ n: 1 }, classique.privateKey, { algorithm: 'ES256', keyid: nouvelle.publicJwk.kid });
    expect(() => verifyJwt(ec, jeu, { algorithms })).toThrow();
  });

  test("l'« alg » écrit dans une clé du jeu limite son usage : une clé RSA marquée RS256 n'ouvre pas un jeton PS256", () => {
    const rsa = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
    const jeuRsa = { keys: [{ ...rsa.publicKey.export({ format: 'jwk' }), alg: 'RS256', kid: 'rsa-1' }] };
    expect(verifyJwt(signJwt({ n: 1 }, rsa.privateKey, { algorithm: 'RS256', keyid: 'rsa-1' }), jeuRsa, { algorithms: ['RS256', 'PS256'] }).n).toBe(1);
    expect(() => verifyJwt(signJwt({ n: 1 }, rsa.privateKey, { algorithm: 'PS256', keyid: 'rsa-1' }), jeuRsa, { algorithms: ['RS256', 'PS256'] })).toThrow(/another algorithm/);
  });

  test('deux clés du jeu avec le même kid : refusé (on ne choisit jamais au hasard)', () => {
    const jeton = signJwt({ n: 1 }, nouvelle.privateJwk, { algorithm: 'ML-DSA-65-ES256' });
    expect(() => verifyJwt(jeton, { keys: [nouvelle.publicJwk, { ...ancienne.publicJwk, kid: nouvelle.publicJwk.kid }] }, { algorithms })).toThrow(/kid/);
  });
});

/** Un openssl 3.5 ou plus récent, qui connaît ML-DSA ; null s'il n'y en a pas (l'essai le dit). */
function trouverOpenssl() {
  const candidats = [process.env.ASTRATRA_OPENSSL, '/opt/homebrew/opt/openssl@3.5/bin/openssl', '/opt/homebrew/opt/openssl@3/bin/openssl', '/opt/homebrew/opt/openssl@4/bin/openssl', '/usr/local/opt/openssl@3/bin/openssl', 'openssl'].filter(Boolean);
  for (const candidat of candidats) {
    try {
      const version = execFileSync(candidat, ['version'], { encoding: 'utf8' });
      const m = /^OpenSSL (\d+)\.(\d+)/.exec(version);
      if (m && (Number(m[1]) > 3 || (Number(m[1]) === 3 && Number(m[2]) >= 5))) return { chemin: candidat, version: version.trim() };
    } catch {
      /* le suivant */
    }
  }
  return null;
}

const openssl = trouverOpenssl();
const avecOpenssl = openssl ? describe : describe.skip;

avecOpenssl(`interopérabilité avec OpenSSL (${openssl ? openssl.version : 'absent'})`, () => {
  const dossier = fs.mkdtempSync(path.join(os.tmpdir(), 'astratra-pq-'));
  const fichier = (nom, contenu) => {
    const chemin = path.join(dossier, nom);
    if (contenu !== undefined) fs.writeFileSync(chemin, contenu);
    return chemin;
  };
  const ossl = (args) => execFileSync(openssl.chemin, args, { encoding: 'utf8', stdio: 'pipe' });
  afterAll(() => fs.rmSync(dossier, { recursive: true, force: true }));

  test('un jeton ML-DSA-65 signé par le pack est vérifié par openssl (entrée signée, contexte vide)', () => {
    const { privateJwk, publicJwk } = generateJwtKeyPair('ML-DSA-65');
    const jeton = signJwt({ sub: 'u1' }, privateJwk, { algorithm: 'ML-DSA-65' });
    const [entete, corps, signature] = parties(jeton);
    fichier('cle-node.pem', crypto.createPublicKey({ key: publicJwk, format: 'jwk' }).export({ type: 'spki', format: 'pem' }));
    fichier('entree-node.txt', `${entete}.${corps}`);
    fichier('signature-node.bin', Buffer.from(signature, 'base64url'));
    expect(ossl(['pkeyutl', '-verify', '-rawin', '-pubin', '-inkey', fichier('cle-node.pem'), '-in', fichier('entree-node.txt'), '-sigfile', fichier('signature-node.bin')])).toMatch(/Signature Verified Successfully/);
  });

  test('une signature ML-DSA-65 faite par openssl est lue par le pack (clé et signature d’openssl dans un jeton)', () => {
    ossl(['genpkey', '-algorithm', 'ML-DSA-65', '-out', fichier('cle-openssl.pem')]);
    ossl(['pkey', '-in', fichier('cle-openssl.pem'), '-pubout', '-out', fichier('publique-openssl.pem')]);
    const entree = `${b64({ alg: 'ML-DSA-65', typ: 'JWT' })}.${b64({ sub: 'openssl' })}`;
    fichier('entree-openssl.txt', entree);
    ossl(['pkeyutl', '-sign', '-rawin', '-inkey', fichier('cle-openssl.pem'), '-in', fichier('entree-openssl.txt'), '-out', fichier('signature-openssl.bin')]);
    const jeton = `${entree}.${fs.readFileSync(fichier('signature-openssl.bin')).toString('base64url')}`;
    expect(verifyJwt(jeton, fs.readFileSync(fichier('publique-openssl.pem'), 'utf8'), { algorithms: ['ML-DSA-65'] }).sub).toBe('openssl');
  });

  test("les deux parties d'un composite signé par le pack sont vérifiées par openssl (ML-DSA avec l'étiquette en contexte, ECDSA en DER sur M′)", () => {
    const { privateJwk, publicJwk } = generateJwtKeyPair('ML-DSA-65-ES256');
    const jeton = signJwt({ sub: 'u1' }, privateJwk, { algorithm: 'ML-DSA-65-ES256' });
    const [entete, corps, signature] = parties(jeton);
    const octets = Buffer.from(signature, 'base64url');
    const pub = Buffer.from(publicJwk.pub, 'base64url');
    const mldsa = crypto.createPublicKey({ key: { kty: 'AKP', alg: 'ML-DSA-65', pub: pub.subarray(0, 1952).toString('base64url') }, format: 'jwk' });
    const point = pub.subarray(1952);
    const ecdsa = crypto.createPublicKey({ key: { kty: 'EC', crv: 'P-256', x: point.subarray(1, 33).toString('base64url'), y: point.subarray(33).toString('base64url') }, format: 'jwk' });
    fichier('composite-mldsa.pem', mldsa.export({ type: 'spki', format: 'pem' }));
    fichier('composite-ecdsa.pem', ecdsa.export({ type: 'spki', format: 'pem' }));
    fichier('m-prime.bin', Buffer.concat([PREFIX, LABEL, Buffer.from([0]), crypto.createHash('sha512').update(`${entete}.${corps}`).digest()]));
    fichier('composite-mldsa.bin', octets.subarray(0, 3309));
    fichier('composite-ecdsa.bin', octets.subarray(3309));
    expect(ossl(['pkeyutl', '-verify', '-rawin', '-pubin', '-inkey', fichier('composite-mldsa.pem'), '-in', fichier('m-prime.bin'), '-sigfile', fichier('composite-mldsa.bin'), '-pkeyopt', `hexcontext-string:${LABEL.toString('hex')}`])).toMatch(/Signature Verified Successfully/);
    expect(ossl(['dgst', '-sha256', '-verify', fichier('composite-ecdsa.pem'), '-signature', fichier('composite-ecdsa.bin'), fichier('m-prime.bin')])).toMatch(/Verified OK/);
  });

  test("un composite dont openssl a fait les deux parties (ses propres clés) est lu par le pack", () => {
    ossl(['genpkey', '-algorithm', 'ML-DSA-65', '-out', fichier('c-mldsa.pem')]);
    ossl(['genpkey', '-algorithm', 'EC', '-pkeyopt', 'ec_paramgen_curve:P-256', '-out', fichier('c-ecdsa.pem')]);
    const mldsa = crypto.createPrivateKey(fs.readFileSync(fichier('c-mldsa.pem')));
    const ecdsa = crypto.createPrivateKey(fs.readFileSync(fichier('c-ecdsa.pem')));
    const pubJwkM = crypto.createPublicKey(mldsa).export({ format: 'jwk' });
    const pubJwkE = crypto.createPublicKey(ecdsa).export({ format: 'jwk' });
    const pub = Buffer.concat([Buffer.from(pubJwkM.pub, 'base64url'), Buffer.from([4]), Buffer.from(pubJwkE.x, 'base64url'), Buffer.from(pubJwkE.y, 'base64url')]);
    const publicJwk = { kty: 'AKP', alg: 'ML-DSA-65-ES256', pub: pub.toString('base64url') };
    publicJwk.kid = jwkThumbprint(publicJwk);
    const entree = `${b64({ alg: 'ML-DSA-65-ES256', typ: 'JWT', kid: publicJwk.kid })}.${b64({ sub: 'openssl' })}`;
    fichier('c-m-prime.bin', Buffer.concat([PREFIX, LABEL, Buffer.from([0]), crypto.createHash('sha512').update(entree).digest()]));
    ossl(['pkeyutl', '-sign', '-rawin', '-inkey', fichier('c-mldsa.pem'), '-in', fichier('c-m-prime.bin'), '-pkeyopt', `hexcontext-string:${LABEL.toString('hex')}`, '-out', fichier('c-mldsa.bin')]);
    ossl(['dgst', '-sha256', '-sign', fichier('c-ecdsa.pem'), '-out', fichier('c-ecdsa.bin'), fichier('c-m-prime.bin')]);
    const signature = Buffer.concat([fs.readFileSync(fichier('c-mldsa.bin')), fs.readFileSync(fichier('c-ecdsa.bin'))]);
    expect(verifyJwt(`${entree}.${signature.toString('base64url')}`, publicJwk, { algorithms: ['ML-DSA-65-ES256'] }).sub).toBe('openssl');
  });
});

describe('ES256 avec les clés JWK de generateJwtKeyPair (correctif 1.16.1)', () => {
  /* En 1.16.0, signJwt refusait la clé privée ES256 que rend generateJwtKeyPair('ES256') (« the key cannot be read for
     ES256 ») : une JWK n'était lue que pour la vérification, ML-DSA-65 et le composite. */
  const { privateJwk, publicJwk } = generateJwtKeyPair('ES256');

  test('signJwt signe avec la clé privée JWK ; verifyJwt lit avec la publique, en objet, en texte ou dans un jeu de clés', () => {
    const jeton = signJwt({ sub: 'u1' }, privateJwk, { algorithm: 'ES256', expiresIn: 60 });
    const entete = JSON.parse(Buffer.from(jeton.split('.')[0], 'base64url').toString());
    expect(entete).toEqual({ alg: 'ES256', typ: 'JWT', kid: privateJwk.kid });
    expect(verifyJwt(jeton, publicJwk, { algorithms: ['ES256'] }).sub).toBe('u1');
    expect(verifyJwt(jeton, JSON.stringify(publicJwk), { algorithms: ['ES256'] }).sub).toBe('u1');
    expect(verifyJwt(jeton, { keys: [publicJwk] }, { algorithms: ['ES256'] }).sub).toBe('u1');
    // La même clé en PEM vérifie aussi : c'est bien une signature ES256 ordinaire.
    const pem = crypto.createPublicKey({ key: publicJwk, format: 'jwk' }).export({ type: 'spki', format: 'pem' });
    expect(verifyJwt(jeton, pem, { algorithms: ['ES256'] }).sub).toBe('u1');
    expect(verifyJwt(signJwt({ sub: 'u2' }, JSON.stringify(privateJwk), { algorithm: 'ES256' }), publicJwk, { algorithms: ['ES256'] }).sub).toBe('u2');
  });

  test("une clé privée JWK d'une autre clé ne vérifie pas ; une clé publique JWK ne signe pas", () => {
    const jeton = signJwt({ sub: 'u1' }, privateJwk, { algorithm: 'ES256' });
    const autre = generateJwtKeyPair('ES256');
    expect(() => verifyJwt(jeton, { ...autre.publicJwk, kid: undefined }, { algorithms: ['ES256'] })).toThrow('invalid signature');
    expect(() => signJwt({ sub: 'u1' }, publicJwk, { algorithm: 'ES256' })).toThrow('a private key is needed to sign with ES256');
  });

  test("une clé JWK écrite pour un autre algorithme est refusée, jamais lue pour celui qu'on demande", () => {
    expect(() => signJwt({ sub: 'u1' }, privateJwk, { algorithm: 'ES384' })).toThrow('this JWK is for ES256, not ES384');
    expect(() => signJwt({ sub: 'u1' }, privateJwk, { algorithm: 'RS256' })).toThrow('this JWK is for ES256, not RS256');
    const sansAlg = { ...privateJwk };
    delete sansAlg.alg;
    expect(() => signJwt({ sub: 'u1' }, sansAlg, { algorithm: 'ES384' })).toThrow('"alg" parameter "ES384" requires curve "secp384r1"');
    expect(() => signJwt({ sub: 'u1' }, privateJwk, { algorithm: 'HS256' })).toThrow();
    // La partie privée d'une autre clé avec la partie publique de celle-ci : refusée par le pack, ou par Node (24.24 et plus) dès la lecture.
    expect(() => signJwt({ sub: 'u1' }, { ...privateJwk, d: generateJwtKeyPair('ES256').privateJwk.d }, { algorithm: 'ES256' })).toThrow(/do not match|cannot be read/);
    expect(() => signJwt({ sub: 'u1' }, { ...privateJwk, d: 'abc' }, { algorithm: 'ES256' })).toThrow(/cannot be read|do not match/);
    expect(() => signJwt({ sub: 'u1' }, { ...privateJwk, d: undefined, kty: 'EC' }, { algorithm: 'ES256' })).toThrow('a private key is needed to sign with ES256');
    // Une clé RSA en JWK aussi (RS256), et une partie privée d'une autre clé RSA refusée.
    const rsa = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 }).privateKey.export({ format: 'jwk' });
    const autreRsa = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 }).privateKey.export({ format: 'jwk' });
    expect(verifyJwt(signJwt({ sub: 'r' }, rsa, { algorithm: 'RS256' }), { kty: 'RSA', n: rsa.n, e: rsa.e }, { algorithms: ['RS256'] }).sub).toBe('r');
    expect(() => signJwt({ sub: 'r' }, { ...autreRsa, n: rsa.n }, { algorithm: 'RS256' })).toThrow(/do not match|cannot be read/);
  });
});
