import { randomUUID } from 'node:crypto';
import { ProviderTimeoutError, type ChargeResult, type Clock, type Notifier, type PaymentProvider } from './ports';
import { findPlan, type Plan } from './plans';
import { SubscriptionStateMachine, type SubscriptionStatus, type Trigger } from './stateMachine';
import { verifySignature } from './signature';
import type { SubscriptionRecord, SubscriptionStore, WebhookOutcome } from './store';

export interface HttpResult {
  status: number;
  body: Record<string, unknown>;
}

const ok = (status: number, body: Record<string, unknown>): HttpResult => ({ status, body });
const fail = (status: number, error: string, extra: Record<string, unknown> = {}): HttpResult => ({
  status,
  body: { error, ...extra },
});
const newId = (prefix: string): string => `${prefix}_${randomUUID().slice(0, 8)}`;

/** Failed retries tolerated in `past_due` before the subscription is canceled. */
export const MAX_RETRIES = 3;

export function toView(s: SubscriptionRecord): Record<string, unknown> {
  return {
    id: s.id,
    customer_id: s.customer_id,
    plan: s.plan_id,
    status: s.status,
    trial_ends_at: s.trial_ends_at,
    created_at: s.created_at,
    updated_at: s.updated_at,
    canceled_at: s.canceled_at,
  };
}

export interface ServiceDeps {
  store: SubscriptionStore;
  provider: PaymentProvider;
  clock: Clock;
  notifier: Notifier;
}

const isNonEmptyString = (v: unknown): v is string => typeof v === 'string' && v.trim().length > 0;

export class SubscriptionService {
  constructor(private readonly deps: ServiceDeps) {}

  async create(input: unknown): Promise<HttpResult> {
    const { store, clock } = this.deps;
    const body = (typeof input === 'object' && input !== null ? input : {}) as Record<string, unknown>;

    const missing = ['customer_id', 'plan', 'payment_method_id'].filter((k) => !isNonEmptyString(body[k]));
    if (missing.length > 0) return fail(400, 'validation_error', { fields: missing });

    const customerId = body.customer_id as string;
    const paymentMethodId = body.payment_method_id as string;
    if (!/^pm_[A-Za-z0-9_]+$/.test(paymentMethodId)) return fail(400, 'invalid_payment_method');

    const plan = findPlan(body.plan as string);
    if (!plan) return fail(422, 'unknown_plan');
    if (!store.customerExists(customerId)) return fail(404, 'customer_not_found');

    const now = clock.now();
    const trialEndsAt = plan.trialDays > 0 ? new Date(now.getTime() + plan.trialDays * 86_400_000).toISOString() : null;
    const sub = store.createSubscription({
      id: newId('sub'),
      customerId,
      planId: plan.id,
      paymentMethodId,
      trialEndsAt,
      now,
    });

    // Trial plans are not charged until the provider reports the trial charge via webhook.
    if (plan.trialDays > 0) return ok(201, toView(sub));
    return this.chargeImmediately(sub, plan);
  }

  get(id: string): HttpResult {
    const sub = this.deps.store.findSubscription(id);
    return sub ? ok(200, toView(sub)) : fail(404, 'subscription_not_found');
  }

  cancel(id: string): HttpResult {
    const { store, clock, notifier } = this.deps;
    const sub = store.findSubscription(id);
    if (!sub) return fail(404, 'subscription_not_found');
    if (sub.status === 'canceled') return fail(409, 'already_canceled');
    if (!SubscriptionStateMachine.canTransition(sub.status, 'CANCEL')) {
      return fail(409, 'invalid_transition', { from: sub.status });
    }
    const updated = store.transaction(() => store.transition(id, 'CANCEL', 'api', clock.now()));
    notifier.notify({ subscriptionId: id, kind: `subscription.${updated.status}` });
    return ok(200, toView(updated));
  }

  changePlan(id: string, input: unknown): HttpResult {
    const { store, clock } = this.deps;
    const body = (typeof input === 'object' && input !== null ? input : {}) as Record<string, unknown>;
    const sub = store.findSubscription(id);
    if (!sub) return fail(404, 'subscription_not_found');
    if (!isNonEmptyString(body.plan)) return fail(400, 'validation_error', { fields: ['plan'] });
    const plan = findPlan(body.plan);
    if (!plan) return fail(422, 'unknown_plan');
    if (sub.status !== 'trialing' && sub.status !== 'active') return fail(409, 'invalid_state', { from: sub.status });
    if (sub.plan_id === plan.id) return fail(409, 'same_plan');
    return ok(200, toView(store.changePlan(id, plan.id, clock.now())));
  }

  private async chargeImmediately(sub: SubscriptionRecord, plan: Plan): Promise<HttpResult> {
    const { store, provider, clock, notifier } = this.deps;
    const invoiceId = newId('inv');

    let result: ChargeResult | undefined;
    let timedOut = false;
    try {
      result = await provider.charge({
        customerId: sub.customer_id,
        paymentMethodId: sub.payment_method_id,
        amountCents: plan.priceCents,
        currency: plan.currency,
        idempotencyKey: `charge:${invoiceId}`,
      });
    } catch (err) {
      if (!(err instanceof ProviderTimeoutError)) throw err;
      timedOut = true;
    }

    const succeeded = result?.status === 'succeeded';
    const now = clock.now();
    const updated = store.transaction(() => {
      store.insertInvoice({
        id: invoiceId,
        subscription_id: sub.id,
        amount_cents: plan.priceCents,
        currency: plan.currency,
        status: succeeded ? 'paid' : 'failed',
        provider_ref: result?.status === 'succeeded' ? result.providerRef : null,
        created_at: now.toISOString(),
      });
      return store.transition(sub.id, succeeded ? 'TRIAL_CHARGE_SUCCEEDED' : 'TRIAL_CHARGE_FAILED', 'api', now);
    });
    notifier.notify({ subscriptionId: sub.id, kind: `subscription.${updated.status}` });

    if (succeeded) return ok(201, toView(updated));
    if (timedOut) return fail(504, 'provider_timeout', { subscription: toView(updated) });
    const reason = result?.status === 'declined' ? result.reason : 'unknown';
    return fail(402, 'payment_declined', { reason, subscription: toView(updated) });
  }
}

type WebhookType = 'payment.succeeded' | 'payment.failed' | 'payment.refunded';
const WEBHOOK_TYPES: readonly string[] = ['payment.succeeded', 'payment.failed', 'payment.refunded'];

interface WebhookEvent {
  event_id: string;
  type: WebhookType;
  subscription_id: string;
  invoice_id: string;
  amount: number;
  currency: string;
}

function parseEvent(raw: unknown): WebhookEvent | undefined {
  if (typeof raw !== 'object' || raw === null) return undefined;
  const e = raw as Record<string, unknown>;
  if (
    !isNonEmptyString(e.event_id) ||
    !isNonEmptyString(e.subscription_id) ||
    !isNonEmptyString(e.invoice_id) ||
    !isNonEmptyString(e.currency) ||
    typeof e.type !== 'string' ||
    !WEBHOOK_TYPES.includes(e.type) ||
    typeof e.amount !== 'number' ||
    !Number.isInteger(e.amount) ||
    e.amount < 0
  ) {
    return undefined;
  }
  return e as unknown as WebhookEvent;
}

interface ProcessResult {
  http: HttpResult;
  changedTo?: SubscriptionStatus;
}

export class WebhookService {
  constructor(
    private readonly deps: ServiceDeps,
    private readonly secret: string,
  ) {}

  /** Request-level handling (auth + shape) is kept separate from business processing. */
  handle(rawBody: Buffer, signature: string | undefined): HttpResult {
    if (!verifySignature(rawBody, signature, this.secret)) return fail(401, 'invalid_signature');

    let parsed: unknown;
    try {
      parsed = JSON.parse(rawBody.toString('utf8'));
    } catch {
      return fail(400, 'malformed_payload');
    }
    const event = parseEvent(parsed);
    if (!event) return fail(400, 'invalid_payload');

    const { http, changedTo } = this.deps.store.transaction(() => this.process(event));
    if (changedTo) this.deps.notifier.notify({ subscriptionId: event.subscription_id, kind: `subscription.${changedTo}` });
    return http;
  }

  private process(e: WebhookEvent): ProcessResult {
    const { store, clock } = this.deps;
    const now = clock.now();
    const nowIso = now.toISOString();

    const record = (outcome: WebhookOutcome): void =>
      store.recordWebhookEvent({
        eventId: e.event_id,
        type: e.type,
        subscriptionId: e.subscription_id,
        outcome,
        receivedAt: nowIso,
      });
    const ignore = (reason: string): ProcessResult => {
      record('ignored_invalid_transition');
      return { http: ok(200, { status: 'ignored', reason }) };
    };

    // Idempotency: a replayed event_id is recorded as a no-op and has no side effects.
    if (store.hasFirstSeenEvent(e.event_id)) {
      record('duplicate_noop');
      return { http: ok(200, { status: 'duplicate' }) };
    }

    const sub = store.findSubscription(e.subscription_id);
    if (!sub) return { http: fail(404, 'subscription_not_found') };

    const invoice = store.findInvoice(e.invoice_id);
    if (invoice && invoice.subscription_id !== sub.id) return ignore('invoice_belongs_to_other_subscription');

    const newInvoice = (status: 'paid' | 'failed') =>
      store.insertInvoice({
        id: e.invoice_id,
        subscription_id: sub.id,
        amount_cents: e.amount,
        currency: e.currency,
        status,
        provider_ref: null,
        created_at: nowIso,
      });

    let trigger: Trigger | undefined;
    switch (e.type) {
      case 'payment.succeeded': {
        if (sub.status === 'canceled') return ignore('subscription_canceled');
        if (invoice && invoice.status !== 'failed') return ignore('invoice_already_settled');
        if (invoice) store.setInvoiceStatus(invoice.id, 'paid');
        else newInvoice('paid');
        if (sub.status === 'trialing') trigger = 'TRIAL_CHARGE_SUCCEEDED';
        else if (sub.status === 'past_due') trigger = 'RETRY_SUCCEEDED';
        break; // active: recurring success is recorded, no state change
      }
      case 'payment.failed': {
        if (sub.status === 'canceled') return ignore('subscription_canceled');
        // Out-of-order delivery: a failure for an invoice already settled is stale.
        if (invoice && invoice.status !== 'failed') return ignore('invoice_already_settled');
        if (!invoice) newInvoice('failed');
        if (sub.status === 'trialing') trigger = 'TRIAL_CHARGE_FAILED';
        else if (sub.status === 'active') trigger = 'RECURRING_CHARGE_FAILED';
        else if (sub.status === 'past_due' && store.failedInvoiceCount(sub.id) > MAX_RETRIES) {
          trigger = 'RETRIES_EXHAUSTED';
        }
        break;
      }
      case 'payment.refunded': {
        if (!invoice || invoice.status !== 'paid') return ignore('no_paid_invoice');
        store.setInvoiceStatus(invoice.id, 'refunded');
        break; // a refund never changes subscription state
      }
    }

    const changedTo = trigger ? store.transition(sub.id, trigger, 'webhook', now).status : undefined;
    record('processed');
    return { http: ok(200, { status: 'processed', subscription_status: changedTo ?? sub.status }), changedTo };
  }
}
