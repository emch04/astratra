const { createArchiveBuilder, createScrubber } = require('../src');

class Row {
  constructor(data) { this._doc = data; this.$isNew = false; }
  toObject() { return { ...this._doc }; }
}

test('un document Mongoose est lu à plat : aucun secret dans _doc', async () => {
  const archive = await createArchiveBuilder({ sections: [{ name: 'users', read: async () => [new Row({ email: 'a@b.test', password: 'EMPREINTE' })] }] }).build();
  expect(archive.sections.users).toEqual([{ email: 'a@b.test' }]);
});

test('une écriture différente du même nom est retirée aussi', () => {
  const { scrub } = createScrubber();
  expect(scrub({ id: 1, password_hash: 'x', 'PASSWORD-HASH': 'x', refreshTokens: ['x'], refresh_token: 'x', totpSecret: 'x', recovery_codes: ['x'], reset_password_token: 'x' })).toEqual({ id: 1 });
});

test('un champ ordinaire proche d’un nom interdit reste', () => {
  const row = { v: 1, passwordChangedAt: 'hier', tokenCount: 3, otpEnabled: true };
  expect(createScrubber().scrub(row)).toEqual(row);
  expect(createScrubber({ neverExport: ['ssn'] }).scrub({ SSN: 1, password: 2 })).toEqual({ password: 2 });
});
