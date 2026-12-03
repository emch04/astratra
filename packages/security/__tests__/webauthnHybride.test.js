const crypto = require('crypto');
const { createWebauthnService, createMemoryWebauthnStore, WEBAUTHN_PQ_EXTENSION, WEBAUTHN_PQ_ALGORITHMS } = require('../src');

/*
 * Les clés d'accès hybrides (post-quantique) : une clé WebAuthn ordinaire (ES256, vérifiée par SimpleWebAuthn, sans
 * simulacre ici) et, à côté, une clé ML-DSA-65 que l'appareil présente dans l'extension « astratraPq ». La seconde
 * signe les mêmes octets que l'authentificateur (authenticatorData || SHA-256(clientDataJSON)), avec un contexte
 * ML-DSA propre à la connexion ; à l'enregistrement, elle signe l'objet d'attestation et l'empreinte de clientDataJSON
 * (sa possession, liée à cette clé et à ce défi). Une clé enregistrée hybride exige toujours les deux signatures.
 */

const ORIGINE = 'http://localhost:5173';
const RP = 'localhost';
const requete = { headers: { origin: ORIGINE } };
const sha256 = (donnees) => crypto.createHash('sha256').update(donnees).digest();
const b64 = (octets) => Buffer.from(octets).toString('base64url');
const CONTEXTE_CREATION = Buffer.from('astratra-webauthn-pq-v1 create');
const CONTEXTE_CONNEXION = Buffer.from('astratra-webauthn-pq-v1 get');

function cbor(valeur) {
  const tete = (majeur, n) => (n < 24 ? Buffer.from([(majeur << 5) | n]) : n < 0x100 ? Buffer.from([(majeur << 5) | 24, n]) : Buffer.from([(majeur << 5) | 25, n >> 8, n & 0xff]));
  if (typeof valeur === 'number') return valeur >= 0 ? tete(0, valeur) : tete(1, -1 - valeur);
  if (Buffer.isBuffer(valeur)) return Buffer.concat([tete(2, valeur.length), valeur]);
  if (typeof valeur === 'string') return Buffer.concat([tete(3, Buffer.byteLength(valeur)), Buffer.from(valeur)]);
  return Buffer.concat([tete(5, valeur.size), ...[...valeur].flatMap(([c, v]) => [cbor(c), cbor(v)])]);
}

/** Un appareil : une clé ES256 et, s'il est hybride, une clé ML-DSA-65 ; il répond comme l'application de bureau. */
function appareil({ hybride = true } = {}) {
  const ec = crypto.generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
  const pq = crypto.generateKeyPairSync('ml-dsa-65');
  const id = crypto.randomBytes(16);
  const jwk = ec.publicKey.export({ format: 'jwk' });
  const pqPublique = Buffer.from(pq.publicKey.export({ format: 'jwk' }).pub, 'base64url');
  const signerPq = (donnees, contexte, cle = pq.privateKey) => crypto.sign(null, donnees, { key: cle, context: contexte });
  return {
    pq,
    pqPublique,
    creer(options, { extension } = {}) {
      const client = Buffer.from(JSON.stringify({ type: 'webauthn.create', challenge: options.challenge, origin: ORIGINE, crossOrigin: false }));
      const cose = cbor(new Map([[1, 2], [3, -7], [-1, 1], [-2, Buffer.from(jwk.x, 'base64url')], [-3, Buffer.from(jwk.y, 'base64url')]]));
      const donneesAuth = Buffer.concat([sha256(RP), Buffer.from([0x45]), Buffer.alloc(4), Buffer.alloc(16), Buffer.from([0, id.length]), id, cose]);
      const attestation = cbor(new Map([['fmt', 'none'], ['attStmt', new Map()], ['authData', donneesAuth]]));
      const signe = Buffer.concat([attestation, sha256(client)]);
      const resultats = {};
      if (hybride) resultats.astratraPq = { alg: 'ML-DSA-65', publicKey: b64(pqPublique), signature: b64(signerPq(signe, CONTEXTE_CREATION)), ...extension };
      return { id: b64(id), rawId: b64(id), type: 'public-key', clientExtensionResults: resultats, response: { clientDataJSON: b64(client), attestationObject: b64(attestation), transports: ['internal'] } };
    },
    signer(options, { extension, sans = false, autreDonnee = false, contexte = CONTEXTE_CONNEXION, clePq } = {}) {
      const client = Buffer.from(JSON.stringify({ type: 'webauthn.get', challenge: options.challenge, origin: ORIGINE, crossOrigin: false }));
      const donneesAuth = Buffer.concat([sha256(RP), Buffer.from([0x05]), Buffer.alloc(4)]);
      const signe = Buffer.concat([donneesAuth, sha256(client)]);
      const signature = crypto.sign('sha256', signe, ec.privateKey);
      const resultats = {};
      if (hybride && !sans) resultats.astratraPq = { alg: 'ML-DSA-65', signature: b64(signerPq(autreDonnee ? Buffer.concat([signe, Buffer.from([0])]) : signe, contexte, clePq)), ...extension };
      return { id: b64(id), rawId: b64(id), type: 'public-key', clientExtensionResults: resultats, response: { clientDataJSON: b64(client), authenticatorData: b64(donneesAuth), signature: b64(signature) } };
    },
  };
}

async function inscrire(service, cle, reglages) {
  const options = await service.getRegistrationOptions(requete, 'u1', 'awa@exemple.cd');
  return { options, resultat: await service.verifyRegistration('u1', cle.creer(options, reglages), 'Mac') };
}

async function connecter(service, cle, reglages) {
  const options = await service.getAuthenticationOptions(requete, 'u1');
  return service.verifyAuthentication('u1', cle.signer(options, reglages));
}

describe('clés d’accès hybrides (ES256 + ML-DSA-65, extension astratraPq)', () => {
  test('le registre est fermé et nommé', () => {
    expect(WEBAUTHN_PQ_EXTENSION).toBe('astratraPq');
    expect(WEBAUTHN_PQ_ALGORITHMS).toEqual(['ML-DSA-65']);
  });

  test('les options d’enregistrement proposent l’extension ; une clé hybride s’enregistre avec sa clé ML-DSA-65', async () => {
    const magasin = createMemoryWebauthnStore();
    const service = createWebauthnService(magasin, { recoveryCodeSecret: 's' });
    const cle = appareil();
    const { options } = await inscrire(service, cle);
    expect(options.extensions.astratraPq).toEqual({ version: 1, algorithms: ['ML-DSA-65'] });
    const [gardee] = await magasin.getCredentialsForUser('u1');
    expect(gardee.pqAlg).toBe('ML-DSA-65');
    expect(Buffer.from(gardee.pqPublicKey, 'base64url').equals(cle.pqPublique)).toBe(true);
    await expect(connecter(service, cle)).resolves.toBe(true);
  });

  test('une clé hybride exige les deux signatures : ML-DSA retirée, fausse, d’une autre clé, d’un autre contexte ou sur d’autres octets ⇒ refus', async () => {
    const service = createWebauthnService(createMemoryWebauthnStore(), { recoveryCodeSecret: 's' });
    const cle = appareil();
    await inscrire(service, cle);
    const refus = (reglages) => expect(connecter(service, cle, reglages)).rejects.toMatchObject({ statusCode: 401 });
    await refus({ sans: true });
    await refus({ extension: { signature: b64(crypto.randomBytes(3309)) } });
    await refus({ clePq: crypto.generateKeyPairSync('ml-dsa-65').privateKey });
    await refus({ contexte: CONTEXTE_CREATION });
    await refus({ autreDonnee: true });
    await refus({ extension: { alg: 'ML-DSA-87' } });
    await refus({ extension: { signature: 'pas du base64url !' } });
    await refus({ extension: { signature: b64(crypto.randomBytes(10)) } });
    // Témoin : la bonne réponse passe toujours.
    await expect(connecter(service, cle)).resolves.toBe(true);
  });

  test('à l’enregistrement, une extension présente mais fausse est refusée, jamais lue comme une clé classique', async () => {
    const service = createWebauthnService(createMemoryWebauthnStore(), { recoveryCodeSecret: 's' });
    const cle = appareil();
    const refus = async (extension) => {
      const options = await service.getRegistrationOptions(requete, 'u1', 'awa');
      await expect(service.verifyRegistration('u1', cle.creer(options, { extension }), 'Mac')).rejects.toMatchObject({ statusCode: 400 });
    };
    await refus({ signature: b64(crypto.randomBytes(3309)) });
    await refus({ alg: 'ML-DSA-44' });
    await refus({ publicKey: b64(crypto.randomBytes(1952)) });
    await refus({ publicKey: b64(crypto.randomBytes(100)) });
    await refus({ publicKey: undefined });
    // La possession prouvée sur un autre défi (rejeu d'une signature d'enregistrement) : refusée.
    const options1 = await service.getRegistrationOptions(requete, 'u1', 'awa');
    const ancienne = cle.creer(options1).clientExtensionResults.astratraPq;
    const options2 = await service.getRegistrationOptions(requete, 'u1', 'awa');
    const reponse = cle.creer(options2);
    reponse.clientExtensionResults.astratraPq = ancienne;
    await expect(service.verifyRegistration('u1', reponse, 'Mac')).rejects.toMatchObject({ statusCode: 400 });
  });

  test('une clé classique (téléphone, navigateur, Windows Hello) reste acceptée par défaut ; requirePostQuantum la refuse', async () => {
    const magasin = createMemoryWebauthnStore();
    const service = createWebauthnService(magasin, { recoveryCodeSecret: 's' });
    const classique = appareil({ hybride: false });
    await inscrire(service, classique);
    const [gardee] = await magasin.getCredentialsForUser('u1');
    expect(gardee.pqAlg).toBeUndefined();
    await expect(connecter(service, classique)).resolves.toBe(true);

    const exigeant = createWebauthnService(magasin, { recoveryCodeSecret: 's', requirePostQuantum: true });
    await expect(connecter(exigeant, classique)).rejects.toMatchObject({ statusCode: 401 });
    const options = await exigeant.getRegistrationOptions(requete, 'u2', 'bob');
    await expect(exigeant.verifyRegistration('u2', appareil({ hybride: false }).creer(options), 'PC')).rejects.toMatchObject({ statusCode: 400 });
  });

  test('une réponse classique rejouée contre une clé hybride, ou une clé ES256 fausse avec une ML-DSA juste ⇒ refus', async () => {
    const service = createWebauthnService(createMemoryWebauthnStore(), { recoveryCodeSecret: 's' });
    const cle = appareil();
    await inscrire(service, cle);
    const options = await service.getAuthenticationOptions(requete, 'u1');
    const reponse = cle.signer(options);
    reponse.response.signature = b64(crypto.sign('sha256', Buffer.from('autre'), crypto.generateKeyPairSync('ec', { namedCurve: 'prime256v1' }).privateKey));
    await expect(service.verifyAuthentication('u1', reponse)).rejects.toThrow();
  });
});
