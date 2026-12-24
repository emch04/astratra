const {
  creerMagasinTransactionsMemoire, creerMagasinRejeuMemoire, creerMagasinTransactionsRedis, creerMagasinRejeuRedis, ErreurSso
} = require('../src');

describe('magasins mémoire', () => {
  test('une transaction se prend une seule fois', async () => {
    const m = creerMagasinTransactionsMemoire();
    await m.poser('t', { a: 1 }, 60);
    expect(await m.prendre('t')).toEqual({ a: 1 });
    expect(await m.prendre('t')).toBeUndefined();
  });

  test('une transaction expirée n\'est plus rendue', async () => {
    let t = 0;
    const m = creerMagasinTransactionsMemoire({ maintenant: () => t });
    await m.poser('x', { a: 1 }, 10);
    t = 10_001;
    expect(await m.prendre('x')).toBeUndefined();
  });

  test('une clé ne se pose pas deux fois', async () => {
    const m = creerMagasinTransactionsMemoire();
    await m.poser('t', {}, 60);
    await expect(m.poser('t', {}, 60)).rejects.toBeInstanceOf(ErreurSso);
  });

  test('borné : plein, il refuse ; les entrées expirées libèrent la place', async () => {
    let t = 0;
    const m = creerMagasinTransactionsMemoire({ capacite: 2, maintenant: () => t });
    await m.poser('a', {}, 1);
    await m.poser('b', {}, 1);
    await expect(m.poser('c', {}, 1)).rejects.toBeInstanceOf(ErreurSso);
    t = 2000;
    await expect(m.poser('c', {}, 1)).resolves.toBeUndefined();
  });

  test('rejeu : vrai la première fois, faux ensuite, vrai après expiration', async () => {
    let t = 0;
    const r = creerMagasinRejeuMemoire({ maintenant: () => t });
    expect(await r.markUsed('k', 5)).toBe(true);
    expect(await r.markUsed('k', 5)).toBe(false);
    t = 6000;
    expect(await r.markUsed('k', 5)).toBe(true);
  });

  test('durée invalide refusée', async () => {
    await expect(creerMagasinRejeuMemoire().markUsed('k', 0)).rejects.toThrow(TypeError);
  });
});

describe('magasins Redis (commandes envoyées)', () => {
  function fauxRedis() {
    const donnees = new Map();
    const commandes = [];
    return {
      commandes,
      async sendCommand(args) {
        commandes.push(args);
        const [nom, cle, valeur] = args;
        if (nom === 'SET') {
          if (args.includes('NX') && donnees.has(cle)) return null;
          donnees.set(cle, valeur);
          return 'OK';
        }
        if (nom === 'GETDEL') {
          const v = donnees.get(cle) ?? null;
          donnees.delete(cle);
          return v;
        }
        throw new Error('commande inattendue');
      }
    };
  }

  test('transactions : SET … EX … NX puis GETDEL atomique', async () => {
    const client = fauxRedis();
    const m = creerMagasinTransactionsRedis({ client });
    await m.poser('t', { a: 1 }, 600);
    expect(client.commandes[0]).toEqual(['SET', 'astratra:sso:tx:t', '{"a":1}', 'EX', '600', 'NX']);
    expect(await m.prendre('t')).toEqual({ a: 1 });
    expect(await m.prendre('t')).toBeUndefined();
    expect(client.commandes[1]).toEqual(['GETDEL', 'astratra:sso:tx:t']);
  });

  test('rejeu : SET NX', async () => {
    const r = creerMagasinRejeuRedis({ client: fauxRedis() });
    expect(await r.markUsed('k', 30)).toBe(true);
    expect(await r.markUsed('k', 30)).toBe(false);
  });

  test('sans client ni envoyer : erreur de configuration', () => {
    expect(() => creerMagasinRejeuRedis({})).toThrow(ErreurSso);
  });
});
