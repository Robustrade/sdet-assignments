
import type { Database } from 'sql.js';

export function initializeSchema(db: Database): void {

    db.run(`
        CREATE TABLE IF NOT EXISTS subscriptions (
            id TEXT PRIMARY KEY,
            customer_id TEXT NOT NULL,
            plan TEXT NOT NULL CHECK (plan IN ('basic', 'pro')),
            payment_method_id TEXT NOT NULL,
            status TEXT NOT NULL CHECK (
                status IN ('trialing', 'active', 'past_due', 'canceled')
            ),
            created_at TEXT NOT NULL,
            updated_at TEXT NOT NULL
        );

        CREATE TABLE IF NOT EXISTS invoices (
            id TEXT PRIMARY KEY,
            subscription_id TEXT NOT NULL,
            amount INTEGER NOT NULL,
            currency TEXT NOT NULL,
            status TEXT NOT NULL CHECK (
                status IN ('pending', 'paid', 'failed', 'refunded')
            ),
            created_at TEXT NOT NULL,
            paid_at TEXT,
            FOREIGN KEY (subscription_id)
                REFERENCES subscriptions(id)
        );

        CREATE TABLE IF NOT EXISTS webhook_events (
            event_id TEXT PRIMARY KEY,
            type TEXT NOT NULL,
            subscription_id TEXT NOT NULL,
            invoice_id TEXT NOT NULL,
            amount INTEGER NOT NULL,
            currency TEXT NOT NULL,
            processing_status TEXT NOT NULL CHECK (
                processing_status IN ('received', 'processed', 'ignored', 'failed')
            ),
            delivery_count INTEGER NOT NULL DEFAULT 1,
            processed_at TEXT
        );

        CREATE INDEX IF NOT EXISTS idx_invoices_subscription
        ON invoices(subscription_id);

        CREATE INDEX IF NOT EXISTS idx_webhook_events_subscription
        ON webhook_events(subscription_id);
    `);

    db.run('PRAGMA foreign_keys = ON;');
}
