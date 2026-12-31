'use strict';
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { buildRepoMap } = require('../src');

test('un fichier imbriqué des milliers de fois ne fait pas échouer la carte', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'carte-'));
  try {
    await fs.writeFile(path.join(root, 'bon.js'), 'function bonjour() {}\n');
    await fs.writeFile(path.join(root, 'piege.js'), `x=${'['.repeat(20000)}${']'.repeat(20000)}`);
    const { content } = await buildRepoMap(root);
    expect(content).toContain('function bonjour() {}');
    expect(content).toContain('piege.js');
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
});
