import type { Db } from './db/connection';
import { SubscriptionStateMachine, type SubscriptionStatus, type Trigger } from './stateMachine';

export type AuditSource = 'api' | 'webhook' | 'system';
export type InvoiceStatus = 'paid' | 'failed' | 'refunded';
export type WebhookOutcome = 'processed' | 'duplicate_noop' | 'ignored_invalid_transition';

export interface SubscriptionRecord {
  id: string;
  customer_id: string;
  plan_id: string;
  payment_method_id: string;
  status: SubscriptionStatus;
  trial_ends_at: string | null;
  created_at: string;
  updated_at: string;
  canceled_at: string | null;
}

export interface InvoiceRecord {
  id: string;
  subscription_id: string;
  amount_cents: number;
  currency: string;
  status: InvoiceStatus;
  provider_ref: string | null;
  created_at: string;
}

/**
 * Persistence for the service fixture. `transition()` is the ONLY method that writes
 * `subscriptions.status`, and it always goes through the state machine table.
 */
export class SubscriptionStore {
  constructor(private readonly db: Db) {}

  transaction<T>(fn: () => T): T {
    return this.db.transaction(fn)();
  }

  customerExists(id: string): boolean {
    return this.db.prepare('SELECT 1 FROM customers WHERE id = ?').get(id) !== undefined;
  }

  findSubscription(id: string): SubscriptionRecord | undefined {
    return this.db.prepare('SELECT * FROM subscriptions WHERE id = ?').get(id) as SubscriptionRecord | undefined;
  }

  createSubscription(input: {
    id: string;
    customerId: string;
    planId: string;
    paymentMethodId: string;
    trialEndsAt: string | null;
    now: Date;
  }): SubscriptionRecord {
    const ts = input.now.toISOString();
    this.db
      .prepare(
        `INSERT INTO subscriptions (id, customer_id, plan_id, payment_method_id, status, trial_ends_at, created_at, updated_at)
         VALUES (?, ?, ?, ?, 'trialing', ?, ?, ?)`,
      )
      .run(input.id, input.customerId, input.planId, input.paymentMethodId, input.trialEndsAt, ts, ts);
    this.audit(input.id, null, 'trialing', 'CREATE', 'api', ts);
    return this.mustFind(input.id);
  }

  /** Single mutation point for subscription status. Throws InvalidTransitionError for illegal moves. */
  transition(id: string, trigger: Trigger, source: AuditSource, now: Date): SubscriptionRecord {
    const sub = this.mustFind(id);
    const to = SubscriptionStateMachine.next(sub.status, trigger);
    const ts = now.toISOString();
    this.db
      .prepare(
        `UPDATE subscriptions
            SET status = ?, updated_at = ?, canceled_at = CASE WHEN ? = 'canceled' THEN ? ELSE canceled_at END
          WHERE id = ?`,
      )
      .run(to, ts, to, ts, id);
    this.audit(id, sub.status, to, trigger, source, ts);
    return this.mustFind(id);
  }

  /** Plan change is not a state change; it is audited with from == to. */
  changePlan(id: string, planId: string, now: Date): SubscriptionRecord {
    const sub = this.mustFind(id);
    const ts = now.toISOString();
    this.db.prepare('UPDATE subscriptions SET plan_id = ?, updated_at = ? WHERE id = ?').run(planId, ts, id);
    this.audit(id, sub.status, sub.status, 'PLAN_CHANGE', 'api', ts);
    return this.mustFind(id);
  }

  findInvoice(id: string): InvoiceRecord | undefined {
    return this.db.prepare('SELECT * FROM invoices WHERE id = ?').get(id) as InvoiceRecord | undefined;
  }

  insertInvoice(invoice: InvoiceRecord): void {
    this.db
      .prepare(
        `INSERT INTO invoices (id, subscription_id, amount_cents, currency, status, provider_ref, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        invoice.id,
        invoice.subscription_id,
        invoice.amount_cents,
        invoice.currency,
        invoice.status,
        invoice.provider_ref,
        invoice.created_at,
      );
  }

  setInvoiceStatus(id: string, status: InvoiceStatus): void {
    this.db.prepare('UPDATE invoices SET status = ? WHERE id = ?').run(status, id);
  }

  failedInvoiceCount(subscriptionId: string): number {
    const row = this.db
      .prepare("SELECT COUNT(*) AS n FROM invoices WHERE subscription_id = ? AND status = 'failed'")
      .get(subscriptionId) as { n: number };
    return row.n;
  }

  /** True when this event_id was already processed (or deliberately ignored) once. */
  hasFirstSeenEvent(eventId: string): boolean {
    return (
      this.db.prepare("SELECT 1 FROM webhook_events WHERE event_id = ? AND outcome != 'duplicate_noop'").get(eventId) !==
      undefined
    );
  }

  recordWebhookEvent(e: {
    eventId: string;
    type: string;
    subscriptionId: string | null;
    outcome: WebhookOutcome;
    receivedAt: string;
  }): void {
    this.db
      .prepare('INSERT INTO webhook_events (event_id, type, subscription_id, outcome, received_at) VALUES (?, ?, ?, ?, ?)')
      .run(e.eventId, e.type, e.subscriptionId, e.outcome, e.receivedAt);
  }

  private mustFind(id: string): SubscriptionRecord {
    const sub = this.findSubscription(id);
    if (!sub) throw new Error(`subscription not found: ${id}`);
    return sub;
  }

  private audit(
    subscriptionId: string,
    from: SubscriptionStatus | null,
    to: SubscriptionStatus,
    trigger: string,
    source: AuditSource,
    ts: string,
  ): void {
    this.db
      .prepare(
        `INSERT INTO subscription_events (subscription_id, from_status, to_status, trigger_name, source, created_at)
         VALUES (?, ?, ?, ?, ?, ?)`,
      )
      .run(subscriptionId, from, to, trigger, source, ts);
  }
}
