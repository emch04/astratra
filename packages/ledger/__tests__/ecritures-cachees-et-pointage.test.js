const { montage, humain, ia } = require('./helpers');

const vente = { journal: 'BQ', date: '2026-01-30', label: 'Encaissement', lines: [{ account: '5211', debit: 5000 }, { account: '7011', credit: 5000 }] };

describe('une proposition ne peut pas se cacher des états', () => {
  test.each(['closing', 'opening', 'reversal', 'exchange-difference'])('meta.kind « %s » est refusé à la saisie et à la reprise', async (kind) => {
    const ledger = await montage();
    await expect(ledger.propose({ ...vente, meta: { kind } }, { actor: ia })).rejects.toMatchObject({ code: 'RESERVED_META' });
    await expect(ledger.post({ ...vente, meta: { kind } }, { actor: humain })).rejects.toMatchObject({ code: 'RESERVED_META' });
    const brouillon = await ledger.propose({ ...vente, meta: { source: 'facture 12' } }, { actor: ia });
    await expect(ledger.updateDraft(brouillon.id, { ...vente, meta: { kind } }, { actor: ia })).rejects.toMatchObject({ code: 'RESERVED_META' });
    await ledger.validate(brouillon.id, { actor: humain });
    expect((await ledger.trialBalance({ fiscalYear: '2026' })).totals.debit).toBe(5000);
  });
  test('un nom hérité n’est pas une devise', async () => {
    const ledger = await montage();
    await expect(ledger.propose({ ...vente, currency: 'constructor', rate: '1' }, { actor: ia })).rejects.toMatchObject({ code: 'UNKNOWN_CURRENCY' });
  });
});

describe('pointage du relevé', () => {
  const importer = (ledger, lines, account = '5211') => ledger.importStatement({ account, lines }, { actor: humain });
  test('une ligne citée deux fois ne compte qu’une fois', async () => {
    const ledger = await montage();
    const e = await ledger.post(vente, { actor: humain });
    await importer(ledger, [{ id: 'r1', date: '2026-02-02', amount: 10000 }, { id: 'r2', date: '2026-02-02', amount: 2500 }]);
    const ligne = e.lines[0].id;
    await expect(ledger.matchStatement(['r1'], [ligne, ligne], { actor: ia })).rejects.toMatchObject({ code: 'STATEMENT_MISMATCH' });
    await expect(ledger.matchStatement(['r2', 'r2'], [ligne], { actor: ia })).rejects.toMatchObject({ code: 'STATEMENT_MISMATCH' });
    await expect(ledger.matchStatement([], [], { actor: ia })).rejects.toMatchObject({ code: 'INVALID_STATEMENT' });
  });
  test('à une date passée, une opération pointée depuis reste en suspens', async () => {
    const ledger = await montage();
    const e = await ledger.post(vente, { actor: humain });
    await importer(ledger, [{ id: 'r1', date: '2026-02-02', amount: 5000 }]);
    const avant = await ledger.bankReconciliation('5211', { date: '2026-01-31', statementBalance: 0 });
    await ledger.matchStatement(['r1'], [e.lines[0].id], { actor: humain });
    const apres = await ledger.bankReconciliation('5211', { date: '2026-01-31', statementBalance: 0 });
    expect(avant).toMatchObject({ balanced: true, difference: 0 });
    expect(apres).toEqual(avant);
    const fin = await ledger.bankReconciliation('5211', { date: '2026-02-28' });
    expect(fin).toMatchObject({ balanced: true, unmatchedBook: [], unmatchedStatement: [] });
  });
  test('un même identifiant ne remplace jamais une ligne déjà importée', async () => {
    const ledger = await montage();
    await expect(importer(ledger, [{ id: 'r1', date: '2026-02-02', amount: 1 }, { id: 'r1', date: '2026-02-02', amount: 2 }])).rejects.toMatchObject({ code: 'DUPLICATE_STATEMENT_LINE' });
    await importer(ledger, [{ id: 'r1', date: '2026-02-02', amount: 1 }]);
    await expect(importer(ledger, [{ id: 'r1', date: '2026-02-02', amount: 1 }], '5711')).rejects.toMatchObject({ code: 'DUPLICATE_STATEMENT_LINE' });
    expect((await importer(ledger, [{ id: 'r1', date: '2026-02-02', amount: 1 }])).skipped).toBe(1);
  });
});

test('un lettrage partiel en deux devises est reporté sans mêler les devises', async () => {
  const ledger = await montage();
  const facture = await ledger.post({ journal: 'VT', date: '2026-02-01', currency: 'USD', lines: [{ account: '4111', partner: 'C1', debit: 10000 }, { account: '7011', credit: 10000 }] }, { actor: humain });
  const acompte = await ledger.post({ journal: 'BQ', date: '2026-02-05', lines: [{ account: '5211', debit: 700000 }, { account: '4111', partner: 'C1', credit: 700000 }] }, { actor: humain });
  await ledger.reconcile([facture.lines[0].id, acompte.lines[1].id], { actor: humain });
  const { openingEntry } = await ledger.closeFiscalYear('2026', { actor: humain });
  const client = openingEntry.lines.filter((l) => l.account === '4111');
  expect(client.map((l) => [l.currency, l.amountCurrency]).sort()).toEqual([['CDF', -700000], ['USD', 10000]]);
});
