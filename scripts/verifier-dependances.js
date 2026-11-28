#!/usr/bin/env node
'use strict';

/**
 * La chaîne d'approvisionnement du dépôt, vérifiée à chaque `pnpm run lint` :
 *   - chaque dépendance externe des paquets est dans allowed-dependencies.json, avec sa raison ;
 *   - le verrou pnpm ne tire que du registre, chaque paquet avec son empreinte sha512
 *     (aucune archive par adresse, aucun dépôt git, aucun dossier local) ;
 *   - aucun paquet nouveau ne lance de script à l'installation : pnpm refuse tout
 *     script qui n'est pas dans allowBuilds (pnpm-workspace.yaml), et allowBuilds
 *     ne peut contenir que les noms décidés dans allowed-dependencies.json.
 */
const fs = require('node:fs');
const path = require('node:path');
const { checkDependencyAllowlist } = require('@astratra/testkit/security');

const root = path.resolve(__dirname, '..');
const allowed = JSON.parse(fs.readFileSync(path.join(root, 'allowed-dependencies.json'), 'utf8'));
const manifests = fs
  .readdirSync(path.join(root, 'packages'))
  .map((name) => path.join(root, 'packages', name, 'package.json'))
  .filter((file) => fs.existsSync(file));

let failed = false;
const deps = checkDependencyAllowlist({ packageJsons: manifests, allowed: allowed.dependencies, ignore: [/^@astratra\//] });
if (!deps.passed) {
  failed = true;
  console.error(`Dépendances non décidées (ajoutez-les à allowed-dependencies.json avec leur raison, seulement si elles sont nécessaires) :`);
  for (const u of deps.unexpected) console.error(`  - ${u.name} (${u.field} de ${path.relative(root, u.file)})`);
}
if (deps.unused.length) {
  failed = true;
  console.error(`Dépendances permises que plus aucun paquet n'utilise (à retirer de allowed-dependencies.json) : ${deps.unused.join(', ')}`);
}
const lock = checkPnpmLockfile(path.join(root, 'pnpm-lock.yaml'));
if (!lock.passed) {
  failed = true;
  console.error('Verrou pnpm :');
  for (const p of lock.problems) console.error(`  - ${p.name} : ${p.problem}`);
}
const builds = checkAllowBuilds(path.join(root, 'pnpm-workspace.yaml'), allowed.installScripts);
if (builds.length) {
  failed = true;
  console.error(`Scripts d'installation permis dans pnpm-workspace.yaml (allowBuilds) sans décision dans allowed-dependencies.json (installScripts) : ${builds.join(', ')}`);
}
if (failed) process.exit(1);

/* Le verrou pnpm (YAML, un ou plusieurs documents) lu ligne à ligne : chaque
   entrée de la section `packages:` doit avoir une résolution par empreinte
   sha512, la seule forme qu'écrit pnpm pour un paquet du registre. */
function checkPnpmLockfile(file) {
  const problems = [];
  let packages = 0;
  let section = null;
  let current = null;
  let resolved = true;
  const close = () => {
    if (current && !resolved) problems.push({ name: current, problem: 'aucune résolution trouvée' });
  };
  for (const line of fs.readFileSync(file, 'utf8').split('\n')) {
    if (/^\S/.test(line)) { close(); current = null; resolved = true; section = line.replace(/:.*$/, ''); continue; }
    if (section !== 'packages') continue;
    const key = line.match(/^ {2}(\S.*):$/);
    if (key) { close(); current = key[1].replace(/^'|'$/g, ''); resolved = false; packages++; continue; }
    const res = line.match(/^ {4}resolution: \{(.*)\}$/);
    if (res && current) {
      resolved = true;
      if (!/^integrity: sha512-[A-Za-z0-9+/]+=*$/.test(res[1])) problems.push({ name: current, problem: `résolution hors registre ou sans empreinte sha512 (${res[1]})` });
    }
  }
  close();
  if (packages === 0) problems.push({ name: path.basename(file), problem: 'aucun paquet lu dans le verrou' });
  return { passed: problems.length === 0, problems, packages };
}

/* Les clés de allowBuilds mises à true, lues dans pnpm-workspace.yaml. */
function checkAllowBuilds(file, decided) {
  const allowedBuilds = [];
  let inside = false;
  for (const line of fs.readFileSync(file, 'utf8').split('\n')) {
    if (/^\S/.test(line)) { inside = /^allowBuilds:/.test(line); continue; }
    const entry = inside && line.match(/^ {2}'?(.+?)'?:\s*true\s*(#.*)?$/);
    // « nom@version: true » permet une seule version : le nom seul suffit ici.
    if (entry) allowedBuilds.push(entry[1].replace(/^(@?[^@]+)@.*$/, '$1'));
  }
  return allowedBuilds.filter((name) => !decided.includes(name));
}

console.log(`Chaîne d'approvisionnement : ${Object.keys(allowed.dependencies).length} dépendances décidées, ${lock.packages} paquets du verrou vérifiés.`);
