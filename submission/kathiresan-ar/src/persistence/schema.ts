export const SCHEMA_SQL = `
CREATE TABLE customers (
  id   TEXT PRIMARY KEY,
  name TEXT NOT NULL
);

CREATE TABLE payment_methods (
  id          TEXT PRIMARY KEY,
  customer_id TEXT NOT NULL REFERENCES customers(id)
);

CREATE TABLE subscriptions (
  id                TEXT PRIMARY KEY,
  customer_id       TEXT NOT NULL REFERENCES customers(id),
  plan              TEXT NOT NULL,
  payment_method_id TEXT NOT NULL REFERENCES payment_methods(id),
  status            TEXT NOT NULL CHECK (status IN ('trialing', 'active', 'past_due', 'canceled')),
  trial_ends_at     TEXT,
  next_billing_at   TEXT,
  failed_attempts   INTEGER NOT NULL DEFAULT 0,
  canceled_at       TEXT,
  created_at        TEXT NOT NULL,
  updated_at        TEXT NOT NULL
);

CREATE TABLE invoices (
  id                 TEXT PRIMARY KEY,
  subscription_id    TEXT NOT NULL REFERENCES subscriptions(id),
  amount             INTEGER NOT NULL CHECK (amount > 0),
  currency           TEXT NOT NULL,
  status             TEXT NOT NULL CHECK (status IN ('pending', 'paid', 'failed', 'refunded')),
  attempt            INTEGER NOT NULL,
  provider_charge_id TEXT UNIQUE,
  created_at         TEXT NOT NULL,
  updated_at         TEXT NOT NULL
);

CREATE TABLE webhook_events (
  event_id          TEXT PRIMARY KEY,
  type              TEXT NOT NULL,
  subscription_id   TEXT,
  invoice_id        TEXT,
  outcome           TEXT NOT NULL CHECK (outcome IN ('applied', 'ignored')),
  reason            TEXT,
  delivery_count    INTEGER NOT NULL DEFAULT 1,
  first_received_at TEXT NOT NULL,
  last_received_at  TEXT NOT NULL
);

CREATE TABLE audit_log (
  seq             INTEGER PRIMARY KEY AUTOINCREMENT,
  subscription_id TEXT NOT NULL REFERENCES subscriptions(id),
  from_status     TEXT,
  to_status       TEXT NOT NULL,
  cause           TEXT NOT NULL,
  source          TEXT NOT NULL,
  reference       TEXT,
  created_at      TEXT NOT NULL
);
`;

export const EXPECTED_TABLES = [
  'customers',
  'payment_methods',
  'subscriptions',
  'invoices',
  'webhook_events',
  'audit_log',
] as const;
