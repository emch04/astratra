export interface RequestLike {
  path?: string;
  originalUrl?: string;
  url?: string;
  body?: unknown;
  headers?: Record<string, string | string[] | undefined>;
  [key: string]: unknown;
}

export interface ResponseLike {
  status(statusCode: number): { json(payload: unknown): unknown };
  [key: string]: unknown;
}

export type OutcomeStatus = 'handled' | 'unrelated' | 'duplicate' | 'ignored';

export const HANDLED: 'handled';
export const UNRELATED: 'unrelated';
export const DUPLICATE: 'duplicate';
export const IGNORED: 'ignored';
export const OUTCOME: symbol;

export interface Outcome {
  status: OutcomeStatus;
  reason: string | null;
}

export function isOutcome(value: unknown): boolean;
/** Handled, nothing more to say. */
export function handled(reason?: string): Outcome;
/** "Received, but not my circuit." Acknowledged with 200 so the provider stops retrying. */
export function unrelated(reason?: string): Outcome;
/** Already acted on. */
export function duplicate(reason?: string): Outcome;

/**
 * Atomic replay protection: the event is reserved before it is handled, so two
 * concurrent deliveries of one event cannot both be handled.
 */
export interface EventLog {
  /** true: reserved now, handle it. false: already handled or being handled. A claim must expire. */
  claim(eventId: string | number, meta?: Record<string, unknown>): Promise<boolean> | boolean;
  /** The handler failed or the event was not ours: free the claim (never undoes a recorded event). */
  release(eventId: string | number): Promise<void> | void;
  /** Handled: the claim becomes permanent. */
  record(eventId: string | number, meta?: Record<string, unknown>): Promise<void> | void;
  /** Handled (a claim in progress is not). */
  seen?(eventId: string | number): Promise<boolean> | boolean;
}

/**
 * @deprecated Not atomic: two concurrent deliveries of one event can both be
 * handled. Still accepted, with a warning; add claim() and release().
 */
export interface LegacyEventLog {
  seen(eventId: string | number): Promise<boolean> | boolean;
  record(eventId: string | number, meta?: Record<string, unknown>): Promise<void> | void;
}

export function createMemoryEventLog(options?: {
  limit?: number;
  /** How long an unfinished claim blocks retries (a crashed process never releases it). Default 15 min. */
  claimTtlMs?: number;
  now?: () => number;
}): EventLog & { seen(eventId: string | number): Promise<boolean>; size(): number };

/** Anything with query(text, params): a pg Pool, a pg client. */
export interface QueryablePool {
  query(text: string, params?: unknown[]): Promise<{ rows: unknown[]; rowCount?: number | null }>;
}

/** The CREATE TABLE IF NOT EXISTS behind createPostgresEventLog (default table: webhook_events). */
export function postgresEventLogSchema(options?: { table?: string }): string;

/**
 * Event log in PostgreSQL, shared by every instance: same contract as the memory log, claim is
 * one INSERT … ON CONFLICT on the primary key, an unfinished claim expires after claimTtlMs.
 */
export function createPostgresEventLog(pool: QueryablePool, options?: {
  table?: string;
  /** How long an unfinished claim blocks retries. Default 15 min. */
  claimTtlMs?: number;
  now?: () => number;
}): EventLog & {
  seen(eventId: string | number): Promise<boolean>;
  /** Deletes handled events older than olderThanMs; returns how many. */
  prune(olderThanMs: number): Promise<number>;
};

export interface WebhookLogger {
  info?(message: string): void;
  warn?(message: string): void;
  error?(message: string): void;
}

export interface HandlerContext {
  /** Run something that must not be able to fail the webhook. Never throws. */
  sideEffect<T>(label: string, fn: () => Promise<T> | T): Promise<T | null>;
  handled(reason?: string): Outcome;
  unrelated(reason?: string): Outcome;
  duplicate(reason?: string): Outcome;
  logger: WebhookLogger;
}

export type EventHandler<Event = Record<string, unknown>> =
  (event: Event, context: HandlerContext) => Promise<Outcome | void> | Outcome | void;

export interface WebhookResponse {
  status: number;
  body: Record<string, unknown>;
}

export interface WebhookHandler {
  receive(request: { payload: unknown; headers?: Record<string, unknown> }): Promise<WebhookResponse>;
  middleware(req: RequestLike, res: ResponseLike): Promise<void>;
  sideEffect<T>(label: string, fn: () => Promise<T> | T): Promise<T | null>;
}

export function createWebhookHandler<Event = Record<string, unknown>>(options: {
  /** Provider-specific; MUST throw when the signature does not check out. */
  verify: (input: { payload: unknown; headers: Record<string, unknown>; secret: unknown }) => Event | Promise<Event>;
  /** A value, or a function read on every call so the secret can rotate without a restart. */
  secret?: unknown | (() => unknown | Promise<unknown>);
  events: Record<string, EventHandler<Event>>;
  eventLog?: EventLog | LegacyEventLog;
  eventId?: (event: Event) => string | undefined;
  logger?: WebhookLogger;
}): WebhookHandler;

export function createWebhookExemption(options: {
  paths?: string[];
  prefix?: string;
  suffix?: string;
  pattern?: RegExp;
  /** Methods a webhook is called with. Default ['POST']: a request with another method is never exempt. */
  methods?: string[];
}): (input: RequestLike | string | null) => boolean;

/* ─────────────────── The client side of paying ─────────────────── */

export const CHECKOUT_URL_FIELDS: string[];
export const DEFAULT_MAX_CONFIRMATION_ATTEMPTS: number;
export const DEFAULT_CONFIRMATION_INTERVAL_MS: number;

/** The hosted payment page, whichever field the gateway used. */
export function readCheckoutUrl(payload: unknown, fields?: string[]): string | null;
/** Same id whether the field arrived raw or populated. */
export function readEntityId(value: unknown): string;
/** A gateway epoch in seconds, as a date. */
export function readRenewalDate(seconds: unknown): Date | null;

export type PlanAction = 'current' | 'locked' | 'choose';
export type PollDecision = 'confirmed' | 'retry' | 'pending';

export interface CheckoutFlow {
  readonly maxAttempts: number;
  readonly intervalMs: number;
  planAction(planKey: string, currentPlanKey?: string | null): PlanAction;
  isSelectable(planKey: string, currentPlanKey?: string | null): boolean;
  /** False when there is nothing to bill — say so, never fail silently. */
  canPay(accountId: string | null | undefined): boolean;
  /** 'pending' is not 'failed': the webhook may still settle it. */
  nextPoll(input?: { confirmed?: boolean; attempts?: number }): PollDecision;
  /** An undeclared gateway is never confirmed. */
  isConfirmed(gateway: string, payload: unknown): boolean;
}

export function createCheckoutFlow(options?: {
  /** Plans granted rather than sold — a trial, typically. */
  notPurchasable?: string[];
  defaultPlan?: string;
  maxAttempts?: number;
  intervalMs?: number;
  confirms?: Record<string, (payload: unknown) => boolean>;
}): CheckoutFlow;
