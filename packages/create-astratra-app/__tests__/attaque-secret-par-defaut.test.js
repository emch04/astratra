/*
 * Attaque : entrer en propriétaire dans un projet tout juste créé, sans compte ni mot de passe.
 *
 * Le projet créé signait ses jetons avec « change-me-in-production » tant que JWT_SECRET n'était pas donné : une
 * valeur écrite en clair dans ce générateur, que tout le monde peut lire. Lancé comme le dit sa notice (npm start),
 * hors NODE_ENV=production, le serveur acceptait donc un jeton que n'importe qui se fabrique : rôle « owner », liste
 * des comptes, réglages. La garde de production ne refusait que cette valeur exacte : avec le « change-me » du
 * fichier .env.example recopié, un serveur en production démarrait sur un secret tout aussi public.
 *
 * L'essai crée un vrai projet, le lance (node api/server.js) et l'attaque par de vraies requêtes HTTP.
 *
 * Rejouer : pnpm --filter create-astratra-app exec node --test __tests__/attaque-secret-par-defaut.test.js
 */
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import security from '@astratra/security';
import { createProject } from '../src/createProject.js';

const ici = path.dirname(fileURLToPath(import.meta.url));

/* Le projet est créé sous ce paquet, pour que ses imports @astratra/* se résolvent dans l'espace de travail. */
function projet() {
  const racine = fs.mkdtempSync(path.join(ici, '.tmp-projet-'));
  const { targetDir } = createProject({ targetDir: 'demo-api', template: 'api' }, racine);
  return { targetDir, effacer: () => fs.rmSync(racine, { recursive: true, force: true }) };
}

const environnement = (extra) => {
  const env = { ...process.env, PORT: '0', HOST: '127.0.0.1', ...extra };
  for (const [nom, valeur] of Object.entries(env)) if (valeur === undefined) delete env[nom];
  return env;
};

/* Lance le serveur du projet et attend son adresse et le mot de passe de démonstration qu'il affiche. */
function lancer(targetDir, extra = {}) {
  const enfant = spawn(process.execPath, ['api/server.js'], { cwd: targetDir, env: environnement({ NODE_ENV: undefined, JWT_SECRET: undefined, DEMO_PASSWORD: undefined, ...extra }) });
  let sortie = '';
  return new Promise((resolve, reject) => {
    const delai = setTimeout(() => { enfant.kill(); reject(new Error(`le serveur du projet n'a pas démarré : ${sortie}`)); }, 20000);
    const lire = (morceau) => {
      sortie += morceau;
      const base = /listening on (http:\/\/[\d.]+:\d+)/.exec(sortie);
      const motDePasse = /password: (\S+)/.exec(sortie);
      if (base && motDePasse) {
        clearTimeout(delai);
        resolve({ base: base[1], motDePasse: motDePasse[1], arreter: () => new Promise((fin) => { enfant.once('exit', fin); enfant.kill(); }) });
      }
    };
    enfant.stdout.on('data', lire);
    enfant.stderr.on('data', lire);
    enfant.once('exit', (code) => { clearTimeout(delai); reject(new Error(`le serveur du projet s'est arrêté (${code}) : ${sortie}`)); });
  });
}

const appel = async (base, methode, chemin, { token, body } = {}) => {
  const r = await globalThis.fetch(base + chemin, { method: methode, headers: { ...(token ? { authorization: `Bearer ${token}` } : {}), ...(body ? { 'content-type': 'application/json' } : {}) }, body: body ? JSON.stringify(body) : undefined });
  return { status: r.status, body: await r.json().catch(() => null) };
};

/* Les secrets que tout le monde peut lire dans le générateur et dans le fichier .env.example. */
const SECRETS_PUBLICS = ['change-me-in-production', 'change-me'];
const jetonForge = (secret) => security.signJwt({ id: 'user-owner', email: 'owner@example.test', role: 'owner', jti: 'forge' }, secret, { expiresIn: '1h', algorithm: 'HS256' });

test('un jeton signé avec un secret public n’ouvre pas le projet lancé comme le dit sa notice', async () => {
  const p = projet();
  let serveur;
  try {
    serveur = await lancer(p.targetDir);
    for (const secret of SECRETS_PUBLICS) {
      const comptes = await appel(serveur.base, 'GET', '/users', { token: jetonForge(secret) });
      assert.equal(comptes.status, 401, `un inconnu lit la liste des comptes avec un jeton signé « ${secret} » : ${String(JSON.stringify(comptes.body && comptes.body.data)).slice(0, 120)}`);
    }
  } finally {
    if (serveur) await serveur.arreter();
    p.effacer();
  }
});

test('le fichier .env.example recopié ne donne pas un secret public au serveur', async () => {
  const p = projet();
  let serveur;
  try {
    const exemple = fs.readFileSync(path.join(p.targetDir, '.env.example'), 'utf8');
    const donne = /^JWT_SECRET=(.*)$/m.exec(exemple)[1];
    serveur = await lancer(p.targetDir, { JWT_SECRET: donne });
    for (const secret of [...SECRETS_PUBLICS, donne].filter(Boolean)) {
      assert.equal((await appel(serveur.base, 'GET', '/users', { token: jetonForge(secret) })).status, 401, `jeton signé « ${secret} » accepté`);
    }
  } finally {
    if (serveur) await serveur.arreter();
    p.effacer();
  }
});

test('en production, un secret public, court ou absent empêche le démarrage', () => {
  const p = projet();
  try {
    const demarrer = (JWT_SECRET) => spawnSync(process.execPath, ['--input-type=module', '-e', "await import('./api/config/env.js'); console.log('démarré');"], {
      cwd: p.targetDir, env: environnement({ NODE_ENV: 'production', JWT_SECRET }), encoding: 'utf8'
    });
    for (const secret of [undefined, '', 'change-me', 'change-me-in-production', 'secret', 'a'.repeat(31)]) {
      const r = demarrer(secret);
      assert.notEqual(r.status, 0, `le serveur de production démarre avec JWT_SECRET=${JSON.stringify(secret)}`);
      assert.match(r.stderr, /JWT_SECRET/);
    }
    /* Négatif : un vrai secret laisse démarrer. */
    const bon = demarrer('q7Vd2mZk9sXw4pLc8nRb3tYf6hJg1uAe5oKi0zQx');
    assert.equal(bon.status, 0, bon.stderr);
    assert.match(bon.stdout, /démarré/);
  } finally {
    p.effacer();
  }
});

test('négatifs : en développement le projet marche sans réglage, et un vrai secret donné est bien celui du serveur', async () => {
  const p = projet();
  let serveur;
  try {
    serveur = await lancer(p.targetDir);
    const connexion = await appel(serveur.base, 'POST', '/auth/login', { body: { email: 'owner@example.test', password: serveur.motDePasse } });
    assert.equal(connexion.status, 200);
    assert.equal((await appel(serveur.base, 'GET', '/users', { token: connexion.body.data.token })).status, 200);
    await serveur.arreter();

    const vrai = 'q7Vd2mZk9sXw4pLc8nRb3tYf6hJg1uAe5oKi0zQx';
    serveur = await lancer(p.targetDir, { JWT_SECRET: vrai });
    assert.equal((await appel(serveur.base, 'GET', '/users', { token: jetonForge(vrai) })).status, 200);
    assert.equal((await appel(serveur.base, 'GET', '/users', { token: jetonForge('change-me-in-production') })).status, 401);
  } finally {
    if (serveur) await serveur.arreter();
    p.effacer();
  }
});
