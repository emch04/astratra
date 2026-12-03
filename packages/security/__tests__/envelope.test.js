const crypto = require('crypto');
const { createEnvelope, envelopeKeyIdOf, ENVELOPE_ALGORITHMS } = require('../src');

/*
 * L'enveloppe signée : en-tête (version, usage, algorithmes, identifiants des clés), corps, puis une signature par
 * algorithme, dans l'ordre de l'en-tête. Ce qu'on accepte vient seulement de la configuration de confiance (usage,
 * algorithmes, clés, politique), jamais de l'en-tête reçu.
 */

const paire = () => crypto.generateKeyPairSync('ec', { namedCurve: 'P-256', privateKeyEncoding: { type: 'pkcs8', format: 'pem' }, publicKeyEncoding: { type: 'spki', format: 'pem' } });
const b64 = (valeur) => Buffer.from(JSON.stringify(valeur)).toString('base64url');
const lire = (partie) => JSON.parse(Buffer.from(partie, 'base64url').toString('utf8'));

const A = paire();
const B = paire();

const reglages = (en = {}) => ({
  usage: 'service',
  policy: 'classique',
  algorithms: ['ES256'],
  signingKeys: { ES256: A.privateKey },
  verificationKeys: [{ alg: 'ES256', key: A.publicKey }],
  ...en,
});

describe("l'enveloppe : le format", () => {
  test('en-tête signé (v, u, alg, kid), corps, une signature par algorithme', () => {
    const env = createEnvelope(reglages());
    const scelle = env.seal('{"de":"catalogue"}');
    const [entete, corps, signature, ...reste] = scelle.split('.');
    expect(reste).toEqual([]);
    expect(lire(entete)).toEqual({ v: 1, u: 'service', alg: ['ES256'], kid: [envelopeKeyIdOf(A.publicKey)] });
    expect(Buffer.from(corps, 'base64url').toString()).toBe('{"de":"catalogue"}');
    expect(Buffer.from(signature, 'base64url')).toHaveLength(64);
    const ouvert = env.open(scelle);
    expect(ouvert.valid).toBe(true);
    expect(ouvert.body.toString()).toBe('{"de":"catalogue"}');
    expect(ouvert.keyIds).toEqual([envelopeKeyIdOf(A.publicKey)]);
  });

  test("l'identifiant d'une clé est l'empreinte SHA-256 tronquée de sa clé publique, la même depuis la privée", () => {
    const attendu = crypto.createHash('sha256').update(crypto.createPublicKey(A.publicKey).export({ type: 'spki', format: 'der' })).digest('base64url').slice(0, 16);
    expect(envelopeKeyIdOf(A.publicKey)).toBe(attendu);
    expect(envelopeKeyIdOf(crypto.createPrivateKey(A.privateKey))).toBe(attendu);
  });

  test('le registre des algorithmes est fermé : un algorithme hors registre est refusé à la création', () => {
    expect(Object.keys(ENVELOPE_ALGORITHMS)).toEqual(['ES256', 'ML-DSA-65']);
    expect(() => createEnvelope(reglages({ algorithms: ['HS256'] }))).toThrow(/not in the registry/);
    expect(() => createEnvelope(reglages({ algorithms: ['none'] }))).toThrow(/not in the registry/);
    expect(() => createEnvelope(reglages({ algorithms: [] }))).toThrow(/at least one/);
    expect(() => createEnvelope(reglages({ algorithms: ['ES256', 'ES256'] }))).toThrow(/twice/);
  });

  test('la politique hybride demande un algorithme post-quantique : sans lui, la création est refusée', () => {
    expect(() => createEnvelope(reglages({ policy: 'hybride' }))).toThrow(/post-quantum/);
    expect(() => createEnvelope(reglages({ policy: 'mixte' }))).toThrow(/policy/);
  });

  test('la politique transition demande une date de fin', () => {
    expect(() => createEnvelope(reglages({ policy: 'transition' }))).toThrow(/transitionUntil/);
    expect(() => createEnvelope(reglages({ policy: 'transition', transitionUntil: 'demain' }))).toThrow(/transitionUntil/);
    expect(createEnvelope(reglages({ policy: 'transition', transitionUntil: '2027-03-01' })).policy).toBe('transition');
  });

  test("l'usage est une étiquette simple, et une clé d'un autre type que l'algorithme est refusée", () => {
    expect(() => createEnvelope(reglages({ usage: 'Service Interne' }))).toThrow(/usage/);
    expect(() => createEnvelope(reglages({ usage: undefined }))).toThrow(/usage/);
    // La clé de signature doit avoir sa clé publique dans la liste, sinon personne ne pourrait vérifier.
    expect(() => createEnvelope(reglages({ signingKeys: { ES256: B.privateKey } }))).not.toThrow();
    // Une clé d'un autre type que l'algorithme est refusée.
    const rsa = crypto.generateKeyPairSync('rsa', { modulusLength: 2048, publicKeyEncoding: { type: 'spki', format: 'pem' } });
    expect(() => createEnvelope(reglages({ verificationKeys: [{ alg: 'ES256', key: rsa.publicKey }] }))).toThrow(/P-256/);
  });
});

describe("l'enveloppe : essais d'attaque", () => {
  const env = createEnvelope(reglages({ verificationKeys: [{ alg: 'ES256', key: A.publicKey }, { alg: 'ES256', key: B.publicKey }] }));
  const scelle = env.seal('corps');
  const [entete, corps, signature] = scelle.split('.');

  test('un corps changé est refusé', () => {
    expect(env.open([entete, Buffer.from('autre').toString('base64url'), signature].join('.'))).toEqual({ valid: false, reason: 'bad-signature' });
  });

  test("« alg » changé est refusé, même s'il reste un nom connu", () => {
    for (const alg of [['ES384'], ['HS256'], ['none'], [], ['ES256', 'ES256'], 'ES256']) {
      const faux = b64({ ...lire(entete), alg });
      expect(env.open([faux, corps, signature].join('.')).valid).toBe(false);
    }
    expect(env.open([b64({ ...lire(entete), alg: ['ES384'] }), corps, signature].join('.')).reason).toBe('algorithm');
  });

  test('« kid » inconnu est refusé', () => {
    const faux = b64({ ...lire(entete), kid: ['AAAAAAAAAAAAAAAA'] });
    expect(env.open([faux, corps, signature].join('.'))).toEqual({ valid: false, reason: 'key-unknown' });
    // Une clé connue, mais pas celle qui a signé : la signature ne tient pas.
    const autre = b64({ ...lire(entete), kid: [envelopeKeyIdOf(B.publicKey)] });
    expect(env.open([autre, corps, signature].join('.'))).toEqual({ valid: false, reason: 'bad-signature' });
  });

  test("une clé révoquée est refusée, même encore listée", () => {
    const revoque = createEnvelope(reglages({ revokedKeyIds: [envelopeKeyIdOf(A.publicKey)], signingKeys: undefined }));
    expect(revoque.open(scelle)).toEqual({ valid: false, reason: 'key-revoked' });
    expect(() => createEnvelope(reglages({ revokedKeyIds: [envelopeKeyIdOf(A.publicKey)] }))).toThrow(/revoked/);
  });

  test('un en-tête tronqué, ou des parties manquantes, sont refusés', () => {
    for (const faux of [
      [entete.slice(0, 10), corps, signature].join('.'),
      [entete.slice(0, -1), corps, signature].join('.'),
      [entete, corps].join('.'),
      entete,
      '',
      [entete, corps, signature, signature].join('.'),
      [entete, corps, ''].join('.'),
      ['', corps, signature].join('.'),
      [entete + '=', corps, signature].join('.'),
      [entete, corps, signature.slice(0, 40)].join('.'),
    ]) {
      expect(env.open(faux).valid).toBe(false);
    }
  });

  test('une version abaissée ou inconnue est refusée', () => {
    for (const v of [0, 2, '1', null]) {
      const faux = b64({ ...lire(entete), v });
      expect(env.open([faux, corps, signature].join('.')).valid).toBe(false);
    }
    expect(env.open([b64({ ...lire(entete), v: 0 }), corps, signature].join('.')).reason).toBe('version');
  });

  test("un autre usage est refusé : une enveloppe d'un usage ne vaut pas pour un autre (séparation des domaines)", () => {
    const jetons = createEnvelope(reglages({ usage: 'jeton' }));
    const pourJeton = jetons.seal('corps');
    expect(env.open(pourJeton)).toEqual({ valid: false, reason: 'usage' });
    // Même en réécrivant l'usage dans l'en-tête, la signature porte l'étiquette de l'usage d'origine.
    const [e, c, s] = pourJeton.split('.');
    expect(env.open([b64({ ...lire(e), u: 'service' }), c, s].join('.'))).toEqual({ valid: false, reason: 'bad-signature' });
  });

  test("des champs en plus dans l'en-tête sont refusés (rien de ce qui n'est pas compris n'est accepté)", () => {
    expect(env.open([b64({ ...lire(entete), crit: ['exp'] }), corps, signature].join('.')).reason).toBe('malformed');
    expect(env.open([b64({ ...lire(entete), policy: 'classique' }), corps, signature].join('.')).reason).toBe('malformed');
  });

  test('une signature retirée est refusée : on ne garde jamais une partie des signatures', () => {
    expect(env.open([entete, corps].join('.')).valid).toBe(false);
    expect(env.open([b64({ ...lire(entete), alg: [], kid: [] }), corps].join('.')).valid).toBe(false);
  });

  test('une enveloppe trop longue est refusée avant toute lecture', () => {
    const court = createEnvelope(reglages({ maxLength: 200 }));
    expect(court.open(court.seal('x'.repeat(300)))).toEqual({ valid: false, reason: 'too-long' });
  });

  test('fuzzing : dix mille enveloppes altérées au hasard ne passent jamais, et ne lèvent jamais', () => {
    let graine = 11;
    const hasard = (n) => {
      graine = (graine * 1103515245 + 12345) % 2147483648;
      return graine % n;
    };
    const alphabet = 'eyJ0.AZaz09_-=+/!{}"é\u0000';
    for (let i = 0; i < 10000; i++) {
      const lettres = scelle.split('');
      const changements = 1 + hasard(4);
      for (let j = 0; j < changements; j++) {
        const genre = hasard(3);
        const pos = hasard(lettres.length + 1);
        if (genre === 0) lettres.splice(pos, 1);
        else if (genre === 1) lettres.splice(pos, 0, alphabet[hasard(alphabet.length)]);
        else lettres[Math.min(pos, lettres.length - 1)] = alphabet[hasard(alphabet.length)];
      }
      const essai = lettres.join('');
      if (essai === scelle) continue;
      const verdict = env.open(essai);
      expect(verdict.valid).toBe(false);
    }
    // Des valeurs d'un autre type.
    for (const autre of [null, undefined, 42, {}, [], Buffer.from(scelle)]) expect(env.open(autre).valid).toBe(false);
  });
});

describe("l'enveloppe : rotation et transition", () => {
  test('rotation sans coupure : la nouvelle clé signe, la vérification connaît les deux', () => {
    const avant = createEnvelope(reglages()).seal('avant');
    const pendant = createEnvelope(reglages({ signingKeys: { ES256: B.privateKey }, verificationKeys: [{ alg: 'ES256', key: B.publicKey }, { alg: 'ES256', key: A.publicKey }] }));
    expect(pendant.open(avant).valid).toBe(true);
    const apres = pendant.seal('après');
    expect(lire(apres.split('.')[0]).kid).toEqual([envelopeKeyIdOf(B.publicKey)]);
    expect(createEnvelope(reglages({ signingKeys: undefined, verificationKeys: [{ alg: 'ES256', key: B.publicKey }] })).open(apres).valid).toBe(true);
    // L'ancienne clé retirée : ce qu'elle signait est refusé.
    expect(createEnvelope(reglages({ signingKeys: undefined, verificationKeys: [{ alg: 'ES256', key: B.publicKey }] })).open(avant)).toEqual({ valid: false, reason: 'key-unknown' });
  });

  test("l'ancien format n'est lu qu'en transition, avant la date de fin, et seulement avec les clés marquées « anciennes »", () => {
    let maintenant = Date.parse('2027-01-01T00:00:00Z');
    const now = () => maintenant;
    const cles = [{ alg: 'ES256', key: A.publicKey, legacy: true }, { alg: 'ES256', key: B.publicKey }];
    const transition = createEnvelope(reglages({ policy: 'transition', transitionUntil: '2027-03-01T00:00:00Z', verificationKeys: cles, now }));
    expect(transition.legacyKeys().map((k) => k.id)).toEqual([envelopeKeyIdOf(A.publicKey)]);
    expect(transition.legacyKeys()[0].key.type).toBe('public');
    maintenant = Date.parse('2027-03-01T00:00:01Z');
    expect(transition.legacyKeys()).toEqual([]);
    expect(createEnvelope(reglages({ verificationKeys: cles })).legacyKeys()).toEqual([]);
  });

  test("en transition, le nouveau format reste exigé pour tout ce qui en a la forme : l'en-tête ne peut pas demander l'ancien", () => {
    const transition = createEnvelope(reglages({ policy: 'transition', transitionUntil: '2099-01-01', verificationKeys: [{ alg: 'ES256', key: A.publicKey, legacy: true }] }));
    const [entete, corps, signature] = transition.seal('x').split('.');
    expect(transition.open([b64({ ...lire(entete), v: 0 }), corps, signature].join('.')).valid).toBe(false);
    expect(transition.open([b64({ ...lire(entete), alg: ['legacy'] }), corps, signature].join('.')).valid).toBe(false);
  });
});

describe("l'enveloppe : un vecteur fixe, lu par Humalis et par ce paquet", () => {
  // Signé une fois (ECDSA est tiré au hasard) : le format est figé, et le même vecteur est vérifié côté Humalis.
  const VECTEUR = require('./fixtures/envelope-v1.json');
  test('le vecteur se vérifie, et son corps est celui attendu', () => {
    const env = createEnvelope({ usage: VECTEUR.usage, policy: 'classique', algorithms: ['ES256'], verificationKeys: [{ alg: 'ES256', key: VECTEUR.publicKey }] });
    const ouvert = env.open(VECTEUR.envelope);
    expect(ouvert.valid).toBe(true);
    expect(ouvert.body.toString('utf8')).toBe(VECTEUR.body);
  });
});
