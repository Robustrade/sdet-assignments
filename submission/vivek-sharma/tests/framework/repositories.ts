import type { Db } from '../../src/db/connection';

export interface SubscriptionRow {
  id: string;
  customer_id: string;
  plan_id: string;
  payment_method_id: string;
  status: string;
  trial_ends_at: string | null;
  created_at: string;
  updated_at: string;
  canceled_at: string | null;
}

export interface InvoiceRow {
  id: string;
  subscription_id: string;
  amount_cents: number;
  currency: string;
  status: 'paid' | 'failed' | 'refunded';
  provider_ref: string | null;
  created_at: string;
}

export interface WebhookEventRow {
  id: number;
  event_id: string;
  type: string;
  subscription_id: string | null;
  outcome: 'processed' | 'duplicate_noop' | 'ignored_invalid_transition';
  received_at: string;
}

export interface AuditRow {
  id: number;
  subscription_id: string;
  from_status: string | null;
  to_status: string;
  trigger_name: string;
  source: 'api' | 'webhook' | 'system';
  created_at: string;
}

/**
 * PATTERN: Repository. Tests read persisted state through this class, never via
 * inline SQL scattered across specs.
 */
export class Repositories {
  constructor(private readonly db: Db) {}

  // subscriptions
  subscription(id: string): SubscriptionRow | undefined {
    return this.db.prepare('SELECT * FROM subscriptions WHERE id = ?').get(id) as SubscriptionRow | undefined;
  }
  subscriptionCount(): number {
    return (this.db.prepare('SELECT COUNT(*) AS n FROM subscriptions').get() as { n: number }).n;
  }

  // invoices
  invoicesFor(subscriptionId: string): InvoiceRow[] {
    return this.db
      .prepare('SELECT * FROM invoices WHERE subscription_id = ? ORDER BY created_at, rowid')
      .all(subscriptionId) as InvoiceRow[];
  }
  invoiceCount(): number {
    return (this.db.prepare('SELECT COUNT(*) AS n FROM invoices').get() as { n: number }).n;
  }

  // webhook events
  webhookEvents(eventId?: string): WebhookEventRow[] {
    return (
      eventId
        ? this.db.prepare('SELECT * FROM webhook_events WHERE event_id = ? ORDER BY id').all(eventId)
        : this.db.prepare('SELECT * FROM webhook_events ORDER BY id').all()
    ) as WebhookEventRow[];
  }

  // audit log
  auditFor(subscriptionId: string): AuditRow[] {
    return this.db
      .prepare('SELECT * FROM subscription_events WHERE subscription_id = ? ORDER BY id')
      .all(subscriptionId) as AuditRow[];
  }
}
