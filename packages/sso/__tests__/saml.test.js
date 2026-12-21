const zlib = require('node:zlib');
const { creerFournisseurSaml, creerMagasinTransactionsMemoire, creerMagasinRejeuMemoire, CODES, ErreurSso } = require('../src');
const { performance } = require('node:perf_hooks');
const idp = require('./helpers/fauxIdp');

function fournisseur(options = {}) {
  return creerFournisseurSaml({
    entityId: idp.SP,
    acsUrl: idp.ACS,
    certificatsIdp: [idp.CLES.idp.certificat],
    idpEntityId: idp.IDP,
    idpSsoUrl: idp.IDP_SSO,
    magasinTransactions: creerMagasinTransactionsMemoire(),
    magasinRejeu: creerMagasinRejeuMemoire(),
    ...options
  });
}

async function connexion(sp) {
  const { url, transaction } = await sp.creerDemande({ retour: '/tableau' });
  const demande = idp.lireDemande(url);
  return { transaction, demande, idDemande: demande.id, relayState: demande.relayState };
}

describe('fournisseur de service SAML : cas permis', () => {
  test('les métadonnées décrivent le fournisseur de service et exigent des assertions signées', () => {
    const xml = fournisseur().metadonnees();
    expect(xml).toContain(`entityID="${idp.SP}"`);
    expect(xml).toContain(`Location="${idp.ACS}"`);
    expect(xml).toContain('urn:oasis:names:tc:SAML:2.0:bindings:HTTP-POST');
    expect(xml).toMatch(/WantAssertionsSigned="true"/);
    expect(xml).toMatch(/AuthnRequestsSigned="false"/);
  });

  test('les métadonnées publient le certificat de signature quand les demandes sont signées', () => {
    const sp = fournisseur({ signature: { cle: idp.CLES.sp.cle, certificat: idp.CLES.sp.certificat } });
    const xml = sp.metadonnees();
    expect(xml).toMatch(/AuthnRequestsSigned="true"/);
    expect(xml).toContain('<ds:X509Certificate>');
  });

  test('la demande est une AuthnRequest vers le fournisseur, avec un état aléatoire et une transaction neuve', async () => {
    const sp = fournisseur();
    const premiere = await sp.creerDemande();
    const seconde = await sp.creerDemande();
    expect(premiere.transaction).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(premiere.transaction).not.toBe(seconde.transaction);
    const { xml, relayState, adresse, id } = idp.lireDemande(premiere.url);
    expect(adresse.origin + adresse.pathname).toBe(idp.IDP_SSO);
    expect(relayState).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(relayState).not.toBe(premiere.transaction);
    expect(id).toMatch(/^_[0-9a-f]{40}$/);
    expect(xml).toContain(`Destination="${idp.IDP_SSO}"`);
    expect(xml).toContain(`AssertionConsumerServiceURL="${idp.ACS}"`);
    expect(xml).toContain(`>${idp.SP}</saml:Issuer>`);
    expect(xml).not.toContain('RequestedAuthnContext');
    expect(idp.lireDemande(seconde.url).id).not.toBe(id);
  });

  test('une demande signée porte sa signature dans l\'adresse (HTTP-Redirect, RSA-SHA256)', async () => {
    const sp = fournisseur({ signature: { cle: idp.CLES.sp.cle, certificat: idp.CLES.sp.certificat } });
    const { url } = await sp.creerDemande();
    const adresse = new URL(url);
    expect(adresse.searchParams.get('SigAlg')).toBe('http://www.w3.org/2001/04/xmldsig-more#rsa-sha256');
    expect(adresse.searchParams.get('Signature')).toBeTruthy();
  });

  test('une réponse valide, assertion signée, donne le sujet, ses attributs et le chemin de retour', async () => {
    const sp = fournisseur();
    const { transaction, idDemande, relayState } = await connexion(sp);
    const resultat = await sp.verifierReponse({ samlResponse: idp.encoder(idp.reponseSignee({ idDemande })), relayState, transaction });
    expect(resultat).toMatchObject({
      nameId: 'alice@example.test',
      formatNameId: 'urn:oasis:names:tc:SAML:1.1:nameid-format:emailAddress',
      emetteur: idp.IDP,
      sessionIndex: 'session-1',
      retour: '/tableau',
      attributs: { email: ['alice@example.test'], groupes: ['compta', 'direction'] }
    });
    expect(resultat.idAssertion).toMatch(/^_/);
    expect(typeof resultat.instantAuthentification).toBe('number');
  });

  test('une réponse dont la réponse ET l\'assertion sont signées est acceptée', async () => {
    const sp = fournisseur({ exigerReponseSignee: true });
    const { transaction, idDemande, relayState } = await connexion(sp);
    const xml = idp.reponseSignee({ idDemande, signerReponse: true });
    await expect(sp.verifierReponse({ samlResponse: idp.encoder(xml), relayState, transaction })).resolves.toMatchObject({ nameId: 'alice@example.test' });
  });

  test('le base64 coupé en lignes (comme l\'envoient certains fournisseurs) est accepté', async () => {
    const sp = fournisseur();
    const { transaction, idDemande, relayState } = await connexion(sp);
    const coupe = idp.encoder(idp.reponseSignee({ idDemande })).match(/.{1,76}/g).join('\r\n');
    await expect(sp.verifierReponse({ samlResponse: coupe, relayState, transaction })).resolves.toMatchObject({ nameId: 'alice@example.test' });
  });

  test('pendant une rotation, une réponse signée par le second certificat épinglé est acceptée', async () => {
    const sp = fournisseur({ certificatsIdp: [idp.CLES.idp.certificat, idp.CLES.autre.certificat] });
    const { transaction, idDemande, relayState } = await connexion(sp);
    const xml = idp.reponseSignee({ idDemande, cle: idp.CLES.autre.cle });
    await expect(sp.verifierReponse({ samlResponse: idp.encoder(xml), relayState, transaction })).resolves.toMatchObject({ nameId: 'alice@example.test' });
  });

  test('une réponse aux limites (1 500 valeurs d\'attribut, 30 espaces de noms en portée) se vérifie vite', async () => {
    const sp = fournisseur();
    const { transaction, idDemande, relayState } = await connexion(sp);
    const espaces = Array.from({ length: 27 }, (_, i) => ` xmlns:e${i}="urn:essai:${i}"`).join('');
    const groupes = Array.from({ length: 1500 }, (_, i) => `groupe-${i}`);
    const xml = idp.reponseSignee({ idDemande, espacesSupplementaires: espaces, attributs: { groupes } });
    const debut = performance.now();
    const resultat = await sp.verifierReponse({ samlResponse: idp.encoder(xml), relayState, transaction });
    const duree = performance.now() - debut;
    expect(resultat.attributs.groupes).toHaveLength(1500);
    expect(duree).toBeLessThan(1500);
  });

  test('les erreurs sont des ErreurSso au code stable, sans le contenu reçu dans le message', async () => {
    const sp = fournisseur();
    const { transaction, idDemande, relayState } = await connexion(sp);
    const xml = idp.reponseSignee({ idDemande, nameId: 'secret-personnel@example.test' }).replace('secret-personnel', 'secret-modifie');
    const refus = await sp.verifierReponse({ samlResponse: idp.encoder(xml), relayState, transaction }).catch((e) => e);
    expect(refus).toBeInstanceOf(ErreurSso);
    expect(refus.code).toBe(CODES.SAML_SIGNATURE);
    expect(refus.message).not.toContain('secret');
  });
});

describe('fournisseur de service SAML : configuration', () => {
  test.each([
    ['acsUrl en http hors localhost', { acsUrl: 'http://sp.example.test/acs' }],
    ['certificat illisible', { certificatsIdp: ['pas un certificat'] }],
    ['tolérance démesurée', { toleranceSecondes: 3600 }],
    ['horloge qui n\'est pas une fonction', { horloge: 12 }],
    ['magasin sans prendre', { magasinTransactions: { poser() {} } }],
    ['magasin de rejeu sans markUsed', { magasinRejeu: {} }],
    ['borne inconnue', { bornes: { tout: 1 } }],
    ['entityId vide', { entityId: '' }]
  ])('refuse : %s', (_nom, options) => {
    expect(() => fournisseur(options)).toThrow(ErreurSso);
  });

  test('accepte http seulement sur localhost (développement)', () => {
    expect(() => fournisseur({ acsUrl: 'http://localhost:3000/saml/acs' })).not.toThrow();
  });

  test('un chemin de retour hors du site est refusé (pas de redirection ouverte)', async () => {
    const sp = fournisseur();
    for (const retour of ['https://autre.example/', '//autre.example/', '/\\autre.example', 'tableau', '/a\nb']) {
      await expect(sp.creerDemande({ retour })).rejects.toMatchObject({ code: CODES.ENTREE_INVALIDE });
    }
  });

  test('la demande compressée se relit (deflate brut)', async () => {
    const { url } = await fournisseur().creerDemande();
    const brut = Buffer.from(new URL(url).searchParams.get('SAMLRequest'), 'base64');
    expect(() => zlib.inflateRawSync(brut)).not.toThrow();
  });
});
