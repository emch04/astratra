'use strict';

const { StorePurchaseError, isId, readDate, refuseTest } = require('./purchase');

const API = 'https://androidpublisher.googleapis.com/androidpublisher/v3/applications/';

/** What each subscription state means for access. CANCELED still runs until its date: the person paid for it. */
const SUBSCRIPTION_STATES = {
  SUBSCRIPTION_STATE_ACTIVE: 'active',
  SUBSCRIPTION_STATE_IN_GRACE_PERIOD: 'active',
  SUBSCRIPTION_STATE_CANCELED: 'active',
  SUBSCRIPTION_STATE_PENDING: 'pending',
  SUBSCRIPTION_STATE_PENDING_PURCHASE_CANCELED: 'expired',
  SUBSCRIPTION_STATE_ON_HOLD: 'expired',
  SUBSCRIPTION_STATE_PAUSED: 'expired',
  SUBSCRIPTION_STATE_EXPIRED: 'expired'
};

/**
 * Google Play purchases. Google signs nothing the app can show: every purchase is read again from the Play Developer API.
 * `request({ method, url })` sends it with your service account (google-auth-library: `client.request`) and resolves to the
 * JSON body. `verifyPush(token)` checks the identity token of a Pub/Sub push.
 */
function createGoogleStore({ packageName, request, verifyPush, allowTest = false, now = Date.now } = {}) {
  if (!isId(packageName) || typeof request !== 'function') throw new TypeError('createGoogleStore needs packageName and request');
  const base = `${API}${encodeURIComponent(packageName)}/purchases/`;

  async function ask(method, path) {
    try {
      return await request({ method, url: base + path });
    } catch (cause) {
      const status = Number(cause?.status ?? cause?.response?.status ?? cause?.code);
      // 400, 404 and 410 are Google saying this purchase does not exist. Anything else is a failure to ask: try again.
      const known = status === 400 || status === 404 || status === 410;
      throw Object.assign(
        known
          ? new StorePurchaseError('untrusted', 'Google Play does not know this purchase')
          : new StorePurchaseError('unavailable', 'Google Play could not be asked'),
        { cause }
      );
    }
  }

  function checkToken(token) {
    if (!isId(token, 2000)) throw new StorePurchaseError('unreadable', 'this is not a Google Play purchase token');
    return encodeURIComponent(token);
  }

  async function readSubscription(token, productId) {
    const p = await ask('GET', `subscriptionsv2/tokens/${checkToken(token)}`);
    // The product asked for must be in the purchase: a cheap plan never opens an expensive one.
    const line = (Array.isArray(p?.lineItems) ? p.lineItems : []).find((l) => l?.productId === productId);
    if (!line) throw new StorePurchaseError('other_product', 'this purchase is for another product');
    const expiresAt = readDate(line.expiryTime);
    let state = Object.hasOwn(SUBSCRIPTION_STATES, String(p.subscriptionState)) ? SUBSCRIPTION_STATES[p.subscriptionState] : 'expired';
    if (state === 'active' && !(expiresAt && expiresAt.getTime() > now())) state = 'expired';
    return {
      kind: 'subscription', state, expiresAt,
      account: p.externalAccountIdentifiers?.obfuscatedExternalAccountId,
      settled: p.acknowledgementState === 'ACKNOWLEDGEMENT_STATE_ACKNOWLEDGED',
      test: Boolean(p.testPurchase),
      replaces: isId(p.linkedPurchaseToken, 2000) ? p.linkedPurchaseToken : null
    };
  }

  async function readProduct(token, productId, kind) {
    const p = await ask('GET', `products/${encodeURIComponent(productId)}/tokens/${checkToken(token)}`);
    const state = { 0: 'active', 1: 'refunded', 2: 'pending' }[p?.purchaseState];
    if (!state) throw new StorePurchaseError('unreadable', 'the Google Play purchase is incomplete');
    return {
      kind, state, expiresAt: null,
      account: p.obfuscatedExternalAccountId,
      settled: kind === 'consumable' ? p.consumptionState === 1 : p.acknowledgementState === 1,
      test: p.purchaseType === 0,
      replaces: null
    };
  }

  return {
    /** Reads a purchase from Google. `kind` is what YOU sell under this product id: subscription, lifetime or consumable. */
    async read({ token, productId, kind } = {}) {
      if (!isId(productId) || !['subscription', 'lifetime', 'consumable'].includes(kind)) {
        throw new StorePurchaseError('unreadable', 'productId and kind are required');
      }
      const p = kind === 'subscription' ? await readSubscription(token, productId) : await readProduct(token, productId, kind);
      return refuseTest({ store: 'google', productId, reference: token, transaction: token, ...p, account: isId(p.account) ? p.account : null }, allowTest);
    },

    /**
     * Tells Google the purchase was delivered, AFTER it is recorded: within three days, or Google refunds it.
     * A consumable is consumed, so it can be bought again.
     */
    async settle(purchase) {
      if (purchase.settled || purchase.state !== 'active') return;
      const at = `${encodeURIComponent(purchase.productId)}/tokens/${checkToken(purchase.reference)}`;
      if (purchase.kind === 'subscription') await ask('POST', `subscriptions/${at}:acknowledge`);
      else await ask('POST', `products/${at}:${purchase.kind === 'consumable' ? 'consume' : 'acknowledge'}`);
    },

    /**
     * Real-time developer notifications, pushed by Pub/Sub. The news only says which purchase to read again: its content
     * grants nothing. Returns null for a test message.
     */
    async readNotification(body, authorization) {
      if (typeof verifyPush !== 'function') throw new TypeError('readNotification needs verifyPush');
      const bearer = /^Bearer ([\w-]+\.[\w-]+\.[\w-]+)$/.exec(String(authorization ?? ''))?.[1];
      let trusted = false;
      try { trusted = Boolean(bearer) && (await verifyPush(bearer)) === true; } catch { /* an unreadable token is not trusted */ }
      if (!trusted) throw new StorePurchaseError('untrusted', 'this Pub/Sub push could not be verified');
      let news;
      try { news = JSON.parse(Buffer.from(String(body?.message?.data ?? ''), 'base64').toString('utf8')); } catch { news = null; }
      if (!news || typeof news !== 'object') throw new StorePurchaseError('unreadable', 'the notification cannot be read');
      if (news.packageName !== packageName) throw new StorePurchaseError('other_app', 'this notification is about another application');
      const about = news.subscriptionNotification ?? news.oneTimeProductNotification ?? news.voidedPurchaseNotification;
      if (!about) return null;
      if (!isId(about.purchaseToken, 2000)) throw new StorePurchaseError('unreadable', 'the notification names no purchase');
      return {
        id: String(body.message.messageId ?? ''),
        token: about.purchaseToken,
        productId: isId(about.sku) ? about.sku : null,
        voided: Boolean(news.voidedPurchaseNotification)
      };
    }
  };
}

module.exports = { createGoogleStore };
