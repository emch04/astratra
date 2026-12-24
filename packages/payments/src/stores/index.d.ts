export type StoreErrorCode =
  | 'untrusted' | 'unreadable' | 'unavailable' | 'other_account' | 'unclaimed' | 'no_account'
  | 'other_product' | 'other_app' | 'test_purchase';

export class StorePurchaseError extends Error {
  readonly code: StoreErrorCode;
  constructor(code: StoreErrorCode, message: string);
}

export type PurchaseKind = 'subscription' | 'lifetime' | 'consumable';
/** 'pending' grants nothing: it is not paid yet. */
export type PurchaseState = 'active' | 'pending' | 'expired' | 'refunded';

export interface StorePurchase {
  store: 'apple' | 'google';
  productId: string;
  /** Unique per store: record it once. */
  reference: string;
  transaction: string;
  /** The account given when buying (appAccountToken, obfuscatedAccountId). */
  account: string | null;
  kind: PurchaseKind;
  state: PurchaseState;
  /** Only for a subscription. */
  expiresAt: Date | null;
  test: boolean;
}

export interface ApplePurchase extends StorePurchase { store: 'apple'; signedAt: Date | null }
export interface GooglePurchase extends StorePurchase {
  store: 'google';
  /** Already acknowledged or consumed. */
  settled: boolean;
  /** The purchase this one takes the place of: close it. */
  replaces: string | null;
}

/** Apple Root CA - G3, in DER. */
export const APPLE_ROOT_CA_G3: Buffer;

export interface AppleVerifier {
  verifyAndDecodeTransaction(jws: string): Promise<object>;
  verifyAndDecodeNotification(jws: string): Promise<object>;
  verifyAndDecodeRenewalInfo(jws: string): Promise<object>;
}

export function createAppleStore(options: { verifier: AppleVerifier; allowTest?: boolean; now?: () => number }): {
  read(jws: unknown): Promise<ApplePurchase>;
  readNotification(body: unknown): Promise<{ id: string; type: string; purchase: ApplePurchase | null }>;
};

export function createGoogleStore(options: {
  packageName: string;
  /** Sends the request with your service account, and resolves to the JSON body. */
  request(input: { method: 'GET' | 'POST'; url: string }): Promise<unknown>;
  /** True when this identity token comes from your Pub/Sub subscription. */
  verifyPush?(token: string): Promise<boolean>;
  allowTest?: boolean;
  now?: () => number;
}): {
  read(input: { token: unknown; productId: string; kind: PurchaseKind }): Promise<GooglePurchase>;
  /** After the purchase is recorded, never before. */
  settle(purchase: GooglePurchase): Promise<void>;
  /** The purchase to read again; null for a test message. */
  readNotification(body: unknown, authorization: string | undefined): Promise<{ id: string; token: string; productId: string | null; voided: boolean } | null>;
};

/** Throws unless the purchase names this account. */
export function assertOwner<T extends StorePurchase>(purchase: T, account: string | null | undefined): T;
/** True when the purchase opens something now; a consumable never does. */
export function isEntitled(purchase: Pick<StorePurchase, 'kind' | 'state' | 'expiresAt'> | null | undefined, now?: number): boolean;
