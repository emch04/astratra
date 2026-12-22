'use strict';

const { StorePurchaseError, isId, readDate, refuseTest } = require('./purchase');

const KINDS = {
  'Auto-Renewable Subscription': 'subscription',
  'Non-Renewing Subscription': 'subscription',
  'Non-Consumable': 'lifetime',
  Consumable: 'consumable'
};

/**
 * App Store purchases. `verifier` checks the signatures: pass Apple's own `SignedDataVerifier`
 * (@apple/app-store-server-library), built with APPLE_ROOT_CA_G3, your bundle id and your environment.
 */
function createAppleStore({ verifier, allowTest = false, now = Date.now } = {}) {
  if (!verifier || typeof verifier.verifyAndDecodeTransaction !== 'function') {
    throw new TypeError('createAppleStore needs a verifier: SignedDataVerifier, from @apple/app-store-server-library');
  }

  async function verified(method, jws) {
    // A JWS is three base64url parts. Anything else never reaches the parser.
    if (typeof jws !== 'string' || jws.length > 100_000 || !/^[\w-]+\.[\w-]+\.[\w-]+$/.test(jws)) {
      throw new StorePurchaseError('unreadable', 'this is not a signed App Store payload');
    }
    let payload;
    try {
      payload = await verifier[method](jws);
    } catch (cause) {
      throw Object.assign(new StorePurchaseError('untrusted', 'the App Store signature could not be verified'), { cause });
    }
    if (!payload || typeof payload !== 'object') throw new StorePurchaseError('unreadable', 'the App Store payload is empty');
    return payload;
  }

  function toPurchase(t, graceUntil) {
    const kind = Object.hasOwn(KINDS, String(t.type)) ? KINDS[t.type] : null;
    if (!kind || !isId(t.productId) || !isId(t.transactionId)) {
      throw new StorePurchaseError('unreadable', 'the App Store transaction is incomplete');
    }
    const paidUntil = readDate(t.expiresDate);
    const expiresAt = graceUntil && paidUntil && graceUntil > paidUntil ? graceUntil : paidUntil;
    let state = 'active';
    if (t.revocationDate) state = 'refunded';
    else if (t.isUpgraded) state = 'expired';
    else if (kind === 'subscription' && !(expiresAt && expiresAt.getTime() > now())) state = 'expired';
    return refuseTest({
      store: 'apple',
      productId: t.productId,
      // A subscription keeps its first transaction id for life; each consumable is a purchase of its own.
      reference: kind === 'consumable' ? t.transactionId : String(t.originalTransactionId ?? t.transactionId),
      transaction: t.transactionId,
      account: isId(t.appAccountToken) ? t.appAccountToken : null,
      kind,
      state,
      expiresAt: kind === 'subscription' ? expiresAt : null,
      test: t.environment !== 'Production',
      signedAt: readDate(t.signedDate)
    }, allowTest);
  }

  return {
    /** The proof the app sends after a purchase: `VerificationResult.jwsRepresentation`. */
    async read(jws) {
      return toPurchase(await verified('verifyAndDecodeTransaction', jws));
    },

    /** App Store Server Notifications V2: `{ signedPayload }`. `purchase` is null when the news is about nothing sold (TEST). */
    async readNotification(body) {
      const news = await verified('verifyAndDecodeNotification', body?.signedPayload);
      const base = { id: String(news.notificationUUID ?? ''), type: String(news.notificationType ?? ''), purchase: null };
      if (!news.data?.signedTransactionInfo) return base;
      const transaction = await verified('verifyAndDecodeTransaction', news.data.signedTransactionInfo);
      const renewal = news.data.signedRenewalInfo ? await verified('verifyAndDecodeRenewalInfo', news.data.signedRenewalInfo) : null;
      return { ...base, purchase: toPurchase(transaction, readDate(renewal?.gracePeriodExpiresDate)) };
    }
  };
}

module.exports = { createAppleStore };
