# @astratra/sso

La connexion d'entreprise pour un serveur Node : **fournisseur de service SAML 2.0** et **partie de confiance
OpenID Connect**, liés au navigateur, bornés avant toute analyse, sans une ligne de cryptographie ni de
canonicalisation XML écrite à la main. MIT.

```sh
npm install @astratra/sso
```

Node 22.12 ou plus récent.

## Ce qui fait le travail

| Partie | Bibliothèque | Ce qu'elle vérifie |
| --- | --- | --- |
| SAML | [`@node-saml/node-saml`](https://github.com/node-saml/node-saml) 5.2, sur [`xml-crypto`](https://github.com/node-saml/xml-crypto) 6 et [`@xmldom/xmldom`](https://github.com/xmldom/xmldom) | signature XML (exc-c14n, RSA-SHA256) contre les certificats épinglés, InResponseTo, émetteur, audience, dates |
| OIDC | [`openid-client`](https://github.com/panva/openid-client) 6.9 (sur `oauth4webapi` et `jose`) | découverte, PKCE, `state`, `iss` (RFC 9207), `nonce`, signature de l'id_token par JWKS, `aud`, `azp`, `exp` |
| Bornes | [`sax`](https://github.com/isaacs/sax-js) | lecture en flux, temps linéaire |

Ce pack ajoute autour ce qu'une bibliothèque ne peut pas savoir ou ne contrôle qu'à moitié :

- **lien au navigateur** : chaque demande crée une *transaction* dont l'identifiant va dans un cookie. La réponse
  n'est acceptée qu'avec ce cookie, une seule fois. Ni réponse non sollicitée (lancée par le fournisseur), ni
  connexion forcée d'une victime dans le compte de l'attaquant ;
- **bornes avant toute analyse** du XML reçu : taille, nœuds, attributs, espaces de noms en portée, profondeur.
  DTD, entités et instructions de traitement refusées. Un XML de 55 Ko aux 1 000 espaces de noms est refusé en
  moins d'une milliseconde ;
- **contrôles stricts sur le seul contenu signé** : `InResponseTo` lu dans l'assertion signée et égal à la demande
  de ce navigateur, `Issuer`, `Audience`, `Recipient` et `NotOnOrAfter` d'une confirmation *bearer*, `Conditions`
  avec tolérance, `AuthnStatement` ; `Status` Success et `Destination` sur la réponse ;
- **algorithmes** : RSA-SHA256/512 et SHA-256/512 seulement. SHA-1, que xml-crypto accepte encore, est refusé ;
- **refus nets** : assertion, NameID ou attributs chiffrés (non pris en charge), plus d'une assertion dans tout le
  document (enveloppement de signature, XSW), assertion déjà vue (magasin de rejeu) ;
- **garde SSRF** sur toutes les requêtes OIDC sortantes (découverte, JWKS, échange du code) : par défaut, seules
  les adresses publiques en https, résolues et vérifiées avant la connexion ;
- **id_token toujours vérifié** par signature, même reçu en TLS du point d'échange (openid-client ne le fait pas
  d'office).

## SAML : un fournisseur de service

```js
const { creerFournisseurSaml, creerMagasinTransactionsRedis, creerMagasinRejeuRedis } = require('@astratra/sso');

const saml = creerFournisseurSaml({
  entityId: 'https://app.example.test/saml/metadonnees',
  acsUrl: 'https://app.example.test/saml/acs',
  idpEntityId: 'https://idp.example.test/realms/entreprise',
  idpSsoUrl: 'https://idp.example.test/realms/entreprise/protocol/saml',
  certificatsIdp: [process.env.SAML_CERTIFICAT_IDP],       // deux pendant une rotation
  magasinTransactions: creerMagasinTransactionsRedis({ client: redis }),
  magasinRejeu: creerMagasinRejeuRedis({ client: redis }),
  toleranceSecondes: 60
});
```

- `saml.metadonnees()` : le XML à donner au fournisseur d'identité (`WantAssertionsSigned="true"`).
- `await saml.creerDemande({ retour })` → `{ url, transaction, expireA }` : une AuthnRequest (HTTP-Redirect).
- `await saml.verifierReponse({ samlResponse, relayState, transaction })` → `{ nameId, formatNameId, emetteur,
  idAssertion, sessionIndex, instantAuthentification, finSession, attributs, retour }`. Chaque attribut est une
  liste de textes.

Options : `exigerReponseSignee` (la réponse entière aussi ; l'assertion l'est toujours), `formatNameId`,
`forcerAuthentification`, `ageMaxAuthentificationSecondes`, `dureeTransactionSecondes` (600), `signature: { cle,
certificat }` pour signer les demandes, `bornes` (`octetsMax` 256 Kio, `noeudsMax` 2 000,
`attributsParElementMax` 32, `espacesDeNomsMax` 32, `profondeurMax` 24) et `horloge` (les contrôles de node-saml
suivent, eux, l'horloge du système).

**Réglage du fournisseur d'identité** : il doit **signer les assertions** (sous Keycloak, « Sign assertions » ;
le réglage par défaut, qui ne signe que le document, est refusé), en RSA-SHA256, sans chiffrement.

## OIDC : une partie de confiance

```js
const { creerPartieOidc } = require('@astratra/sso');

const oidc = creerPartieOidc({
  emetteur: 'https://idp.example.test/realms/entreprise',
  clientId: 'mon-application',
  secretClient: await coffre.lire('oidc-secret'),   // jamais en clair dans la base ni dans les journaux
  redirectUri: 'https://app.example.test/oidc/retour',
  magasinTransactions: creerMagasinTransactionsRedis({ client: redis })
  // fetch: maGarde,  // facultatif : sinon creerFetchGarde() (adresses publiques en https seulement)
});
```

- `await oidc.demarrer({ retour, parametres })` → `{ url, transaction, expireA }`. `parametres` ajoute par exemple
  `prompt` ou `login_hint` ; `state`, `nonce`, PKCE, `redirect_uri` et `scope` ne se remplacent pas.
- `await oidc.terminer({ transaction, parametres: req.query })` → `{ sujet, emetteur, revendications, jetons,
  retour }`. L'adresse de retour est reconstruite depuis `redirectUri` : l'en-tête Host n'est jamais cru. Le lien
  durable avec un compte est `sujet` (le `sub`), jamais l'adresse électronique.

## Intégration Express

```js
const express = require('express');
const { ErreurSso } = require('@astratra/sso');

const app = express();
const COOKIE = '__Host-sso';
const lireCookie = (req) => (req.headers.cookie || '').split('; ').find((c) => c.startsWith(`${COOKIE}=`))?.slice(COOKIE.length + 1);

// SAML : le retour est un POST venu du fournisseur (un autre site) : le cookie doit être SameSite=None.
app.get('/saml/metadonnees', (req, res) => res.type('application/samlmetadata+xml').send(saml.metadonnees()));

app.get('/saml/connexion', async (req, res, next) => {
  try {
    const { url, transaction } = await saml.creerDemande({ retour: '/tableau' });
    res.cookie(COOKIE, transaction, { httpOnly: true, secure: true, sameSite: 'none', path: '/', maxAge: 10 * 60_000 });
    res.redirect(303, url);
  } catch (e) { next(e); }
});

app.post('/saml/acs', express.urlencoded({ extended: false, limit: '512kb' }), async (req, res) => {
  const transaction = lireCookie(req);
  res.clearCookie(COOKIE, { httpOnly: true, secure: true, sameSite: 'none', path: '/' });
  try {
    const profil = await saml.verifierReponse({ samlResponse: req.body.SAMLResponse, relayState: req.body.RelayState, transaction });
    const compte = await comptes.trouverParLienSaml(profil.emetteur, profil.nameId);   // jamais créer un compte d'office
    await ouvrirSession(req, res, compte);                                              // nouvelle session (fixation)
    res.redirect(303, profil.retour ?? '/');
  } catch (e) {
    if (e instanceof ErreurSso) {
      journal.warn({ code: e.code, cause: e.cause?.message }, 'connexion SAML refusée');
      return res.status(400).send('Connexion refusée.');
    }
    throw e;
  }
});

// OIDC : le retour est une navigation GET, SameSite=Lax suffit.
app.get('/oidc/connexion', async (req, res, next) => {
  try {
    const { url, transaction } = await oidc.demarrer({ retour: '/tableau' });
    res.cookie(COOKIE, transaction, { httpOnly: true, secure: true, sameSite: 'lax', path: '/', maxAge: 10 * 60_000 });
    res.redirect(303, url);
  } catch (e) { next(e); }
});

app.get('/oidc/retour', async (req, res) => {
  const transaction = lireCookie(req);
  res.clearCookie(COOKIE, { httpOnly: true, secure: true, sameSite: 'lax', path: '/' });
  try {
    const profil = await oidc.terminer({ transaction, parametres: req.query });
    const compte = await comptes.trouverParLienOidc(profil.emetteur, profil.sujet);
    await ouvrirSession(req, res, compte);
    res.redirect(303, profil.retour ?? '/');
  } catch (e) {
    if (e instanceof ErreurSso) return res.status(400).send('Connexion refusée.');
    throw e;
  }
});
```

## Plusieurs organisations

Créer un fournisseur (ou une partie) par organisation, à partir de sa configuration, et le garder en cache. Une
organisation ne doit jamais pouvoir se connecter avec les réglages d'une autre : la transaction porte le type
(`saml` ou `oidc`), et le lien d'un compte se fait sur le couple (`emetteur`, `nameId`) ou (`emetteur`, `sujet`).
Avec des émetteurs réglés par les clients eux-mêmes, garder la garde SSRF par défaut (ou une garde équivalente).

## Magasins

Les versions mémoire ne valent que pour une seule instance. Pour plusieurs instances :
`creerMagasinTransactionsRedis({ client })` (SET NX EX puis GETDEL, Redis 6.2 ou plus) et
`creerMagasinRejeuRedis({ client })`. `client` est un client node-redis ; avec ioredis, donner
`envoyer: (args) => client.call(...args)`. Tout objet `{ markUsed(cle, ttlSecondes) }`, comme le magasin de rejeu
de `@astratra/security`, convient aussi pour le rejeu.

## Erreurs

Toute erreur est une `ErreurSso` au `code` stable (`CODES`) : `transaction-inconnue`, `etat-invalide`,
`xml-trop-d-espaces-de-noms`, `xml-dtd-interdite`, `saml-signature-invalide`, `saml-in-response-to`,
`saml-algorithme-refuse`, `saml-rejeu`, `oidc-reponse-invalide`, `reseau-refuse`… Le message ne contient jamais le
contenu reçu ni le secret ; la cause d'origine reste dans `cause`, pour le journal du serveur seulement.

## Essais

`pnpm test` joue les cas permis et les essais d'attaque (signature falsifiée, mauvais certificat, KeyInfo
étranger, XSW, commentaire dans le NameID, DTD et XXE, rejeu, InResponseTo absent ou faux ou pris sur la réponse
non signée, réponse non sollicitée, connexion forcée, Issuer, Audience, Recipient et Destination faux, expiration,
SHA-1, bornes ; côté OIDC : `state` rejoué, `nonce` faux, id_token d'un autre émetteur, clé étrangère, `alg: none`,
garde SSRF). `keycloak.reel.test.js` rejoue le parcours complet contre un vrai Keycloak (voir l'en-tête du
fichier pour le lancer).
