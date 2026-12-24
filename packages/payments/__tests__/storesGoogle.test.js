'use strict';

const { assertOwner, createGoogleStore, isEntitled } = require('../src/stores');

const now = Date.now();
const iso = (ms) => new Date(now + ms).toISOString();
const refusal = (code) => expect.objectContaining({ name: 'StorePurchaseError', code });

/** Google, answering from a table; every request is kept. */
function fakeGoogle(answers) {
  const asked = [];
  const request = async ({ method, url }) => {
    asked.push(`${method} ${url.replace('https://androidpublisher.googleapis.com/androidpublisher/v3/applications/', '')}`);
    const answer = answers[asked.at(-1)] ?? answers[method];
    if (!answer) throw Object.assign(new Error('not found'), { response: { status: 404 } });
    if (answer.status) throw Object.assign(new Error('refused'), { response: { status: answer.status } });
    return answer;
  };
  return { asked, store: createGoogleStore({ packageName: 'local.essai', request, verifyPush: async (t) => t === 'a.b.c' }) };
}
const subscription = (more = {}) => ({
  subscriptionState: 'SUBSCRIPTION_STATE_ACTIVE', acknowledgementState: 'ACKNOWLEDGEMENT_STATE_PENDING',
  lineItems: [{ productId: 'premium', expiryTime: iso(60_000) }], externalAccountIdentifiers: { obfuscatedExternalAccountId: 'account-1' }, ...more
});
const SUB = 'GET local.essai/purchases/subscriptionsv2/tokens/tok';
const COINS = 'GET local.essai/purchases/products/coins/tokens/tok';

test('a subscription is read from Google, then acknowledged once', async () => {
  const { store, asked } = fakeGoogle({ [SUB]: subscription(), POST: {} });
  const p = await store.read({ token: 'tok', productId: 'premium', kind: 'subscription' });
  expect(p).toMatchObject({ store: 'google', state: 'active', account: 'account-1', reference: 'tok', settled: false, test: false });
  expect(isEntitled(p)).toBe(true);
  expect(assertOwner(p, 'account-1')).toBe(p);
  await store.settle(p);
  await store.settle({ ...p, settled: true });
  expect(asked).toEqual([SUB, 'POST local.essai/purchases/subscriptions/premium/tokens/tok:acknowledge']);
});

test('attack: a cheap plan never opens an expensive one', async () => {
  const { store } = fakeGoogle({ [SUB]: subscription() });
  await expect(store.read({ token: 'tok', productId: 'gold', kind: 'subscription' })).rejects.toEqual(refusal('other_product'));
});

test('each state says what it opens; an unknown one opens nothing', async () => {
  const read = async (more) => (await fakeGoogle({ [SUB]: subscription(more) }).store.read({ token: 'tok', productId: 'premium', kind: 'subscription' })).state;
  expect(await read({ subscriptionState: 'SUBSCRIPTION_STATE_CANCELED' })).toBe('active');
  expect(await read({ subscriptionState: 'SUBSCRIPTION_STATE_IN_GRACE_PERIOD' })).toBe('active');
  expect(await read({ subscriptionState: 'SUBSCRIPTION_STATE_PENDING' })).toBe('pending');
  for (const s of ['SUBSCRIPTION_STATE_ON_HOLD', 'SUBSCRIPTION_STATE_PAUSED', 'SUBSCRIPTION_STATE_EXPIRED', 'SOMETHING_NEW', 'constructor', undefined]) expect(await read({ subscriptionState: s })).toBe('expired');
  expect(await read({ lineItems: [{ productId: 'premium', expiryTime: iso(-1) }] })).toBe('expired');
  expect(await read({ lineItems: [{ productId: 'premium' }] })).toBe('expired');
});

test('a consumable is consumed, a pending one gives nothing, a refunded one says so', async () => {
  const one = (more) => ({ purchaseState: 0, consumptionState: 0, acknowledgementState: 0, obfuscatedExternalAccountId: 'account-1', ...more });
  const { store, asked } = fakeGoogle({ [COINS]: one(), POST: {} });
  const p = await store.read({ token: 'tok', productId: 'coins', kind: 'consumable' });
  expect(p).toMatchObject({ kind: 'consumable', state: 'active' });
  expect(isEntitled(p)).toBe(false);
  await store.settle(p);
  expect(asked.at(-1)).toBe('POST local.essai/purchases/products/coins/tokens/tok:consume');
  const pending = fakeGoogle({ [COINS]: one({ purchaseState: 2 }), POST: {} });
  const waiting = await pending.store.read({ token: 'tok', productId: 'coins', kind: 'consumable' });
  expect(waiting.state).toBe('pending');
  await pending.store.settle(waiting);
  expect(pending.asked).toHaveLength(1);
  expect((await fakeGoogle({ [COINS]: one({ purchaseState: 1 }) }).store.read({ token: 'tok', productId: 'coins', kind: 'lifetime' })).state).toBe('refunded');
});

test('attack: a made-up token is refused; a Google outage is not a refusal', async () => {
  const lost = fakeGoogle({}).store;
  await expect(lost.read({ token: 'made-up', productId: 'coins', kind: 'consumable' })).rejects.toEqual(refusal('untrusted'));
  for (const status of [401, 403, 429, 500, 503]) {
    await expect(fakeGoogle({ [COINS]: { status } }).store.read({ token: 'tok', productId: 'coins', kind: 'consumable' })).rejects.toEqual(refusal('unavailable'));
  }
  for (const input of [undefined, {}, { token: 'tok', productId: 'coins' }, { token: 'tok', productId: 'coins', kind: 'gift' }, { token: '', productId: 'coins', kind: 'consumable' }, { token: 'x'.repeat(2001), productId: 'coins', kind: 'consumable' }]) {
    await expect(lost.read(input)).rejects.toEqual(refusal('unreadable'));
  }
});

test('attack: a token or a product cannot walk to another address', async () => {
  const { store, asked } = fakeGoogle({ GET: { purchaseState: 0 } });
  await store.read({ token: '../../other/tokens/x?y=1', productId: '../premium', kind: 'lifetime' });
  expect(asked[0]).toBe('GET local.essai/purchases/products/..%2Fpremium/tokens/..%2F..%2Fother%2Ftokens%2Fx%3Fy%3D1');
});

test('attack: a licence tester’s purchase is refused unless asked for', async () => {
  const { store } = fakeGoogle({ [SUB]: subscription({ testPurchase: {} }) });
  await expect(store.read({ token: 'tok', productId: 'premium', kind: 'subscription' })).rejects.toEqual(refusal('test_purchase'));
});

test('a notification only names a purchase to read again, and must come from Pub/Sub', async () => {
  const { store, asked } = fakeGoogle({});
  const push = (news, messageId = 'm-1') => ({ message: { messageId, data: Buffer.from(JSON.stringify(news)).toString('base64') } });
  const news = { packageName: 'local.essai', subscriptionNotification: { notificationType: 13, purchaseToken: 'tok' } };
  expect(await store.readNotification(push(news), 'Bearer a.b.c')).toEqual({ id: 'm-1', token: 'tok', productId: null, voided: false });
  expect(await store.readNotification(push({ packageName: 'local.essai', voidedPurchaseNotification: { purchaseToken: 'tok' } }), 'Bearer a.b.c')).toMatchObject({ voided: true });
  expect(await store.readNotification(push({ packageName: 'local.essai', testNotification: {} }), 'Bearer a.b.c')).toBeNull();
  for (const authorization of [undefined, '', 'Bearer x.y.z', 'a.b.c', 'Bearer a.b.c extra']) await expect(store.readNotification(push(news), authorization)).rejects.toEqual(refusal('untrusted'));
  await expect(store.readNotification(push({ ...news, packageName: 'com.other' }), 'Bearer a.b.c')).rejects.toEqual(refusal('other_app'));
  for (const body of [undefined, {}, { message: { data: '%%%' } }, push({ packageName: 'local.essai', subscriptionNotification: {} })]) await expect(store.readNotification(body, 'Bearer a.b.c')).rejects.toEqual(refusal('unreadable'));
  expect(asked).toEqual([]);
});

test('an unreadable date is an error, never "no limit"', async () => {
  const { store } = fakeGoogle({ [SUB]: subscription({ lineItems: [{ productId: 'premium', expiryTime: 'soon' }] }) });
  await expect(store.read({ token: 'tok', productId: 'premium', kind: 'subscription' })).rejects.toEqual(refusal('unreadable'));
});
