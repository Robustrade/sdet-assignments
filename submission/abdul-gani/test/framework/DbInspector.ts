import type {
  AuditRow,
  InvoiceRow,
  NotificationRow,
  PaymentRow,
  SubscriptionRow,
  WebhookEventRow,
} from '../../src/persistence/rows';
import type { Db } from '../../src/persistence/schema';

export interface TableCounts {
  subscriptions: number;
  invoices: number;
  payments: number;
  webhook_events: number;
  audit_log: number;
  notifications: number;
}

/**
 * Read-only repository for assertions. Tests never write SQL inline; they ask
 * questions here. Every statement is checked to be a read (better-sqlite3's
 * `stmt.reader`), so an assertion can never change the state it is checking.
 */
export class DbInspector {
  constructor(private readonly db: Db) {}

  subscription(id: string): SubscriptionRow | undefined {
    return this.one<SubscriptionRow>('SELECT * FROM subscriptions WHERE id = ?', id);
  }

  subscriptions(): SubscriptionRow[] {
    return this.all<SubscriptionRow>('SELECT * FROM subscriptions ORDER BY created_at, id');
  }

  invoices(subscriptionId?: string): InvoiceRow[] {
    return subscriptionId
      ? this.all<InvoiceRow>('SELECT * FROM invoices WHERE subscription_id = ? ORDER BY period_start', subscriptionId)
      : this.all<InvoiceRow>('SELECT * FROM invoices ORDER BY subscription_id, period_start');
  }

  payments(subscriptionId?: string): PaymentRow[] {
    return subscriptionId
      ? this.all<PaymentRow>(
          'SELECT * FROM payments WHERE subscription_id = ? ORDER BY created_at, attempt_no',
          subscriptionId,
        )
      : this.all<PaymentRow>('SELECT * FROM payments ORDER BY subscription_id, created_at, attempt_no');
  }

  webhookEvents(eventId?: string): WebhookEventRow[] {
    return eventId
      ? this.all<WebhookEventRow>('SELECT * FROM webhook_events WHERE event_id = ? ORDER BY id', eventId)
      : this.all<WebhookEventRow>('SELECT * FROM webhook_events ORDER BY id');
  }

  auditLog(subscriptionId?: string): AuditRow[] {
    return subscriptionId
      ? this.all<AuditRow>('SELECT * FROM audit_log WHERE subscription_id = ? ORDER BY id', subscriptionId)
      : this.all<AuditRow>('SELECT * FROM audit_log ORDER BY subscription_id, id');
  }

  notifications(subscriptionId?: string): NotificationRow[] {
    return subscriptionId
      ? this.all<NotificationRow>('SELECT * FROM notifications WHERE subscription_id = ? ORDER BY id', subscriptionId)
      : this.all<NotificationRow>('SELECT * FROM notifications ORDER BY id');
  }

  /** Row counts of every table that a request could write to. Used to prove "nothing was written". */
  counts(): TableCounts {
    const count = (table: string) => this.one<{ n: number }>(`SELECT COUNT(*) AS n FROM ${table}`)!.n;
    return {
      subscriptions: count('subscriptions'),
      invoices: count('invoices'),
      payments: count('payments'),
      webhook_events: count('webhook_events'),
      audit_log: count('audit_log'),
      notifications: count('notifications'),
    };
  }

  private one<T>(sql: string, ...params: unknown[]): T | undefined {
    return this.read(sql).get(...params) as T | undefined;
  }

  private all<T>(sql: string, ...params: unknown[]): T[] {
    return this.read(sql).all(...params) as T[];
  }

  private read(sql: string) {
    const stmt = this.db.prepare(sql);
    if (!stmt.reader) throw new Error(`DbInspector is read-only; refused: ${sql}`);
    return stmt;
  }
}
