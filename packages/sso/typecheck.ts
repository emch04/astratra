import {
  creerFournisseurSaml, creerPartieOidc, creerFetchGarde, creerMagasinRejeuRedis, creerMagasinTransactionsRedis,
  creerMagasinTransactionsMemoire, creerMagasinRejeuMemoire, ErreurSso, CODES, BORNES_DEFAUT
} from './src';
import type { ProfilSaml, ProfilOidc, MagasinRejeu, CodeErreurSso } from './src';

const sp = creerFournisseurSaml({
  entityId: 'https://app.example.test/saml/metadonnees',
  acsUrl: 'https://app.example.test/saml/acs',
  certificatsIdp: ['MIIC…'],
  idpEntityId: 'https://idp.example.test',
  idpSsoUrl: 'https://idp.example.test/sso',
  magasinRejeu: creerMagasinRejeuMemoire(),
  magasinTransactions: creerMagasinTransactionsMemoire({ capacite: 100 }),
  horloge: () => Date.now(),
  toleranceSecondes: 60,
  bornes: { octetsMax: 128 * 1024, espacesDeNomsMax: 16 }
});
const xml: string = sp.metadonnees();
void xml;
void (async () => {
  const { url, transaction } = await sp.creerDemande({ retour: '/tableau' });
  const profil: ProfilSaml = await sp.verifierReponse({ samlResponse: url, relayState: '', transaction });
  const groupes: string[] | undefined = profil.attributs.groupes;
  void groupes;
});

const rp = creerPartieOidc({
  emetteur: 'https://idp.example.test',
  clientId: 'app',
  secretClient: 'un-secret-assez-long',
  redirectUri: 'https://app.example.test/oidc/retour',
  fetch: creerFetchGarde({ delaiMs: 5000 })
});
void (async () => {
  const { url, transaction } = await rp.demarrer({ parametres: { prompt: 'login' } });
  const profil: ProfilOidc = await rp.terminer({ transaction, parametres: new URLSearchParams(url) });
  const sujet: string = profil.sujet;
  void sujet;
});

const rejeu: MagasinRejeu = creerMagasinRejeuRedis({ client: { sendCommand: async () => 'OK' } });
void rejeu;
void creerMagasinTransactionsRedis({ envoyer: async () => null, prefixe: 'app:sso:' });
const code: CodeErreurSso = CODES.SAML_REJEU;
const erreur = new ErreurSso(code, 'essai');
void erreur.code;
const octets: number = BORNES_DEFAUT.octetsMax;
void octets;
