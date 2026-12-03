const { createServerSessions, createMemoryServerSessionStore, isServerSessionId, generateJwtKeyPair, signJwt } = require('../src');

/*
 * Les sessions côté serveur (C4 du plan post-quantique) : un jeton composite (environ 5 ko) ne tient pas dans un cookie
 * (4 096 octets). Le navigateur ne garde qu'un identifiant court et opaque ; le jeton reste sur le serveur.
 * Ce que le magasin garde ne sert à rien seul : l'empreinte de l'identifiant (jamais l'identifiant), et le jeton chiffré
 * avec une clé tirée de l'identifiant (AES-256-GCM, clé par HKDF-SHA-256, l'empreinte en données associées).
 */

const jetonComposite = () => {
  const { privateJwk } = generateJwtKeyPair('ML-DSA-65-ES256');
  return signJwt({ id: 'u1', role: 'membre' }, privateJwk, { algorithm: 'ML-DSA-65-ES256', expiresIn: 900 });
};

describe('les sessions côté serveur', () => {
  test("ouvrir rend un identifiant court (64 caractères hexadécimaux) ; il redonne le jeton ; le cookie tient largement", async () => {
    const store = createMemoryServerSessionStore();
    const sessions = createServerSessions({ store });
    const jeton = jetonComposite();
    expect(jeton.length).toBeGreaterThan(4096);
    const id = await sessions.open({ token: jeton, userId: 'u1', expiresAt: Date.now() + 60_000 });
    expect(id).toMatch(/^[0-9a-f]{64}$/);
    expect(isServerSessionId(id)).toBe(true);
    expect(isServerSessionId(jeton)).toBe(false);
    expect(await sessions.resolve(id)).toBe(jeton);
  });

  test("le magasin ne garde ni l'identifiant ni le jeton en clair : une fuite de la table ne donne rien d'utilisable", async () => {
    const store = createMemoryServerSessionStore();
    const sessions = createServerSessions({ store });
    const jeton = jetonComposite();
    const id = await sessions.open({ token: jeton, userId: 'u1', expiresAt: Date.now() + 60_000 });
    const lignes = store.dump();
    expect(lignes).toHaveLength(1);
    const texte = JSON.stringify(lignes);
    expect(texte).not.toContain(id);
    expect(texte).not.toContain(jeton.split('.')[1]);
    expect(lignes[0].key).toMatch(/^[0-9a-f]{64}$/);
    // L'empreinte présentée comme identifiant ne vaut rien.
    expect(await sessions.resolve(lignes[0].key)).toBeNull();
  });

  test("un identifiant inconnu, mal formé, un jeton présenté à la place, ou une session fermée : null", async () => {
    const store = createMemoryServerSessionStore();
    const sessions = createServerSessions({ store });
    const id = await sessions.open({ token: jetonComposite(), userId: 'u1', expiresAt: Date.now() + 60_000 });
    for (const mauvais of ['', 'x', id + 'a', id.slice(0, 63), id.toUpperCase(), id.replace(/^./, (c) => (c === 'a' ? 'b' : 'a')), 'a.b.c', undefined, null, 42, { id }]) {
      expect(await sessions.resolve(mauvais)).toBeNull();
    }
    await sessions.close(id);
    expect(await sessions.resolve(id)).toBeNull();
  });

  test('une session échue est refusée et effacée', async () => {
    let maintenant = 1_000_000;
    const store = createMemoryServerSessionStore();
    const sessions = createServerSessions({ store, now: () => maintenant });
    const id = await sessions.open({ token: 'jeton', userId: 'u1', expiresAt: maintenant + 1000 });
    expect(await sessions.resolve(id)).toBe('jeton');
    maintenant += 1001;
    expect(await sessions.resolve(id)).toBeNull();
    expect(store.dump()).toHaveLength(0);
  });

  test("une ligne du magasin altérée, ou recopiée sous l'empreinte d'une autre session : refusée", async () => {
    const store = createMemoryServerSessionStore();
    const sessions = createServerSessions({ store });
    const a = await sessions.open({ token: 'jeton-a', userId: 'a', expiresAt: Date.now() + 60_000 });
    const b = await sessions.open({ token: 'jeton-b', userId: 'b', expiresAt: Date.now() + 60_000 });
    const [la, lb] = store.dump();
    // b reçoit le contenu chiffré de a : la clé et les données associées ne vont pas.
    await store.save({ ...lb, sealed: la.sealed });
    expect(await sessions.resolve(b)).toBeNull();
    const altere = Buffer.from(la.sealed, 'base64url');
    altere[altere.length - 1] ^= 1;
    await store.save({ ...la, sealed: altere.toString('base64url') });
    expect(await sessions.resolve(a)).toBeNull();
  });

  test('fermer toutes les sessions d’une personne', async () => {
    const store = createMemoryServerSessionStore();
    const sessions = createServerSessions({ store });
    const u1a = await sessions.open({ token: 'a', userId: 'u1', expiresAt: Date.now() + 60_000 });
    const u1b = await sessions.open({ token: 'b', userId: 'u1', expiresAt: Date.now() + 60_000 });
    const u2 = await sessions.open({ token: 'c', userId: 'u2', expiresAt: Date.now() + 60_000 });
    await sessions.closeAllForUser('u1');
    expect(await sessions.resolve(u1a)).toBeNull();
    expect(await sessions.resolve(u1b)).toBeNull();
    expect(await sessions.resolve(u2)).toBe('c');
  });

  test('un magasin incomplet, ou une échéance absente : refusés', async () => {
    expect(() => createServerSessions({ store: { save() {} } })).toThrow(/store/);
    const sessions = createServerSessions({ store: createMemoryServerSessionStore() });
    await expect(sessions.open({ token: 'x', userId: 'u1' })).rejects.toThrow(/expiresAt/);
    await expect(sessions.open({ token: '', userId: 'u1', expiresAt: Date.now() + 1 })).rejects.toThrow(/token/);
  });
});
