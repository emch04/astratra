/**
 * Fournisseur de service SAML 2.0 (profil Web Browser SSO, demande par HTTP-Redirect, réponse par HTTP-POST).
 *
 * La cryptographie et la canonicalisation XML ne sont pas écrites ici : la signature est vérifiée par node-saml,
 * qui s'appuie sur xml-crypto (exc-c14n, RSA-SHA256) et @xmldom/xmldom, contre les seuls certificats épinglés du
 * fournisseur d'identité (le certificat glissé dans la réponse, KeyInfo, n'est jamais cru). Ce module ajoute,
 * autour, ce qu'une bibliothèque ne peut pas savoir ou ne contrôle qu'à moitié :
 *
 *   BORNES AVANT TOUT. Taille, nœuds, attributs, espaces de noms en portée et profondeur sont comptés en flux avant
 *   que le moindre arbre ne soit construit. DTD, entités et instructions de traitement sont refusées.
 *
 *   LIEN AU NAVIGATEUR. creerDemande() rend un identifiant de transaction que l'application met dans un cookie ;
 *   verifierReponse() exige ce même identifiant. Une réponse n'est donc acceptée que dans le navigateur qui a fait
 *   la demande : ni réponse non sollicitée (connexion lancée par le fournisseur), ni connexion forcée d'une victime
 *   dans le compte de l'attaquant. La transaction est prise (lue et effacée) avant toute analyse.
 *
 *   InResponseTo SIGNÉ. L'identifiant de la demande est lu dans la SubjectConfirmationData de l'assertion signée,
 *   et doit être celui de la demande en cours de CE navigateur.
 *
 *   CONTRÔLES STRICTS sur le contenu vérifié : Issuer, Audience, Recipient et NotOnOrAfter d'une confirmation
 *   bearer, Conditions avec tolérance, AuthnStatement ; Status Success et Destination sur la réponse.
 *
 *   ALGORITHMES. RSA-SHA256 ou SHA-512, empreintes SHA-256 ou SHA-512, exc-c14n : SHA-1 est refusé.
 *
 *   REFUS NETS. Assertion chiffrée, NameID chiffré, attributs chiffrés (non pris en charge) ; plus d'une assertion
 *   dans tout le document (enveloppement de signature, XSW) ; assertion déjà vue (magasin de rejeu).
 */
const crypto = require('node:crypto');
const { TextDecoder } = require('node:util');
const { DOMParser } = require('@xmldom/xmldom');
const { SAML } = require('@node-saml/node-saml');
const { ErreurSso, CODES } = require('./erreurs');
const { lireAvecBornes, bornesCompletes } = require('./bornesXml');
const { creerMagasinTransactionsMemoire, creerMagasinRejeuMemoire } = require('./magasins');
const { estBoucleLocale } = require('./adresses');
const { nouvelIdentifiant, identifiantValide, egal, retourValide, verifierMagasinTransactions, verifierMagasinRejeu } = require('./outils');

const NS = Object.freeze({
  protocole: 'urn:oasis:names:tc:SAML:2.0:protocol',
  assertion: 'urn:oasis:names:tc:SAML:2.0:assertion',
  dsig: 'http://www.w3.org/2000/09/xmldsig#'
});
const SUCCES = 'urn:oasis:names:tc:SAML:2.0:status:Success';
const BEARER = 'urn:oasis:names:tc:SAML:2.0:cm:bearer';
const FORMAT_ENTITE = 'urn:oasis:names:tc:SAML:2.0:nameid-format:entity';

/* Les seuls algorithmes acceptés dans une signature reçue. SHA-1 (rsa-sha1, sha1) et HMAC sont refusés. */
const ALGORITHMES = Object.freeze({
  SignatureMethod: new Set([
    'http://www.w3.org/2001/04/xmldsig-more#rsa-sha256',
    'http://www.w3.org/2001/04/xmldsig-more#rsa-sha512',
    'http://www.w3.org/2007/05/xmldsig-more#sha256-rsa-MGF1'
  ]),
  DigestMethod: new Set([
    'http://www.w3.org/2001/04/xmlenc#sha256',
    'http://www.w3.org/2001/04/xmlenc#sha512'
  ]),
  CanonicalizationMethod: new Set(['http://www.w3.org/2001/10/xml-exc-c14n#']),
  Transform: new Set([
    'http://www.w3.org/2000/09/xmldsig#enveloped-signature',
    'http://www.w3.org/2001/10/xml-exc-c14n#'
  ])
});
const CHIFFRES = new Set(['EncryptedAssertion', 'EncryptedID', 'EncryptedAttribute', 'EncryptedData', 'EncryptedKey']);
const DATE_XS = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,9})?(Z|[+-]\d{2}:\d{2})$/;
const BASE64 = /^[A-Za-z0-9+/]+={0,2}$/;

const erreur = (code, message, cause) => new ErreurSso(code, message, cause === undefined ? {} : { cause });

/* ---------- Configuration ---------- */

function adresseValide(nom, valeur) {
  let url;
  try {
    url = new URL(String(valeur));
  } catch {
    throw erreur(CODES.CONFIGURATION, `${nom} doit être une adresse complète.`);
  }
  if (url.href !== String(valeur) && `${url.href}` !== `${valeur}/`) {
    // Une adresse que URL réécrit (casse, port par défaut, chemin vide) ne se comparerait plus à l'identique.
    throw erreur(CODES.CONFIGURATION, `${nom} doit être écrite sous sa forme normale : ${url.href}`);
  }
  const locale = url.protocol === 'http:' && estBoucleLocale(url.hostname);
  if (url.protocol !== 'https:' && !locale) throw erreur(CODES.CONFIGURATION, `${nom} doit être en https (http seulement sur localhost).`);
  if (url.username || url.password || url.hash) throw erreur(CODES.CONFIGURATION, `${nom} ne doit porter ni identifiants ni fragment.`);
  return String(valeur);
}

function texteValide(nom, valeur, max = 1024) {
  if (typeof valeur !== 'string' || !valeur.trim() || valeur.length > max || valeur !== valeur.trim()) {
    throw erreur(CODES.CONFIGURATION, `${nom} doit être un texte non vide, sans espace autour.`);
  }
  return valeur;
}

/** Un certificat PEM ou base64 (DER), relu par Node : un texte qui n'est pas un certificat X.509 est refusé tout de suite. */
function certificatEnPem(nom, valeur) {
  if (typeof valeur !== 'string' || !valeur.trim()) throw erreur(CODES.CONFIGURATION, `${nom} doit être un certificat.`);
  const corps = valeur.replace(/-----(BEGIN|END) CERTIFICATE-----/g, '').replace(/\s+/g, '');
  if (!BASE64.test(corps)) throw erreur(CODES.CONFIGURATION, `${nom} n'est pas un certificat lisible.`);
  try {
    new crypto.X509Certificate(Buffer.from(corps, 'base64'));
  } catch (cause) {
    throw erreur(CODES.CONFIGURATION, `${nom} n'est pas un certificat X.509.`, cause);
  }
  const lignes = corps.match(/.{1,64}/g).join('\n');
  return `-----BEGIN CERTIFICATE-----\n${lignes}\n-----END CERTIFICATE-----\n`;
}

/* ---------- XML ---------- */

function analyser(texte) {
  const fautes = [];
  const signaler = (message) => fautes.push(String(message));
  const document = new DOMParser({
    locator: {},
    errorHandler: { warning: () => {}, error: signaler, fatalError: signaler }
  }).parseFromString(texte, 'text/xml');
  if (fautes.length || !document || !document.documentElement) {
    throw erreur(CODES.XML_INVALIDE, 'Document XML mal formé.', fautes.length ? new Error(fautes[0]) : undefined);
  }
  return document;
}

const estElement = (noeud) => noeud && noeud.nodeType === 1;

function enfants(element, ns, local) {
  const resultat = [];
  for (let n = element.firstChild; n; n = n.nextSibling) {
    if (estElement(n) && n.namespaceURI === ns && n.localName === local) resultat.push(n);
  }
  return resultat;
}

function unSeul(element, ns, local, code, quoi) {
  const liste = enfants(element, ns, local);
  if (liste.length !== 1) throw erreur(code, `${quoi} : il en faut exactement un.`);
  return liste[0];
}

function partout(document, ns, local) {
  return Array.from(document.getElementsByTagNameNS(ns, local));
}

const attribut = (element, nom) => (element.hasAttribute(nom) ? element.getAttribute(nom) : null);

function instant(valeur, quoi) {
  if (valeur === null) return null;
  if (!DATE_XS.test(valeur)) throw erreur(CODES.SAML_STRUCTURE, `${quoi} n'est pas une date lisible.`);
  const t = Date.parse(valeur);
  if (!Number.isFinite(t)) throw erreur(CODES.SAML_STRUCTURE, `${quoi} n'est pas une date lisible.`);
  return t;
}

/* ---------- Le fournisseur de service ---------- */

/**
 * @param {object} options voir index.d.ts (OptionsFournisseurSaml).
 */
function creerFournisseurSaml(options = {}) {
  const {
    entityId, acsUrl, certificatsIdp, idpEntityId, idpSsoUrl,
    magasinRejeu = creerMagasinRejeuMemoire(),
    magasinTransactions = creerMagasinTransactionsMemoire(),
    horloge = Date.now,
    toleranceSecondes = 60,
    dureeTransactionSecondes = 600,
    ageMaxAuthentificationSecondes,
    exigerReponseSignee = false,
    formatNameId = null,
    forcerAuthentification = false,
    signature,
    bornes
  } = options;

  texteValide('entityId', entityId);
  adresseValide('acsUrl', acsUrl);
  texteValide('idpEntityId', idpEntityId);
  adresseValide('idpSsoUrl', idpSsoUrl);
  const liste = Array.isArray(certificatsIdp) ? certificatsIdp : [certificatsIdp];
  if (!liste.length || liste.length > 4) throw erreur(CODES.CONFIGURATION, 'certificatsIdp : de 1 à 4 certificats.');
  const pems = liste.map((c, i) => certificatEnPem(`certificatsIdp[${i}]`, c));
  if (typeof horloge !== 'function') throw erreur(CODES.CONFIGURATION, 'horloge doit être une fonction qui rend des millisecondes.');
  if (!Number.isInteger(toleranceSecondes) || toleranceSecondes < 0 || toleranceSecondes > 300) {
    throw erreur(CODES.CONFIGURATION, 'toleranceSecondes : un entier de 0 à 300.');
  }
  if (!Number.isInteger(dureeTransactionSecondes) || dureeTransactionSecondes < 30 || dureeTransactionSecondes > 3600) {
    throw erreur(CODES.CONFIGURATION, 'dureeTransactionSecondes : un entier de 30 à 3600.');
  }
  if (ageMaxAuthentificationSecondes !== undefined && (!Number.isInteger(ageMaxAuthentificationSecondes) || ageMaxAuthentificationSecondes < 1)) {
    throw erreur(CODES.CONFIGURATION, 'ageMaxAuthentificationSecondes : un entier positif.');
  }
  if (formatNameId !== null) texteValide('formatNameId', formatNameId);
  verifierMagasinTransactions(magasinTransactions);
  verifierMagasinRejeu(magasinRejeu);
  const limites = bornesCompletes(bornes);
  let cleSignature;
  let certificatSignature;
  if (signature !== undefined) {
    if (!signature || typeof signature.cle !== 'string' || typeof signature.certificat !== 'string') {
      throw erreur(CODES.CONFIGURATION, 'signature : { cle, certificat } en PEM.');
    }
    try {
      crypto.createPrivateKey(signature.cle);
    } catch (cause) {
      throw erreur(CODES.CONFIGURATION, "signature.cle n'est pas une clé privée lisible.", cause);
    }
    cleSignature = signature.cle;
    certificatSignature = certificatEnPem('signature.certificat', signature.certificat);
  }
  const toleranceMs = toleranceSecondes * 1000;

  /** Les réglages de node-saml. Le cache ne sert qu'à un appel : il ne connaît que la demande de CE navigateur. */
  function instance({ idDemande, cache }) {
    return new SAML({
      callbackUrl: acsUrl,
      entryPoint: idpSsoUrl,
      issuer: entityId,
      idpIssuer: idpEntityId,
      audience: entityId,
      idpCert: pems,
      wantAssertionsSigned: true,
      wantAuthnResponseSigned: exigerReponseSignee === true,
      acceptedClockSkewMs: toleranceMs,
      validateInResponseTo: 'always',
      requestIdExpirationPeriodMs: dureeTransactionSecondes * 1000,
      cacheProvider: cache,
      rejectReplayedAssertions: false,
      identifierFormat: formatNameId,
      disableRequestedAuthnContext: true,
      forceAuthn: forcerAuthentification === true,
      generateUniqueId: () => idDemande,
      signatureAlgorithm: 'sha256',
      digestAlgorithm: 'sha256',
      ...(cleSignature ? { privateKey: cleSignature, publicCert: certificatSignature } : {})
    });
  }

  const cacheVide = () => ({
    async saveAsync() { return null; },
    async getAsync() { return null; },
    async removeAsync() { return null; }
  });

  function cacheUnique(idDemande) {
    const valeurs = new Map([[idDemande, new Date().toISOString()]]);
    return {
      async saveAsync() { return null; },
      async getAsync(cle) { return valeurs.get(cle) ?? null; },
      async removeAsync(cle) {
        const valeur = valeurs.get(cle) ?? null;
        valeurs.delete(cle);
        return valeur;
      }
    };
  }

  /** Les métadonnées du fournisseur de service, à donner au fournisseur d'identité. */
  function metadonnees() {
    return instance({ idDemande: '_metadonnees', cache: cacheVide() })
      .generateServiceProviderMetadata(null, certificatSignature ?? null);
  }

  /**
   * Une AuthnRequest, liée à une transaction neuve. L'application met `transaction` dans un cookie
   * (HttpOnly, Secure, SameSite=None : le retour arrive par un POST d'un autre site) et redirige vers `url`.
   * @param {{ retour?: string }} [demande]
   */
  async function creerDemande({ retour } = {}) {
    if (retour !== undefined && !retourValide(retour)) {
      throw erreur(CODES.ENTREE_INVALIDE, 'retour doit être un chemin de ce site, commençant par une seule barre oblique.');
    }
    const transaction = nouvelIdentifiant();
    const etat = nouvelIdentifiant();
    // Un NCName : une lettre ou un souligné d'abord (SAML core §1.3.4).
    const idDemande = `_${crypto.randomBytes(20).toString('hex')}`;
    const creeA = horloge();
    await magasinTransactions.poser(transaction, {
      type: 'saml', idDemande, etat, retour: retour ?? null, creeA
    }, dureeTransactionSecondes);
    const url = await instance({ idDemande, cache: cacheVide() }).getAuthorizeUrlAsync(etat, {});
    return { url, transaction, expireA: creeA + dureeTransactionSecondes * 1000 };
  }

  /** Bornes, DTD, chiffrement, assertions multiples et algorithmes : tout ce qui se voit en lisant le flux. */
  function lireEnFlux(xml) {
    let assertions = 0;
    let signatures = 0;
    const { racine } = lireAvecBornes(xml, limites, ({ nomLocal, attributs }) => {
      if (CHIFFRES.has(nomLocal)) throw erreur(CODES.SAML_CHIFFREE, 'Réponse chiffrée : non prise en charge.');
      if (nomLocal === 'Assertion' && ++assertions > 1) throw erreur(CODES.SAML_ASSERTIONS_MULTIPLES, 'Plus d\'une assertion dans la réponse.');
      if (nomLocal === 'Signature' && ++signatures > 2) throw erreur(CODES.SAML_SIGNATURE, 'Trop de signatures dans la réponse.');
      const permis = ALGORITHMES[nomLocal];
      if (permis) {
        const algorithme = Object.hasOwn(attributs, 'Algorithm') ? attributs.Algorithm : '';
        if (!permis.has(algorithme)) throw erreur(CODES.SAML_ALGORITHME_REFUSE, `Algorithme refusé dans ${nomLocal}.`);
      }
    });
    if (racine !== 'Response') throw erreur(CODES.SAML_STRUCTURE, "Ce n'est pas une réponse SAML.");
    if (assertions !== 1) throw erreur(CODES.SAML_STRUCTURE, 'La réponse doit porter une assertion.');
  }

  /** Ce qui se contrôle sur la réponse elle-même (enveloppe non forcément signée). */
  function controlerEnveloppe(document, idDemande) {
    const reponse = document.documentElement;
    if (reponse.namespaceURI !== NS.protocole || reponse.localName !== 'Response') {
      throw erreur(CODES.SAML_STRUCTURE, "Ce n'est pas une réponse SAML 2.0.");
    }
    if (attribut(reponse, 'Version') !== '2.0') throw erreur(CODES.SAML_STRUCTURE, 'Version SAML inattendue.');
    const statut = unSeul(reponse, NS.protocole, 'Status', CODES.SAML_STATUT, 'Status');
    const code = unSeul(statut, NS.protocole, 'StatusCode', CODES.SAML_STATUT, 'StatusCode');
    const valeur = attribut(code, 'Value');
    if (valeur !== SUCCES) {
      const lisible = /^urn:oasis:names:tc:SAML:2\.0:status:[A-Za-z]{1,40}$/.test(valeur || '') ? valeur.split(':').pop() : 'inconnu';
      throw erreur(CODES.SAML_STATUT, `Le fournisseur d'identité a refusé la connexion (${lisible}).`);
    }
    const destination = attribut(reponse, 'Destination');
    if (destination !== null && destination !== acsUrl) throw erreur(CODES.SAML_DESTINATION, 'Destination de la réponse inattendue.');
    const enReponseA = attribut(reponse, 'InResponseTo');
    if (enReponseA === null) throw erreur(CODES.SAML_IN_RESPONSE_TO, 'Réponse non sollicitée : InResponseTo absent.');
    if (!egal(enReponseA, idDemande)) throw erreur(CODES.SAML_IN_RESPONSE_TO, "La réponse ne répond pas à la demande de ce navigateur.");
    const emetteurs = enfants(reponse, NS.assertion, 'Issuer');
    if (emetteurs.length > 1) throw erreur(CODES.SAML_EMETTEUR, 'Plusieurs émetteurs sur la réponse.');
    if (emetteurs.length === 1 && emetteurs[0].textContent !== idpEntityId) throw erreur(CODES.SAML_EMETTEUR, 'Émetteur de la réponse inattendu.');
    const assertions = enfants(reponse, NS.assertion, 'Assertion');
    if (assertions.length !== 1 || partout(document, NS.assertion, 'Assertion').length !== 1
      || partout(document, '*', 'Assertion').length !== 1) {
      throw erreur(CODES.SAML_ASSERTIONS_MULTIPLES, 'La réponse doit porter exactement une assertion, à sa racine.');
    }
  }

  /** Les contrôles stricts, sur l'assertion telle que la signature la couvre (rendue par node-saml). */
  function controlerAssertion(xmlVerifie, idDemande, maintenant) {
    const document = analyser(xmlVerifie);
    const assertion = document.documentElement;
    if (assertion.namespaceURI !== NS.assertion || assertion.localName !== 'Assertion') {
      throw erreur(CODES.SAML_STRUCTURE, "Le contenu signé n'est pas une assertion.");
    }
    if (attribut(assertion, 'Version') !== '2.0') throw erreur(CODES.SAML_STRUCTURE, "Version d'assertion inattendue.");
    const idAssertion = attribut(assertion, 'ID');
    if (!idAssertion || idAssertion.length > 256) throw erreur(CODES.SAML_STRUCTURE, 'Assertion sans identifiant.');
    instant(attribut(assertion, 'IssueInstant'), 'IssueInstant');

    // Émetteur
    const emetteur = unSeul(assertion, NS.assertion, 'Issuer', CODES.SAML_EMETTEUR, "Émetteur de l'assertion");
    const formatEmetteur = attribut(emetteur, 'Format');
    if (formatEmetteur !== null && formatEmetteur !== FORMAT_ENTITE) throw erreur(CODES.SAML_EMETTEUR, "Format d'émetteur inattendu.");
    if (emetteur.textContent !== idpEntityId) throw erreur(CODES.SAML_EMETTEUR, "Émetteur de l'assertion inattendu.");

    // Sujet et confirmation bearer
    const sujet = unSeul(assertion, NS.assertion, 'Subject', CODES.SAML_STRUCTURE, 'Subject');
    const nameIdElement = unSeul(sujet, NS.assertion, 'NameID', CODES.SAML_STRUCTURE, 'NameID');
    const nameIdBrut = nameIdElement.textContent;
    const nameId = nameIdBrut.trim();
    if (!nameId || nameId.length > 1024) throw erreur(CODES.SAML_STRUCTURE, 'NameID vide ou trop long.');
    const confirmations = enfants(sujet, NS.assertion, 'SubjectConfirmation');
    let finConfirmation = null;
    const bonne = confirmations.find((confirmation) => {
      if (attribut(confirmation, 'Method') !== BEARER) return false;
      const donnees = enfants(confirmation, NS.assertion, 'SubjectConfirmationData');
      if (donnees.length !== 1) return false;
      const d = donnees[0];
      if (attribut(d, 'Recipient') !== acsUrl) return false;
      if (!egal(attribut(d, 'InResponseTo') || '', idDemande)) return false;
      const fin = instant(attribut(d, 'NotOnOrAfter'), 'NotOnOrAfter');
      if (fin === null || maintenant - toleranceMs >= fin) return false;
      const debut = instant(attribut(d, 'NotBefore'), 'NotBefore');
      if (debut !== null && maintenant + toleranceMs < debut) return false;
      finConfirmation = fin;
      return true;
    });
    if (!bonne) {
      // Le motif précis aide à régler le fournisseur d'identité ; il ne dit rien qu'un attaquant ne sache.
      const bearer = confirmations.filter((c) => attribut(c, 'Method') === BEARER)
        .map((c) => enfants(c, NS.assertion, 'SubjectConfirmationData')[0]).filter(Boolean);
      if (!bearer.length) throw erreur(CODES.SAML_CONFIRMATION, 'Aucune confirmation bearer dans l\'assertion.');
      if (!bearer.some((d) => attribut(d, 'Recipient') === acsUrl)) throw erreur(CODES.SAML_DESTINATION, 'Recipient de la confirmation inattendu.');
      if (!bearer.some((d) => egal(attribut(d, 'InResponseTo') || '', idDemande))) {
        throw erreur(CODES.SAML_IN_RESPONSE_TO, "L'assertion signée ne répond pas à la demande de ce navigateur.");
      }
      if (bearer.some((d) => attribut(d, 'NotOnOrAfter') === null)) throw erreur(CODES.SAML_CONFIRMATION, 'Confirmation bearer sans NotOnOrAfter.');
      throw erreur(CODES.SAML_EXPIREE, 'Confirmation bearer expirée ou pas encore valide.');
    }

    // Conditions
    const conditions = unSeul(assertion, NS.assertion, 'Conditions', CODES.SAML_STRUCTURE, 'Conditions');
    const debut = instant(attribut(conditions, 'NotBefore'), 'Conditions/NotBefore');
    const fin = instant(attribut(conditions, 'NotOnOrAfter'), 'Conditions/NotOnOrAfter');
    if (debut !== null && maintenant + toleranceMs < debut) throw erreur(CODES.SAML_PAS_ENCORE_VALIDE, 'Assertion pas encore valide.');
    if (fin !== null && maintenant - toleranceMs >= fin) throw erreur(CODES.SAML_EXPIREE, 'Assertion expirée.');
    const restrictions = enfants(conditions, NS.assertion, 'AudienceRestriction');
    if (!restrictions.length) throw erreur(CODES.SAML_AUDIENCE, 'Assertion sans AudienceRestriction.');
    for (const restriction of restrictions) {
      if (!enfants(restriction, NS.assertion, 'Audience').some((a) => a.textContent === entityId)) {
        throw erreur(CODES.SAML_AUDIENCE, "L'assertion n'est pas destinée à ce fournisseur de service.");
      }
    }

    // Authentification
    const authentifications = enfants(assertion, NS.assertion, 'AuthnStatement');
    if (!authentifications.length) throw erreur(CODES.SAML_STRUCTURE, 'Assertion sans AuthnStatement.');
    const authn = authentifications[0];
    const instantAuthentification = instant(attribut(authn, 'AuthnInstant'), 'AuthnInstant');
    if (instantAuthentification === null) throw erreur(CODES.SAML_STRUCTURE, 'AuthnInstant absent.');
    if (ageMaxAuthentificationSecondes !== undefined
      && maintenant - toleranceMs > instantAuthentification + ageMaxAuthentificationSecondes * 1000) {
      throw erreur(CODES.SAML_EXPIREE, 'Authentification trop ancienne.');
    }
    const finSession = instant(attribut(authn, 'SessionNotOnOrAfter'), 'SessionNotOnOrAfter');
    if (finSession !== null && maintenant - toleranceMs >= finSession) throw erreur(CODES.SAML_EXPIREE, 'Session du fournisseur expirée.');

    // Attributs : toujours une liste de textes par nom.
    const attributs = Object.create(null);
    for (const declaration of enfants(assertion, NS.assertion, 'AttributeStatement')) {
      for (const element of enfants(declaration, NS.assertion, 'Attribute')) {
        const nom = attribut(element, 'Name');
        if (!nom) continue;
        const valeurs = enfants(element, NS.assertion, 'AttributeValue').map((v) => v.textContent);
        attributs[nom] = (attributs[nom] || []).concat(valeurs);
      }
    }

    return {
      nameIdBrut,
      resultat: {
        nameId,
        formatNameId: attribut(nameIdElement, 'Format'),
        emetteur: idpEntityId,
        idAssertion,
        sessionIndex: attribut(authn, 'SessionIndex'),
        instantAuthentification,
        finSession,
        attributs
      },
      finValidite: Math.min(finConfirmation, fin ?? Infinity)
    };
  }

  function traduireRefus(cause) {
    const message = String(cause && cause.message || '');
    const code = /InResponseTo/i.test(message) ? CODES.SAML_IN_RESPONSE_TO
      : /subject confirmation|NotOnOrAfter/i.test(message) ? CODES.SAML_CONFIRMATION
      : /audience/i.test(message) ? CODES.SAML_AUDIENCE
        : /not yet valid/i.test(message) ? CODES.SAML_PAS_ENCORE_VALIDE
          : /expired/i.test(message) ? CODES.SAML_EXPIREE
            : /issuer/i.test(message) ? CODES.SAML_EMETTEUR
              : /signature|signed|cert/i.test(message) ? CODES.SAML_SIGNATURE
                : CODES.SAML_STRUCTURE;
    return erreur(code, 'Réponse SAML refusée.', cause);
  }

  /**
   * Vérifie la réponse reçue sur l'ACS (POST). `transaction` vient du cookie posé par creerDemande.
   * @param {{ samlResponse: string, relayState?: string, transaction: string }} entree
   */
  async function verifierReponse({ samlResponse, relayState, transaction } = {}) {
    // 1. La transaction d'abord : prise (donc effacée) avant toute analyse, même si la suite échoue.
    if (!identifiantValide(transaction)) throw erreur(CODES.TRANSACTION_INCONNUE, 'Aucune connexion en cours dans ce navigateur.');
    let enCours;
    try {
      enCours = await magasinTransactions.prendre(transaction);
    } catch (cause) {
      throw erreur(CODES.MAGASIN_INDISPONIBLE, 'Magasin des transactions indisponible.', cause);
    }
    if (!enCours || enCours.type !== 'saml' || typeof enCours.idDemande !== 'string' || typeof enCours.etat !== 'string') {
      throw erreur(CODES.TRANSACTION_INCONNUE, 'Aucune connexion SAML en cours dans ce navigateur.');
    }
    const maintenant = horloge();
    if (!Number.isFinite(enCours.creeA) || maintenant > enCours.creeA + dureeTransactionSecondes * 1000) {
      throw erreur(CODES.TRANSACTION_INCONNUE, 'La connexion en cours a expiré.');
    }
    if (typeof relayState !== 'string' || !egal(relayState, enCours.etat)) {
      throw erreur(CODES.ETAT_INVALIDE, "RelayState ne correspond pas à la demande de ce navigateur.");
    }

    // 2. Le base64, borné avant d'être décodé.
    if (typeof samlResponse !== 'string' || samlResponse.length > limites.octetsMax * 2) {
      throw erreur(CODES.XML_TROP_GRAND, 'Réponse SAML absente ou trop grande.');
    }
    const base64 = samlResponse.replace(/[\r\n\t ]/g, '');
    if (!base64 || base64.length % 4 !== 0 || !BASE64.test(base64)) throw erreur(CODES.ENTREE_INVALIDE, 'Réponse SAML : base64 invalide.');
    if (base64.length > Math.ceil(limites.octetsMax / 3) * 4) throw erreur(CODES.XML_TROP_GRAND, 'Document XML trop grand.');
    let xml;
    try {
      xml = new TextDecoder('utf-8', { fatal: true }).decode(Buffer.from(base64, 'base64'));
    } catch (cause) {
      throw erreur(CODES.XML_INVALIDE, 'Réponse SAML : texte UTF-8 invalide.', cause);
    }

    // 3. Bornes et refus en flux, puis l'enveloppe.
    lireEnFlux(xml);
    controlerEnveloppe(analyser(xml), enCours.idDemande);

    // 4. La signature et les contrôles de node-saml (certificats épinglés, InResponseTo, émetteur, audience, dates).
    let profil;
    try {
      const sortie = await instance({ idDemande: enCours.idDemande, cache: cacheUnique(enCours.idDemande) })
        .validatePostResponseAsync({ SAMLResponse: base64 });
      if (!sortie || sortie.loggedOut || !sortie.profile) throw new Error('Pas de profil');
      profil = sortie.profile;
    } catch (cause) {
      throw traduireRefus(cause);
    }

    // 5. Nos contrôles stricts, sur le seul contenu signé.
    const { resultat, nameIdBrut, finValidite } = controlerAssertion(profil.getAssertionXml(), enCours.idDemande, maintenant);
    // Deux analyseurs (xml2js dans node-saml, xmldom ici) doivent lire le même NameID.
    if (profil.nameID !== nameIdBrut || profil.issuer !== idpEntityId) {
      throw erreur(CODES.SAML_STRUCTURE, 'Lectures divergentes de l\'assertion.');
    }

    // 6. Anti-rejeu, jusqu'à la fin de validité de l'assertion.
    const cle = 'saml:' + crypto.createHash('sha256').update(`${idpEntityId}\n${resultat.idAssertion}`, 'utf8').digest('hex');
    const ttl = Math.max(1, Math.ceil((finValidite + toleranceMs - maintenant) / 1000) + 1);
    let premiere;
    try {
      premiere = await magasinRejeu.markUsed(cle, ttl);
    } catch (cause) {
      throw erreur(CODES.MAGASIN_INDISPONIBLE, 'Magasin de rejeu indisponible.', cause);
    }
    if (premiere !== true) throw erreur(CODES.SAML_REJEU, 'Assertion déjà utilisée.');

    return { ...resultat, retour: enCours.retour ?? null };
  }

  return Object.freeze({ metadonnees, creerDemande, verifierReponse, entityId, acsUrl });
}

module.exports = { creerFournisseurSaml, ALGORITHMES_SAML: ALGORITHMES };
