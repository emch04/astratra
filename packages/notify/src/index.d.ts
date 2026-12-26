export type Awaitable<T> = T | Promise<T>;

/* ───────────────────────────── Email ───────────────────────────── */

/** Strip anything that could end a header and start a new one. */
export function sanitizeHeader(value: unknown, options?: { maxLength?: number }): string;
/** Returns the address, or null if it is not one — never a repaired guess. */
export function sanitizeAddress(value: unknown): string | null;
/** `"Name" <address>`, or null when there is no valid address. */
export function formatSender(address: unknown, name?: unknown): string | null;
export function hasHeaderInjection(value: unknown): boolean;
export const EMAIL: RegExp;

export interface OutgoingMessage {
  from: string;
  to: string[];
  subject: string;
  text?: string;
  html?: string;
  cc: string[];
  bcc: string[];
  replyTo?: string;
  attachments?: unknown;
}

export interface MailChannel {
  send(message: OutgoingMessage): Promise<unknown> | unknown;
  from?: string;
  fromName?: string;
  replyTo?: string;
}

export interface SendResult {
  sent: boolean;
  channel: string;
  to: string[];
  reason?: 'unknown-channel' | 'no-recipient' | 'no-subject' | 'no-body' | 'no-sender' | 'send-failed';
  error?: string;
  result?: unknown;
}

export interface Mailer {
  /** Never throws: the thing the mail was about has usually already happened. */
  send(message: {
    to: string | string[];
    subject: string;
    text?: string;
    html?: string;
    channel?: string;
    from?: string;
    fromName?: string;
    replyTo?: string;
    cc?: string | string[];
    bcc?: string | string[];
    attachments?: unknown;
  }): Promise<SendResult>;
  channels: string[];
  defaultChannel: string;
}

export function createMailer(options: {
  channels: Record<string, MailChannel>;
  defaultChannel?: string;
  logger?: { info?(m: string): void; warn?(m: string): void; error?(m: string): void };
  subjectMaxLength?: number;
}): Mailer;

export interface CaptureChannel extends MailChannel {
  sent: OutgoingMessage[];
  last(): OutgoingMessage | null;
  clear(): void;
}

/** A channel that records instead of sending — for tests and development. */
export function createCaptureChannel(config?: { from?: string; fromName?: string; replyTo?: string }): CaptureChannel;

export interface EmailTheme {
  background?: string;
  surface?: string;
  text?: string;
  muted?: string;
  accent?: string;
  accentText?: string;
  border?: string;
  fontFamily?: string;
  width?: number;
}

export type EmailBlock =
  | { type: 'heading' | 'paragraph' | 'note'; text: string }
  | { type: 'code'; value: string }
  | { type: 'button'; label: string; url: string }
  | { type: 'divider' }
  /** Not escaped — named so it can never happen by accident. */
  | { type: 'html'; html: string };

export function renderEmail(options?: {
  blocks?: EmailBlock[];
  preheader?: string;
  footer?: string;
  theme?: EmailTheme;
}): string;

/** The same blocks as plain text — spam filters and screen readers want it. */
export function renderText(options?: { blocks?: EmailBlock[] }): string;

export function escapeHtml(value: unknown): string;
export const DEFAULT_THEME: Required<EmailTheme>;

/* ────────────────────────── SMS and push ────────────────────────── */

/** Digits and one leading plus, or null — never a guess. */
export function normalizePhone(value: unknown): string | null;

export interface SmsResult {
  sent: boolean;
  simulated?: boolean;
  to?: string;
  reason?: 'no-recipient' | 'no-text' | 'send-failed';
  error?: string;
  result?: unknown;
}

export interface SmsSender {
  /** Never throws. Without a transport, the send is a LOUD simulation. */
  send(to: unknown, text: unknown): Promise<SmsResult>;
  normalizePhone(value: unknown): string | null;
}

export function createSmsSender(options?: {
  transport?: (message: { to: string; text: string }) => Awaitable<unknown>;
  /** Hard cap — an unbounded text concatenated into an SMS is how a bug becomes a bill. Default 480. */
  maxLength?: number;
  logger?: { info?(m: string): void; warn?(m: string): void; error?(m: string): void };
}): SmsSender;

export type PushStatus = 'delivered' | 'gone' | 'failed';

export interface PushReport {
  delivered: number;
  gone: number;
  failed: number;
  errors: string[];
}

export interface PushSender<Subscription = unknown, Payload = unknown> {
  /** Never throws. 'gone' means the subscription is dead and was handed to onGone. */
  send(subscription: Subscription, payload: Payload): Promise<{ status: PushStatus; error?: string }>;
  /** One dead or failing subscription never stops the others. */
  broadcast(subscriptions: Subscription[] | null | undefined, payload: Payload): Promise<PushReport>;
}

export function createPushSender<Subscription = unknown, Payload = unknown>(options: {
  /** webpush.sendNotification, Expo's client… Must throw with the provider status reachable on the error. */
  transport: (subscription: Subscription, payload: Payload) => Awaitable<unknown>;
  /** Default: statusCode/status/response.status of 404 or 410. */
  isGone?: (error: unknown) => boolean;
  /** Delete the dead subscription from your store — the point of the module. */
  onGone?: (subscription: Subscription) => Awaitable<void>;
  /** Maximum simultaneous sends. Default 10. */
  concurrency?: number;
  /** Provider deadline for one send, in milliseconds. Default 30000. */
  timeoutMs?: number;
  logger?: { info?(m: string): void; warn?(m: string): void; error?(m: string): void };
}): PushSender<Subscription, Payload>;

/* ───────────────────────── The notification inbox ───────────────────────── */

export interface InboxPagination {
  total: number;
  page: number;
  limit: number;
  totalPages: number;
}

export interface InboxPage<Item> {
  notifications: Item[];
  unreadCount: number;
  pagination: InboxPagination;
}

/**
 * The storage contract. Every call carries `ownerId`, and the store MUST apply
 * it inside the query — the owner in the match is the only barrier.
 * `list` returns newest first, ties broken by id (descending).
 * `remove`, `removeRead`, `markRead`, `markAllRead` return how many documents changed.
 */
export interface InboxStore<Item = InboxItem> {
  list(query: { ownerId: unknown; offset: number; limit: number }): Awaitable<Item[]>;
  count(query: { ownerId: unknown; read?: boolean }): Awaitable<number>;
  get(query: { ownerId: unknown; id: unknown }): Awaitable<Item | null | undefined>;
  remove(query: { ownerId: unknown; id: unknown }): Awaitable<number>;
  removeRead(query: { ownerId: unknown }): Awaitable<number>;
  markRead(query: { ownerId: unknown; id: unknown }): Awaitable<number>;
  markAllRead(query: { ownerId: unknown }): Awaitable<number>;
}

export interface InboxItem {
  id: string | number;
  ownerId: string | number;
  read?: boolean;
  createdAt?: Date | string | number;
  [field: string]: unknown;
}

export interface NotificationInbox<Item = InboxItem> {
  /** Throws when ownerId is missing — a programming error, never a user one. */
  list(ownerId: unknown, query?: { page?: unknown; limit?: unknown }): Promise<InboxPage<Item>>;
  /** Absent and "belongs to someone else" both return null. */
  get(ownerId: unknown, id: unknown): Promise<Item | null>;
  remove(ownerId: unknown, id: unknown): Promise<{ removed: boolean; unreadCount?: number }>;
  /** Read notifications only — unread ones are never tidied away. */
  removeRead(ownerId: unknown): Promise<{ deleted: number; unreadCount: number }>;
  markRead(ownerId: unknown, id: unknown): Promise<{ updated: boolean; unreadCount?: number }>;
  markAllRead(ownerId: unknown): Promise<{ updated: number; unreadCount: number }>;
  pageSize: number;
  maxPageSize: number;
}

export function createNotificationInbox<Item = InboxItem>(options: {
  store: InboxStore<Item>;
  /** Default 50. */
  pageSize?: number;
  /** Default 100. */
  maxPageSize?: number;
  /** An id failing this is "not found" without reaching the store. */
  isValidId?: (id: unknown) => boolean;
}): NotificationInbox<Item>;

export interface MemoryInboxStore extends InboxStore<InboxItem> {
  add(item: Partial<InboxItem> & { id: string | number; ownerId: string | number }): InboxItem;
  all(): InboxItem[];
}

/** The reference adapter: applies the owner filter like a database would, refuses ownerless queries. */
export function createMemoryInboxStore(options?: { items?: InboxItem[] }): MemoryInboxStore;

export type InboxHandler = (req: any, res: any, next?: (error?: unknown) => unknown) => Promise<unknown>;

export interface InboxHandlers {
  list: InboxHandler;
  get: InboxHandler;
  remove: InboxHandler;
  removeRead: InboxHandler;
  markRead: InboxHandler;
  markAllRead: InboxHandler;
}

export function createInboxHandlers(inbox: NotificationInbox<any>, options?: {
  /** From the session, never from the body or the query. Default req.user.id. */
  owner?: (req: any) => unknown;
  /** Your response envelope. Default res.status(status).json(body). */
  respond?: (res: any, status: number, body: unknown) => unknown;
  notFoundMessage?: string;
}): InboxHandlers;

export interface RouterLike {
  get(path: string, handler: InboxHandler): unknown;
  patch(path: string, handler: InboxHandler): unknown;
  delete(path: string, handler: InboxHandler): unknown;
}

/** Registers fixed paths (`/read-all`, `/read`) BEFORE `/:id`. */
export function mountInbox<Router extends RouterLike>(router: Router, handlers: InboxHandlers): Router;

/* ─────────────────────── Translated notifications ─────────────────────── */

export interface NotificationContent {
  title?: string;
  message?: string;
  /** A neutral line that replaces the message on the lock screen only. */
  pushBody?: string;
}

export type NotificationTemplate<Params = any> = NotificationContent | ((params: Params) => NotificationContent);

export type NotificationEntries = Record<string, Record<string, NotificationTemplate>>;

export interface RenderedNotification {
  key: string;
  /** The language actually rendered — the default when the requested one is missing. */
  language: string;
  title: string;
  message: string;
  /** What a push may show: the neutral body when the entry has one, the message otherwise. */
  push: { title: string; body: string };
  neutralPush: boolean;
}

export interface NotificationCatalogAudit {
  missing: Array<{ key: string; language: string }>;
  /** A neutral push declared in some languages and forgotten in these. */
  pushBodyGaps: Array<{ key: string; languages: string[] }>;
  placeholders: Array<{ key: string; language: string; text: string }>;
  errors: Array<{ key: string; language: string; error: string }>;
}

export interface NotificationCatalog {
  languages: string[];
  defaultLanguage: string;
  /** Throws on an unknown key. */
  render(key: string, language?: string | null, params?: Record<string, unknown>): RenderedNotification;
  audit(options?: { params?: Record<string, Record<string, unknown>> }): NotificationCatalogAudit;
  has(key: string): boolean;
  keys(): string[];
}

export function createNotificationCatalog(options: {
  languages: string[];
  defaultLanguage?: string;
  /** One object, or several (one per domain) — a key declared twice throws. */
  entries: NotificationEntries | NotificationEntries[];
}): NotificationCatalog;

/** What createApnsTransport sends: the alert, Apple's options, and your data beside `aps`. */
export interface ApnsPayload {
  title?: string;
  body?: string;
  data?: Record<string, unknown>;
  /** Number on the app icon. */
  badge?: number;
  /** null: silent. Default 'default'. */
  sound?: string | null;
  /** Time-sensitive: passes Focus modes. */
  urgent?: boolean;
  /** Silent background notification. */
  contentAvailable?: boolean;
  threadId?: string;
  collapseId?: string;
  /** UNIX seconds after which Apple stops trying. */
  expiration?: number;
  pushType?: 'alert' | 'background' | 'voip';
}
export interface ApnsTransport {
  (deviceToken: string | { token: string }, payload: ApnsPayload): Promise<{ status: 200 }>;
  /** Closes the kept HTTP/2 connection. */
  close(): void;
}
export function createApnsTransport(options: {
  /** The .p8 private key (PEM, or one line). */
  key: string;
  keyId: string;
  teamId: string;
  /** The app's bundle identifier. */
  topic: string;
  /** Default true; false for the sandbox gateway. */
  production?: boolean;
  url?: string;
  timeoutMs?: number;
  now?: () => number;
}): ApnsTransport;
export function apnsBody(payload: ApnsPayload): string;

/** What createFcmTransport sends to an Android phone. */
export interface FcmPayload {
  /** Cut to fit Google's 4096 bytes. */
  title?: string;
  body?: string;
  /** Sent as text; `from`, `message_type`, `google*` and `gcm*` are reserved by Google. */
  data?: Record<string, unknown>;
  /** The number on the app icon, on phones that show one. */
  badge?: number;
  /** The Android notification channel created by the app. */
  channelId?: string;
  /** Default 'high'. */
  priority?: 'high' | 'normal';
}
export type FcmTransport = (device: string | { token: string }, payload: FcmPayload) => Promise<{ status: 200 }>;
/** Firebase Cloud Messaging, HTTP v1. A dead phone throws 410; a wrong setting never does. */
export function createFcmTransport(options: {
  /** createGoogleServiceAccountAuth from @astratra/core, scope https://www.googleapis.com/auth/firebase.messaging. */
  auth: { request(options: { method?: string; url: string; data?: unknown }): Promise<unknown>; projectId?: string };
  projectId?: string;
}): FcmTransport;
/** The `message` object of messages:send. */
export function fcmMessage(target: string, payload: FcmPayload): Record<string, unknown>;
/** True for a Firebase installation id, or a legacy registration token. */
export function isFcmTarget(value: unknown): value is string;

/** A browser push subscription, as PushSubscription.toJSON() gives it. */
export interface WebPushSubscription {
  endpoint: string;
  keys?: { p256dh: string; auth: string };
}
export interface VapidKeys {
  /** An https: URL or a mailto: address the push service can reach you at. */
  subject: string;
  /** 65-byte uncompressed P-256 point, URL-safe base64 without "=". */
  publicKey: string;
  /** 32-byte P-256 scalar, URL-safe base64 without "=". */
  privateKey: string;
}
export interface WebPushOptions {
  vapid?: VapidKeys;
  /** web-push's name for `vapid`. */
  vapidDetails?: VapidKeys;
  /** Seconds the push service keeps the message. Default 2 419 200 (four weeks). */
  ttl?: number;
  /** web-push's name for `ttl`. */
  TTL?: number | string;
  urgency?: 'very-low' | 'low' | 'normal' | 'high';
  /** Replaces an undelivered message with the same topic (at most 32 URL-safe base64 characters). */
  topic?: string;
  /** Extra headers; the ones the library sets cannot be overridden. */
  headers?: Record<string, string | number>;
  /** Default 30 000. */
  timeoutMs?: number;
  /** web-push's name for `timeoutMs`. */
  timeout?: number;
  /** An https.Agent (a proxy agent, a custom CA). */
  agent?: import('node:https').Agent;
  /** Push service hosts allowed besides KNOWN_PUSH_HOSTS (a subdomain matches). */
  extraHosts?: string[];
  /** Skip the host check (a self-hosted push service whose hosts you cannot list). */
  allowAnyHost?: boolean;
  /** VAPID token expiry, UNIX seconds, at most 24 hours ahead. Default 12 hours. */
  expiration?: number;
  /** Only 'aes128gcm'. */
  contentEncoding?: 'aes128gcm';
  now?: () => number;
}
export interface WebPushResult {
  statusCode: number;
  body: string;
  headers: Record<string, string | string[] | undefined>;
}
export class WebPushError extends Error {
  name: 'WebPushError';
  /** 'invalid_request' (refused before sending), 'timeout', 'decrypt_failed'. */
  code?: 'invalid_request' | 'timeout' | 'decrypt_failed';
  /** The push service's status, when it answered outside 2xx. */
  statusCode?: number;
  headers?: Record<string, string | string[] | undefined>;
  /** The service's answer, cut at 64 KiB. */
  body?: string;
  endpoint?: string;
}
export const KNOWN_PUSH_HOSTS: readonly string[];
export function generateVapidKeys(): { publicKey: string; privateKey: string };
export function vapidAuthorization(options: { audience: string; vapid: VapidKeys; expiration?: number; now?: () => number }): { authorization: string; expiration: number };
export function encryptWebPush(options: { p256dh: string; auth: string; payload: string | Uint8Array; deterministic?: { salt: string; privateKey: string } }): Buffer;
export function decryptWebPush(options: { body: Uint8Array; privateKey: string; p256dh: string; auth: string }): Buffer;
export function buildWebPushRequest(subscription: WebPushSubscription, payload?: string | Uint8Array | null, options?: WebPushOptions): {
  endpoint: string;
  method: 'POST';
  headers: Record<string, string>;
  body: Buffer | null;
  timeoutMs: number;
  agent?: import('node:https').Agent;
};
export function sendWebPush(subscription: WebPushSubscription, payload?: string | Uint8Array | null, options?: WebPushOptions): Promise<WebPushResult>;
export interface WebPushTransport {
  (subscription: WebPushSubscription, payload: string | Uint8Array | Record<string, unknown> | null, overrides?: Omit<WebPushOptions, 'vapid' | 'vapidDetails'>): Promise<WebPushResult>;
}
export function createWebPushTransport(options: WebPushOptions & { vapid: VapidKeys }): WebPushTransport;
