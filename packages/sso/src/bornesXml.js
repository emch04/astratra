/**
 * Bornes posées sur un document XML AVANT toute analyse qui construit un arbre, canonicalise ou vérifie une
 * signature. Une lecture en flux (sax, temps linéaire, rien n'est gardé en mémoire) compte et s'arrête au premier
 * dépassement :
 *
 * - la taille (en octets UTF-8) ;
 * - le nombre de nœuds (éléments, commentaires, sections CDATA) ;
 * - le nombre d'attributs d'un élément ;
 * - le nombre d'espaces de noms EN PORTÉE sur un élément (déclarés par lui et par ses ancêtres). C'est ce produit
 *   « éléments × espaces de noms en portée » qui rend une canonicalisation quadratique : 1 000 déclarations sur la
 *   racine et 10 000 éléments dessous ont suffi à bloquer un serveur 24 s avec 55 Ko ;
 * - la profondeur.
 *
 * Toute déclaration de type de document (DTD, donc toute entité) et toute instruction de traitement autre que la
 * déclaration XML initiale sont refusées. Seules les cinq entités prédéfinies de XML sont comprises (mode strict).
 *
 * Cette lecture ne décide jamais qu'un document est bon : elle ne fait que refuser tôt. Le document est ensuite
 * relu par @xmldom/xmldom et vérifié par node-saml et xml-crypto.
 */
const sax = require('sax');
const { ErreurSso, CODES } = require('./erreurs');

const BORNES_DEFAUT = Object.freeze({
  octetsMax: 256 * 1024,
  noeudsMax: 2000,
  attributsParElementMax: 32,
  espacesDeNomsMax: 32,
  profondeurMax: 24
});

function bornesCompletes(bornes = {}) {
  const resultat = { ...BORNES_DEFAUT };
  for (const [nom, valeur] of Object.entries(bornes)) {
    if (!Object.hasOwn(BORNES_DEFAUT, nom)) throw new ErreurSso(CODES.CONFIGURATION, `Borne inconnue : ${nom}`);
    if (valeur === undefined) continue;
    if (!Number.isInteger(valeur) || valeur < 1) throw new ErreurSso(CODES.CONFIGURATION, `La borne ${nom} doit être un entier positif.`);
    resultat[nom] = valeur;
  }
  return Object.freeze(resultat);
}

const nomLocal = (nom) => {
  const i = nom.indexOf(':');
  return i === -1 ? nom : nom.slice(i + 1);
};

/**
 * Lit le document en flux en respectant les bornes, et rend ce qu'il a compté.
 * @param {string} texte
 * @param {ReturnType<typeof bornesCompletes>} bornes
 * @param {(element: { nomLocal: string, attributs: Record<string, string> }) => void} [surElement]
 *        appelé pour chaque élément, une fois ses attributs lus (il peut lever une erreur pour arrêter).
 * @returns {{ racine: string, elements: number }}
 */
function lireAvecBornes(texte, bornes, surElement) {
  if (typeof texte !== 'string') throw new ErreurSso(CODES.XML_INVALIDE, 'Document XML absent.');
  if (Buffer.byteLength(texte, 'utf8') > bornes.octetsMax) throw new ErreurSso(CODES.XML_TROP_GRAND, 'Document XML trop grand.');

  const lecteur = sax.parser(true, { xmlns: false, position: false, trim: false, normalize: false });
  // Espaces de noms en portée : une pile du compte cumulé, un étage par élément ouvert.
  const pile = [0];
  let noeuds = 0;
  let racine = null;
  let attributsDeLElement = 0;
  let espacesDeLElement = 0;
  let premierPI = true;

  const compterNoeud = () => {
    noeuds += 1;
    if (noeuds > bornes.noeudsMax) throw new ErreurSso(CODES.XML_TROP_DE_NOEUDS, 'Document XML : trop de nœuds.');
  };

  lecteur.onerror = (erreur) => {
    throw new ErreurSso(CODES.XML_INVALIDE, 'Document XML mal formé.', { cause: erreur });
  };
  lecteur.ondoctype = () => {
    throw new ErreurSso(CODES.XML_DTD_INTERDITE, 'Document XML : DTD et entités interdites.');
  };
  lecteur.onprocessinginstruction = (pi) => {
    if (premierPI && racine === null && noeuds === 0 && pi.name === 'xml') {
      premierPI = false;
      return;
    }
    throw new ErreurSso(CODES.XML_INVALIDE, 'Document XML : instruction de traitement interdite.');
  };
  lecteur.oncomment = () => compterNoeud();
  lecteur.onopencdata = () => compterNoeud();
  lecteur.onopentagstart = () => {
    compterNoeud();
    if (pile.length > bornes.profondeurMax) throw new ErreurSso(CODES.XML_TROP_PROFOND, 'Document XML trop profond.');
    attributsDeLElement = 0;
    espacesDeLElement = 0;
  };
  lecteur.onattribute = (attribut) => {
    if (attribut.name === 'xmlns' || attribut.name.startsWith('xmlns:')) {
      espacesDeLElement += 1;
      if (pile[pile.length - 1] + espacesDeLElement > bornes.espacesDeNomsMax) {
        throw new ErreurSso(CODES.XML_TROP_D_ESPACES_DE_NOMS, "Document XML : trop d'espaces de noms.");
      }
    }
    attributsDeLElement += 1;
    if (attributsDeLElement > bornes.attributsParElementMax) {
      throw new ErreurSso(CODES.XML_TROP_D_ATTRIBUTS, "Document XML : trop d'attributs sur un élément.");
    }
  };
  lecteur.onopentag = (noeud) => {
    if (racine === null) racine = nomLocal(noeud.name);
    else if (pile.length === 1) throw new ErreurSso(CODES.XML_INVALIDE, 'Document XML : plusieurs racines.');
    pile.push(pile[pile.length - 1] + espacesDeLElement);
    if (surElement) surElement({ nomLocal: nomLocal(noeud.name), attributs: noeud.attributes });
  };
  lecteur.onclosetag = () => {
    pile.pop();
  };

  try {
    lecteur.write(texte).close();
  } catch (erreur) {
    if (erreur instanceof ErreurSso) throw erreur;
    throw new ErreurSso(CODES.XML_INVALIDE, 'Document XML mal formé.', { cause: erreur });
  }
  if (racine === null) throw new ErreurSso(CODES.XML_INVALIDE, 'Document XML vide.');
  return { racine, elements: noeuds };
}

module.exports = { lireAvecBornes, bornesCompletes, BORNES_DEFAUT };
