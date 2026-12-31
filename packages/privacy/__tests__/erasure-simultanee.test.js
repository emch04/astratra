/* Un effacement ne se défait pas : deux personnes qui décident en même temps ne le lancent pas deux fois. */
const { createErasureWorkflow, createMemoryErasureStore } = require('../src');

const attendre = (ms) => new Promise((ok) => { setTimeout(ok, ms); });
const sansClaim = () => ({ ...createMemoryErasureStore(), claim: undefined });

describe.each([['magasin avec claim()', createMemoryErasureStore], ['ancien magasin, un seul processus', sansClaim]])('%s', (_nom, creer) => {
  test('deux approbations : un seul effacement, la seconde est refusée (409)', async () => {
    let effaces = 0;
    const workflow = createErasureWorkflow({ store: creer(), erase: async () => { effaces += 1; await attendre(10); return 'fait'; } });
    const { id } = await workflow.request({ subject: 'u1' });
    const resultats = await Promise.allSettled([workflow.approve(id, { reviewedBy: 'a' }), workflow.approve(id, { reviewedBy: 'b' })]);
    expect(effaces).toBe(1);
    expect(resultats.filter((r) => r.status === 'rejected').map((r) => r.reason.statusCode)).toEqual([409]);
    expect((await workflow.load(id)).status).toBe('completed');
  });

  test('un refus pendant l’effacement est refusé, et ne réécrit pas l’issue', async () => {
    const workflow = createErasureWorkflow({ store: creer(), erase: async () => { await attendre(10); } });
    const { id } = await workflow.request({ subject: 'u1' });
    const approbation = workflow.approve(id, { reviewedBy: 'a' });
    await attendre(3);
    // Un refus écarté ne libère pas la place de l'approbation : le suivant est écarté aussi.
    for (const qui of ['b', 'c']) await expect(workflow.reject(id, { reviewedBy: qui })).rejects.toMatchObject({ statusCode: 409 });
    await approbation;
    expect((await workflow.load(id)).status).toBe('completed');
  });
});

test('deux processus sur le même magasin : claim() n’en laisse passer qu’un', async () => {
  let effaces = 0;
  const store = createMemoryErasureStore();
  const processus = () => createErasureWorkflow({ store, erase: async () => { effaces += 1; await attendre(5); } });
  const { id } = await processus().request({ subject: 'u1' });
  await Promise.allSettled([processus().approve(id, { reviewedBy: 'a' }), processus().approve(id, { reviewedBy: 'b' })]);
  expect(effaces).toBe(1);
});
