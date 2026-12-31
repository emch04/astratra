'use strict';

/* Une erreur passagère de la base ne rend pas leurs minutes à ceux qui les ont épuisées : la base est relue. */
const { createMinuteQuota, createDailyCounter } = require('../src/quotas');

function faulty() {
  const state = { broken: false, used: 10 * 60000 };
  const answer = (value) => async () => { if (state.broken) throw new Error('base'); return value(); };
  return { state, store: { usedMs: answer(() => state.used), addMs: async (_user, _plan, _role, ms) => { if (state.broken) throw new Error('base'); state.used += ms; }, get: answer(() => 50), add: answer(() => undefined) } };
}

test('minutes : la base est relue après une panne', async () => {
  let time = Date.UTC(2026, 0, 1, 12);
  const { state, store } = faulty();
  const quota = createMinuteQuota({ store, limits: { default: 10 }, now: () => time });
  const who = { userId: 'u', plan: 'p', role: 'r' };
  expect((await quota.check(who, time)).code).toBe('QUOTA_EXHAUSTED');
  state.broken = true;
  expect((await quota.check(who, time)).code).toBe('QUOTA_OK');
  state.broken = false;
  time += 31000;
  expect((await quota.check(who, time)).code).toBe('QUOTA_EXHAUSTED');
});

test('minutes : ce qui est compté pendant la panne reste compté après', async () => {
  let time = Date.UTC(2026, 0, 1, 12);
  const { state, store } = faulty();
  state.used = 0;
  const quota = createMinuteQuota({ store, limits: { default: 10 }, now: () => time });
  const who = { userId: 'u', plan: 'p', role: 'r' };
  state.broken = true;
  await quota.debit(who, 10 * 60000);
  state.broken = false;
  time += 31000;
  expect((await quota.check(who, time)).code).toBe('QUOTA_EXHAUSTED');
});

test('compteur du jour : la base est relue après une panne', async () => {
  let time = Date.UTC(2026, 0, 1, 12);
  const { state, store } = faulty();
  const counter = createDailyCounter({ store, now: () => time });
  state.broken = true;
  expect(await counter.used('u')).toBe(0);
  state.broken = false;
  time += 31000;
  expect(await counter.used('u')).toBe(50);
});
