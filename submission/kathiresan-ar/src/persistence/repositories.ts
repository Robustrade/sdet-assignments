import type { Clock } from '../domain/clock';
import { SubscriptionLifecycle, type LifecycleTrigger } from '../domain/lifecycle';
import type {
  AuditEntry,
  Invoice,
  InvoiceStatus,
  Subscription,
  SubscriptionStatus,
  WebhookEventRecord,
  WebhookOutcome,
} from '../domain/types';
import type { Database } from './database';

type Row = Record<string, any>;

const toSubscription = (r: Row): Subscription => ({
  id: r.id,
  customerId: r.customer_id,
  plan: r.plan,
  paymentMethodId: r.payment_method_id,
  status: r.status,
  trialEndsAt: r.trial_ends_at,
  nextBillingAt: r.next_billing_at,
  failedAttempts: r.failed_attempts,
  canceledAt: r.canceled_at,
  createdAt: r.created_at,
  updatedAt: r.updated_at,
});

const toInvoice = (r: Row): Invoice => ({
  id: r.id,
  subscriptionId: r.subscription_id,
  amount: r.amount,
  currency: r.currency,
  status: r.status,
  attempt: r.attempt,
  providerChargeId: r.provider_charge_id,
  createdAt: r.created_at,
  updatedAt: r.updated_at,
});

const toWebhookEvent = (r: Row): WebhookEventRecord => ({
  eventId: r.event_id,
  type: r.type,
  subscriptionId: r.subscription_id,
  invoiceId: r.invoice_id,
  outcome: r.outcome,
  reason: r.reason,
  deliveryCount: r.delivery_count,
  firstReceivedAt: r.first_received_at,
  lastReceivedAt: r.last_received_at,
});

const toAuditEntry = (r: Row): AuditEntry => ({
  seq: r.seq,
  subscriptionId: r.subscription_id,
  fromStatus: r.from_status,
  toStatus: r.to_status,
  cause: r.cause,
  source: r.source,
  reference: r.reference,
  createdAt: r.created_at,
});

export interface AuditContext {
  cause: string;
  source: AuditEntry['source'];
  reference?: string;
}

export class CustomerRepository {
  constructor(private readonly db: Database) {}

  insert(customer: { id: string; name: string; paymentMethodIds: string[] }): void {
    this.db.prepare('INSERT INTO customers (id, name) VALUES (?, ?)').run(customer.id, customer.name);
    const insertPm = this.db.prepare('INSERT INTO payment_methods (id, customer_id) VALUES (?, ?)');
    customer.paymentMethodIds.forEach((pm) => insertPm.run(pm, customer.id));
  }

  exists(id: string): boolean {
    return this.db.prepare('SELECT 1 FROM customers WHERE id = ?').get(id) !== undefined;
  }

  ownsPaymentMethod(customerId: string, paymentMethodId: string): boolean {
    return (
      this.db
        .prepare('SELECT 1 FROM payment_methods WHERE id = ? AND customer_id = ?')
        .get(paymentMethodId, customerId) !== undefined
    );
  }
}

export interface NewSubscription {
  id: string;
  customerId: string;
  plan: string;
  paymentMethodId: string;
  status: SubscriptionStatus;
  trialEndsAt: string | null;
  nextBillingAt: string | null;
}

/** Fields that may change together with a status transition. */
export interface TransitionPatch {
  failedAttempts?: number;
  nextBillingAt?: string | null;
}

export class SubscriptionRepository {
  constructor(
    private readonly db: Database,
    private readonly clock: Clock,
    private readonly audit: AuditLogRepository,
  ) {}

  create(sub: NewSubscription, ctx: AuditContext): Subscription {
    const now = this.clock.now().toISOString();
    this.db
      .prepare(
        `INSERT INTO subscriptions
           (id, customer_id, plan, payment_method_id, status, trial_ends_at, next_billing_at, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(sub.id, sub.customerId, sub.plan, sub.paymentMethodId, sub.status, sub.trialEndsAt, sub.nextBillingAt, now, now);
    this.audit.append(sub.id, null, sub.status, ctx, now);
    return this.findById(sub.id)!;
  }

  findById(id: string): Subscription | undefined {
    const row = this.db.prepare('SELECT * FROM subscriptions WHERE id = ?').get(id);
    return row ? toSubscription(row) : undefined;
  }

  count(): number {
    return (this.db.prepare('SELECT COUNT(*) AS n FROM subscriptions').get() as Row).n;
  }

  /**
   * The only method that writes `status`. It asks the lifecycle table for the next
   * state (throws on an illegal move) and writes the audit entry in the same step.
   */
  transition(id: string, trigger: LifecycleTrigger, ctx: AuditContext, patch: TransitionPatch = {}): Subscription {
    const current = this.findById(id);
    if (!current) throw new Error(`subscription not found: ${id}`);

    const next = SubscriptionLifecycle.next(current.status, trigger);
    const now = this.clock.now().toISOString();

    this.db
      .prepare(
        `UPDATE subscriptions
            SET status = ?, failed_attempts = ?, next_billing_at = ?, canceled_at = ?, updated_at = ?
          WHERE id = ?`,
      )
      .run(
        next,
        patch.failedAttempts ?? current.failedAttempts,
        patch.nextBillingAt !== undefined ? patch.nextBillingAt : current.nextBillingAt,
        next === 'canceled' ? now : null,
        now,
        id,
      );
    this.audit.append(id, current.status, next, ctx, now);
    return this.findById(id)!;
  }
}

export class InvoiceRepository {
  constructor(
    private readonly db: Database,
    private readonly clock: Clock,
  ) {}

  create(inv: { id: string; subscriptionId: string; amount: number; currency: string; attempt: number }): Invoice {
    const now = this.clock.now().toISOString();
    this.db
      .prepare(
        `INSERT INTO invoices (id, subscription_id, amount, currency, status, attempt, created_at, updated_at)
         VALUES (?, ?, ?, ?, 'pending', ?, ?, ?)`,
      )
      .run(inv.id, inv.subscriptionId, inv.amount, inv.currency, inv.attempt, now, now);
    return this.findById(inv.id)!;
  }

  findById(id: string): Invoice | undefined {
    const row = this.db.prepare('SELECT * FROM invoices WHERE id = ?').get(id);
    return row ? toInvoice(row) : undefined;
  }

  listForSubscription(subscriptionId: string): Invoice[] {
    return this.db
      .prepare('SELECT * FROM invoices WHERE subscription_id = ? ORDER BY created_at, attempt, rowid')
      .all(subscriptionId)
      .map(toInvoice);
  }

  findPending(subscriptionId: string): Invoice | undefined {
    const row = this.db
      .prepare(`SELECT * FROM invoices WHERE subscription_id = ? AND status = 'pending'`)
      .get(subscriptionId);
    return row ? toInvoice(row) : undefined;
  }

  markPaid(id: string, providerChargeId: string): void {
    this.settle(id, 'pending', 'paid', providerChargeId);
  }

  markFailed(id: string): void {
    this.settle(id, 'pending', 'failed', null);
  }

  markRefunded(id: string): void {
    this.settle(id, 'paid', 'refunded', undefined);
  }

  private settle(id: string, expected: InvoiceStatus, next: InvoiceStatus, chargeId: string | null | undefined): void {
    const now = this.clock.now().toISOString();
    const result = this.db
      .prepare(
        `UPDATE invoices
            SET status = ?, provider_charge_id = COALESCE(?, provider_charge_id), updated_at = ?
          WHERE id = ? AND status = ?`,
      )
      .run(next, chargeId ?? null, now, id, expected);
    if (result.changes !== 1) {
      throw new Error(`invoice ${id} is not '${expected}', cannot move to '${next}'`);
    }
  }
}

export class WebhookEventRepository {
  constructor(
    private readonly db: Database,
    private readonly clock: Clock,
  ) {}

  find(eventId: string): WebhookEventRecord | undefined {
    const row = this.db.prepare('SELECT * FROM webhook_events WHERE event_id = ?').get(eventId);
    return row ? toWebhookEvent(row) : undefined;
  }

  record(event: {
    eventId: string;
    type: string;
    subscriptionId: string;
    invoiceId: string;
    outcome: WebhookOutcome;
    reason?: string;
  }): void {
    const now = this.clock.now().toISOString();
    this.db
      .prepare(
        `INSERT INTO webhook_events
           (event_id, type, subscription_id, invoice_id, outcome, reason, first_received_at, last_received_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(event.eventId, event.type, event.subscriptionId, event.invoiceId, event.outcome, event.reason ?? null, now, now);
  }

  registerRedelivery(eventId: string): void {
    this.db
      .prepare('UPDATE webhook_events SET delivery_count = delivery_count + 1, last_received_at = ? WHERE event_id = ?')
      .run(this.clock.now().toISOString(), eventId);
  }

  listAll(): WebhookEventRecord[] {
    return this.db.prepare('SELECT * FROM webhook_events ORDER BY first_received_at, rowid').all().map(toWebhookEvent);
  }
}

export class AuditLogRepository {
  constructor(private readonly db: Database) {}

  append(subscriptionId: string, from: SubscriptionStatus | null, to: SubscriptionStatus, ctx: AuditContext, at: string): void {
    this.db
      .prepare(
        `INSERT INTO audit_log (subscription_id, from_status, to_status, cause, source, reference, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(subscriptionId, from, to, ctx.cause, ctx.source, ctx.reference ?? null, at);
  }

  listFor(subscriptionId: string): AuditEntry[] {
    return this.db.prepare('SELECT * FROM audit_log WHERE subscription_id = ? ORDER BY seq').all(subscriptionId).map(toAuditEntry);
  }
}

export interface Repositories {
  customers: CustomerRepository;
  subscriptions: SubscriptionRepository;
  invoices: InvoiceRepository;
  webhookEvents: WebhookEventRepository;
  auditLog: AuditLogRepository;
}

export function createRepositories(db: Database, clock: Clock): Repositories {
  const auditLog = new AuditLogRepository(db);
  return {
    customers: new CustomerRepository(db),
    subscriptions: new SubscriptionRepository(db, clock, auditLog),
    invoices: new InvoiceRepository(db, clock),
    webhookEvents: new WebhookEventRepository(db, clock),
    auditLog,
  };
}
