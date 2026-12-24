// Essais d'attaque du fournisseur de service SAML. Chaque essai part d'une vraie demande (creerDemande) et d'une
// réponse signée par la clé épinglée, puis la falsifie comme le ferait un attaquant.
const { creerFournisseurSaml, creerMagasinTransactionsMemoire, creerMagasinRejeuMemoire, CODES } = require('../src');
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

async function preparer(options) {
  const sp = fournisseur(options);
  const { url, transaction } = await sp.creerDemande();
  const { id, relayState } = idp.lireDemande(url);
  const poster = (xml, extra = {}) => sp.verifierReponse({ samlResponse: idp.encoder(xml), relayState, transaction, ...extra });
  return { sp, transaction, idDemande: id, relayState, poster };
}

const refuse = (promesse, code) => expect(promesse).rejects.toMatchObject({ name: 'ErreurSso', code });
// Une confirmation bearer expirée est d'abord refusée par node-saml (« aucune confirmation valide »), avant nos
// propres contrôles : les deux codes disent la même chose.
const refuseExpiree = (promesse) => expect(promesse).rejects.toMatchObject({
  name: 'ErreurSso', code: expect.stringMatching(/^(saml-expiree|saml-confirmation)$/)
});

describe('signature', () => {
  test('signature falsifiée : NameID changé après la signature', async () => {
    const { idDemande, poster } = await preparer();
    const xml = idp.reponseSignee({ idDemande, nameId: 'alice@example.test' }).replace('>alice@example.test<', '>admin@example.test<');
    await refuse(poster(xml), CODES.SAML_SIGNATURE);
  });

  test('signature falsifiée : attribut ajouté après la signature', async () => {
    const { idDemande, poster } = await preparer();
    const xml = idp.reponseSignee({ idDemande }).replace('<saml:AttributeValue>compta', '<saml:AttributeValue>admin</saml:AttributeValue><saml:AttributeValue>compta');
    await refuse(poster(xml), CODES.SAML_SIGNATURE);
  });

  test('mauvais certificat : réponse signée par une autre clé', async () => {
    const { idDemande, poster } = await preparer();
    await refuse(poster(idp.reponseSignee({ idDemande, cle: idp.CLES.autre.cle })), CODES.SAML_SIGNATURE);
  });

  test('le certificat glissé dans KeyInfo n\'est jamais cru', async () => {
    const { idDemande, poster } = await preparer();
    const xml = idp.reponseSignee({ idDemande, cle: idp.CLES.autre.cle, certificatKeyInfo: idp.CLES.autre.certificat });
    expect(xml).toContain('<ds:X509Certificate>');
    await refuse(poster(xml), CODES.SAML_SIGNATURE);
  });

  test('assertion sans signature', async () => {
    const { idDemande, poster } = await preparer();
    await refuse(poster(idp.reponse(idp.assertion({ idDemande }), { idDemande })), CODES.SAML_SIGNATURE);
  });

  test('assertion sans signature dans une réponse signée : refusée (l\'assertion doit être signée)', async () => {
    const { idDemande, poster } = await preparer();
    const xml = idp.signer(idp.reponse(idp.assertion({ idDemande }), { idDemande }), { element: 'Response' });
    await refuse(poster(xml), CODES.SAML_SIGNATURE);
  });

  test('réponse non signée quand exigerReponseSignee est vrai', async () => {
    const { idDemande, poster } = await preparer({ exigerReponseSignee: true });
    await refuse(poster(idp.reponseSignee({ idDemande })), CODES.SAML_SIGNATURE);
  });

  test('SHA-1 : signature RSA-SHA1 et empreinte SHA-1 refusées avant toute vérification', async () => {
    const { idDemande, poster } = await preparer();
    await refuse(poster(idp.reponseSignee({ idDemande, algo: 'sha1' })), CODES.SAML_ALGORITHME_REFUSE);
  });

  test('SHA-1 : empreinte seule remplacée par SHA-1', async () => {
    const { idDemande, poster } = await preparer();
    const xml = idp.reponseSignee({ idDemande }).replace('http://www.w3.org/2001/04/xmlenc#sha256', 'http://www.w3.org/2000/09/xmldsig#sha1');
    await refuse(poster(xml), CODES.SAML_ALGORITHME_REFUSE);
  });

  test('canonicalisation avec commentaires refusée', async () => {
    const { idDemande, poster } = await preparer();
    const xml = idp.reponseSignee({ idDemande }).replace(
      '<ds:CanonicalizationMethod Algorithm="http://www.w3.org/2001/10/xml-exc-c14n#"/>',
      '<ds:CanonicalizationMethod Algorithm="http://www.w3.org/2001/10/xml-exc-c14n#WithComments"/>'
    );
    await refuse(poster(xml), CODES.SAML_ALGORITHME_REFUSE);
  });
});

describe('enveloppement de signature (XSW)', () => {
  test('XSW : assertion d\'origine enveloppée dans Extensions, fausse assertion à la racine', async () => {
    const { idDemande, poster } = await preparer();
    const vraie = idp.signer(idp.assertion({ idDemande, nameId: 'alice@example.test' }));
    const fausse = idp.assertion({ idDemande, nameId: 'admin@example.test' });
    const xml = idp.reponse(fausse, { idDemande, extensions: `<samlp:Extensions>${vraie}</samlp:Extensions>` });
    await refuse(poster(xml), CODES.SAML_ASSERTIONS_MULTIPLES);
  });

  test('XSW : fausse assertion au même ID, la vraie cachée dans la signature (ds:Object)', async () => {
    const { idDemande, poster } = await preparer();
    const vraie = idp.signer(idp.assertion({ idDemande, idAssertion: '_meme', nameId: 'alice@example.test' }));
    const fausse = idp.assertion({ idDemande, idAssertion: '_meme', nameId: 'admin@example.test' });
    const signature = /<ds:Signature[\s\S]*<\/ds:Signature>/.exec(vraie)[0];
    const objet = signature.replace('</ds:Signature>', `<ds:Object>${vraie.replace(signature, '')}</ds:Object></ds:Signature>`);
    const xml = idp.reponse(fausse.replace('</saml:Issuer>', `</saml:Issuer>${objet}`), { idDemande });
    await refuse(poster(xml), CODES.SAML_ASSERTIONS_MULTIPLES);
  });

  test('XSW : double assertion (la signée, puis une fausse à côté)', async () => {
    const { idDemande, poster } = await preparer();
    const vraie = idp.signer(idp.assertion({ idDemande }));
    const fausse = idp.assertion({ idDemande, nameId: 'admin@example.test' });
    await refuse(poster(idp.reponse(vraie + fausse, { idDemande })), CODES.SAML_ASSERTIONS_MULTIPLES);
    const second = await preparer();
    await refuse(second.poster(idp.reponse(fausse.replace(/_[0-9a-f]{32}/, '_x') + idp.signer(idp.assertion({ idDemande: second.idDemande })), { idDemande: second.idDemande })), CODES.SAML_ASSERTIONS_MULTIPLES);
  });

  test('XSW : fausse assertion dans un autre espace de noms', async () => {
    const { idDemande, poster } = await preparer();
    const vraie = idp.signer(idp.assertion({ idDemande }));
    const fausse = '<x:Assertion xmlns:x="urn:faux"><x:NameID>admin@example.test</x:NameID></x:Assertion>';
    await refuse(poster(idp.reponse(fausse + vraie, { idDemande })), CODES.SAML_ASSERTIONS_MULTIPLES);
  });

  test('assertion chiffrée : non prise en charge, refusée nettement', async () => {
    const { idDemande, poster } = await preparer();
    const xml = idp.reponse('<saml:EncryptedAssertion><xenc:EncryptedData xmlns:xenc="http://www.w3.org/2001/04/xmlenc#"/></saml:EncryptedAssertion>', { idDemande });
    await refuse(poster(xml), CODES.SAML_CHIFFREE);
  });

  test('NameID chiffré : refusé', async () => {
    const { idDemande, poster } = await preparer();
    const xml = idp.reponseSignee({ idDemande, nameIdXml: 'x' }).replace(/<saml:NameID[^>]*>x<\/saml:NameID>/, '<saml:EncryptedID/>');
    await refuse(poster(xml), CODES.SAML_CHIFFREE);
  });
});

describe('commentaires et entités', () => {
  test('commentaire dans le NameID : la valeur entière est rendue, jamais la partie avant le commentaire', async () => {
    // L'attaquant possède le compte « alice@example.test.attaquant.test » et coupe son NameID par un commentaire :
    // la canonicalisation retire le commentaire, la signature reste bonne. Un lecteur naïf lirait « alice@example.test ».
    const { idDemande, poster } = await preparer();
    const xml = idp.reponseSignee({ idDemande, nameId: 'alice@example.test.attaquant.test' })
      .replace('>alice@example.test.attaquant.test<', '>alice@example.test<!---->.attaquant.test<');
    expect(xml).toContain('<!---->');
    const resultat = await poster(xml);
    expect(resultat.nameId).toBe('alice@example.test.attaquant.test');
  });

  test('DTD avec entité externe (XXE) : refusée avant toute analyse', async () => {
    const { idDemande, poster } = await preparer();
    const xml = '<?xml version="1.0"?><!DOCTYPE r [<!ENTITY xxe SYSTEM "file:///etc/passwd">]>'
      + idp.reponseSignee({ idDemande, nameId: 'aXYZb' }).replace('aXYZb', '&xxe;');
    await refuse(poster(xml), CODES.XML_DTD_INTERDITE);
  });

  test('expansion d\'entités (milliard de rires) : refusée', async () => {
    const { idDemande, poster } = await preparer();
    const dtd = '<!DOCTYPE r [<!ENTITY a "aaaaaaaaaa"><!ENTITY b "&a;&a;&a;&a;&a;&a;&a;&a;&a;&a;"><!ENTITY c "&b;&b;&b;&b;&b;&b;&b;&b;&b;&b;">]>';
    await refuse(poster(dtd + idp.reponseSignee({ idDemande, nameId: 'aXYZb' }).replace('aXYZb', '&c;')), CODES.XML_DTD_INTERDITE);
  });

  test('entité inconnue sans DTD : document refusé', async () => {
    const { idDemande, poster } = await preparer();
    const xml = idp.reponseSignee({ idDemande, nameId: 'aXYZb' }).replace('aXYZb', 'a&inconnue;b');
    await refuse(poster(xml), CODES.XML_INVALIDE);
  });

  test('instruction de traitement : refusée', async () => {
    const { idDemande, poster } = await preparer();
    await refuse(poster('<?xml-stylesheet href="x"?>' + idp.reponseSignee({ idDemande })), CODES.XML_INVALIDE);
  });
});

describe('InResponseTo, état et lien au navigateur', () => {
  test('rejeu : la même réponse avec le même cookie est refusée (transaction déjà prise)', async () => {
    const { idDemande, poster } = await preparer();
    const xml = idp.reponseSignee({ idDemande });
    await expect(poster(xml)).resolves.toMatchObject({ nameId: 'alice@example.test' });
    await refuse(poster(xml), CODES.TRANSACTION_INCONNUE);
  });

  test('rejeu : deux vérifications simultanées de la même réponse n\'en acceptent qu\'une', async () => {
    const { idDemande, poster } = await preparer();
    const xml = idp.reponseSignee({ idDemande });
    const issues = await Promise.allSettled([poster(xml), poster(xml)]);
    expect(issues.filter((i) => i.status === 'fulfilled')).toHaveLength(1);
  });

  test('rejeu : même si le magasin des transactions n\'efface pas, le magasin de rejeu arrête la seconde', async () => {
    const memoire = new Map();
    const oublieux = { async poser(cle, valeur) { memoire.set(cle, valeur); }, async prendre(cle) { return memoire.get(cle); } };
    const { idDemande, poster } = await preparer({ magasinTransactions: oublieux });
    const xml = idp.reponseSignee({ idDemande });
    await poster(xml);
    await refuse(poster(xml), CODES.SAML_REJEU);
  });

  test('InResponseTo absent partout : refusé', async () => {
    const { poster } = await preparer();
    await refuse(poster(idp.reponseSignee({ idDemande: null })), CODES.SAML_IN_RESPONSE_TO);
  });

  test('InResponseTo absent de l\'assertion signée, présent sur la réponse non signée : refusé', async () => {
    const { idDemande, poster } = await preparer();
    await refuse(poster(idp.reponseSignee({ idDemande, inResponseToAssertion: null })), CODES.SAML_IN_RESPONSE_TO);
  });

  test('InResponseTo faux : une autre demande', async () => {
    const { poster } = await preparer();
    await refuse(poster(idp.reponseSignee({ idDemande: '_autre' })), CODES.SAML_IN_RESPONSE_TO);
  });

  test('InResponseTo pris sur la Response non signée : l\'attaquant y écrit le bon, l\'assertion signée répond à une autre demande', async () => {
    const { idDemande, poster } = await preparer();
    await refuse(poster(idp.reponseSignee({ idDemande, inResponseToAssertion: '_demande-de-l-attaquant' })), CODES.SAML_IN_RESPONSE_TO);
  });

  test('réponse non sollicitée (lancée par le fournisseur d\'identité) : refusée, avec ou sans cookie', async () => {
    const { sp, relayState, poster } = await preparer();
    const xml = idp.reponseSignee({ idDemande: null });
    await refuse(sp.verifierReponse({ samlResponse: idp.encoder(xml), relayState: '' }), CODES.TRANSACTION_INCONNUE);
    await refuse(sp.verifierReponse({ samlResponse: idp.encoder(xml), relayState, transaction: 'x'.repeat(43) }), CODES.TRANSACTION_INCONNUE);
    await refuse(poster(xml), CODES.SAML_IN_RESPONSE_TO);
  });

  test('connexion forcée : la réponse obtenue par l\'attaquant, postée dans le navigateur de la victime, est refusée', async () => {
    const sp = fournisseur();
    const attaquant = await sp.creerDemande();
    const victime = await sp.creerDemande();
    const demandeAttaquant = idp.lireDemande(attaquant.url);
    const xml = idp.reponseSignee({ idDemande: demandeAttaquant.id, nameId: 'attaquant@example.test' });
    await refuse(sp.verifierReponse({
      samlResponse: idp.encoder(xml), relayState: demandeAttaquant.relayState, transaction: victime.transaction
    }), CODES.ETAT_INVALIDE);
    const victime2 = await sp.creerDemande();
    await refuse(sp.verifierReponse({
      samlResponse: idp.encoder(xml), relayState: idp.lireDemande(victime2.url).relayState, transaction: victime2.transaction
    }), CODES.SAML_IN_RESPONSE_TO);
  });

  test('RelayState faux ou absent : refusé', async () => {
    const { idDemande, poster } = await preparer();
    await refuse(poster(idp.reponseSignee({ idDemande }), { relayState: 'faux' }), CODES.ETAT_INVALIDE);
    const second = await preparer();
    await refuse(second.poster(idp.reponseSignee({ idDemande: second.idDemande }), { relayState: undefined }), CODES.ETAT_INVALIDE);
  });

  test('une transaction échouée est consommée : pas de seconde tentative avec le même cookie', async () => {
    const { idDemande, poster } = await preparer();
    await refuse(poster(idp.reponseSignee({ idDemande, cle: idp.CLES.autre.cle })), CODES.SAML_SIGNATURE);
    await refuse(poster(idp.reponseSignee({ idDemande })), CODES.TRANSACTION_INCONNUE);
  });

  test('transaction expirée (horloge au-delà de sa durée) : refusée', async () => {
    let maintenant = Date.now();
    const { idDemande, poster } = await preparer({ horloge: () => maintenant, dureeTransactionSecondes: 60 });
    maintenant += 61_000;
    await refuse(poster(idp.reponseSignee({ idDemande })), CODES.TRANSACTION_INCONNUE);
  });
});

describe('émetteur, audience, destination, confirmation', () => {
  test('Issuer de l\'assertion faux (bien signé par la clé épinglée)', async () => {
    const { idDemande, poster } = await preparer();
    const xml = idp.reponse(idp.signer(idp.assertion({ idDemande, emetteur: 'https://autre-idp.example.test' })), { idDemande });
    await refuse(poster(xml), CODES.SAML_EMETTEUR);
  });

  test('Issuer de la réponse faux', async () => {
    const { idDemande, poster } = await preparer();
    await refuse(poster(idp.reponse(idp.signer(idp.assertion({ idDemande })), { idDemande, emetteur: 'https://autre.example.test' })), CODES.SAML_EMETTEUR);
  });

  test('Audience fausse : assertion faite pour un autre fournisseur de service', async () => {
    const { idDemande, poster } = await preparer();
    await refuse(poster(idp.reponseSignee({ idDemande, audience: 'https://autre-sp.example.test' })), CODES.SAML_AUDIENCE);
  });

  test('Recipient faux dans la confirmation bearer', async () => {
    const { idDemande, poster } = await preparer();
    await refuse(poster(idp.reponseSignee({ idDemande, destinataire: 'https://autre-sp.example.test/acs' })), CODES.SAML_DESTINATION);
  });

  test('Recipient absent', async () => {
    const { idDemande, poster } = await preparer();
    await refuse(poster(idp.reponseSignee({ idDemande, destinataire: null })), CODES.SAML_DESTINATION);
  });

  test('Destination de la réponse fausse', async () => {
    const { idDemande, poster } = await preparer();
    await refuse(poster(idp.reponseSignee({ idDemande, destination: 'https://autre-sp.example.test/acs' })), CODES.SAML_DESTINATION);
  });

  test('confirmation qui n\'est pas bearer (holder-of-key)', async () => {
    const { idDemande, poster } = await preparer();
    await refuse(poster(idp.reponseSignee({ idDemande, methode: 'urn:oasis:names:tc:SAML:2.0:cm:holder-of-key' })), CODES.SAML_CONFIRMATION);
  });

  test('confirmation bearer sans NotOnOrAfter', async () => {
    const { idDemande, poster } = await preparer();
    await refuse(poster(idp.reponseSignee({ idDemande, finConfirmation: null })), CODES.SAML_CONFIRMATION);
  });

  test('Status d\'échec : refusé même avec une assertion signée', async () => {
    const { idDemande, poster } = await preparer();
    const refus = poster(idp.reponseSignee({ idDemande, statut: 'urn:oasis:names:tc:SAML:2.0:status:Requester' }));
    await expect(refus).rejects.toMatchObject({ code: CODES.SAML_STATUT, message: expect.stringContaining('Requester') });
  });

  test('assertion sans Conditions ni AudienceRestriction', async () => {
    const { idDemande, poster } = await preparer();
    await refuse(poster(idp.reponseSignee({ idDemande, conditions: null })), CODES.SAML_AUDIENCE);
  });
});

describe('dates', () => {
  const ilYa = (ms) => idp.iso(Date.now() - ms);

  test('assertion expirée (Conditions passées, confirmation encore valide)', async () => {
    const { idDemande, poster } = await preparer();
    await refuse(poster(idp.reponseSignee({ idDemande, finConditions: ilYa(10 * 60_000) })), CODES.SAML_EXPIREE);
  });

  test('assertion expirée (Conditions et confirmation passées)', async () => {
    const { idDemande, poster } = await preparer();
    await refuseExpiree(poster(idp.reponseSignee({ idDemande, finConditions: ilYa(10 * 60_000), finConfirmation: ilYa(10 * 60_000) })));
  });

  test('confirmation bearer expirée, Conditions encore valides', async () => {
    const { idDemande, poster } = await preparer();
    await refuseExpiree(poster(idp.reponseSignee({ idDemande, finConfirmation: ilYa(5 * 60_000) })));
  });

  test('l\'horloge injectée décide : une heure plus tard, la même réponse est expirée', async () => {
    let decalage = 0;
    const { idDemande, poster } = await preparer({ horloge: () => Date.now() + decalage, dureeTransactionSecondes: 3600 });
    decalage = 59 * 60_000;
    await refuse(poster(idp.reponseSignee({ idDemande })), CODES.SAML_EXPIREE);
  });

  test('assertion pas encore valide (NotBefore dans 10 minutes)', async () => {
    const { idDemande, poster } = await preparer();
    await refuse(poster(idp.reponseSignee({ idDemande, debutConditions: idp.iso(Date.now() + 10 * 60_000) })), CODES.SAML_PAS_ENCORE_VALIDE);
  });

  test('la tolérance couvre un petit décalage d\'horloge (NotBefore dans 30 s, tolérance 60 s)', async () => {
    const { idDemande, poster } = await preparer({ toleranceSecondes: 60 });
    await expect(poster(idp.reponseSignee({ idDemande, debutConditions: idp.iso(Date.now() + 30_000) }))).resolves.toBeTruthy();
  });

  test('authentification trop ancienne quand ageMaxAuthentificationSecondes est réglé', async () => {
    const { idDemande, poster } = await preparer({ ageMaxAuthentificationSecondes: 300 });
    await refuse(poster(idp.reponseSignee({ idDemande, instantAuthn: ilYa(60 * 60_000) })), CODES.SAML_EXPIREE);
  });
});

describe('bornes avant toute analyse', () => {
  // Le document de la relecture : 1 000 déclarations d'espaces de noms sur la racine et 10 000 éléments dessous.
  function bombe({ espaces = 1000, elements = 10000 } = {}) {
    const declarations = Array.from({ length: espaces }, (_, i) => ` xmlns:p${i}="u:${i}"`).join('');
    return `<samlp:Response xmlns:samlp="urn:oasis:names:tc:SAML:2.0:protocol"${declarations}>${'<a/>'.repeat(elements)}</samlp:Response>`;
  }

  test('le XML de 55 Ko aux 1 000 espaces de noms est refusé en moins de 50 ms', async () => {
    const xml = bombe();
    expect(Buffer.byteLength(xml)).toBeGreaterThan(50_000);
    expect(Buffer.byteLength(xml)).toBeLessThan(60_000);
    const { poster } = await preparer();
    await poster('<a/>').catch(() => {}); // chauffe : le premier appel charge les modules
    const { poster: posterBombe } = await preparer();
    const debut = performance.now();
    const refus = await posterBombe(xml).catch((e) => e);
    const duree = performance.now() - debut;
    expect(refus.code).toBe(CODES.XML_TROP_D_ESPACES_DE_NOMS);
    expect(duree).toBeLessThan(50);
  });

  test('10 000 éléments sans espaces de noms : refusés en moins de 50 ms (trop de nœuds)', async () => {
    const { poster } = await preparer();
    const debut = performance.now();
    const refus = await poster(bombe({ espaces: 0 })).catch((e) => e);
    expect(refus.code).toBe(CODES.XML_TROP_DE_NOEUDS);
    expect(performance.now() - debut).toBeLessThan(50);
  });

  test('espaces de noms répartis sur la profondeur : comptés en portée, refusés', async () => {
    const { poster } = await preparer();
    const xml = '<samlp:Response xmlns:samlp="urn:oasis:names:tc:SAML:2.0:protocol">'
      + Array.from({ length: 20 }, (_, i) => `<n${i} xmlns:a${i}="u:${i}" xmlns:b${i}="v:${i}">`).join('')
      + Array.from({ length: 20 }, (_, i) => `</n${19 - i}>`).join('') + '</samlp:Response>';
    await refuse(poster(xml), CODES.XML_TROP_D_ESPACES_DE_NOMS);
  });

  test('profondeur : 200 éléments imbriqués refusés', async () => {
    const { poster } = await preparer();
    await refuse(poster(`<Response>${'<a>'.repeat(200)}${'</a>'.repeat(200)}</Response>`), CODES.XML_TROP_PROFOND);
  });

  test('trop d\'attributs sur un élément', async () => {
    const { poster } = await preparer();
    const attributs = Array.from({ length: 100 }, (_, i) => ` a${i}="x"`).join('');
    await refuse(poster(`<Response${attributs}/>`), CODES.XML_TROP_D_ATTRIBUTS);
  });

  test('taille : un document de 300 Ko est refusé sans être décodé ni lu', async () => {
    const { poster } = await preparer();
    await refuse(poster(`<Response>${'x'.repeat(300 * 1024)}</Response>`), CODES.XML_TROP_GRAND);
  });

  test('les bornes se règlent : un fournisseur plus strict refuse plus tôt', async () => {
    const { idDemande, poster } = await preparer({ bornes: { noeudsMax: 10 } });
    await refuse(poster(idp.reponseSignee({ idDemande })), CODES.XML_TROP_DE_NOEUDS);
  });

  test('base64 invalide ou UTF-8 invalide : refusés', async () => {
    const { sp, transaction, relayState } = await preparer();
    await refuse(sp.verifierReponse({ samlResponse: '!!!', relayState, transaction }), CODES.ENTREE_INVALIDE);
    const second = await preparer();
    await refuse(second.sp.verifierReponse({ samlResponse: Buffer.from([0x3c, 0xff, 0xfe, 0x3e]).toString('base64'), relayState: second.relayState, transaction: second.transaction }), CODES.XML_INVALIDE);
  });

  test('plusieurs racines ou texte hors racine : refusés', async () => {
    const { idDemande, poster } = await preparer();
    await refuse(poster(idp.reponseSignee({ idDemande }) + '<Response/>'), CODES.XML_INVALIDE);
  });
});
