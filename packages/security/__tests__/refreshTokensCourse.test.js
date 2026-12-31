/*
 * Le même jeton de renouvellement présenté deux fois en même temps : un seul jeton neuf, et le rejeu est vu.
 * L'attaque par HTTP (vrai serveur, vraie base SQLite) est dans packages/saas-kit/__tests__/attaque-renouvellement-course.test.js.
 */
const { createRefreshTokenService, createMemoryRefreshTokenStore } = require('../src');

const lent = (magasin) => Object.fromEntries(Object.entries(magasin).map(([nom, f]) => [nom, async (...args) => {
  await new Promise((resolve) => setTimeout(resolve, 2));
  return f(...args);
}]));

describe('rotation simultanée du même jeton', () => {
  test('magasin lent : une seule rotation réussit, les autres sont des rejeux, la famille est révoquée', async () => {
    const service = createRefreshTokenService({ store: lent(createMemoryRefreshTokenStore()) });
    const { token } = await service.issue({ userId: 'u1' });
    const resultats = await Promise.allSettled([service.rotate(token), service.rotate(token), service.rotate(token)]);
    const reussies = resultats.filter((r) => r.status === 'fulfilled');
    expect(reussies).toHaveLength(1);
    const refus = resultats.filter((r) => r.status === 'rejected').map((r) => r.reason.code);
    expect(refus[0]).toBe('REFRESH_TOKEN_REUSED');
    for (const code of refus) expect(['REFRESH_TOKEN_REUSED', 'REFRESH_TOKEN_INVALID']).toContain(code);
    await expect(service.rotate(reussies[0].value.token)).rejects.toMatchObject({ code: 'REFRESH_TOKEN_INVALID' });
  });

  test('deux services sur le même magasin (deux processus) : markConsumed qui rend false vaut rejeu', async () => {
    const magasin = lent(createMemoryRefreshTokenStore());
    const a = createRefreshTokenService({ store: magasin });
    const b = createRefreshTokenService({ store: magasin });
    const { token } = await a.issue({ userId: 'u1' });
    const resultats = await Promise.allSettled([a.rotate(token), b.rotate(token)]);
    /* Le rejeu révoque la famille : au plus un jeton neuf est rendu, et il ne vaut plus rien, quel que soit l'ordre. */
    const reussies = resultats.filter((r) => r.status === 'fulfilled');
    expect(reussies.length).toBeLessThanOrEqual(1);
    expect((await magasin.all()).every((ligne) => ligne.revokedAt)).toBe(true);
    for (const { value } of reussies) await expect(a.rotate(value.token)).rejects.toMatchObject({ code: 'REFRESH_TOKEN_INVALID' });
  });

  test('le magasin en mémoire consomme une seule fois', async () => {
    const magasin = createMemoryRefreshTokenStore();
    await magasin.save({ id: 'r1', familyId: 'f', userId: 'u', hash: 'h', expiresAt: Date.now() + 1000, consumedAt: null, revokedAt: null });
    expect(await magasin.markConsumed('r1', 1)).toBe(true);
    expect(await magasin.markConsumed('r1', 2)).toBe(false);
    expect(await magasin.markConsumed('inconnu', 3)).toBe(false);
  });

  test('des jetons différents tournent en parallèle sans s’attendre', async () => {
    const service = createRefreshTokenService({ store: lent(createMemoryRefreshTokenStore()) });
    const jetons = await Promise.all([1, 2, 3].map((i) => service.issue({ userId: `u${i}` })));
    const resultats = await Promise.all(jetons.map((j) => service.rotate(j.token)));
    expect(resultats).toHaveLength(3);
  });
});
