/*
 * « Tout déconnecter » pendant qu'un voleur renouvelle sa session sans arrêt.
 *
 * La rotation lit l'ancien jeton, le marque consommé, puis enregistre le nouveau. Une révocation arrivée entre la
 * lecture et l'enregistrement ne voyait pas encore le nouveau jeton : il naissait vivant, et la session volée passait
 * au travers du changement de mot de passe.
 */
const { createRefreshTokenService, createMemoryRefreshTokenStore } = require('../src');

/* Un magasin dont l'enregistrement d'un jeton renouvelé attend `ouvrir()` : la révocation passe juste avant. */
function magasinRetenu() {
  const magasin = createMemoryRefreshTokenStore();
  let retenir = false;
  let ouvrir;
  let arrive;
  const porte = new Promise((ok) => { ouvrir = ok; });
  const enAttente = new Promise((ok) => { arrive = ok; });
  return {
    magasin: { ...magasin, async save(ligne) { if (retenir) { arrive(); await porte; } return magasin.save(ligne); } },
    retenir: () => { retenir = true; },
    enAttente,
    ouvrir: () => ouvrir()
  };
}

describe('une révocation pendant une rotation', () => {
  test.each([
    ['revokeAllForUser', (service) => service.revokeAllForUser('u1')],
    ['revokeFamily', (service, premier) => service.revokeFamily(premier.familyId)]
  ])('%s : le jeton né pendant la révocation ne sert à rien', async (_nom, revoquer) => {
    const { magasin, retenir, enAttente, ouvrir } = magasinRetenu();
    const service = createRefreshTokenService({ store: magasin });
    const premier = await service.issue({ userId: 'u1' });
    retenir();
    const rotation = service.rotate(premier.token).then((neuf) => ({ neuf }), (erreur) => ({ erreur }));
    await enAttente;
    await revoquer(service, premier);
    ouvrir();
    const { neuf, erreur } = await rotation;
    expect(neuf).toBeUndefined();
    expect(erreur.code).toBe('REFRESH_TOKEN_INVALID');
    expect((await magasin.all()).every((ligne) => ligne.revokedAt)).toBe(true);
  });

  /* Une base ne montre la révocation qu'une fois validée : ici, elle ne touche que les lignes vues à son départ, et ne se
     voit qu'à la fin. Le jeton né entre-temps échappe aux deux lectures ; sa famille, elle, est révoquée. */
  test('base à validation différée : le jeton né entre-temps est refusé à son usage suivant', async () => {
    const magasin = createMemoryRefreshTokenStore();
    const service = createRefreshTokenService({ store: { ...magasin,
      async revokeAllForUser(userId, at) {
        const vues = (await magasin.all()).filter((l) => l.userId === userId);
        await new Promise((ok) => { setTimeout(ok, 20); });
        for (const l of vues) await magasin.save({ ...(await magasin.findByHash(l.hash)), revokedAt: at });
      } } });
    const premier = await service.issue({ userId: 'u1' });
    const revocation = service.revokeAllForUser('u1');
    await new Promise((ok) => { setTimeout(ok, 5); });
    const neuf = await service.rotate(premier.token);
    await revocation;
    await expect(service.rotate(neuf.token)).rejects.toMatchObject({ code: 'REFRESH_TOKEN_INVALID' });
  });

  test('une rotation ordinaire et la session d’une autre personne ne changent pas', async () => {
    const service = createRefreshTokenService({ store: createMemoryRefreshTokenStore() });
    const autre = await service.issue({ userId: 'u2' });
    await service.revokeAllForUser('u1');
    const suite = await service.rotate(autre.token);
    await expect(service.rotate(suite.token)).resolves.toMatchObject({ userId: 'u2', familyId: autre.familyId });
  });
});
