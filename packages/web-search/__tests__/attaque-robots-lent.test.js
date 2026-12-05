/*
 * Attaque : le robots.txt d'un site fige le navigateur intégré.
 *
 * Avant d'ouvrir une page, le navigateur lit le robots.txt du site et compare le chemin demandé à chaque règle. Une
 * règle peut contenir des étoiles (« * » : n'importe quelle suite de caractères). Chaque règle était traduite en
 * expression régulière : « /*a*a*a…z » devenait « ^/.*a.*a.*a…z ». Sur un chemin fait de « a » qui ne correspond pas,
 * le moteur essaie toutes les façons de répartir les « a » entre les étoiles : le temps double à chaque étoile. Huit
 * étoiles : onze secondes ; douze : le service ne répond plus à personne, car tout tourne sur un seul fil.
 *
 * Le site hostile choisit les deux : son robots.txt et le chemin (un lien ou une redirection vers lui suffit).
 *
 * Ici un faux site local (un vrai service HTTP) sert ce robots.txt ; le pack le lit par son cache de robots.txt, dans
 * un fil d'exécution à part pour que l'essai échoue au lieu de se figer.
 *
 * Rejouer : pnpm --filter @astratra/web-search exec jest __tests__/attaque-robots-lent.test.js
 */
const http = require('http');
const { Worker } = require('worker_threads');
const { parseRobots, robotsAllows, ruleMatches } = require('../src/browser/robots');


const ROBOTS = require.resolve('../src/browser/robots');
const DELAI_MS = 3_000;

let site;
let origine;
let robotsTxt = '';

beforeAll(async () => {
  site = http.createServer((req, res) => {
    res.writeHead(req.url === '/robots.txt' ? 200 : 404, { 'content-type': 'text/plain' });
    res.end(req.url === '/robots.txt' ? robotsTxt : '');
  });
  await new Promise((resolve) => { site.listen(0, '127.0.0.1', resolve); });
  origine = `http://127.0.0.1:${site.address().port}`;
});

afterAll(() => new Promise((resolve) => { site.close(resolve); }));

/* Le contrôle complet, comme le fait le navigateur : lire le robots.txt du site, puis juger l'adresse. */
const SOURCE = `
  const { parentPort, workerData } = require('worker_threads');
  const { createRobotsCache } = require(workerData.robots);
  const cache = createRobotsCache({ fetchRobots: async (url) => { const answer = await fetch(url); return { status: answer.status, body: await answer.text() }; } });
  cache.check(workerData.cible).then((verdict) => parentPort.postMessage(verdict));
`;

function controle(cible) {
  return new Promise((resolve) => {
    const fil = new Worker(SOURCE, { eval: true, workerData: { robots: ROBOTS, cible } });
    const garde = setTimeout(() => { fil.terminate(); resolve({ fige: true }); }, DELAI_MS);
    fil.once('message', (verdict) => { clearTimeout(garde); fil.terminate(); resolve(verdict); });
    fil.once('error', (error) => { clearTimeout(garde); resolve({ erreur: String(error) }); });
  });
}

test.each([8, 12, 30, 200])('une règle de %i étoiles qui ne correspond pas se juge sans figer le service', async (etoiles) => {
  robotsTxt = `User-agent: *\nDisallow: /${'*a'.repeat(etoiles)}z\n`;
  const verdict = await controle(`${origine}/${'a'.repeat(60)}`);
  expect(verdict).toEqual({ allowed: true });
}, 20_000);

test('la même règle, ancrée à la fin, ne fige pas non plus', async () => {
  robotsTxt = `User-agent: *\nDisallow: /${'*a'.repeat(40)}$\n`;
  expect(await controle(`${origine}/${'a'.repeat(60)}b`)).toEqual({ allowed: true });
  expect(await controle(`${origine}/${'a'.repeat(60)}`)).toEqual({ allowed: false });
}, 20_000);

test('un robots.txt de 500 Kio de règles à étoiles se juge sans figer le service', async () => {
  robotsTxt = `User-agent: *\n${'Disallow: /*a*b*c*d*e*f*g*h*z\n'.repeat(17_000)}`;
  expect(await controle(`${origine}/${'abcdefgh'.repeat(250)}`)).toEqual({ allowed: true });
}, 20_000);

/* Essais négatifs : le sens des règles ne change pas. L'ancienne traduction en expression régulière sert de référence. */
function reference(regle, chemin) {
  const ancree = regle.endsWith('$');
  const corps = (ancree ? regle.slice(0, -1) : regle).split('*').map((part) => part.replace(/[.+?^${}()|[\]\\]/g, '\\$&')).join('.*');
  return new RegExp(`^${corps}${ancree ? '$' : ''}`).test(chemin);
}

test('les règles habituelles gardent leur sens', () => {
  const regles = parseRobots([
    'User-agent: *', 'Disallow: /prive/', 'Allow: /prive/public', 'Disallow: /*.pdf$', 'Disallow: /recherche?*tri=', 'Disallow: /a$', 'Allow: /$'
  ].join('\n'));
  const permis = (chemin) => robotsAllows(regles, `https://example.com${chemin}`);
  expect(permis('/')).toBe(true);
  expect(permis('/prive/compte')).toBe(false);
  expect(permis('/prive/public/page')).toBe(true);
  expect(permis('/docs/guide.pdf')).toBe(false);
  expect(permis('/docs/guide.pdf?v=2')).toBe(true);
  expect(permis('/recherche?q=x&tri=date')).toBe(false);
  expect(permis('/recherche?q=x')).toBe(true);
  expect(permis('/a')).toBe(false);
  expect(permis('/ab')).toBe(true);
});

test('400 000 comparaisons au hasard : le même verdict que la traduction en expression régulière', () => {
  let graine = 20261205;
  const hasard = (n) => {
    graine = (graine + 0x6d2b79f5) | 0;
    let t = Math.imul(graine ^ (graine >>> 15), 1 | graine);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) % n;
  };
  const mot = (taille, lettres) => Array.from({ length: hasard(taille + 1) }, () => lettres[hasard(lettres.length)]).join('');
  const REGLE = ['a', 'b', '/', '*', '*', '$', '.', '?', 'ab', '(', '+', '\\', '[', '^'];
  const CHEMIN = ['a', 'b', '/', '.', '?', '$', 'ab', '(', '+', '\\', '[', '^', '*'];
  let ecarts = 0;
  let oui = 0;
  for (let i = 0; i < 400_000; i += 1) {
    const regle = `${hasard(4) ? '/' : ''}${mot(6, REGLE)}${hasard(5) ? '' : '$'}`;
    const chemin = `/${mot(8, CHEMIN)}`;
    const attendu = reference(regle, chemin);
    if (attendu) oui += 1;
    if (ruleMatches(regle, chemin) !== attendu) ecarts += 1;
  }
  expect(ecarts).toBe(0);
  /* Les deux verdicts sont réellement exercés. */
  expect(oui).toBeGreaterThan(20_000);
  expect(oui).toBeLessThan(380_000);
});
