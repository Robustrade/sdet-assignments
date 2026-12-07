/**
 * Repository pattern: every SQL statement in the project lives in this file. The service
 * fixture writes through these classes and the test assertion layer reads through them, so
 * specs never contain raw SQL and a schema change breaks in exactly one place.
 */
import { named, type Db } from './db';
import {
  INITIAL_STATUS,
  SubscriptionStateMachine,
  type LifecycleEvent,
  type SubscriptionStatus,
} from '../domain/state-machine';
import type {
  AttemptOutcome,
  AuditEventRow,
  Cause,
  CustomerRow,
  InvoiceRow,
  InvoiceStatus,
  NotificationRow,
  PaymentAttemptRow,
  PaymentMethodRow,
  SubscriptionRow,
  WebhookEventRow,
} from './rows';

export class CustomerRepository {
  constructor(private readonly db: Db) {}

  insert(row: CustomerRow): void {
    this.db.prepare('INSERT INTO customers (id, name, created_at) VALUES (@id, @name, @created_at)').run(named(row));
  }

  insertPaymentMethod(row: PaymentMethodRow): void {
    this.db
      .prepare('INSERT INTO payment_methods (id, customer_id, status) VALUES (@id, @customer_id, @status)')
      .run(named(row));
  }

  findById(id: string): CustomerRow | undefined {
    return this.db.prepare('SELECT * FROM customers WHERE id = ?').get(id) as unknown as CustomerRow | undefined;
  }

  findPaymentMethod(id: string): PaymentMethodRow | undefined {
    return this.db.prepare('SELECT * FROM payment_methods WHERE id = ?').get(id) as unknown as PaymentMethodRow | undefined;
  }
}

export interface NewSubscription {
  id: string;
  customer_id: string;
  payment_method_id: string;
  plan: string;
  trial_end: string;
  current_period_start: string;
  current_period_end: string;
  created_at: string;
}

export type BillingScheduleUpdate = Partial<
  Pick<
    SubscriptionRow,
    'current_period_start' | 'current_period_end' | 'retry_count' | 'next_retry_at' | 'canceled_at'
  >
>;

export class SubscriptionRepository {
  constructor(
    private readonly db: Db,
    private readonly audit: AuditRepository,
  ) {}

  /** New subscriptions always start in INITIAL_STATUS; callers cannot choose a status. */
  insert(sub: NewSubscription, cause: Cause): SubscriptionRow {
    this.db
      .prepare(
        `INSERT INTO subscriptions
           (id, customer_id, payment_method_id, plan, status, trial_end, current_period_start,
            current_period_end, created_at, updated_at)
         VALUES (@id, @customer_id, @payment_method_id, @plan, @status, @trial_end, @current_period_start,
            @current_period_end, @created_at, @created_at)`,
      )
      .run(named({ ...sub, status: INITIAL_STATUS }));
    this.audit.append({
      subscription_id: sub.id,
      event: 'CREATED',
      from_status: null,
      to_status: INITIAL_STATUS,
      cause,
      at: sub.created_at,
    });
    return this.getById(sub.id);
  }

  findById(id: string): SubscriptionRow | undefined {
    return this.db.prepare('SELECT * FROM subscriptions WHERE id = ?').get(id) as unknown as SubscriptionRow | undefined;
  }

  getById(id: string): SubscriptionRow {
    const row = this.findById(id);
    if (!row) throw new Error(`Subscription ${id} not found`);
    return row;
  }

  listAll(): SubscriptionRow[] {
    return this.db.prepare('SELECT * FROM subscriptions ORDER BY id').all() as unknown as SubscriptionRow[];
  }

  count(): number {
    return (this.db.prepare('SELECT COUNT(*) AS n FROM subscriptions').get() as { n: number }).n;
  }

  /**
   * The ONLY code path that changes `status`. The state machine decides the target state;
   * the UPDATE is guarded on the status we read (optimistic check) and an audit entry is
   * written in the same transaction as the caller's.
   */
  transition(id: string, event: LifecycleEvent, cause: Cause, at: string): SubscriptionStatus {
    const current = this.getById(id);
    const to = SubscriptionStateMachine.next(current.status, event); // throws InvalidTransitionError
    const result = this.db
      .prepare('UPDATE subscriptions SET status = ?, updated_at = ? WHERE id = ? AND status = ?')
      .run(to, at, id, current.status);
    if (result.changes !== 1) throw new Error(`Concurrent modification of subscription ${id}`);
    this.audit.append({ subscription_id: id, event, from_status: current.status, to_status: to, cause, at });
    return to;
  }

  /** Billing bookkeeping only — deliberately cannot touch `status`. */
  updateSchedule(id: string, fields: BillingScheduleUpdate, at: string): void {
    const entries = Object.entries(fields);
    if (entries.length === 0) return;
    const sets = entries.map(([k]) => `${k} = @${k}`).join(', ');
    this.db.prepare(`UPDATE subscriptions SET ${sets}, updated_at = @updated_at WHERE id = @id`).run(
      named({ ...fields, updated_at: at, id }),
    );
  }
}

export class InvoiceRepository {
  constructor(private readonly db: Db) {}

  insert(row: Omit<InvoiceRow, 'updated_at'>): InvoiceRow {
    this.db
      .prepare(
        `INSERT INTO invoices (id, subscription_id, kind, amount, currency, status, period_start, period_end, created_at, updated_at)
         VALUES (@id, @subscription_id, @kind, @amount, @currency, @status, @period_start, @period_end, @created_at, @created_at)`,
      )
      .run(named(row));
    return this.getById(row.id);
  }

  findById(id: string): InvoiceRow | undefined {
    return this.db.prepare('SELECT * FROM invoices WHERE id = ?').get(id) as unknown as InvoiceRow | undefined;
  }

  getById(id: string): InvoiceRow {
    const row = this.findById(id);
    if (!row) throw new Error(`Invoice ${id} not found`);
    return row;
  }

  findForPeriod(subscriptionId: string, periodStart: string): InvoiceRow | undefined {
    return this.db
      .prepare('SELECT * FROM invoices WHERE subscription_id = ? AND period_start = ?')
      .get(subscriptionId, periodStart) as unknown as InvoiceRow | undefined;
  }

  listBySubscription(subscriptionId: string): InvoiceRow[] {
    return this.db
      .prepare('SELECT * FROM invoices WHERE subscription_id = ? ORDER BY period_start, id')
      .all(subscriptionId) as unknown as InvoiceRow[];
  }

  latestForSubscription(subscriptionId: string): InvoiceRow | undefined {
    return this.db
      .prepare('SELECT * FROM invoices WHERE subscription_id = ? ORDER BY period_start DESC, id DESC LIMIT 1')
      .get(subscriptionId) as unknown as InvoiceRow | undefined;
  }

  countAll(): number {
    return (this.db.prepare('SELECT COUNT(*) AS n FROM invoices').get() as { n: number }).n;
  }

  setStatus(id: string, status: InvoiceStatus, at: string): void {
    this.db.prepare('UPDATE invoices SET status = ?, updated_at = ? WHERE id = ?').run(status, at, id);
  }

  /** Open (unpaid, not voided) invoices for a subscription. */
  listOpen(subscriptionId: string): InvoiceRow[] {
    return this.db
      .prepare(`SELECT * FROM invoices WHERE subscription_id = ? AND status IN ('pending', 'failed') ORDER BY id`)
      .all(subscriptionId) as unknown as InvoiceRow[];
  }
}

export class PaymentAttemptRepository {
  constructor(private readonly db: Db) {}

  insert(row: Omit<PaymentAttemptRow, 'updated_at' | 'provider_calls' | 'provider_charge_id' | 'failure_reason' | 'settled_by'>): PaymentAttemptRow {
    this.db
      .prepare(
        `INSERT INTO payment_attempts (id, invoice_id, subscription_id, attempt_no, idempotency_key, amount, currency, outcome, created_at, updated_at)
         VALUES (@id, @invoice_id, @subscription_id, @attempt_no, @idempotency_key, @amount, @currency, @outcome, @created_at, @created_at)`,
      )
      .run(named(row));
    return this.getById(row.id);
  }

  getById(id: string): PaymentAttemptRow {
    const row = this.db.prepare('SELECT * FROM payment_attempts WHERE id = ?').get(id) as unknown as PaymentAttemptRow | undefined;
    if (!row) throw new Error(`Payment attempt ${id} not found`);
    return row;
  }

  listByInvoice(invoiceId: string): PaymentAttemptRow[] {
    return this.db
      .prepare('SELECT * FROM payment_attempts WHERE invoice_id = ? ORDER BY attempt_no')
      .all(invoiceId) as unknown as PaymentAttemptRow[];
  }

  listBySubscription(subscriptionId: string): PaymentAttemptRow[] {
    return this.db
      .prepare('SELECT * FROM payment_attempts WHERE subscription_id = ? ORDER BY created_at, id')
      .all(subscriptionId) as unknown as PaymentAttemptRow[];
  }

  countAll(): number {
    return (this.db.prepare('SELECT COUNT(*) AS n FROM payment_attempts').get() as { n: number }).n;
  }

  /** The attempt whose outcome is not yet known (pending = in flight / unsettled, timeout = unknown). */
  findInFlight(invoiceId: string): PaymentAttemptRow | undefined {
    return this.db
      .prepare(
        `SELECT * FROM payment_attempts WHERE invoice_id = ? AND outcome IN ('pending', 'timeout')
         ORDER BY attempt_no DESC LIMIT 1`,
      )
      .get(invoiceId) as unknown as PaymentAttemptRow | undefined;
  }

  recordProviderCall(id: string, at: string): void {
    this.db
      .prepare(`UPDATE payment_attempts SET provider_calls = provider_calls + 1, outcome = 'pending', updated_at = ? WHERE id = ?`)
      .run(at, id);
  }

  settle(
    id: string,
    outcome: Exclude<AttemptOutcome, 'pending'>,
    details: { chargeId?: string; reason?: string; settledBy: string },
    at: string,
  ): void {
    this.db
      .prepare(
        `UPDATE payment_attempts
           SET outcome = ?, provider_charge_id = COALESCE(?, provider_charge_id), failure_reason = ?, settled_by = ?, updated_at = ?
         WHERE id = ?`,
      )
      .run(outcome, details.chargeId ?? null, details.reason ?? null, details.settledBy, at, id);
  }
}

export class WebhookEventRepository {
  constructor(private readonly db: Db) {}

  find(eventId: string): WebhookEventRow | undefined {
    return this.db.prepare('SELECT * FROM webhook_events WHERE event_id = ?').get(eventId) as unknown as WebhookEventRow | undefined;
  }

  insert(row: Omit<WebhookEventRow, 'received_count' | 'last_received_at'>): void {
    this.db
      .prepare(
        `INSERT INTO webhook_events (event_id, type, subscription_id, invoice_id, result, reason, received_count, first_received_at, last_received_at)
         VALUES (@event_id, @type, @subscription_id, @invoice_id, @result, @reason, 1, @first_received_at, @first_received_at)`,
      )
      .run(named(row));
  }

  recordRedelivery(eventId: string, at: string): void {
    this.db
      .prepare('UPDATE webhook_events SET received_count = received_count + 1, last_received_at = ? WHERE event_id = ?')
      .run(at, eventId);
  }

  listAll(): WebhookEventRow[] {
    return this.db.prepare('SELECT * FROM webhook_events ORDER BY first_received_at, event_id').all() as unknown as WebhookEventRow[];
  }

  listBySubscription(subscriptionId: string): WebhookEventRow[] {
    return this.db
      .prepare('SELECT * FROM webhook_events WHERE subscription_id = ? ORDER BY first_received_at, event_id')
      .all(subscriptionId) as unknown as WebhookEventRow[];
  }
}

export class AuditRepository {
  constructor(private readonly db: Db) {}

  append(entry: {
    subscription_id: string;
    event: string;
    from_status: SubscriptionStatus | null;
    to_status: SubscriptionStatus;
    cause: Cause;
    at: string;
  }): void {
    this.db
      .prepare(
        `INSERT INTO audit_events (subscription_id, event, from_status, to_status, cause_type, cause_ref, at)
         VALUES (?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        entry.subscription_id,
        entry.event,
        entry.from_status,
        entry.to_status,
        entry.cause.type,
        entry.cause.ref ?? null,
        entry.at,
      );
  }

  listBySubscription(subscriptionId: string): AuditEventRow[] {
    return this.db
      .prepare('SELECT * FROM audit_events WHERE subscription_id = ? ORDER BY seq')
      .all(subscriptionId) as unknown as AuditEventRow[];
  }

  countAll(): number {
    return (this.db.prepare('SELECT COUNT(*) AS n FROM audit_events').get() as { n: number }).n;
  }
}

export class NotificationRepository {
  constructor(private readonly db: Db) {}

  /** Plain INSERT on a UNIQUE dedupe key: a duplicate side effect is a bug and must fail loudly. */
  add(subscriptionId: string, kind: string, dedupeKey: string, at: string): void {
    this.db
      .prepare('INSERT INTO notifications (subscription_id, kind, dedupe_key, created_at) VALUES (?, ?, ?, ?)')
      .run(subscriptionId, kind, dedupeKey, at);
  }

  listBySubscription(subscriptionId: string): NotificationRow[] {
    return this.db
      .prepare('SELECT * FROM notifications WHERE subscription_id = ? ORDER BY id')
      .all(subscriptionId) as unknown as NotificationRow[];
  }
}

/** Aggregate handed to services and to the test assertion layer. */
export class Repositories {
  readonly customers: CustomerRepository;
  readonly subscriptions: SubscriptionRepository;
  readonly invoices: InvoiceRepository;
  readonly attempts: PaymentAttemptRepository;
  readonly webhookEvents: WebhookEventRepository;
  readonly audit: AuditRepository;
  readonly notifications: NotificationRepository;

  constructor(db: Db) {
    this.audit = new AuditRepository(db);
    this.customers = new CustomerRepository(db);
    this.subscriptions = new SubscriptionRepository(db, this.audit);
    this.invoices = new InvoiceRepository(db);
    this.attempts = new PaymentAttemptRepository(db);
    this.webhookEvents = new WebhookEventRepository(db);
    this.notifications = new NotificationRepository(db);
  }
}
