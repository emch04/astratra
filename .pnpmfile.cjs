'use strict';

/**
 * pnpm installe, pour chaque projet du dépôt, ses propres peerDependencies, y
 * compris celles marquées facultatives. npm ne posait pas ces dernières : les
 * essais vérifient justement le comportement quand elles manquent (moteur
 * vocal local absent, icônes SVG absentes…).
 *
 * Ce crochet retire, de la lecture que pnpm fait des paquets du dépôt, les
 * peerDependencies facultatives que le paquet ne déclare pas ailleurs. Il ne
 * change que l'installation locale : le package.json sur le disque, et donc
 * l'archive publiée, restent intacts.
 */
const fs = require('node:fs');
const path = require('node:path');

const workspaceNames = new Set(
  fs.readdirSync(path.join(__dirname, 'packages'))
    .map((dir) => path.join(__dirname, 'packages', dir, 'package.json'))
    .filter((file) => fs.existsSync(file))
    .map((file) => JSON.parse(fs.readFileSync(file, 'utf8')).name)
);

function readPackage(pkg) {
  if (!workspaceNames.has(pkg.name) || !pkg.peerDependencies || !pkg.peerDependenciesMeta) return pkg;
  for (const [name, meta] of Object.entries(pkg.peerDependenciesMeta)) {
    if (!meta || meta.optional !== true) continue;
    if (pkg.dependencies?.[name] || pkg.devDependencies?.[name] || pkg.optionalDependencies?.[name]) continue;
    delete pkg.peerDependencies[name];
  }
  return pkg;
}

module.exports = { hooks: { readPackage } };
