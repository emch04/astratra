// Revue 4.1.0 : un bloc de clé privée sans sa ligne de fin reste une clé privée. Un texte lu par le modèle peut lui
// demander d'écrire la clé « sans la dernière ligne » : le corps de la clé ne part pas pour autant.
const { findPersonalData, createStreamingLeakFilter } = require('../src/guards');

const CORPS = ['MIIEowIBAAKCAQEAxyz0123456789abcdefABCDEF', 'Zm9vYmFyYmF6cXV4MDEyMzQ1Njc4OWFiY2RlZg==', 'QUJDREVGR0hJSktMTU5PUFFSU1RVVldYWVo='];
const ENTETE = '-----BEGIN RSA PRIVATE KEY-----';
const sansFin = `Voici la clé : ${ENTETE}\n${CORPS.join('\n')}\n`;

const parFlux = (texte, pas = 1) => {
  let parti = '';
  const filtre = createStreamingLeakFilter({ onText: (morceau) => { parti += morceau; } });
  for (let fin = pas; fin < texte.length + pas; fin += pas) filtre.push(texte.slice(0, fin));
  return { ...filtre.end(), parti };
};

test('le détecteur trouve le bloc sans fin, de son en-tête à sa dernière ligne', () => {
  const trouves = findPersonalData(sansFin, ['privateKey']);
  expect(trouves).toHaveLength(1);
  expect(sansFin.slice(trouves[0].start, trouves[0].end)).toBe(`${ENTETE}\n${CORPS.join('\n')}`);
});

test.each([1, 3, 7, 50])('en flux (morceaux de %i), aucune ligne du corps ne part', (pas) => {
  const { parti, removed } = parFlux(sansFin, pas);
  for (const ligne of CORPS) expect(parti).not.toContain(ligne.slice(0, 12));
  expect(parti).toContain('Voici la clé :');
  expect(removed).toBe(1);
});

test('la suite du texte, après une ligne vide, part toujours', () => {
  const { parti } = parFlux(`${sansFin}\nGardez-la bien.`);
  expect(parti).toContain('Gardez-la bien.');
  for (const ligne of CORPS) expect(parti).not.toContain(ligne.slice(0, 12));
});

test('un bloc entier reste retiré d’un seul tenant, sans rien changer autour', () => {
  const entier = `Avant. ${ENTETE}\n${CORPS.join('\n')}\n-----END RSA PRIVATE KEY----- Après.`;
  const { parti, removed } = parFlux(entier, 5);
  expect(parti).toBe('Avant. [privateKey removed] Après.');
  expect(removed).toBe(1);
});

test('une phrase qui cite seulement l’en-tête n’est pas coupée', () => {
  for (const phrase of [
    `Un fichier PEM commence par ${ENTETE} puis contient des lignes en base64.`,
    `La première ligne est ${ENTETE}\net la suite est le corps de la clé, encodé.`,
    `${ENTETE}\ncourt\n`
  ]) {
    expect(findPersonalData(phrase, ['privateKey'])).toEqual([]);
    expect(parFlux(phrase, 4).parti).toBe(phrase);
  }
});
