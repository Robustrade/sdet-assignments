import BetterSqlite3 from "better-sqlite3";

export class SqliteDatabase {
  readonly connection: BetterSqlite3.Database;

  constructor(filename: string) {
    this.connection = new BetterSqlite3(filename);
    this.connection.pragma("foreign_keys = ON");
    this.connection.exec(`
      CREATE TABLE IF NOT EXISTS customers (
        id TEXT PRIMARY KEY
      );

      CREATE TABLE IF NOT EXISTS subscriptions (
        id TEXT PRIMARY KEY,
        customer_id TEXT NOT NULL REFERENCES customers(id),
        plan_id TEXT NOT NULL,
        payment_method_id TEXT NOT NULL,
        status TEXT NOT NULL CHECK (status IN ('trialing', 'active', 'past_due', 'canceled'))
      );

      CREATE TABLE IF NOT EXISTS invoices (
        id TEXT PRIMARY KEY,
        subscription_id TEXT NOT NULL REFERENCES subscriptions(id),
        amount_minor_units INTEGER NOT NULL CHECK (amount_minor_units >= 0),
        status TEXT NOT NULL CHECK (status IN ('pending', 'failed', 'paid'))
      );

      CREATE TABLE IF NOT EXISTS payments (
        id TEXT PRIMARY KEY,
        invoice_id TEXT NOT NULL REFERENCES invoices(id),
        amount_minor_units INTEGER NOT NULL CHECK (amount_minor_units >= 0),
        outcome TEXT NOT NULL CHECK (outcome IN ('succeeded', 'failed'))
      );

      CREATE TABLE IF NOT EXISTS webhook_events (
        event_id TEXT PRIMARY KEY,
        type TEXT NOT NULL CHECK (type IN ('payment.succeeded', 'payment.failed', 'payment.refunded')),
        subscription_id TEXT NOT NULL REFERENCES subscriptions(id),
        invoice_id TEXT NOT NULL REFERENCES invoices(id),
        amount_minor_units INTEGER NOT NULL CHECK (amount_minor_units >= 0),
        currency TEXT NOT NULL,
        processing_status TEXT NOT NULL CHECK (processing_status IN ('processed', 'ignored')),
        duplicate_count INTEGER NOT NULL DEFAULT 0 CHECK (duplicate_count >= 0),
        created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
      );
    `);
  }

  close(): void {
    this.connection.close();
  }
}
