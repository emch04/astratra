// Un faux fournisseur d'identité pour les essais : il écrit des réponses SAML et les signe avec xml-crypto
// (bibliothèque, pas de signature écrite à la main). Les clés et certificats d'essai sont dans ../fixtures.
// La preuve contre un vrai fournisseur d'identité est dans keycloak.reel.test.js.
const fs = require('node:fs');
const path = require('node:path');
const zlib = require('node:zlib');
const { randomBytes } = require('node:crypto');
const { SignedXml } = require('xml-crypto');

const lire = (nom) => fs.readFileSync(path.join(__dirname, '..', 'fixtures', nom), 'utf8');
const CLES = {
  idp: { cle: lire('idp-essai.key'), certificat: lire('idp-essai.crt') },
  autre: { cle: lire('autre-idp-essai.key'), certificat: lire('autre-idp-essai.crt') },
  sp: { cle: lire('sp-essai.key'), certificat: lire('sp-essai.crt') }
};

const SP = 'https://sp.example.test/saml/metadonnees';
const ACS = 'https://sp.example.test/saml/acs';
const IDP = 'https://idp.example.test/realms/essai';
const IDP_SSO = 'https://idp.example.test/realms/essai/protocol/saml';

const ALGO = {
  sha256: { signature: 'http://www.w3.org/2001/04/xmldsig-more#rsa-sha256', empreinte: 'http://www.w3.org/2001/04/xmlenc#sha256' },
  sha1: { signature: 'http://www.w3.org/2000/09/xmldsig#rsa-sha1', empreinte: 'http://www.w3.org/2000/09/xmldsig#sha1' }
};
const EXC = 'http://www.w3.org/2001/10/xml-exc-c14n#';
const ENVELOPPE = 'http://www.w3.org/2000/09/xmldsig#enveloped-signature';

const iso = (ms) => new Date(ms).toISOString();
const idXml = () => `_${randomBytes(16).toString('hex')}`;
const echapper = (texte) => String(texte).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

/** L'identifiant de la demande et le RelayState, relus dans l'adresse rendue par creerDemande. */
function lireDemande(url) {
  const adresse = new URL(url);
  const xml = zlib.inflateRawSync(Buffer.from(adresse.searchParams.get('SAMLRequest'), 'base64')).toString('utf8');
  const id = /\sID="([^"]+)"/.exec(xml)[1];
  return { id, xml, relayState: adresse.searchParams.get('RelayState'), adresse };
}

/**
 * Une assertion. Chaque champ se règle ; `null` retire l'attribut ou l'élément.
 */
function assertion(o = {}) {
  const maintenant = o.maintenant ?? Date.now();
  const id = o.idAssertion ?? idXml();
  const enReponseA = o.inResponseToAssertion === undefined ? o.idDemande : o.inResponseToAssertion;
  const finConfirmation = o.finConfirmation === undefined ? iso(maintenant + 5 * 60_000) : o.finConfirmation;
  const scd = [
    finConfirmation === null ? '' : ` NotOnOrAfter="${finConfirmation}"`,
    o.debutConfirmation ? ` NotBefore="${o.debutConfirmation}"` : '',
    (o.destinataire === undefined ? ACS : o.destinataire) === null ? '' : ` Recipient="${o.destinataire ?? ACS}"`,
    enReponseA === null ? '' : ` InResponseTo="${enReponseA}"`
  ].join('');
  const attributs = Object.entries(o.attributs ?? { email: ['alice@example.test'], groupes: ['compta', 'direction'] })
    .map(([nom, valeurs]) => `<saml:Attribute Name="${echapper(nom)}">${valeurs.map((v) => `<saml:AttributeValue>${echapper(v)}</saml:AttributeValue>`).join('')}</saml:Attribute>`)
    .join('');
  const conditions = o.conditions === null ? '' : `<saml:Conditions NotBefore="${o.debutConditions ?? iso(maintenant - 60_000)}" NotOnOrAfter="${o.finConditions ?? iso(maintenant + 5 * 60_000)}"><saml:AudienceRestriction><saml:Audience>${echapper(o.audience ?? SP)}</saml:Audience></saml:AudienceRestriction></saml:Conditions>`;
  const nameId = o.nameIdXml ?? echapper(o.nameId ?? 'alice@example.test');
  return `<saml:Assertion xmlns:saml="urn:oasis:names:tc:SAML:2.0:assertion"${o.espacesSupplementaires ?? ''} ID="${id}" Version="2.0" IssueInstant="${iso(maintenant)}">`
    + `<saml:Issuer>${echapper(o.emetteur ?? IDP)}</saml:Issuer>`
    + `<saml:Subject><saml:NameID Format="urn:oasis:names:tc:SAML:1.1:nameid-format:emailAddress">${nameId}</saml:NameID>`
    + `<saml:SubjectConfirmation Method="${o.methode ?? 'urn:oasis:names:tc:SAML:2.0:cm:bearer'}"><saml:SubjectConfirmationData${scd}/></saml:SubjectConfirmation></saml:Subject>`
    + conditions
    + `<saml:AuthnStatement AuthnInstant="${o.instantAuthn ?? iso(maintenant - 1000)}" SessionIndex="session-1"><saml:AuthnContext><saml:AuthnContextClassRef>urn:oasis:names:tc:SAML:2.0:ac:classes:PasswordProtectedTransport</saml:AuthnContextClassRef></saml:AuthnContext></saml:AuthnStatement>`
    + `<saml:AttributeStatement>${attributs}</saml:AttributeStatement>`
    + (o.apresAttributs ?? '')
    + '</saml:Assertion>';
}

/** Une réponse qui enveloppe `contenu` (une ou plusieurs assertions, signées ou non). */
function reponse(contenu, o = {}) {
  const maintenant = o.maintenant ?? Date.now();
  const enReponseA = o.inResponseToReponse === undefined ? o.idDemande : o.inResponseToReponse;
  const statut = o.statut ?? 'urn:oasis:names:tc:SAML:2.0:status:Success';
  return `<samlp:Response xmlns:samlp="urn:oasis:names:tc:SAML:2.0:protocol" xmlns:saml="urn:oasis:names:tc:SAML:2.0:assertion" ID="${o.idReponse ?? idXml()}" Version="2.0" IssueInstant="${iso(maintenant)}"`
    + `${(o.destination === undefined ? ACS : o.destination) === null ? '' : ` Destination="${o.destination ?? ACS}"`}`
    + `${enReponseA === null ? '' : ` InResponseTo="${enReponseA}"`}>`
    + `<saml:Issuer>${echapper(o.emetteur ?? IDP)}</saml:Issuer>`
    + (o.extensions ?? '')
    + `<samlp:Status><samlp:StatusCode Value="${statut}"/></samlp:Status>`
    + contenu
    + '</samlp:Response>';
}

/** Signe l'élément choisi (par son nom local) du document, signature placée après son Issuer. */
function signer(xml, { element = 'Assertion', cle = CLES.idp.cle, algo = 'sha256', certificatKeyInfo } = {}) {
  const signature = new SignedXml({
    privateKey: cle,
    canonicalizationAlgorithm: EXC,
    signatureAlgorithm: ALGO[algo].signature,
    ...(certificatKeyInfo ? { publicCert: certificatKeyInfo } : {})
  });
  const chemin = `//*[local-name(.)='${element}']`;
  signature.addReference({ xpath: chemin, digestAlgorithm: ALGO[algo].empreinte, transforms: [ENVELOPPE, EXC] });
  signature.computeSignature(xml, {
    prefix: 'ds',
    location: { reference: `${chemin}/*[local-name(.)='Issuer']`, action: 'after' }
  });
  return signature.getSignedXml();
}

const encoder = (xml) => Buffer.from(xml, 'utf8').toString('base64');

/** Une réponse complète, assertion signée, prête à poster. */
function reponseSignee(o = {}) {
  const signee = signer(assertion(o), { cle: o.cle, algo: o.algo, certificatKeyInfo: o.certificatKeyInfo });
  let xml = reponse(signee, o);
  if (o.signerReponse) xml = signer(xml, { element: 'Response', cle: o.cle, algo: o.algo });
  return xml;
}

module.exports = { CLES, SP, ACS, IDP, IDP_SSO, lireDemande, assertion, reponse, signer, encoder, reponseSignee, iso, idXml };
