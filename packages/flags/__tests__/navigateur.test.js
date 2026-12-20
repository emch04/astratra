/* global TextEncoder, AbortSignal */
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const node = require('../src');

// Charge le paquet comme le ferait un navigateur : ni Buffer, ni module de Node utilisable au chargement.
function chargerSansNode() {
  const code = fs.readFileSync(path.join(__dirname, '../src/index.js'), 'utf8');
  const module = { exports: {} };
  const requis = [];
  const contexte = vm.createContext({
    module, exports: module.exports, TextEncoder, AbortSignal, setInterval, clearInterval, console,
    require: (nom) => { requis.push(nom); throw new Error(`module ${nom} indisponible dans un navigateur`); },
  });
  vm.runInContext(code, contexte, { filename: 'index.js' });
  return { paquet: module.exports, requis };
}

test('le paquet se charge et hache sans Buffer ni module de Node, comme dans un navigateur', async () => {
  const { paquet, requis } = chargerSansNode();
  expect(requis).toEqual([]);
  expect(paquet.fnv1a32('')).toBe(0x811c9dc5);
  expect(paquet.fnv1a32('a')).toBe(0xe40c292c);
  for (const cle of ['', 'a', 'école', 'naïve-Ωmega', '😀 user-42', 'x'.repeat(300), '\u0000', 'ﬁ', '\uD800 seul']) {
    expect(paquet.fnv1a32(cle)).toBe(node.fnv1a32(cle));
    expect(paquet.bucket('connexion', cle)).toBe(node.bucket('connexion', cle));
  }
  const regles = { flags: { connexion: { type: 'string', default: 'nuit', namespace: 'connexion', variants: [{ name: 'nuit', value: 'nuit', weight: 50 }, { name: 'rouge', value: 'rouge', weight: 50 }] } } };
  const fournisseur = paquet.createFlagProvider({ source: paquet.createMemorySource(regles) });
  const attendu = node.createFlagProvider({ source: node.createMemorySource(regles) });
  for (let i = 0; i < 200; i++) {
    const contexte = { targetingKey: `personne-${i}` };
    expect((await fournisseur.resolveString('connexion', 'nuit', contexte)).variant).toBe((await attendu.resolveString('connexion', 'nuit', contexte)).variant);
  }
});

test('une source de fichier charge le module de fichiers seulement quand on la lit', async () => {
  const { paquet, requis } = chargerSansNode();
  const source = paquet.createFileSource('/nulle/part.json');
  expect(requis).toEqual([]);
  await expect(source.get()).rejects.toThrow('indisponible dans un navigateur');
  expect(requis).toEqual(['node:fs/promises']);
});
