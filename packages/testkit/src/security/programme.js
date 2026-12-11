'use strict';

const fs = require('node:fs');
const path = require('node:path');

/**
 * Le programme à lancer, sans shell, pour [programme, ...arguments] (interne à testkit).
 *
 * Sous Windows, npm, npx, pnpm et yarn sont des fichiers .cmd, que Node ne lance que par cmd.exe
 * (depuis 20.12) ; cmd.exe relirait chaque argument (guillemets, &, |, %VAR%…). Aucun argument ne passe
 * ici par un shell : Node lance lui-même le script JavaScript de l'outil (celui que nomme
 * `npm_execpath`, ou npm-cli.js à côté de node.exe). Tout autre .cmd ou .bat, ou un outil dont le
 * script est introuvable, est refusé par une erreur claire. Ailleurs, rien ne change.
 */
function programWithoutShell(program, args, { platform = process.platform, execPath = process.execPath, env = process.env, exists = fs.existsSync } = {}) {
  if (platform !== 'win32') return { command: program, args };
  const name = path.win32.basename(String(program)).toLowerCase();
  const tool = name.replace(/\.(cmd|bat)$/, '');
  if (!/^(npm|npx|pnpm|yarn)$/.test(tool)) {
    if (tool !== name) throw new Error(`${program} est un fichier .cmd/.bat : Windows ne le lance que par cmd.exe, qui relirait les arguments. Donnez son programme (un .exe, ou node avec son script .js).`);
    return { command: program, args };
  }
  const candidates = [];
  const launcher = env.npm_execpath;
  if (launcher && /\.c?js$/i.test(launcher)) {
    const launcherName = path.basename(launcher).toLowerCase();
    if (tool === 'npm' && launcherName === 'npm-cli.js') candidates.push(launcher);
    if (tool === 'npx' && launcherName === 'npm-cli.js') candidates.push(path.join(path.dirname(launcher), 'npx-cli.js'));
    if ((tool === 'pnpm' || tool === 'yarn') && new RegExp(`^${tool}\\.c?js$`).test(launcherName)) candidates.push(launcher);
  }
  if (tool === 'npm' || tool === 'npx') candidates.push(path.join(path.dirname(execPath), 'node_modules', 'npm', 'bin', `${tool}-cli.js`));
  const script = candidates.find((candidate) => exists(candidate));
  if (!script) throw new Error(`${tool} est un fichier .cmd sous Windows et son script JavaScript est introuvable (cherché : ${candidates.join(', ') || `npm_execpath nommant ${tool}`}). Aucun argument ne passe par cmd.exe : lancez depuis ${tool} lui-même (npm_execpath), ou installez npm à côté de node.exe.`);
  return { command: execPath, args: [script, ...args] };
}

module.exports = { programWithoutShell };
