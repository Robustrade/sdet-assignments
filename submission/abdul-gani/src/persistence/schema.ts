import Database from 'better-sqlite3';

export type Db = Database.Database;

/**
 * Schema for the fixture. Constraints are part of the design, not decoration:
 * - CHECK on status columns: the DB refuses values the state machine doesn't know.
 * - UNIQUE(subscription_id, period_start) on invoices: one invoice per billing period.
 * - Partial UNIQUE index on webhook_events.event_id: an event can be *processed* once;
 *   later deliveries are still recorded, with result = 'duplicate'.
 */
const SCHEMA = `
CREATE TABLE customers (
  id          TEXT PRIMARY KEY,
  email       TEXT NOT NULL
);

CREATE TABLE payment_methods (
  id          TEXT PRIMARY KEY,
  customer_id TEXT NOT NULL REFERENCES customers(id)
);

CREATE TABLE subscriptions (
  id                   TEXT PRIMARY KEY,
  customer_id          TEXT NOT NULL REFERENCES customers(id),
  payment_method_id    TEXT NOT NULL REFERENCES payment_methods(id),
  plan                 TEXT NOT NULL,
  status               TEXT NOT NULL CHECK (status IN ('trialing','active','past_due','canceled')),
  price_amount         INTEGER NOT NULL CHECK (price_amount > 0),
  currency             TEXT NOT NULL,
  trial_ends_at        TEXT,
  current_period_start TEXT,
  current_period_end   TEXT,
  next_charge_at       TEXT,
  failed_attempts      INTEGER NOT NULL DEFAULT 0,
  canceled_at          TEXT,
  created_at           TEXT NOT NULL,
  updated_at           TEXT NOT NULL
);

CREATE TABLE invoices (
  id              TEXT PRIMARY KEY,
  subscription_id TEXT NOT NULL REFERENCES subscriptions(id),
  kind            TEXT NOT NULL CHECK (kind IN ('first','renewal')),
  amount          INTEGER NOT NULL CHECK (amount > 0),
  currency        TEXT NOT NULL,
  status          TEXT NOT NULL CHECK (status IN ('open','paid','void')),
  period_start    TEXT NOT NULL,
  period_end      TEXT NOT NULL,
  created_at      TEXT NOT NULL,
  paid_at         TEXT,
  UNIQUE (subscription_id, period_start)
);

CREATE TABLE payments (
  id                  TEXT PRIMARY KEY,
  invoice_id          TEXT NOT NULL REFERENCES invoices(id),
  subscription_id     TEXT NOT NULL REFERENCES subscriptions(id),
  attempt_no          INTEGER NOT NULL,
  amount              INTEGER NOT NULL,
  currency            TEXT NOT NULL,
  status              TEXT NOT NULL CHECK (status IN ('pending','succeeded','failed')),
  failure_reason      TEXT,
  provider_payment_id TEXT,
  refunded_at         TEXT,
  created_at          TEXT NOT NULL,
  updated_at          TEXT NOT NULL,
  UNIQUE (invoice_id, attempt_no)
);

CREATE TABLE webhook_events (
  id              INTEGER PRIMARY KEY AUTOINCREMENT,
  event_id        TEXT NOT NULL,
  type            TEXT NOT NULL,
  subscription_id TEXT,
  invoice_id      TEXT,
  amount          INTEGER,
  currency        TEXT,
  result          TEXT NOT NULL CHECK (result IN ('processing','applied','duplicate','stale','ignored','rejected')),
  detail          TEXT,
  received_at     TEXT NOT NULL
);
CREATE UNIQUE INDEX ux_webhook_events_processed ON webhook_events(event_id) WHERE result <> 'duplicate';

CREATE TABLE audit_log (
  id              INTEGER PRIMARY KEY AUTOINCREMENT,
  subscription_id TEXT NOT NULL REFERENCES subscriptions(id),
  from_status     TEXT,
  to_status       TEXT NOT NULL,
  event           TEXT NOT NULL,
  source          TEXT NOT NULL CHECK (source IN ('api','billing','webhook')),
  reference       TEXT,
  created_at      TEXT NOT NULL
);

CREATE TABLE notifications (
  id              INTEGER PRIMARY KEY AUTOINCREMENT,
  subscription_id TEXT NOT NULL REFERENCES subscriptions(id),
  kind            TEXT NOT NULL CHECK (kind IN ('payment_receipt','payment_failed','refund_issued','subscription_canceled')),
  reference       TEXT NOT NULL,
  created_at      TEXT NOT NULL
);
`;

/** A fresh, isolated in-memory database with the schema applied. */
export function createDatabase(): Db {
  const db = new Database(':memory:');
  db.pragma('foreign_keys = ON');
  db.exec(SCHEMA);
  return db;
}
