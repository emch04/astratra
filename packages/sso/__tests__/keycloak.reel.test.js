// Preuve contre un VRAI fournisseur d'identité (Keycloak), et non un faux signé par le code du pack : les réponses
// SAML et les id_token sont produits et signés par Keycloak, et le parcours du navigateur (page de connexion,
// cookies, formulaire auto-posté, redirection) est joué pour de vrai par fetch.
//
// Lancé seulement si ASTRATRA_SSO_KEYCLOAK donne l'adresse d'un Keycloak jetable, par exemple :
//   docker run -d --name keycloak-essai -p 127.0.0.1:18080:8080 \
//     -e KC_BOOTSTRAP_ADMIN_USERNAME=admin -e KC_BOOTSTRAP_ADMIN_PASSWORD=<mot de passe> \
//     quay.io/keycloak/keycloak:26.4 start-dev
//   ASTRATRA_SSO_KEYCLOAK=http://localhost:18080 ASTRATRA_SSO_KEYCLOAK_ADMIN=<mot de passe> pnpm test
// L'essai crée (et recrée) un royaume « astratra-essai » avec ses clients et une personne d'essai.
const { URLSearchParams } = require('node:url');
const { creerFournisseurSaml, creerPartieOidc, CODES } = require('../src');

const fetch = (...args) => globalThis.fetch(...args);

const KEYCLOAK = process.env.ASTRATRA_SSO_KEYCLOAK;
const decrire = KEYCLOAK ? describe : describe.skip;

const ROYAUME = 'astratra-essai';
const SP = 'http://localhost:4999/saml/metadonnees';
const SP_DOC_SEUL = 'http://localhost:4999/saml/metadonnees-document-seul';
const ACS = 'http://localhost:4999/saml/acs';
const RETOUR_OIDC = 'http://localhost:4999/oidc/retour';
const SECRET_OIDC = 'secret-du-client-oidc-d-essai-local';
const PERSONNE = { nom: 'alice', email: 'alice@example.test', motDePasse: 'mot-de-passe-d-essai-local' };

/** Un navigateur minimal : garde les cookies par hôte, ne suit pas les redirections tout seul. */
function navigateur() {
  const cookies = new Map();
  async function aller(url, init = {}) {
    const entetes = { ...(init.headers || {}) };
    const jar = [...cookies.entries()].map(([k, v]) => `${k}=${v}`).join('; ');
    if (jar) entetes.cookie = jar;
    const reponse = await fetch(url, { ...init, headers: entetes, redirect: 'manual' });
    for (const ligne of reponse.headers.getSetCookie()) {
      const [paire] = ligne.split(';');
      const i = paire.indexOf('=');
      cookies.set(paire.slice(0, i).trim(), paire.slice(i + 1).trim());
    }
    return reponse;
  }
  return { aller };
}

const html = (texte) => texte.replace(/&amp;/g, '&').replace(/&quot;/g, '"').replace(/&#x3D;/g, '=').replace(/&#43;/g, '+').replace(/&#x2F;/g, '/').replace(/&lt;/g, '<').replace(/&gt;/g, '>');
const champ = (page, nom) => {
  const m = new RegExp(`name="${nom}"\\s+value="([^"]*)"`).exec(page) || new RegExp(`value="([^"]*)"\\s+name="${nom}"`).exec(page);
  return m ? html(m[1]) : null;
};

/** Ouvre l'adresse d'autorisation, remplit la page de connexion de Keycloak, rend la réponse finale. */
async function seConnecter(url) {
  const nav = navigateur();
  let reponse = await nav.aller(url);
  // Les redirections internes de Keycloak, s'il y en a, avant la page de connexion.
  for (let i = 0; i < 5 && reponse.status >= 300 && reponse.status < 400; i += 1) {
    reponse = await nav.aller(new URL(reponse.headers.get('location'), url).href);
  }
  const page = await reponse.text();
  const action = /<form[^>]*id="kc-form-login"[^>]*action="([^"]+)"/.exec(page);
  if (!action) throw new Error(`Page de connexion de Keycloak introuvable (statut ${reponse.status})`);
  return nav.aller(html(action[1]), {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ username: PERSONNE.nom, password: PERSONNE.motDePasse, credentialId: '' }).toString()
  });
}

async function admin(chemin, init = {}) {
  const jeton = await fetch(`${KEYCLOAK}/realms/master/protocol/openid-connect/token`, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ grant_type: 'password', client_id: 'admin-cli', username: 'admin', password: process.env.ASTRATRA_SSO_KEYCLOAK_ADMIN || '' })
  }).then((r) => r.json());
  if (!jeton.access_token) throw new Error('Connexion administrateur à Keycloak impossible (ASTRATRA_SSO_KEYCLOAK_ADMIN ?)');
  return fetch(`${KEYCLOAK}/admin${chemin}`, {
    ...init,
    headers: { authorization: `Bearer ${jeton.access_token}`, 'content-type': 'application/json', ...(init.headers || {}) }
  });
}

const clientSaml = (clientId, { signerAssertion }) => ({
  clientId,
  protocol: 'saml',
  enabled: true,
  redirectUris: [ACS],
  attributes: {
    'saml.server.signature': 'true',
    'saml.assertion.signature': signerAssertion ? 'true' : 'false',
    'saml.signature.algorithm': 'RSA_SHA256',
    'saml.client.signature': 'false',
    'saml.encrypt': 'false',
    'saml.force.post.binding': 'true',
    'saml_force_name_id_format': 'true',
    'saml_name_id_format': 'email',
    'saml.authnstatement': 'true',
    'saml_assertion_consumer_url_post': ACS
  },
  protocolMappers: [{
    name: 'email', protocol: 'saml', protocolMapper: 'saml-user-property-mapper',
    config: { 'user.attribute': 'email', 'attribute.name': 'email', 'attribute.nameformat': 'Basic' }
  }]
});

let certificatIdp;
const IDP = () => `${KEYCLOAK}/realms/${ROYAUME}`;

decrire('contre un vrai Keycloak', () => {
  jest.setTimeout(60_000);

  beforeAll(async () => {
    await admin(`/realms/${ROYAUME}`, { method: 'DELETE' });
    const cree = await admin('/realms', {
      method: 'POST',
      body: JSON.stringify({
        realm: ROYAUME,
        enabled: true,
        users: [{
          username: PERSONNE.nom, email: PERSONNE.email, emailVerified: true, firstName: 'Alice', lastName: 'Essai', enabled: true,
          credentials: [{ type: 'password', value: PERSONNE.motDePasse, temporary: false }]
        }],
        clients: [
          clientSaml(SP, { signerAssertion: true }),
          clientSaml(SP_DOC_SEUL, { signerAssertion: false }),
          {
            clientId: 'application-essai', protocol: 'openid-connect', enabled: true, publicClient: false,
            secret: SECRET_OIDC, redirectUris: [RETOUR_OIDC], standardFlowEnabled: true, directAccessGrantsEnabled: false,
            attributes: { 'pkce.code.challenge.method': 'S256' }
          }
        ]
      })
    });
    if (cree.status !== 201) throw new Error(`Création du royaume : ${cree.status} ${await cree.text()}`);
    const descripteur = await fetch(`${IDP()}/protocol/saml/descriptor`).then((r) => r.text());
    certificatIdp = /<ds:X509Certificate>([^<]+)<\/ds:X509Certificate>/.exec(descripteur)[1];
  });

  afterAll(async () => {
    await admin(`/realms/${ROYAUME}`, { method: 'DELETE' });
  });

  const fournisseur = (entityId = SP) => creerFournisseurSaml({
    entityId, acsUrl: ACS, certificatsIdp: [certificatIdp], idpEntityId: IDP(), idpSsoUrl: `${IDP()}/protocol/saml`
  });

  async function reponseKeycloak(sp) {
    const { url, transaction } = await sp.creerDemande({ retour: '/accueil' });
    const reponse = await seConnecter(url);
    const page = await reponse.text();
    const samlResponse = champ(page, 'SAMLResponse');
    if (!samlResponse) throw new Error(`Pas de SAMLResponse (statut ${reponse.status}) : ${page.slice(0, 300)}`);
    return { samlResponse, relayState: champ(page, 'RelayState'), transaction };
  }

  test('SAML : une vraie réponse de Keycloak (réponse et assertion signées) est acceptée', async () => {
    const sp = fournisseur();
    const { samlResponse, relayState, transaction } = await reponseKeycloak(sp);
    const xml = Buffer.from(samlResponse, 'base64').toString('utf8');
    expect(xml).toContain('http://www.w3.org/2001/04/xmldsig-more#rsa-sha256');
    const resultat = await sp.verifierReponse({ samlResponse, relayState, transaction });
    expect(resultat).toMatchObject({ nameId: PERSONNE.email, emetteur: IDP(), retour: '/accueil' });
    expect(resultat.attributs.email).toEqual([PERSONNE.email]);
  });

  test('SAML : la même vraie réponse, rejouée, est refusée', async () => {
    const sp = fournisseur();
    const r = await reponseKeycloak(sp);
    await sp.verifierReponse(r);
    await expect(sp.verifierReponse(r)).rejects.toMatchObject({ code: CODES.TRANSACTION_INCONNUE });
  });

  test('SAML : une vraie réponse dont le NameID est modifié est refusée (signature)', async () => {
    const sp = fournisseur();
    const r = await reponseKeycloak(sp);
    const xml = Buffer.from(r.samlResponse, 'base64').toString('utf8').replace(PERSONNE.email, 'admin@example.test');
    await expect(sp.verifierReponse({ ...r, samlResponse: Buffer.from(xml).toString('base64') })).rejects.toMatchObject({ code: CODES.SAML_SIGNATURE });
  });

  test('SAML : une vraie réponse postée dans un autre navigateur (autre transaction) est refusée', async () => {
    const sp = fournisseur();
    const r = await reponseKeycloak(sp);
    const autre = await sp.creerDemande();
    await expect(sp.verifierReponse({ ...r, transaction: autre.transaction })).rejects.toMatchObject({ code: CODES.ETAT_INVALIDE });
  });

  test('SAML : un autre certificat épinglé refuse la vraie réponse', async () => {
    const fs = require('node:fs');
    const path = require('node:path');
    const sp = creerFournisseurSaml({
      entityId: SP, acsUrl: ACS, idpEntityId: IDP(), idpSsoUrl: `${IDP()}/protocol/saml`,
      certificatsIdp: [fs.readFileSync(path.join(__dirname, 'fixtures', 'autre-idp-essai.crt'), 'utf8')]
    });
    const r = await reponseKeycloak(sp);
    await expect(sp.verifierReponse(r)).rejects.toMatchObject({ code: CODES.SAML_SIGNATURE });
  });

  test('SAML : le réglage par défaut de Keycloak (document signé, assertion non signée) est refusé', async () => {
    const sp = fournisseur(SP_DOC_SEUL);
    const r = await reponseKeycloak(sp);
    await expect(sp.verifierReponse(r)).rejects.toMatchObject({ code: CODES.SAML_SIGNATURE });
  });

  const partie = () => creerPartieOidc({
    emetteur: IDP(), clientId: 'application-essai', secretClient: SECRET_OIDC, redirectUri: RETOUR_OIDC,
    fetch: globalThis.fetch, httpLocalPermis: true
  });

  async function retourKeycloak(rp) {
    const { url, transaction } = await rp.demarrer({ retour: '/accueil' });
    const reponse = await seConnecter(url);
    const lieu = reponse.headers.get('location');
    if (reponse.status !== 302 || !lieu || !lieu.startsWith(RETOUR_OIDC)) throw new Error(`Retour OIDC inattendu : ${reponse.status} ${lieu}`);
    return { transaction, parametres: new URL(lieu).searchParams };
  }

  test('OIDC : un vrai code de Keycloak s\'échange, l\'id_token est vérifié (signature JWKS, nonce, iss)', async () => {
    const rp = partie();
    const { transaction, parametres } = await retourKeycloak(rp);
    expect(parametres.get('iss')).toBe(IDP());
    const resultat = await rp.terminer({ transaction, parametres });
    expect(resultat.emetteur).toBe(IDP());
    expect(resultat.revendications.email).toBe(PERSONNE.email);
    expect(resultat.sujet).toMatch(/^[0-9a-f-]{36}$/);
    expect(resultat.retour).toBe('/accueil');
  });

  test('OIDC : le même retour rejoué est refusé', async () => {
    const rp = partie();
    const r = await retourKeycloak(rp);
    await rp.terminer(r);
    await expect(rp.terminer(r)).rejects.toMatchObject({ code: CODES.TRANSACTION_INCONNUE });
  });

  test('OIDC : un vrai code présenté dans un autre navigateur est refusé (state)', async () => {
    const rp = partie();
    const r = await retourKeycloak(rp);
    const autre = await rp.demarrer();
    await expect(rp.terminer({ transaction: autre.transaction, parametres: r.parametres })).rejects.toMatchObject({ code: CODES.OIDC_REPONSE_INVALIDE });
  });
});
