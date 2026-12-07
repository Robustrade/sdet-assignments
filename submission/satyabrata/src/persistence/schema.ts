/**
 * Schema for the fixture. Constraints here are a second line of defence behind the domain
 * logic (CHECKs on status enums, UNIQUE invoice per billing period, UNIQUE idempotency keys,
 * PK on webhook event_id, UNIQUE notification dedupe keys) — tests assert the behaviour, the
 * schema makes some violations impossible to persist even if the logic regressed.
 */
export const SCHEMA_SQL = `
CREATE TABLE customers (
  id          TEXT PRIMARY KEY,
  name        TEXT NOT NULL,
  created_at  TEXT NOT NULL
);

CREATE TABLE payment_methods (
  id           TEXT PRIMARY KEY,
  customer_id  TEXT NOT NULL REFERENCES customers(id),
  status       TEXT NOT NULL CHECK (status IN ('valid', 'expired'))
);

CREATE TABLE subscriptions (
  id                    TEXT PRIMARY KEY,
  customer_id           TEXT NOT NULL REFERENCES customers(id),
  payment_method_id     TEXT NOT NULL REFERENCES payment_methods(id),
  plan                  TEXT NOT NULL,
  status                TEXT NOT NULL CHECK (status IN ('trialing', 'active', 'past_due', 'canceled')),
  trial_end             TEXT NOT NULL,
  current_period_start  TEXT NOT NULL,
  current_period_end    TEXT NOT NULL,
  retry_count           INTEGER NOT NULL DEFAULT 0,
  next_retry_at         TEXT,
  canceled_at           TEXT,
  created_at            TEXT NOT NULL,
  updated_at            TEXT NOT NULL
);

CREATE TABLE invoices (
  id               TEXT PRIMARY KEY,
  subscription_id  TEXT NOT NULL REFERENCES subscriptions(id),
  kind             TEXT NOT NULL CHECK (kind IN ('initial', 'renewal')),
  amount           INTEGER NOT NULL CHECK (amount > 0),
  currency         TEXT NOT NULL,
  status           TEXT NOT NULL CHECK (status IN ('pending', 'failed', 'paid', 'void', 'refunded')),
  period_start     TEXT NOT NULL,
  period_end       TEXT NOT NULL,
  created_at       TEXT NOT NULL,
  updated_at       TEXT NOT NULL,
  UNIQUE (subscription_id, period_start)
);

CREATE TABLE payment_attempts (
  id                  TEXT PRIMARY KEY,
  invoice_id          TEXT NOT NULL REFERENCES invoices(id),
  subscription_id     TEXT NOT NULL REFERENCES subscriptions(id),
  attempt_no          INTEGER NOT NULL,
  idempotency_key     TEXT NOT NULL UNIQUE,
  amount              INTEGER NOT NULL,
  currency            TEXT NOT NULL,
  outcome             TEXT NOT NULL CHECK (outcome IN ('pending', 'succeeded', 'declined', 'timeout')),
  provider_calls      INTEGER NOT NULL DEFAULT 0,
  provider_charge_id  TEXT,
  failure_reason      TEXT,
  settled_by          TEXT,
  created_at          TEXT NOT NULL,
  updated_at          TEXT NOT NULL,
  UNIQUE (invoice_id, attempt_no)
);

CREATE TABLE webhook_events (
  event_id           TEXT PRIMARY KEY,
  type               TEXT NOT NULL,
  subscription_id    TEXT,
  invoice_id         TEXT,
  result             TEXT NOT NULL CHECK (result IN ('processed', 'ignored')),
  reason             TEXT,
  received_count     INTEGER NOT NULL DEFAULT 1,
  first_received_at  TEXT NOT NULL,
  last_received_at   TEXT NOT NULL
);

CREATE TABLE audit_events (
  seq              INTEGER PRIMARY KEY AUTOINCREMENT,
  subscription_id  TEXT NOT NULL REFERENCES subscriptions(id),
  event            TEXT NOT NULL,
  from_status      TEXT,
  to_status        TEXT NOT NULL,
  cause_type       TEXT NOT NULL CHECK (cause_type IN ('api', 'scheduler', 'webhook', 'billing')),
  cause_ref        TEXT,
  at               TEXT NOT NULL
);

CREATE TABLE notifications (
  id               INTEGER PRIMARY KEY AUTOINCREMENT,
  subscription_id  TEXT NOT NULL REFERENCES subscriptions(id),
  kind             TEXT NOT NULL,
  dedupe_key       TEXT NOT NULL UNIQUE,
  created_at       TEXT NOT NULL
);
`;
