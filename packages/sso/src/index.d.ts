/** Magasin des transactions : un aller-retour chez le fournisseur d'identité. `prendre` lit ET efface. */
export interface MagasinTransactions {
  poser(cle: string, valeur: unknown, ttlSecondes: number): Promise<void>;
  prendre(cle: string): Promise<any>;
}

/** Magasin de rejeu : vrai la première fois qu'une clé est marquée, faux ensuite (même interface que @astratra/security). */
export interface MagasinRejeu {
  markUsed(cle: string, ttlSecondes: number): Promise<boolean>;
}

/** Bornes posées avant toute analyse du XML reçu. */
export interface BornesXml {
  /** Taille du XML décodé, en octets. Défaut 262 144 (256 Kio). */
  octetsMax?: number;
  /** Éléments, commentaires et sections CDATA. Défaut 2 000. */
  noeudsMax?: number;
  /** Attributs d'un même élément. Défaut 32. */
  attributsParElementMax?: number;
  /** Espaces de noms en portée sur un élément (les siens et ceux de ses ancêtres). Défaut 32. */
  espacesDeNomsMax?: number;
  /** Profondeur d'imbrication. Défaut 24. */
  profondeurMax?: number;
}

export interface OptionsFournisseurSaml {
  /** Identifiant (entityID) de ce fournisseur de service. */
  entityId: string;
  /** Adresse de l'Assertion Consumer Service (POST), en https (http seulement sur localhost). */
  acsUrl: string;
  /** Certificat(s) épinglé(s) du fournisseur d'identité, PEM ou base64 DER ; 2 pendant une rotation (4 au plus). */
  certificatsIdp: string | string[];
  /** entityID du fournisseur d'identité : l'Issuer attendu, au caractère près. */
  idpEntityId: string;
  /** Adresse SSO (HTTP-Redirect) du fournisseur d'identité. */
  idpSsoUrl: string;
  /** Défaut : en mémoire (une seule instance). Plusieurs instances : creerMagasinRejeuRedis. */
  magasinRejeu?: MagasinRejeu;
  /** Défaut : en mémoire (une seule instance). Plusieurs instances : creerMagasinTransactionsRedis. */
  magasinTransactions?: MagasinTransactions;
  /** Millisecondes depuis l'époque, pour les contrôles de ce pack. node-saml contrôle aussi les dates avec l'horloge du système. Défaut Date.now. */
  horloge?: () => number;
  /** Tolérance sur les dates, de 0 à 300 s. Défaut 60. */
  toleranceSecondes?: number;
  /** Durée de vie d'une demande, de 30 à 3 600 s. Défaut 600. */
  dureeTransactionSecondes?: number;
  /** Refuser une authentification plus ancienne (AuthnInstant). */
  ageMaxAuthentificationSecondes?: number;
  /** Exiger aussi la signature de la réponse entière. L'assertion, elle, doit toujours être signée. Défaut false. */
  exigerReponseSignee?: boolean;
  /** Format de NameID demandé (NameIDPolicy). Défaut null : le fournisseur choisit. */
  formatNameId?: string | null;
  /** Demander une nouvelle saisie des identifiants (ForceAuthn). */
  forcerAuthentification?: boolean;
  /** Signer les AuthnRequest (RSA-SHA256) ; le certificat est publié dans les métadonnées. */
  signature?: { cle: string; certificat: string };
  bornes?: BornesXml;
}

export interface DemandeSaml {
  /** Adresse du fournisseur d'identité, où rediriger le navigateur. */
  url: string;
  /** À mettre dans un cookie HttpOnly, Secure, SameSite=None (le retour est un POST d'un autre site). */
  transaction: string;
  expireA: number;
}

export interface ProfilSaml {
  nameId: string;
  formatNameId: string | null;
  emetteur: string;
  idAssertion: string;
  sessionIndex: string | null;
  /** Millisecondes depuis l'époque. */
  instantAuthentification: number;
  finSession: number | null;
  /** Chaque attribut, toujours en liste de textes. */
  attributs: Record<string, string[]>;
  /** Le chemin donné à creerDemande, ou null. */
  retour: string | null;
}

export interface FournisseurSaml {
  readonly entityId: string;
  readonly acsUrl: string;
  /** Les métadonnées SP (XML) à donner au fournisseur d'identité. */
  metadonnees(): string;
  creerDemande(demande?: { retour?: string }): Promise<DemandeSaml>;
  verifierReponse(entree: { samlResponse: string; relayState?: string; transaction?: string }): Promise<ProfilSaml>;
}

export function creerFournisseurSaml(options: OptionsFournisseurSaml): FournisseurSaml;

export type FetchSortant = (url: string | URL, init?: any) => Promise<Response>;

export interface OptionsPartieOidc {
  /** L'émetteur (issuer) exact, en https. */
  emetteur: string;
  clientId: string;
  /** Absent pour un client public (methodeAuthentification 'none'). Au moins 16 caractères. */
  secretClient?: string;
  /** Adresse de retour enregistrée chez le fournisseur, sans paramètres. */
  redirectUri: string;
  /** Requêtes sortantes (découverte, JWKS, échange du code). Défaut : creerFetchGarde() (adresses publiques en https seulement). */
  fetch?: FetchSortant;
  magasinTransactions?: MagasinTransactions;
  /** Doit contenir « openid ». Défaut 'openid email profile'. */
  portee?: string;
  /** Défaut client_secret_basic avec un secret, none sans. */
  methodeAuthentification?: 'client_secret_basic' | 'client_secret_post' | 'none';
  dureeTransactionSecondes?: number;
  /** Tolérance sur exp, iat et nbf de l'id_token. Défaut 30. */
  toleranceSecondes?: number;
  /** Délai de chaque requête sortante. Défaut 10. */
  delaiSecondes?: number;
  /** Permettre http sur localhost (essais et développement seulement). Défaut false. */
  httpLocalPermis?: boolean;
}

export interface DemandeOidc {
  url: string;
  /** À mettre dans un cookie HttpOnly, Secure, SameSite=Lax. */
  transaction: string;
  expireA: number;
}

export interface ProfilOidc {
  /** Le `sub` : le lien durable entre un compte et ce fournisseur (jamais l'adresse électronique). */
  sujet: string;
  emetteur: string;
  revendications: Record<string, unknown>;
  jetons: { accessToken: string; idToken: string; refreshToken: string | null; expiresIn: number | null; tokenType: string };
  retour: string | null;
}

export interface PartieOidc {
  readonly emetteur: string;
  readonly clientId: string;
  readonly redirectUri: string;
  demarrer(demande?: { retour?: string; parametres?: Record<string, string> }): Promise<DemandeOidc>;
  terminer(entree: { transaction?: string; parametres: string | URLSearchParams | Record<string, unknown> }): Promise<ProfilOidc>;
}

export function creerPartieOidc(options: OptionsPartieOidc): PartieOidc;

export function creerFetchGarde(options?: {
  ports?: number[];
  delaiMs?: number;
  octetsMax?: number;
  resoudre?: (...args: any[]) => void;
  requete?: (...args: any[]) => any;
}): FetchSortant;

export function creerMagasinTransactionsMemoire(options?: { capacite?: number; maintenant?: () => number }): MagasinTransactions;
export function creerMagasinRejeuMemoire(options?: { capacite?: number; maintenant?: () => number }): MagasinRejeu;
export interface OptionsRedis {
  /** Un client node-redis v4 ou plus. */
  client?: { sendCommand(args: string[]): Promise<unknown> };
  /** Ou toute fonction qui envoie une commande brute (ioredis : (a) => client.call(...a)). */
  envoyer?: (args: string[]) => Promise<unknown>;
  prefixe?: string;
}
export function creerMagasinTransactionsRedis(options: OptionsRedis): MagasinTransactions;
export function creerMagasinRejeuRedis(options: OptionsRedis): MagasinRejeu;

export type CodeErreurSso =
  | 'configuration' | 'entree-invalide' | 'transaction-inconnue' | 'etat-invalide' | 'magasin-indisponible'
  | 'xml-trop-grand' | 'xml-trop-de-noeuds' | 'xml-trop-d-espaces-de-noms' | 'xml-trop-d-attributs' | 'xml-trop-profond'
  | 'xml-dtd-interdite' | 'xml-invalide'
  | 'saml-chiffree-non-prise-en-charge' | 'saml-assertions-multiples' | 'saml-algorithme-refuse' | 'saml-signature-invalide'
  | 'saml-statut-echec' | 'saml-emetteur' | 'saml-audience' | 'saml-destination' | 'saml-confirmation' | 'saml-in-response-to'
  | 'saml-expiree' | 'saml-pas-encore-valide' | 'saml-structure' | 'saml-rejeu'
  | 'oidc-decouverte' | 'oidc-refus-fournisseur' | 'oidc-reponse-invalide' | 'reseau-refuse' | 'reseau-echec';

export class ErreurSso extends Error {
  constructor(code: CodeErreurSso, message: string, options?: { cause?: unknown });
  readonly code: CodeErreurSso;
  /** Pour oidc-refus-fournisseur : le code d'erreur du fournisseur (access_denied…). */
  erreurFournisseur?: string;
}

export const CODES: Readonly<{
  CONFIGURATION: 'configuration'; ENTREE_INVALIDE: 'entree-invalide'; TRANSACTION_INCONNUE: 'transaction-inconnue';
  ETAT_INVALIDE: 'etat-invalide'; MAGASIN_INDISPONIBLE: 'magasin-indisponible';
  XML_TROP_GRAND: 'xml-trop-grand'; XML_TROP_DE_NOEUDS: 'xml-trop-de-noeuds'; XML_TROP_D_ESPACES_DE_NOMS: 'xml-trop-d-espaces-de-noms';
  XML_TROP_D_ATTRIBUTS: 'xml-trop-d-attributs'; XML_TROP_PROFOND: 'xml-trop-profond'; XML_DTD_INTERDITE: 'xml-dtd-interdite';
  XML_INVALIDE: 'xml-invalide';
  SAML_CHIFFREE: 'saml-chiffree-non-prise-en-charge'; SAML_ASSERTIONS_MULTIPLES: 'saml-assertions-multiples';
  SAML_ALGORITHME_REFUSE: 'saml-algorithme-refuse'; SAML_SIGNATURE: 'saml-signature-invalide'; SAML_STATUT: 'saml-statut-echec';
  SAML_EMETTEUR: 'saml-emetteur'; SAML_AUDIENCE: 'saml-audience'; SAML_DESTINATION: 'saml-destination';
  SAML_CONFIRMATION: 'saml-confirmation'; SAML_IN_RESPONSE_TO: 'saml-in-response-to'; SAML_EXPIREE: 'saml-expiree';
  SAML_PAS_ENCORE_VALIDE: 'saml-pas-encore-valide'; SAML_STRUCTURE: 'saml-structure'; SAML_REJEU: 'saml-rejeu';
  OIDC_DECOUVERTE: 'oidc-decouverte'; OIDC_REFUS_FOURNISSEUR: 'oidc-refus-fournisseur'; OIDC_REPONSE_INVALIDE: 'oidc-reponse-invalide';
  RESEAU_REFUSE: 'reseau-refuse'; RESEAU_ECHEC: 'reseau-echec';
}>;

export const BORNES_DEFAUT: Readonly<Required<BornesXml>>;
export const ALGORITHMES_SAML: Readonly<Record<'SignatureMethod' | 'DigestMethod' | 'CanonicalizationMethod' | 'Transform', ReadonlySet<string>>>;
