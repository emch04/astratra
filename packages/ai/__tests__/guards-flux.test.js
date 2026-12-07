/*
 * La vérification d'une réponse en flux (`@astratra/ai/guards`) : le texte part par mots vérifiés pendant qu'il
 * s'écrit, et un mot qui peut encore devenir un secret (clé d'API, jeton JWT, bloc de clé privée) attend d'être
 * tranché. Algorithme repris d'un serveur qui l'utilisait déjà (éprouvé par ses essais), resserré là où un premier
 * caractère partait encore (« e » avant « yJ… », « s » avant « k-… »).
 *
 * Rejouer : pnpm --filter @astratra/ai exec jest __tests__/guards-flux.test.js
 */
const { createStreamingLeakFilter } = require('../src/guards');
const { createMockGuards } = require('../src/guards/testing');

/* Des secrets assemblés à l'exécution : aucun motif de vrai secret dans le dépôt. */
const CLE = ['sk', 'proj', 'ABCDEFGHIJKLMNOPQRSTUVWXYZ0123'].join('-');
const JETON = ['eyJhbGciOiJIUzI1NiJ9', 'eyJzdWIiOiIxMjM0NTY3ODkwIn0', 'SflKxwRJSMeKKF2QT4fwpM'].join('.');
const PEM = ['-----BEGIN', 'PRIVATE KEY-----\nMIIEvQIBADANBgkqhkiG9w0BAQEFAASC\n-----END PRIVATE KEY-----'].join(' ');

/* Le flux tel que `onText` le donne : le texte ENTIER à chaque avancée. */
function rejouer(morceaux, options = {}) {
  const sorties = [];
  const filtre = createStreamingLeakFilter({ replacement: '[secret retiré]', ...options, onText: (bout) => sorties.push(bout) });
  let recu = '';
  for (const morceau of morceaux) { recu += morceau; filtre.push(recu); }
  const fin = filtre.end(options.final);
  return { sorties, texte: sorties.join(''), fin };
}

describe('createStreamingLeakFilter', () => {
  test('une clé d’API coupée entre deux morceaux est retirée avant de partir', () => {
    const { texte, sorties } = rejouer(['Voici la clé sk-proj-ABCDEFGH', 'IJKLMNOPQRSTUVWX', 'YZ0123 et voilà ', 'tout']);
    expect(texte).toBe('Voici la clé [secret retiré] et voilà tout');
    expect(sorties.join('|')).not.toMatch(/sk-proj|ABCDEFGH|IJKLMNOP/);
  });

  test('un jeton JWT coupé juste après son « e » : même le « e » ne part pas', () => {
    expect(rejouer(['Jeton : e', JETON.slice(1, 25), JETON.slice(25), ' fin']).texte).toBe('Jeton : [secret retiré] fin');
  });

  test('une clé coupée juste après son « s », et collée à une ponctuation : rien ne part', () => {
    expect(rejouer(['Clé:s', CLE.slice(1, 10), CLE.slice(10), ' fin']).texte).toBe('Clé:[secret retiré] fin');
  });

  test('un bloc de clé privée, coupé au milieu de son en-tête, ne part qu’entier', () => {
    const { texte, sorties } = rejouer(['Clé : -----BEGIN PRIV', 'ATE KEY-----\nMIIEvQIBADANBgkqhkiG9w0BAQEFAASC\n', '-----END PRIVATE KEY----- et la suite']);
    expect(texte).toBe('Clé : [secret retiré] et la suite');
    expect(sorties.join('|')).not.toMatch(/MIIEv|BEGIN PRIV/);
  });

  test('le texte sans secret part mot par mot, sans attendre la fin ; le mot en cours part s’il ne peut pas devenir un secret', () => {
    const sorties = [];
    const filtre = createStreamingLeakFilter({ onText: (bout) => sorties.push(bout) });
    filtre.push('Bonjour à');
    expect(sorties.join('')).toBe('Bonjour à');
    filtre.push('Bonjour à tous, voi');
    expect(sorties.join('')).toBe('Bonjour à tous, voi');
    filtre.push('Bonjour à tous, voici la s');
    /* « s » peut devenir « sk-… » : il attend. */
    expect(sorties.join('')).toBe('Bonjour à tous, voici la ');
    filtre.push('Bonjour à tous, voici la suite.');
    expect(filtre.end()).toEqual({ text: 'Bonjour à tous, voici la suite.', removed: 0 });
    expect(sorties.join('')).toBe('Bonjour à tous, voici la suite.');
  });

  test('un secret que la personne a donné elle-même peut revenir', () => {
    const permis = new Set([CLE]);
    const { texte } = rejouer(['Voici la clé sk-proj-ABCDEFGH', 'IJKLMNOPQRSTUVWX', 'YZ0123 et voilà ', 'tout'], { allowed: (secret) => permis.has(secret.key) });
    expect(texte).toBe(`Voici la clé ${CLE} et voilà tout`);
  });

  test('la réponse finale complète ce que le flux n’a pas montré ; un texte qui repart de zéro (autre modèle) est ignoré après le premier envoi', () => {
    const sorties = [];
    const filtre = createStreamingLeakFilter({ onText: (bout) => sorties.push(bout) });
    filtre.push('Première réponse ');
    filtre.push('Tout autre texte');
    expect(filtre.end(`Première réponse puis ${JETON} fin`)).toEqual({ text: 'Première réponse puis [jwt removed] fin', removed: 1 });
    expect(sorties.join('')).toBe('Première réponse puis [jwt removed] fin');
  });

  test('un texte qui ne commence pas par ce qui est parti n’est jamais envoyé', () => {
    const { texte } = rejouer(['Début '], { final: 'Autre chose' });
    expect(texte).toBe('Début ');
  });

  test('chaque famille de clé connue, envoyée caractère par caractère, ne laisse partir aucun de ses caractères', () => {
    const f = (n, c = 'a') => c.repeat(n);
    const familles = [
      ['sk-ant-', f(24)], ['sk-proj-', f(24)], ['sk-svcacct-', f(24)], ['sk-', f(24)], ['AIza', f(35)], ['ghp_', f(36)],
      ['gho_', f(36)], ['ghu_', f(36)], ['ghs_', f(36)], ['ghr_', f(36)], ['github_pat_', f(24)], ['sk_live_', f(20)],
      ['sk_test_', f(20)], ['rk_live_', f(20)], ['pk_test_', f(20)], ['whsec_', f(24)], ['AKIA', f(16, 'A')],
      ['xoxb-', f(12)], ['xoxp-', f(12)], ['gsk_', f(24)], ['hf_', f(32)]
    ].map(([debut, reste]) => debut + reste);
    for (const secret of [...familles, JETON, PEM]) {
      const morceaux = [...`Clé : ${secret} fin`];
      const { texte, sorties } = rejouer(morceaux);
      expect([secret, texte]).toEqual([secret, 'Clé : [secret retiré] fin']);
      expect(sorties.join('').indexOf(secret.slice(0, 2))).toBe(-1);
    }
  });

  test('un détecteur sans début connu : la vérification repart du début du mot, ce qui suit ce qui est parti est retiré', () => {
    const sorties = [];
    const filtre = createStreamingLeakFilter({ types: ['email'], onText: (bout) => sorties.push(bout) });
    filtre.push('Écris à jean');
    filtre.push('Écris à jean@exemple.fr fin');
    filtre.end();
    /* « jean » était déjà parti (rien n'annonçait une adresse) ; la suite de l'adresse ne part pas. */
    expect(sorties.join('')).toBe('Écris à jean[email removed] fin');
  });

  test('`types` choisit les détecteurs ; le remplacement peut dépendre du type', () => {
    const { texte } = rejouer([`a ${CLE} b ${JETON} c`], { types: ['jwt'], replacement: (secret) => `<${secret.type}>` });
    expect(texte).toBe(`a ${CLE} b <jwt> c`);
  });

  test('`onText` qui lève n’arrête pas le filtre ; push après end ne fait rien', () => {
    const filtre = createStreamingLeakFilter({ onText: () => { throw new Error('page partie'); } });
    expect(() => filtre.push('Bonjour ')).not.toThrow();
    expect(filtre.end()).toEqual({ text: 'Bonjour ', removed: 0 });
    expect(() => filtre.push('Bonjour encore')).not.toThrow();
  });

  test('un long texte sans espace ne fait pas exploser le temps de vérification', () => {
    const long = 'a'.repeat(50_000);
    const started = Date.now();
    const sorties = [];
    const filtre = createStreamingLeakFilter({ onText: (bout) => sorties.push(bout) });
    for (let i = 1000; i <= long.length; i += 1000) filtre.push(long.slice(0, i));
    filtre.end();
    expect(sorties.join('')).toBe(long);
    expect(Date.now() - started).toBeLessThan(3000);
  });
});

describe('guards.streamOutput', () => {
  test('relâche par mots vérifiés, retire les secrets non permis, garde ceux que la personne a donnés, et le signale', async () => {
    const { guards, events } = createMockGuards();
    const run = guards.newRun({ mode: 'read' });
    await guards.input(`Que fait ${CLE} ?`, run);
    const sorties = [];
    const flux = guards.streamOutput(run, { onText: (bout) => sorties.push(bout) });
    let recu = '';
    for (const morceau of [`Ta clé ${CLE.slice(0, 12)}`, `${CLE.slice(12)} et un jeton e`, `${JETON.slice(1)} fin`]) { recu += morceau; flux.push(recu); }
    const fin = flux.end();
    expect(fin.text).toBe(`Ta clé ${CLE} et un jeton [jwt removed] fin`);
    expect(sorties.join('')).toBe(fin.text);
    const evenement = events.find((event) => event.guard === 'outputStream');
    expect(evenement).toMatchObject({ decision: 'flag', metrics: { removed: 1 } });
    expect(JSON.stringify(events)).not.toContain(JETON);
  });
});
