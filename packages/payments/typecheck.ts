import {
  createCheckoutFlow,
  readCheckoutUrl,
  readEntityId,
  readRenewalDate,
  DUPLICATE,
  HANDLED,
  IGNORED,
  UNRELATED,
  createMemoryEventLog,
  createWebhookExemption,
  createWebhookHandler,
  duplicate,
  handled,
  isOutcome,
  unrelated
} from './src';
import type {
  CheckoutFlow,
  PlanAction,
  PollDecision,
  EventLog,
  LegacyEventLog,
  HandlerContext,
  Outcome,
  OutcomeStatus,
  RequestLike,
  ResponseLike,
  WebhookHandler,
  WebhookResponse
} from './src';

interface StripeEvent {
  id: string;
  type: string;
  account?: string;
  data: { object: Record<string, unknown> };
}

const log: EventLog = createMemoryEventLog({ limit: 5000, claimTtlMs: 60_000 });
const legacyLog: LegacyEventLog = { seen: () => false, record: () => undefined };
createWebhookHandler({ verify: () => ({ id: 'e', type: 't' }), events: { t: () => undefined }, eventLog: legacyLog });

const webhook: WebhookHandler = createWebhookHandler<StripeEvent>({
  verify: ({ payload, headers, secret }) => {
    void [payload, headers, secret];
    return { id: 'evt_1', type: 'checkout.session.completed', data: { object: {} } };
  },
  secret: async () => 'whsec_from_the_vault',
  events: {
    'checkout.session.completed': async (event, context: HandlerContext) => {
      if (event.account !== 'acct_expected') return context.unrelated('another connected account');
      await context.sideEffect('confirmation email', async () => 'sent');
      return context.handled();
    },
    'checkout.session.expired': (event) => {
      void event.id;
    }
  },
  eventLog: log,
  eventId: (event) => event.id,
  logger: { info: () => {}, warn: () => {}, error: () => {} }
});

const isWebhook = createWebhookExemption({ prefix: '/api/payments/', suffix: '/webhook' });

const statuses: OutcomeStatus[] = [HANDLED, UNRELATED, DUPLICATE, IGNORED];
const outcomes: Outcome[] = [handled('done'), unrelated('not ours'), duplicate('seen')];
const checked: boolean = isOutcome(outcomes[0]);

async function exercise(req: RequestLike, res: ResponseLike): Promise<void> {
  const response: WebhookResponse = await webhook.receive({ payload: Buffer.from('{}'), headers: {} });
  await webhook.middleware(req, res);
  await webhook.sideEffect('audit', () => 1);
  void [response.status, isWebhook(req), isWebhook('/api/payments/x/webhook'), statuses, checked];
}

void exercise;

/* ─────────────────── The client side of paying ─────────────────── */

const flow: CheckoutFlow = createCheckoutFlow({
  notPurchasable: ['trial'],
  defaultPlan: 'trial',
  maxAttempts: 24,
  intervalMs: 5000,
  confirms: { stripe: () => true, cinetpay: (payload) => (payload as { success?: boolean })?.success === true }
});

const action: PlanAction = flow.planAction('pro', 'starter');
const decision: PollDecision = flow.nextPoll({ confirmed: false, attempts: 3 });
const payUrl: string | null = readCheckoutUrl({ checkoutUrl: 'https://pay' });
const accountId: string = readEntityId({ _id: 'acct-1' });
const renewal: Date | null = readRenewalDate(1790000000);

void [action, decision, payUrl, accountId, renewal, flow.canPay(accountId), flow.isConfirmed('stripe', {}), flow.intervalMs];

import { createPostgresEventLog, postgresEventLogSchema } from './src';
const pgLog = createPostgresEventLog({ query: async () => ({ rows: [], rowCount: 0 }) }, { table: 'shop.webhook_events', claimTtlMs: 60_000 });
async function exercisePostgresLog() {
  const claimed: boolean = await pgLog.claim('evt', { type: 'x' });
  await pgLog.release('evt');
  await pgLog.record('evt');
  const seen: boolean = await pgLog.seen('evt');
  const pruned: number = await pgLog.prune(90 * 24 * 3600_000);
  void claimed; void seen; void pruned;
  const sql: string = postgresEventLogSchema({ table: 'webhook_events' });
  void sql;
}
void exercisePostgresLog;

import { APPLE_ROOT_CA_G3, assertOwner, createAppleStore, createGoogleStore, isEntitled } from './src/stores';
async function stores(verifier: Parameters<typeof createAppleStore>[0]['verifier']) {
  const root: Buffer = APPLE_ROOT_CA_G3;
  const apple = assertOwner(await createAppleStore({ verifier }).read('a.b.c'), 'account');
  const google = createGoogleStore({ packageName: 'com.example', request: async () => ({}) });
  const purchase = await google.read({ token: 't', productId: 'p', kind: 'subscription' });
  await google.settle(purchase);
  const until: Date | null = apple.expiresAt;
  return isEntitled(purchase) && root.length > 0 && until;
}
void stores;
