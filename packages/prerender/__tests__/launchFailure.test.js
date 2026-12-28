'use strict';

const { spawnSync } = require('child_process');
const { mkdtempSync, rmSync, mkdirSync, writeFileSync } = require('fs');
const path = require('path');

/* Le navigateur ne démarre pas (absent, machine pleine) : l'erreur sort, et rien ne reste ouvert. Le programme finit donc seul ;
   avant, le serveur de prévisualisation le gardait en vie sans fin. Dossier dans le pack : vite et playwright s'y trouvent. */
test('a browser that cannot start leaves no server open: the program ends by itself', () => {
  const root = mkdtempSync(path.join(__dirname, 'fixtures', 'sans-navigateur-'));
  try {
    mkdirSync(path.join(root, 'dist'));
    writeFileSync(path.join(root, 'package.json'), '{"name":"sans-navigateur","private":true}');
    writeFileSync(path.join(root, 'dist', 'index.html'), '<!doctype html><html><head><title>t</title></head><body><div id="root"></div></body></html>');
    const program = `require(${JSON.stringify(path.join(__dirname, '..', 'src'))}).prerender({ routes: ['/'], siteUrl: 'https://exemple.test' }).then(() => console.log('FINI'), (error) => console.log('ERREUR ' + error.message.split('\\n')[0]));`;
    const run = spawnSync(process.execPath, ['-e', program], { cwd: root, encoding: 'utf8', timeout: 20000, env: { ...process.env, PLAYWRIGHT_BROWSERS_PATH: path.join(root, 'vide') } });
    expect(run.stdout).toMatch(/^ERREUR .*(Executable|browserType)/m);
    expect(run.error).toBeUndefined();
    expect(run.signal).toBeNull();
  } finally { rmSync(root, { recursive: true, force: true }); }
}, 30000);
