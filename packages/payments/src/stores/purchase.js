'use strict';

/**
 * One purchase, whichever store sold it. `state` is what the store says NOW:
 *   active    the account may use it
 *   pending   not paid yet (Ask to Buy, cash payment): grants nothing
 *   expired   a subscription that ran out, or was replaced by another
 *   refunded  the store gave the money back, or withdrew the purchase
 */
class StorePurchaseError extends Error {
  constructor(code, message) {
    super(message);
    this.name = 'StorePurchaseError';
    this.code = code;
  }
}

const isId = (value, max = 400) => typeof value === 'string' && value.length > 0 && value.length <= max;

/** A date from milliseconds or an ISO text; null when there is none. An unreadable one is an error, never "no limit". */
function readDate(value) {
  if (value === undefined || value === null) return null;
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) throw new StorePurchaseError('unreadable', 'the store sent a date that cannot be read');
  return date;
}

/**
 * The buyer must be the account asking. A purchase that names nobody is refused too: without that name, whoever copies
 * the proof of someone else's purchase would get what they paid for.
 */
function assertOwner(purchase, account) {
  if (!isId(account)) throw new StorePurchaseError('no_account', 'an account is required to claim a purchase');
  if (!purchase.account) throw new StorePurchaseError('unclaimed', 'this purchase names no account');
  if (purchase.account.toLowerCase() !== account.toLowerCase()) {
    throw new StorePurchaseError('other_account', 'this purchase belongs to another account');
  }
  return purchase;
}

/** True when the purchase opens something now. The date is checked again: a stored "active" may have run out since. */
function isEntitled(purchase, now = Date.now()) {
  if (!purchase || purchase.state !== 'active') return false;
  if (purchase.kind === 'consumable') return false;
  if (purchase.kind === 'subscription') return purchase.expiresAt instanceof Date && purchase.expiresAt.getTime() > now;
  return true;
}

function refuseTest(purchase, allowTest) {
  if (purchase.test && !allowTest) throw new StorePurchaseError('test_purchase', 'a sandbox purchase is refused here');
  return purchase;
}

module.exports = { StorePurchaseError, assertOwner, isEntitled, isId, readDate, refuseTest };
