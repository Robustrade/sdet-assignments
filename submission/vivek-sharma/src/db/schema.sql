PRAGMA foreign_keys = ON;

CREATE TABLE customers (
  id    TEXT PRIMARY KEY,
  email TEXT NOT NULL
);

CREATE TABLE plans (
  id          TEXT PRIMARY KEY,
  price_cents INTEGER NOT NULL CHECK (price_cents > 0),
  currency    TEXT NOT NULL,
  trial_days  INTEGER NOT NULL CHECK (trial_days >= 0)
);

CREATE TABLE subscriptions (
  id                TEXT PRIMARY KEY,
  customer_id       TEXT NOT NULL REFERENCES customers(id),
  plan_id           TEXT NOT NULL REFERENCES plans(id),
  payment_method_id TEXT NOT NULL,
  status            TEXT NOT NULL CHECK (status IN ('trialing','active','past_due','canceled')),
  trial_ends_at     TEXT,
  created_at        TEXT NOT NULL,
  updated_at        TEXT NOT NULL,
  canceled_at       TEXT
);

CREATE TABLE invoices (
  id              TEXT PRIMARY KEY,
  subscription_id TEXT NOT NULL REFERENCES subscriptions(id),
  amount_cents    INTEGER NOT NULL,
  currency        TEXT NOT NULL,
  status          TEXT NOT NULL CHECK (status IN ('paid','failed','refunded')),
  provider_ref    TEXT,
  created_at      TEXT NOT NULL
);

-- Every received webhook is recorded, including duplicates that were no-op'd.
CREATE TABLE webhook_events (
  id              INTEGER PRIMARY KEY AUTOINCREMENT,
  event_id        TEXT NOT NULL,
  type            TEXT NOT NULL,
  subscription_id TEXT,
  outcome         TEXT NOT NULL CHECK (outcome IN ('processed','duplicate_noop','ignored_invalid_transition')),
  received_at     TEXT NOT NULL
);
-- Idempotency guard: an event_id may be "processed"/"ignored" only once.
CREATE UNIQUE INDEX ux_webhook_events_first_seen
  ON webhook_events(event_id) WHERE outcome != 'duplicate_noop';

-- Audit log: exactly one row per state change.
CREATE TABLE subscription_events (
  id              INTEGER PRIMARY KEY AUTOINCREMENT,
  subscription_id TEXT NOT NULL REFERENCES subscriptions(id),
  from_status     TEXT,
  to_status       TEXT NOT NULL,
  trigger_name    TEXT NOT NULL,
  source          TEXT NOT NULL CHECK (source IN ('api','webhook','system')),
  created_at      TEXT NOT NULL
);
