/*
 * Attaque : bloquer la consolidation des souvenirs avec la réponse d'un modèle.
 *
 * La consolidation lit la réponse d'un modèle pour en tirer des souvenirs. Une réponse coupée est relue objet par
 * objet : à partir de chaque accolade ouvrante, la lecture cherchait l'accolade qui la ferme en relisant toute la
 * suite. Une réponse faite d'accolades ouvrantes (qu'une conversation piégée peut faire écrire au modèle, ou qu'un
 * fournisseur défaillant renvoie) coûtait le carré de sa longueur : 200 000 caractères occupaient le processus plus
 * de trente secondes. La lecture d'une réponse entourée de blancs avait le même défaut.
 *
 * L'essai lance la vraie consolidation (createMemory) avec un modèle simulé qui rend ces réponses.
 *
 * Rejouer : pnpm --filter @astratra/memory exec jest __tests__/attaque-reponse-modele-lente.test.js
 */
const { createMemory, createMemoryStore, readExtraction, parseModelJson } = require('../src');

jest.setTimeout(180000);

const N = 200000;
const HOSTILES = {
  'des accolades ouvrantes': '{'.repeat(N),
  'des objets jamais fermés': '{"text":"a",'.repeat(N / 12),
  'des blancs': ' '.repeat(N),
  'des sauts de ligne': `{"facts":[]}${'\n'.repeat(N)}x`,
  'des débuts de chaîne': '{"'.repeat(N / 2)
};

test.each(Object.entries(HOSTILES))('une réponse de 200 000 caractères (%s) est lue tout de suite', async (_nom, reponse) => {
  const memory = createMemory({ store: createMemoryStore(), llm: async () => reponse, kinds: ['fait'] });
  const debut = Date.now();
  const issue = await memory.consolidate({ ownerId: 'alice' }, { transcript: 'user: bonjour' });
  expect(Date.now() - debut).toBeLessThan(1500);
  expect(['done', 'failed']).toContain(issue.status);
});

test('négatifs : les réponses que les modèles écrivent vraiment se lisent comme avant', () => {
  const entier = '{"facts":[{"text":"Aime le thé","kind":"fait","importance":4}],"corrections":[{"id":"m1","text":"Habite Lyon"}],"summary":"Parle de thé."}';
  expect(readExtraction(entier)).toEqual({ facts: [{ text: 'Aime le thé', kind: 'fait', importance: 4 }], corrections: [{ id: 'm1', text: 'Habite Lyon', kind: undefined, importance: undefined }], summary: 'Parle de thé.' });
  expect(readExtraction(`Voici :\n\`\`\`json\n${entier}\n\`\`\`\n`)).toEqual(readExtraction(entier));
  expect(parseModelJson(`  \`\`\`json\n${entier}\n\`\`\`   \n\n`)).toEqual(JSON.parse(entier));
  /* Coupée à mi-chemin : chaque fait entier avant la coupure est gardé, objets imbriqués compris. */
  const coupee = '{"summary":"Résumé écrit avant la coupure","facts":[{"text":"Un","kind":"fait"},{"text":"Deux","meta":{"x":1}},{"text":"Tro';
  expect(readExtraction(coupee)).toEqual({
    facts: [{ text: 'Un', kind: 'fait', importance: undefined }, { text: 'Deux', kind: undefined, importance: undefined }],
    corrections: [], summary: 'Résumé écrit avant la coupure'
  });
  expect(readExtraction('["Aime le thé", {"fact":"Vit à Lyon","type":"lieu","priority":2}]').facts).toEqual([
    { text: 'Aime le thé', kind: undefined, importance: undefined }, { text: 'Vit à Lyon', kind: 'lieu', importance: 2 }
  ]);
  expect(() => readExtraction('rien à lire')).toThrow();
  /* Une longue réponse honnête, coupée, garde tous ses faits. */
  const longue = `{"facts":[${Array.from({ length: 3000 }, (_, i) => `{"text":"Fait numéro ${i}","kind":"fait","importance":3}`).join(',')},{"text":"cou`;
  expect(readExtraction(longue).facts).toHaveLength(3000);
});
