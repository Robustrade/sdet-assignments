import Database from 'better-sqlite3';

export function createDatabase(
    filename: string = ':memory:'
): Database.Database {

    const db = new Database(filename);

    // Enable foreign key validation
    db.pragma('foreign_keys = ON');

    db.exec(`
        CREATE TABLE IF NOT EXISTS subscriptions (
            id TEXT PRIMARY KEY NOT NULL,
            customer_id TEXT NOT NULL,
            plan TEXT NOT NULL
                CHECK (plan IN ('basic', 'pro')),
            status TEXT NOT NULL
                CHECK (status IN (
                    'trialing',
                    'active',
                    'past_due',
                    'canceled'
                )),
            payment_method_id TEXT NOT NULL,
            trial_end TEXT,
            next_billing_date TEXT,
            failed_attempts INTEGER NOT NULL DEFAULT 0
                CHECK (failed_attempts >= 0),
            created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
            updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
        );

        CREATE TABLE IF NOT EXISTS invoices (
            id TEXT PRIMARY KEY NOT NULL,
            subscription_id TEXT NOT NULL,
            amount INTEGER NOT NULL CHECK (amount >= 0),
            currency TEXT NOT NULL DEFAULT 'USD',
            status TEXT NOT NULL
                CHECK (status IN ('open', 'paid', 'void')),
            created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,

            FOREIGN KEY (subscription_id)
                REFERENCES subscriptions(id)
        );

        CREATE TABLE IF NOT EXISTS payments (
            id TEXT PRIMARY KEY NOT NULL,
            invoice_id TEXT NOT NULL,
            provider_reference TEXT UNIQUE,
            idempotency_key TEXT NOT NULL UNIQUE,
            amount INTEGER NOT NULL CHECK (amount >= 0),
            currency TEXT NOT NULL DEFAULT 'USD',
            status TEXT NOT NULL
                CHECK (status IN (
                    'pending',
                    'succeeded',
                    'failed',
                    'refunded'
                )),
            created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,

            FOREIGN KEY (invoice_id)
                REFERENCES invoices(id)
        );

        CREATE UNIQUE INDEX IF NOT EXISTS
            one_successful_payment_per_invoice
        ON payments(invoice_id)
        WHERE status IN ('succeeded', 'refunded');

        CREATE TABLE IF NOT EXISTS webhook_events (
            event_id TEXT PRIMARY KEY NOT NULL,
            subscription_id TEXT NOT NULL,
            event_type TEXT NOT NULL,
            processing_status TEXT NOT NULL,
            processed_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,

            FOREIGN KEY (subscription_id)
                REFERENCES subscriptions(id)
        );

        CREATE TABLE IF NOT EXISTS delivery_audit (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            event_id TEXT,
            outcome TEXT NOT NULL,
            received_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
        );

        CREATE UNIQUE INDEX IF NOT EXISTS
    one_open_invoice_per_subscription
ON invoices(subscription_id)
WHERE status = 'open';

CREATE UNIQUE INDEX IF NOT EXISTS
    one_pending_payment_per_invoice
ON payments(invoice_id)
WHERE status = 'pending';

    `);

    return db;
}
