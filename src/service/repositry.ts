import Database from 'better-sqlite3';
import {
  AuditEventRecord,
  InvoiceRecord,
  SubscriptionRecord,
  SubscriptionStatus,
  WebhookEventRecord,
} from './types';

export class BillingRepository {
  private db: Database.Database;

  constructor(dbPath = ':memory:') {
    this.db = new Database(dbPath);
    this.initSchema();
  }

  private initSchema(): void {
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS subscriptions (
        id TEXT PRIMARY KEY,
        customer_id TEXT NOT NULL,
        plan TEXT NOT NULL,
        payment_method_id TEXT NOT NULL,
        status TEXT NOT NULL,
        retry_count INTEGER NOT NULL DEFAULT 0,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS invoices (
        id TEXT PRIMARY KEY,
        subscription_id TEXT NOT NULL,
        amount INTEGER NOT NULL,
        currency TEXT NOT NULL,
        status TEXT NOT NULL,
        provider_ref TEXT,
        created_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS webhook_events (
        event_id TEXT PRIMARY KEY,
        event_type TEXT NOT NULL,
        subscription_id TEXT NOT NULL,
        outcome TEXT NOT NULL,
        processed_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS subscription_events (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        subscription_id TEXT NOT NULL,
        from_status TEXT,
        to_status TEXT NOT NULL,
        reason TEXT NOT NULL,
        created_at TEXT NOT NULL
      );
    `);
  }

  saveSubscription(sub: SubscriptionRecord): void {
    this.db
      .prepare(
        `INSERT INTO subscriptions (id, customer_id, plan, payment_method_id, status, retry_count, created_at, updated_at)
         VALUES (@id, @customer_id, @plan, @payment_method_id, @status, @retry_count, @created_at, @updated_at)`
      )
      .run(sub);
  }

  updateSubscriptionStatus(id: string, status: SubscriptionStatus, retryCount: number): void {
    this.db
      .prepare(
        `UPDATE subscriptions SET status = ?, retry_count = ?, updated_at = ? WHERE id = ?`
      )
      .run(status, retryCount, new Date().toISOString(), id);
  }

  findSubscriptionById(id: string): SubscriptionRecord | undefined {
    return this.db
      .prepare(`SELECT * FROM subscriptions WHERE id = ?`)
      .get(id) as SubscriptionRecord | undefined;
  }

  saveInvoice(invoice: InvoiceRecord): void {
    this.db
      .prepare(
        `INSERT INTO invoices (id, subscription_id, amount, currency, status, provider_ref, created_at)
         VALUES (@id, @subscription_id, @amount, @currency, @status, @provider_ref, @created_at)`
      )
      .run(invoice);
  }

  findInvoicesBySubscription(subscriptionId: string): InvoiceRecord[] {
    return this.db
      .prepare(`SELECT * FROM invoices WHERE subscription_id = ? ORDER BY rowid ASC`)
      .all(subscriptionId) as InvoiceRecord[];
  }

  findInvoiceById(invoiceId: string): InvoiceRecord | undefined {
    return this.db
      .prepare(`SELECT * FROM invoices WHERE id = ?`)
      .get(invoiceId) as InvoiceRecord | undefined;
  }

  hasProcessedWebhook(eventId: string): boolean {
    const row = this.db
      .prepare(`SELECT event_id FROM webhook_events WHERE event_id = ?`)
      .get(eventId);
    return Boolean(row);
  }

  recordWebhookEvent(record: WebhookEventRecord): void {
    this.db
      .prepare(
        `INSERT OR IGNORE INTO webhook_events (event_id, event_type, subscription_id, outcome, processed_at)
         VALUES (@event_id, @event_type, @subscription_id, @outcome, @processed_at)`
      )
      .run(record);
  }

  findWebhookEventsBySubscription(subscriptionId: string): WebhookEventRecord[] {
    return this.db
      .prepare(`SELECT * FROM webhook_events WHERE subscription_id = ? ORDER BY rowid ASC`)
      .all(subscriptionId) as WebhookEventRecord[];
  }

  appendAuditLog(
    subscriptionId: string,
    fromStatus: string | null,
    toStatus: string,
    reason: string
  ): void {
    this.db
      .prepare(
        `INSERT INTO subscription_events (subscription_id, from_status, to_status, reason, created_at)
         VALUES (?, ?, ?, ?, ?)`
      )
      .run(subscriptionId, fromStatus, toStatus, reason, new Date().toISOString());
  }

  findAuditLogs(subscriptionId: string): AuditEventRecord[] {
    return this.db
      .prepare(`SELECT * FROM subscription_events WHERE subscription_id = ? ORDER BY id ASC`)
      .all(subscriptionId) as AuditEventRecord[];
  }

  close(): void {
    this.db.close();
  }
}