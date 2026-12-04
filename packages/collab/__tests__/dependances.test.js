const { execFileSync } = require('child_process');
const path = require('path');

/*
 * @tiptap/extension-collaboration demande @tiptap/y-tiptap comme pair ; collab le fournit. La 3.0.9, prise d'office
 * avant la 1.1.1, chargeait prosemirror-transform sans le déclarer : introuvable sous pnpm (aucun hissage), et le
 * client ne se chargeait pas. Depuis la 3.0.10, y-tiptap le déclare. Chargé par un vrai Node, sans le NODE_PATH que pose le
 * lanceur de pnpm (il ouvre node_modules/.pnpm/node_modules et cachait le défaut) : Jest résout à sa façon.
 */
test('le client se charge dans Node (le pair @tiptap/y-tiptap trouve prosemirror-transform)', () => {
  const sortie = execFileSync(process.execPath, ['-e', "process.stdout.write(Object.keys(require('./src/client')).join(','))"], { cwd: path.join(__dirname, '..'), encoding: 'utf8', env: { ...process.env, NODE_PATH: '' } });
  expect(sortie).toBe('createCollabProvider,createCollabEditor');
});
