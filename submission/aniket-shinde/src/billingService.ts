import { createHmac, timingSafeEqual } from 'node:crypto';
import { findPlan } from './plans';
import { PaymentProvider, ProviderTimeoutError } from './paymentProvider';
import { Invoice, Store } from './store';
import { InvalidTransitionError, Subscription, Trigger } from './subscription';

export class HttpError extends Error {
  constructor(readonly status: number, readonly code: string, message?: string) {
    super(message ?? code);
  }
}

export interface BillingDeps {
  store: Store;
  provider: PaymentProvider;
  now: () => Date;
  webhookSecret: string;
  maxRetries?: number;
}

export type ChargeOutcome = 'succeeded' | 'declined' | 'timeout';
type Settlement = 'applied' | 'ignored';

const WEBHOOK_TYPES = ['payment.succeeded', 'payment.failed', 'payment.refunded'] as const;

export function signPayload(rawBody: string, secret: string): string {
  return createHmac('sha256', secret).update(rawBody).digest('hex');
}

export class BillingService {
  constructor(private readonly deps: BillingDeps) {}

  private get store() { return this.deps.store; }
  private get maxRetries() { return this.deps.maxRetries ?? 3; }

  // ---------- API operations ----------

  /** With an Idempotency-Key, retries of the same request return the first response and never create/charge twice. */
  async createSubscription(input: any, idempotencyKey?: string): Promise<{ body: any; replayed: boolean }> {
    if (!idempotencyKey) return { body: await this.create(input), replayed: false };

    const fingerprint = JSON.stringify(input ?? null);
    const existing = this.store.idempotency.find(idempotencyKey);
    if (existing) {
      if (existing.fingerprint !== fingerprint) {
        throw new HttpError(422, 'idempotency_key_reuse', 'Idempotency-Key was already used with a different request body');
      }
      return { body: structuredClone(await existing.result), replayed: true };
    }
    const result = this.create(input);
    this.store.idempotency.insert(idempotencyKey, { fingerprint, result });
    result.catch(() => this.store.idempotency.remove(idempotencyKey)); // failed attempts must not poison the key
    return { body: await result, replayed: false };
  }

  private async create(input: any) {
    const { customer_id, plan: planName, payment_method_id } = input ?? {};
    if (typeof customer_id !== 'string' || !customer_id || typeof planName !== 'string' || !planName ||
        typeof payment_method_id !== 'string' || !payment_method_id) {
      throw new HttpError(400, 'validation_error', 'customer_id, plan and payment_method_id are required strings');
    }
    const plan = findPlan(planName);
    if (!plan) throw new HttpError(422, 'invalid_plan');
    if (!this.store.customers.exists(customer_id)) throw new HttpError(404, 'unknown_customer');

    const now = this.deps.now();
    const trialEndsAt = plan.trialDays > 0 ? new Date(now.getTime() + plan.trialDays * 86_400_000) : null;
    const sub = this.store.transaction(() => {
      const s = new Subscription(this.store.subscriptions.nextId(), customer_id, plan.name, payment_method_id, now, trialEndsAt);
      this.store.subscriptions.save(s);
      this.store.audit.add({ subscriptionId: s.id, kind: 'created', to: s.status, at: now.toISOString() });
      return s;
    });

    if (plan.trialDays === 0) await this.charge(sub); // no trial: first charge happens immediately
    return this.view(sub);
  }

  getSubscription(id: string) {
    return this.view(this.mustFind(id));
  }

  cancel(id: string) {
    const sub = this.mustFind(id);
    this.store.transaction(() => this.transition(sub, 'CANCEL'));
    return this.view(sub);
  }

  /** Stand-in for the billing scheduler: trial end, recurring charge, or dunning retry. */
  async runBilling(id: string) {
    const sub = this.mustFind(id);
    if (sub.status === 'canceled') throw new HttpError(409, 'invalid_transition', 'subscription is canceled');
    if (this.store.invoices.forSubscription(id).some((i) => i.status === 'pending')) {
      throw new HttpError(409, 'charge_in_flight', 'an earlier charge is still unresolved');
    }
    const outcome = await this.charge(sub);
    return { ...this.view(sub), outcome };
  }

  /** Retries refunds that were owed (money moved after cancellation) but could not be completed. */
  async reconcile() {
    const due = this.store.invoices.list().filter((i) => i.status === 'refund_due');
    let refunded = 0;
    for (const inv of due) {
      await this.refundIfDue(inv);
      if (inv.status === 'refunded') refunded += 1;
    }
    return { attempted: due.length, refunded };
  }

  // ---------- Webhook ----------

 async handleWebhook(rawBody: string, signature: string | undefined) {
  if (!this.signatureValid(rawBody, signature)) {
    throw new HttpError(401, 'invalid_signature');
  }

  let event: any;

  try {
    event = JSON.parse(rawBody);
  } catch {
    throw new HttpError(400, 'malformed_json');
  }

  if (
    !event ||
    typeof event !== 'object' ||
    Array.isArray(event) ||
    ['event_id', 'type', 'subscription_id', 'invoice_id', 'currency'].some(
      (key) => typeof event[key] !== 'string' || !event[key]
    ) ||
    !Number.isSafeInteger(event.amount) ||
    event.amount <= 0 ||
    !/^[A-Z]{3}$/.test(event.currency) ||
    !WEBHOOK_TYPES.includes(event.type)
  ) {
    throw new HttpError(400, 'invalid_event');
  }

  const result = this.store.transaction(
    (): { status: 'duplicate' | Settlement; invoice?: Invoice } => {
      const sub = this.store.subscriptions.find(event.subscription_id);

      if (!sub) {
        throw new HttpError(404, 'unknown_subscription');
      }

      const seen = this.store.webhookEvents.find(event.event_id);

      if (seen) {
        seen.deliveries += 1;
        return { status: 'duplicate' };
      }

      const { outcome, invoice } = this.applyWebhook(sub, event);

      this.store.webhookEvents.insert({
        eventId: event.event_id,
        type: event.type,
        subscriptionId: sub.id,
        invoiceId: event.invoice_id,
        outcome,
        deliveries: 1,
        receivedAt: this.deps.now().toISOString(),
      });

      return { status: outcome, invoice };
    }
  );

  if (result.invoice) {
    await this.refundIfDue(result.invoice);
  }

  return { status: result.status };
}

 private applyWebhook(
  sub: Subscription,
  event: any
): { outcome: Settlement; invoice?: Invoice } {

  const invoice = this.store.invoices.find(event.invoice_id);

  // Webhook must refer to an existing invoice
  if (!invoice) {
    throw new HttpError(404, 'unknown_invoice');
  }

  // Validate invoice ownership
  if (invoice.subscriptionId !== sub.id) {
    throw new HttpError(409, 'invoice_mismatch');
  }

  // Validate amount and currency against our invoice
  if (
    invoice.amount !== event.amount ||
    invoice.currency !== event.currency
  ) {
    throw new HttpError(409, 'invoice_amount_currency_mismatch');
  }

  // Handle refund webhook
  if (event.type === 'payment.refunded') {
    if (
      invoice.status !== 'paid' &&
      invoice.status !== 'refund_due'
    ) {
      return { outcome: 'ignored' };
    }

    this.touch(invoice, 'refunded');
    this.note(sub.id, 'REFUNDED', invoice.id);

    return { outcome: 'applied' };
  }

  // Handle payment events for canceled subscriptions
  if (sub.status === 'canceled') {
    if (invoice.status === 'pending') {
      return {
        outcome: this.settle(
          sub,
          invoice,
          event.type === 'payment.succeeded'
            ? 'succeeded'
            : 'failed'
        ),
        invoice,
      };
    }

    return { outcome: 'ignored' };
  }

  // Handle normal payment events
  return {
    outcome: this.settle(
      sub,
      invoice,
      event.type === 'payment.succeeded'
        ? 'succeeded'
        : 'failed'
    ),
    invoice,
  };
}
  // ---------- Billing internals ----------

  /** Creates the invoice BEFORE calling the provider, so concurrent attempts see it as in-flight. */
  private async charge(sub: Subscription): Promise<ChargeOutcome> {
    const plan = findPlan(sub.plan)!;
    const ts = this.deps.now().toISOString();
    const invoice: Invoice = { id: this.store.invoices.nextId(), subscriptionId: sub.id, amount: plan.priceCents, currency: plan.currency, status: 'pending', createdAt: ts, updatedAt: ts };
    this.store.invoices.insert(invoice);

    let result;
    try {
      result = await this.deps.provider.charge({
        amount: invoice.amount, currency: invoice.currency, customerId: sub.customerId,
        paymentMethodId: sub.paymentMethodId, idempotencyKey: invoice.id,
      });
    } catch (e) {
      if (e instanceof ProviderTimeoutError) return 'timeout'; // outcome unknown: invoice stays pending
      throw e;
    }
    // Remember the provider's reference BEFORE the transactional settle: if settle rolls back we still know money may have moved.
    invoice.providerRef = result.providerRef;
    this.store.transaction(() => this.settle(sub, invoice, result.status === 'succeeded' ? 'succeeded' : 'failed'));
    await this.refundIfDue(invoice);
    return result.status === 'succeeded' ? 'succeeded' : 'declined';
  }

  /** Single funnel for every payment result, whether it came from the provider call or a webhook. */
  private settle(sub: Subscription, invoice: Invoice, outcome: 'succeeded' | 'failed'): Settlement {
    if (sub.status === 'canceled') {
      if (invoice.status !== 'pending') return 'ignored';
      if (outcome === 'succeeded') { // money moved for a canceled subscription: owe the customer a refund
        this.touch(invoice, 'refund_due');
        this.note(sub.id, 'REFUND_DUE', invoice.id);
      } else {
        this.touch(invoice, 'failed');
      }
      return 'applied';
    }

    if (outcome === 'succeeded') {
      if (invoice.status === 'paid' || invoice.status === 'refunded') return 'ignored';
      this.touch(invoice, 'paid');
      sub.failedRetries = 0;
      this.transition(sub, 'PAYMENT_SUCCEEDED', invoice.id);
      return 'applied';
    }

    if (invoice.status !== 'pending') return 'ignored'; // late "failed" for a paid/failed/refunded invoice must not regress anything
    this.touch(invoice, 'failed');
    if (sub.status === 'past_due') {
      sub.failedRetries += 1;
      this.transition(sub, sub.failedRetries >= this.maxRetries ? 'RETRIES_EXHAUSTED' : 'PAYMENT_FAILED', invoice.id);
    } else {
      this.transition(sub, 'PAYMENT_FAILED', invoice.id);
    }
    return 'applied';
  }

  /** Outbox-style: the debt (`refund_due`) is committed first, the provider call comes after and can be retried by reconcile(). */
  private async refundIfDue(invoice: Invoice): Promise<void> {
    if (invoice.status !== 'refund_due') return;
    try {
      await this.deps.provider.refund({
        chargeRef: invoice.providerRef ?? invoice.id, amount: invoice.amount, currency: invoice.currency,
        idempotencyKey: `refund_${invoice.id}`,
      });
    } catch {
      return; // stays refund_due; reconcile() retries with the same idempotency key
    }
    if (invoice.status !== 'refund_due') return; // someone else finished it meanwhile
    this.store.transaction(() => {
      this.touch(invoice, 'refunded');
      this.note(invoice.subscriptionId, 'AUTO_REFUND', invoice.id);
    });
  }

  private transition(sub: Subscription, trigger: Trigger, ref?: string) {
    try {
      const { from, to } = sub.apply(trigger);
      this.store.audit.add({ subscriptionId: sub.id, kind: 'transition', trigger, from, to, ref, at: this.deps.now().toISOString() });
    } catch (e: any) {
      if (e instanceof InvalidTransitionError) throw new HttpError(409, 'invalid_transition', e.message);
      throw e;
    }
  }

  private note(subscriptionId: string, trigger: string, ref: string) {
    this.store.audit.add({ subscriptionId, kind: 'note', trigger, ref, at: this.deps.now().toISOString() });
  }

  private touch(invoice: Invoice, status: Invoice['status']) {
    invoice.status = status;
    invoice.updatedAt = this.deps.now().toISOString();
  }

  private signatureValid(rawBody: string, signature: string | undefined): boolean {
    if (!signature) return false;
    const expected = Buffer.from(signPayload(rawBody, this.deps.webhookSecret));
    const given = Buffer.from(signature);
    return expected.length === given.length && timingSafeEqual(expected, given);
  }

  private mustFind(id: string): Subscription {
    const sub = this.store.subscriptions.find(id);
    if (!sub) throw new HttpError(404, 'subscription_not_found');
    return sub;
  }

  private view(sub: Subscription) {
    const latest = this.store.invoices.forSubscription(sub.id).at(-1);
    const plan = findPlan(sub.plan)!;
    return {
      id: sub.id, customer_id: sub.customerId, plan: sub.plan, status: sub.status,
      amount: plan.priceCents, currency: plan.currency,
      trial_ends_at: sub.trialEndsAt ? sub.trialEndsAt.toISOString() : null,
      invoice_id: latest?.id ?? null, invoice_status: latest?.status ?? null,
    };
  }
}
