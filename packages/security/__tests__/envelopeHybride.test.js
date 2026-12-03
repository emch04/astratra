const crypto = require('crypto');
const { createEnvelope, envelopeKeyIdOf, ENVELOPE_ALGORITHMS } = require('../src');

/*
 * L'enveloppe hybride (PQ2) : ES256 et ML-DSA-65, deux signatures, toutes deux exigées, sur la même entrée étiquetée
 * (« astratra-envelope\0<usage>\0<en-tête>.<corps> »). L'en-tête signé dit les deux algorithmes et les deux clés.
 * Aucune rétrogradation (plan, § 10 A) : en hybride, une enveloppe à qui l'on a retiré la signature ML-DSA est refusée,
 * même si elle ressemble à une enveloppe classique valide ; en transition, une enveloppe classique n'est lue qu'avec une
 * clé marquée « ancienne », jamais avec une clé d'un service déjà hybride, et seulement avant la date de fin.
 */

const ec = () => crypto.generateKeyPairSync('ec', { namedCurve: 'P-256', privateKeyEncoding: { type: 'pkcs8', format: 'pem' }, publicKeyEncoding: { type: 'spki', format: 'pem' } });
const ml = () => crypto.generateKeyPairSync('ml-dsa-65', { privateKeyEncoding: { type: 'pkcs8', format: 'pem' }, publicKeyEncoding: { type: 'spki', format: 'pem' } });
const b64 = (valeur) => Buffer.from(JSON.stringify(valeur)).toString('base64url');
const lire = (partie) => JSON.parse(Buffer.from(partie, 'base64url').toString('utf8'));

const A = ec();
const AM = ml();
const B = ec();
const BM = ml();
const ALGS = ['ES256', 'ML-DSA-65'];

const hybride = (en = {}) => createEnvelope({
  usage: 'service',
  policy: 'hybride',
  algorithms: ALGS,
  signingKeys: { ES256: A.privateKey, 'ML-DSA-65': AM.privateKey },
  verificationKeys: [{ alg: 'ES256', key: A.publicKey }, { alg: 'ML-DSA-65', key: AM.publicKey }],
  ...en,
});

describe("l'enveloppe hybride : le format", () => {
  test('ML-DSA-65 est au registre, de la famille post-quantique', () => {
    expect(ENVELOPE_ALGORITHMS['ML-DSA-65']).toEqual(expect.objectContaining({ family: 'post-quantique', signatureLength: 3309 }));
    expect(Object.keys(ENVELOPE_ALGORITHMS).sort()).toEqual(['ES256', 'ML-DSA-65']);
  });

  test("en-tête (deux algorithmes, deux clés), corps, une signature ES256 puis une ML-DSA-65 de 3 309 octets, sur l'entrée étiquetée", () => {
    const scelle = hybride().seal('{"de":"catalogue"}');
    const [entete, corps, s1, s2, ...reste] = scelle.split('.');
    expect(reste).toEqual([]);
    expect(lire(entete)).toEqual({ v: 1, u: 'service', alg: ALGS, kid: [envelopeKeyIdOf(A.publicKey), envelopeKeyIdOf(AM.publicKey)] });
    const entree = Buffer.from(`astratra-envelope\0service\0${entete}.${corps}`, 'utf8');
    expect(crypto.verify('sha256', entree, { key: A.publicKey, dsaEncoding: 'ieee-p1363' }, Buffer.from(s1, 'base64url'))).toBe(true);
    expect(Buffer.from(s2, 'base64url')).toHaveLength(3309);
    expect(crypto.verify(null, entree, AM.publicKey, Buffer.from(s2, 'base64url'))).toBe(true);
    const ouvert = hybride().open(scelle);
    expect(ouvert.valid).toBe(true);
    expect(ouvert.body.toString()).toBe('{"de":"catalogue"}');
  });

  test("hybride demande les deux familles ; classique refuse ML-DSA ; une clé d'un autre type que son algorithme est refusée", () => {
    expect(() => createEnvelope({ usage: 'service', policy: 'hybride', algorithms: ['ES256'], verificationKeys: [] })).toThrow(/post-quantum/);
    expect(() => createEnvelope({ usage: 'service', policy: 'hybride', algorithms: ['ML-DSA-65'], verificationKeys: [] })).toThrow(/classical/);
    expect(() => createEnvelope({ usage: 'service', policy: 'classique', algorithms: ALGS, verificationKeys: [] })).toThrow(/hybride/);
    expect(() => hybride({ verificationKeys: [{ alg: 'ML-DSA-65', key: A.publicKey }] })).toThrow(/ML-DSA-65/);
    expect(() => hybride({ verificationKeys: [{ alg: 'ES256', key: AM.publicKey }] })).toThrow(/ES256/);
    expect(() => hybride({ signingKeys: { ES256: A.privateKey } })).toThrow(/ML-DSA-65/);
  });
});

describe("l'enveloppe hybride : les attaques", () => {
  const env = hybride();
  const scelle = env.seal('{"de":"commandes","quoi":"payer"}');
  const [entete, corps, s1, s2] = scelle.split('.');

  test('la signature ML-DSA retirée : refusé (on ne garde jamais une partie des signatures)', () => {
    expect(env.open([entete, corps, s1].join('.')).valid).toBe(false);
  });

  test("la signature ML-DSA retirée et l'en-tête réécrit en classique (ES256 seul) : refusé, même si la signature ES256 de ce nouvel en-tête serait juste", () => {
    const enteteClassique = b64({ v: 1, u: 'service', alg: ['ES256'], kid: [envelopeKeyIdOf(A.publicKey)] });
    const signature = crypto.sign('sha256', Buffer.from(`astratra-envelope\0service\0${enteteClassique}.${corps}`), { key: A.privateKey, dsaEncoding: 'ieee-p1363' }).toString('base64url');
    expect(env.open([enteteClassique, corps, signature].join('.'))).toEqual({ valid: false, reason: 'malformed' });
    // Même avec la clé marquée « ancienne » : la politique hybride ne lit jamais le format classique.
    expect(hybride({ verificationKeys: [{ alg: 'ES256', key: A.publicKey, legacy: true }, { alg: 'ML-DSA-65', key: AM.publicKey }] }).open([enteteClassique, corps, signature].join('.')).valid).toBe(false);
  });

  test('la signature ML-DSA fausse, la classique juste : refusé ; et l’inverse', () => {
    const faux = Buffer.from(s2, 'base64url');
    faux[10] ^= 1;
    expect(env.open([entete, corps, s1, faux.toString('base64url')].join('.'))).toEqual({ valid: false, reason: 'bad-signature' });
    const fauxEc = Buffer.from(s1, 'base64url');
    fauxEc[10] ^= 1;
    expect(env.open([entete, corps, fauxEc.toString('base64url'), s2].join('.'))).toEqual({ valid: false, reason: 'bad-signature' });
  });

  test("la signature ML-DSA remplacée par celle d'une autre clé (en-tête recopié) : refusé", () => {
    const autre = hybride({ signingKeys: { ES256: A.privateKey, 'ML-DSA-65': BM.privateKey }, verificationKeys: [{ alg: 'ES256', key: A.publicKey }, { alg: 'ML-DSA-65', key: BM.publicKey }] });
    const s2Autre = autre.seal('{"de":"commandes","quoi":"payer"}').split('.')[3];
    expect(env.open([entete, corps, s1, s2Autre].join('.')).valid).toBe(false);
  });

  test('les deux signatures échangées, « alg » dans un autre ordre, ou un algorithme hors registre : refusés', () => {
    expect(env.open([entete, corps, s2, s1].join('.')).valid).toBe(false);
    const inverse = b64({ ...lire(entete), alg: ['ML-DSA-65', 'ES256'], kid: lire(entete).kid.slice().reverse() });
    expect(env.open([inverse, corps, s2, s1].join('.'))).toEqual({ valid: false, reason: 'algorithm' });
    const autreAlg = b64({ ...lire(entete), alg: ['ES256', 'ML-DSA-87'] });
    expect(env.open([autreAlg, corps, s1, s2].join('.'))).toEqual({ valid: false, reason: 'algorithm' });
  });

  test('la clé ML-DSA révoquée, ou inconnue : refusé', () => {
    expect(hybride({ signingKeys: undefined, revokedKeyIds: [envelopeKeyIdOf(AM.publicKey)] }).open(scelle)).toEqual({ valid: false, reason: 'key-revoked' });
    expect(hybride({ verificationKeys: [{ alg: 'ES256', key: A.publicKey }, { alg: 'ML-DSA-65', key: BM.publicKey }] }).open(scelle)).toEqual({ valid: false, reason: 'key-unknown' });
  });

  test("une signature ML-DSA d'un autre usage (séparation des domaines) : refusé", () => {
    const jeton = hybride({ usage: 'jeton' });
    const [, , , s2Jeton] = jeton.seal('{"de":"commandes","quoi":"payer"}').split('.');
    expect(env.open([entete, corps, s1, s2Jeton].join('.')).valid).toBe(false);
  });

  test('fuzzing : deux mille enveloppes hybrides altérées au hasard ne passent jamais, et ne lèvent jamais', () => {
    let graine = 11;
    const hasard = (n) => {
      graine = (graine * 1103515245 + 12345) % 2147483648;
      return graine % n;
    };
    const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_.';
    for (let i = 0; i < 2000; i += 1) {
      const lettres = scelle.split('');
      const genre = hasard(3);
      if (genre === 0) lettres[hasard(lettres.length)] = alphabet[hasard(alphabet.length)];
      else if (genre === 1) lettres.splice(hasard(lettres.length), 1 + hasard(20));
      else lettres.splice(hasard(lettres.length), 0, alphabet[hasard(alphabet.length)]);
      const altere = lettres.join('');
      if (altere === scelle) continue;
      let verdict;
      expect(() => (verdict = env.open(altere))).not.toThrow();
      expect(verdict.valid).toBe(false);
    }
  });
});

describe("la transition vers l'hybride : aucune rétrogradation", () => {
  // Le service « B » n'est pas encore à jour : il signe en classique (ES256 seul). Sa clé est marquée « ancienne ».
  const classiqueDeB = createEnvelope({ usage: 'service', policy: 'classique', algorithms: ['ES256'], signingKeys: { ES256: B.privateKey }, verificationKeys: [{ alg: 'ES256', key: B.publicKey }] });
  const transition = (en = {}) => hybride({
    policy: 'transition',
    transitionUntil: '2099-01-01',
    verificationKeys: [
      { alg: 'ES256', key: A.publicKey },
      { alg: 'ML-DSA-65', key: AM.publicKey },
      { alg: 'ES256', key: B.publicKey, legacy: true },
    ],
    ...en,
  });

  test("en transition, l'enveloppe écrite est hybride, et une enveloppe hybride se lit", () => {
    const env = transition();
    const scelle = env.seal('x');
    expect(scelle.split('.')).toHaveLength(4);
    expect(env.open(scelle).valid).toBe(true);
  });

  test("une enveloppe classique d'un service pas encore à jour (clé « ancienne ») se lit, avant la date de fin seulement", () => {
    const venue = classiqueDeB.seal('de B');
    const ouvert = transition().open(venue);
    expect(ouvert).toEqual(expect.objectContaining({ valid: true, classical: true }));
    expect(ouvert.body.toString()).toBe('de B');
    expect(transition({ transitionUntil: '2001-01-01' }).open(venue).valid).toBe(false);
    expect(transition({ now: () => Date.parse('2099-01-02') }).open(venue).valid).toBe(false);
  });

  test("une enveloppe classique signée par la clé d'un service déjà hybride (pas « ancienne ») : refusée, même en transition", () => {
    const classiqueDeA = createEnvelope({ usage: 'service', policy: 'classique', algorithms: ['ES256'], signingKeys: { ES256: A.privateKey }, verificationKeys: [{ alg: 'ES256', key: A.publicKey }] });
    expect(transition().open(classiqueDeA.seal('x')).valid).toBe(false);
    // Et l'hybride retiré de sa signature ML-DSA, de même.
    const [e, c, s1] = transition().seal('x').split('.');
    expect(transition().open([e, c, s1].join('.')).valid).toBe(false);
  });

  test('une clé « ancienne » révoquée : son enveloppe classique est refusée', () => {
    expect(transition({ revokedKeyIds: [envelopeKeyIdOf(B.publicKey)] }).open(classiqueDeB.seal('x')).valid).toBe(false);
  });

  test('en transition, sealClassical écrit aussi le format classique, pour un service pas encore à jour ; hors transition, il n’existe pas', () => {
    const env = transition();
    const classique = env.sealClassical('pour B');
    expect(lire(classique.split('.')[0]).alg).toEqual(['ES256']);
    const chezB = createEnvelope({ usage: 'service', policy: 'classique', algorithms: ['ES256'], verificationKeys: [{ alg: 'ES256', key: A.publicKey }] });
    expect(chezB.open(classique).body.toString()).toBe('pour B');
    expect(hybride().sealClassical).toBeUndefined();
    expect(transition({ now: () => Date.parse('2099-01-02') }).sealClassical).toBeUndefined();
  });
});
