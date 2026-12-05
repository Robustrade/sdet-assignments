import type { Database } from 'better-sqlite3';

export interface SubscriptionRow {
  id: string;
  customerId: string;
  planId: string;
  paymentMethodId: string;
  status: string;
  trialEndsAt: string | null;
  canceledAt: string | null;
  lastEventAt: string | null;
  createdAt: string;
}

export interface InvoiceRow {
  id: string;
  subscriptionId: string;
  amount: number;
  currency: string;
  status: string;
  createdAt: string;
}

export interface PaymentRow {
  id: string;
  invoiceId: string;
  providerChargeId: string | null;
  amount: number;
  status: string;
  failureReason: string | null;
  createdAt: string;
}

export interface WebhookEventRow {
  eventId: string;
  type: string;
  payload: string;
  outcome: string;
  receivedAt: string;
}

export interface TransitionRow {
  id: number;
  subscriptionId: string;
  fromStatus: string | null;
  toStatus: string;
  trigger: string;
  eventId: string | null;
  at: string;
}

const SUBSCRIPTION_COLS = `id, customer_id AS customerId, plan_id AS planId, payment_method_id AS paymentMethodId,
  status, trial_ends_at AS trialEndsAt, canceled_at AS canceledAt, last_event_at AS lastEventAt, created_at AS createdAt`;
const INVOICE_COLS = `id, subscription_id AS subscriptionId, amount, currency, status, created_at AS createdAt`;
const PAYMENT_COLS = `p.id, p.invoice_id AS invoiceId, p.provider_charge_id AS providerChargeId, p.amount, p.status,
  p.failure_reason AS failureReason, p.created_at AS createdAt`;
const TRANSITION_COLS = `id, subscription_id AS subscriptionId, from_status AS fromStatus, to_status AS toStatus,
  trigger, event_id AS eventId, at`;

/**
 * Read-only view of the database with its own SQL. Tests never assert through the
 * service's repositories, so a repository bug cannot confirm itself (STRATEGY.md 8).
 */
export class DbInspector {
  constructor(private readonly db: Database) {}

  /** Ad hoc read. Throws for any statement that would write. */
  query<T = Record<string, unknown>>(sql: string, ...params: unknown[]): T[] {
    const stmt = this.db.prepare(sql);
    if (!stmt.readonly) throw new Error(`DbInspector is read-only; refusing: ${sql}`);
    return stmt.all(...params) as T[];
  }

  subscription(id: string): SubscriptionRow | undefined {
    return this.query<SubscriptionRow>(`SELECT ${SUBSCRIPTION_COLS} FROM subscriptions WHERE id = ?`, id)[0];
  }

  subscriptions(): SubscriptionRow[] {
    return this.query<SubscriptionRow>(`SELECT ${SUBSCRIPTION_COLS} FROM subscriptions ORDER BY rowid`);
  }

  invoicesFor(subscriptionId: string): InvoiceRow[] {
    return this.query<InvoiceRow>(`SELECT ${INVOICE_COLS} FROM invoices WHERE subscription_id = ? ORDER BY rowid`, subscriptionId);
  }

  paymentsForSubscription(subscriptionId: string): PaymentRow[] {
    return this.query<PaymentRow>(
      `SELECT ${PAYMENT_COLS} FROM payments p JOIN invoices i ON i.id = p.invoice_id
       WHERE i.subscription_id = ? ORDER BY p.rowid`,
      subscriptionId,
    );
  }

  webhookEvent(eventId: string): WebhookEventRow | undefined {
    return this.query<WebhookEventRow>(
      `SELECT event_id AS eventId, type, payload, outcome, received_at AS receivedAt FROM webhook_events WHERE event_id = ?`,
      eventId,
    )[0];
  }

  transitionsFor(subscriptionId: string): TransitionRow[] {
    return this.query<TransitionRow>(
      `SELECT ${TRANSITION_COLS} FROM subscription_transitions WHERE subscription_id = ? ORDER BY id`,
      subscriptionId,
    );
  }

  counts(): { subscriptions: number; invoices: number; payments: number; webhookEvents: number; transitions: number } {
    return this.query<{ subscriptions: number; invoices: number; payments: number; webhookEvents: number; transitions: number }>(
      `SELECT
         (SELECT COUNT(*) FROM subscriptions) AS subscriptions,
         (SELECT COUNT(*) FROM invoices) AS invoices,
         (SELECT COUNT(*) FROM payments) AS payments,
         (SELECT COUNT(*) FROM webhook_events) AS webhookEvents,
         (SELECT COUNT(*) FROM subscription_transitions) AS transitions`,
    )[0];
  }
}
