'use strict';

const { execFileSync } = require('node:child_process');
const { createSign } = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { X509Certificate } = require('node:crypto');
const { Environment, SignedDataVerifier } = require('@apple/app-store-server-library');
const { APPLE_ROOT_CA_G3, StorePurchaseError, assertOwner, createAppleStore, isEntitled } = require('../src/stores');

/** A chain shaped like Apple's (root, intermediate, leaf, with Apple's two marker extensions), made for this run only. */
function makeChain(dir, name) {
  const at = (file) => path.join(dir, `${name}-${file}`);
  const run = (...args) => execFileSync('openssl', args, { stdio: ['ignore', 'pipe', 'pipe'] });
  const key = (file) => run('ecparam', '-name', 'prime256v1', '-genkey', '-noout', '-out', at(file));
  fs.writeFileSync(at('ext.cnf'), [
    '[req]', 'distinguished_name=dn', '[dn]',
    '[root]', 'basicConstraints=critical,CA:TRUE', 'keyUsage=critical,keyCertSign,cRLSign',
    '[inter]', 'basicConstraints=critical,CA:TRUE,pathlen:0', 'keyUsage=critical,keyCertSign,cRLSign', '1.2.840.113635.100.6.2.1=ASN1:NULL',
    '[leaf]', 'basicConstraints=critical,CA:FALSE', 'keyUsage=critical,digitalSignature', '1.2.840.113635.100.6.11.1=ASN1:NULL'
  ].join('\n'));
  for (const file of ['root.key', 'inter.key', 'leaf.key']) key(file);
  run('req', '-x509', '-new', '-key', at('root.key'), '-sha256', '-days', '30', '-subj', `/CN=Root ${name}`, '-config', at('ext.cnf'), '-extensions', 'root', '-out', at('root.pem'));
  for (const [child, parent, serial] of [['inter', 'root', '2'], ['leaf', 'inter', '3']]) {
    run('req', '-new', '-key', at(`${child}.key`), '-subj', `/CN=${child} ${name}`, '-config', at('ext.cnf'), '-out', at(`${child}.csr`));
    run('x509', '-req', '-in', at(`${child}.csr`), '-CA', at(`${parent}.pem`), '-CAkey', at(`${parent}.key`), '-set_serial', serial, '-sha256', '-days', '30', '-extfile', at('ext.cnf'), '-extensions', child, '-out', at(`${child}.pem`));
  }
  const der = (file) => new X509Certificate(fs.readFileSync(at(file))).raw;
  const x5c = ['leaf.pem', 'inter.pem', 'root.pem'].map((f) => der(f).toString('base64'));
  const secret = fs.readFileSync(at('leaf.key'));
  const b64 = (v) => Buffer.from(JSON.stringify(v)).toString('base64url');
  const sign = (payload) => {
    const body = `${b64({ alg: 'ES256', x5c })}.${b64(payload)}`;
    return `${body}.${createSign('SHA256').update(body).sign({ key: secret, dsaEncoding: 'ieee-p1363' }).toString('base64url')}`;
  };
  return { root: der('root.pem'), sign };
}

const ACCOUNT = '3f0c1a52-8f1e-4a7b-9c56-0d8f6f0a1b2c';
let dir, apple, thief, store;
const now = Date.now();
const transaction = (more = {}) => ({
  bundleId: 'local.essai', environment: 'Sandbox', productId: 'premium', type: 'Auto-Renewable Subscription',
  transactionId: '200', originalTransactionId: '100', purchaseDate: now, expiresDate: now + 3_600_000, signedDate: now,
  appAccountToken: ACCOUNT, inAppOwnershipType: 'PURCHASED', quantity: 1, ...more
});
const verifierFor = (root, environment = Environment.SANDBOX) => new SignedDataVerifier([root], false, environment, 'local.essai', 42);
const refusal = (code) => expect.objectContaining({ name: 'StorePurchaseError', code });

beforeAll(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'astratra-stores-'));
  apple = makeChain(dir, 'apple');
  thief = makeChain(dir, 'thief');
  store = createAppleStore({ verifier: verifierFor(apple.root), allowTest: true });
}, 60_000);
afterAll(() => fs.rmSync(dir, { recursive: true, force: true }));

test('the root shipped with the package is Apple Root CA - G3', () => {
  const root = new X509Certificate(APPLE_ROOT_CA_G3);
  expect(root.subject).toContain('Apple Root CA - G3');
  expect(root.fingerprint256).toBe('63:34:3A:BF:B8:9A:6A:03:EB:B5:7E:9B:3F:5F:A7:BE:7C:4F:5C:75:6F:30:17:B3:A8:C4:88:C3:65:3E:91:79');
  expect(root.checkIssued(root)).toBe(true);
});

test('a signed subscription becomes a purchase, owned by its account', async () => {
  const p = await store.read(apple.sign(transaction()));
  expect(p).toMatchObject({ store: 'apple', productId: 'premium', reference: '100', transaction: '200', account: ACCOUNT, kind: 'subscription', state: 'active', test: true });
  expect(p.expiresAt.getTime()).toBe(now + 3_600_000);
  expect(isEntitled(p)).toBe(true);
  expect(isEntitled(p, now + 3_600_001)).toBe(false);
  expect(assertOwner(p, ACCOUNT.toUpperCase())).toBe(p);
});

test('attack: a payload signed by another chain, altered, or not signed at all is refused', async () => {
  const good = apple.sign(transaction());
  const [h, , s] = good.split('.');
  const altered = `${h}.${Buffer.from(JSON.stringify(transaction({ productId: 'gold' }))).toString('base64url')}.${s}`;
  const none = `${Buffer.from('{"alg":"none"}').toString('base64url')}.${good.split('.')[1]}.${'A'.repeat(8)}`;
  for (const jws of [thief.sign(transaction()), altered, none]) await expect(store.read(jws)).rejects.toEqual(refusal('untrusted'));
  for (const jws of [undefined, null, '', 'a.b', { signed: true }, `${good}\n`, 'a'.repeat(200_000)]) await expect(store.read(jws)).rejects.toEqual(refusal('unreadable'));
});

test('attack: a purchase from another application is refused', async () => {
  await expect(store.read(apple.sign(transaction({ bundleId: 'com.other' })))).rejects.toEqual(refusal('untrusted'));
});

test('attack: someone else’s purchase, or one that names nobody, grants nothing', async () => {
  const p = await store.read(apple.sign(transaction()));
  expect(() => assertOwner(p, '00000000-0000-4000-8000-000000000000')).toThrow(StorePurchaseError);
  const anonymous = await store.read(apple.sign(transaction({ appAccountToken: undefined })));
  expect(() => assertOwner(anonymous, ACCOUNT)).toThrow(expect.objectContaining({ code: 'unclaimed' }));
  expect(() => assertOwner(anonymous, undefined)).toThrow(expect.objectContaining({ code: 'no_account' }));
});

test('attack: a sandbox purchase is refused unless asked for', async () => {
  const strict = createAppleStore({ verifier: verifierFor(apple.root) });
  await expect(strict.read(apple.sign(transaction()))).rejects.toEqual(refusal('test_purchase'));
  const production = createAppleStore({ verifier: verifierFor(apple.root, Environment.PRODUCTION) });
  await expect(production.read(apple.sign(transaction()))).rejects.toEqual(refusal('untrusted'));
  expect((await production.read(apple.sign(transaction({ environment: 'Production' })))).test).toBe(false);
});

test('expired, refunded and upgraded purchases open nothing', async () => {
  for (const [more, state] of [[{ expiresDate: now - 1 }, 'expired'], [{ expiresDate: undefined }, 'expired'], [{ revocationDate: now }, 'refunded'], [{ isUpgraded: true }, 'expired']]) {
    const p = await store.read(apple.sign(transaction(more)));
    expect(p.state).toBe(state);
    expect(isEntitled(p)).toBe(false);
  }
});

test('a lifetime purchase stays; each consumable is a purchase of its own, and never an entitlement', async () => {
  const lifetime = await store.read(apple.sign(transaction({ type: 'Non-Consumable', expiresDate: undefined })));
  expect(lifetime).toMatchObject({ kind: 'lifetime', reference: '100', expiresAt: null, state: 'active' });
  expect(isEntitled(lifetime, now + 1e12)).toBe(true);
  const coins = await store.read(apple.sign(transaction({ type: 'Consumable', expiresDate: undefined })));
  expect(coins).toMatchObject({ kind: 'consumable', reference: '200' });
  expect(isEntitled(coins)).toBe(false);
  await expect(store.read(apple.sign(transaction({ type: 'constructor' })))).rejects.toEqual(refusal('unreadable'));
});

test('a notification carries the purchase, and the grace period keeps it open', async () => {
  const news = (type, t, renewal) => ({ signedPayload: apple.sign({
    notificationType: type, notificationUUID: 'u-1', version: '2.0', signedDate: now,
    data: { bundleId: 'local.essai', appAppleId: 42, environment: 'Sandbox', signedTransactionInfo: apple.sign(t), ...(renewal ? { signedRenewalInfo: apple.sign(renewal) } : {}) }
  }) });
  const refund = await store.readNotification(news('REFUND', transaction({ revocationDate: now })));
  expect(refund).toMatchObject({ id: 'u-1', type: 'REFUND', purchase: { state: 'refunded', reference: '100' } });
  const late = await store.readNotification(news('DID_FAIL_TO_RENEW', transaction({ expiresDate: now - 1000 }), { environment: 'Sandbox', signedDate: now, originalTransactionId: '100', productId: 'premium', gracePeriodExpiresDate: now + 60_000 }));
  expect(late.purchase.state).toBe('active');
  expect(late.purchase.expiresAt.getTime()).toBe(now + 60_000);
  const quiet = await store.readNotification({ signedPayload: apple.sign({ notificationType: 'TEST', notificationUUID: 'u-2', signedDate: now, data: { bundleId: 'local.essai', environment: 'Sandbox' } }) });
  expect(quiet).toEqual({ id: 'u-2', type: 'TEST', purchase: null });
  await expect(store.readNotification({ signedPayload: thief.sign({ notificationType: 'TEST', signedDate: now, data: { bundleId: 'local.essai', environment: 'Sandbox' } }) })).rejects.toEqual(refusal('untrusted'));
  await expect(store.readNotification(undefined)).rejects.toEqual(refusal('unreadable'));
});

test('without a verifier, nothing starts', () => {
  expect(() => createAppleStore()).toThrow(TypeError);
  expect(() => createAppleStore({ verifier: {} })).toThrow(TypeError);
});
