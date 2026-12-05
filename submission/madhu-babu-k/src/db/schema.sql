-- STRATEGY.md section 6. Timestamps are ISO-8601 UTC strings; money is integer minor units (A1).

CREATE TABLE customers (
  id    TEXT PRIMARY KEY,
  name  TEXT NOT NULL
);

CREATE TABLE payment_methods (
  id          TEXT PRIMARY KEY,
  customer_id TEXT NOT NULL REFERENCES customers(id)
);

CREATE TABLE subscriptions (
  id                TEXT PRIMARY KEY,
  customer_id       TEXT NOT NULL REFERENCES customers(id),
  plan_id           TEXT NOT NULL CHECK (plan_id IN ('basic', 'pro')),
  payment_method_id TEXT NOT NULL REFERENCES payment_methods(id),
  status            TEXT NOT NULL CHECK (status IN ('trialing', 'active', 'past_due', 'canceled')),
  trial_ends_at     TEXT,
  canceled_at       TEXT,
  last_event_at     TEXT,
  created_at        TEXT NOT NULL
);

CREATE TABLE invoices (
  id              TEXT PRIMARY KEY,
  subscription_id TEXT NOT NULL REFERENCES subscriptions(id),
  amount          INTEGER NOT NULL CHECK (amount > 0),
  currency        TEXT NOT NULL CHECK (currency = 'USD'),
  status          TEXT NOT NULL CHECK (status IN ('pending', 'paid', 'failed', 'refunded')),
  created_at      TEXT NOT NULL
);

CREATE TABLE payments (
  id                 TEXT PRIMARY KEY,
  invoice_id         TEXT NOT NULL REFERENCES invoices(id),
  provider_charge_id TEXT UNIQUE,
  amount             INTEGER NOT NULL CHECK (amount > 0),
  status             TEXT NOT NULL CHECK (status IN ('succeeded', 'failed', 'refunded')),
  failure_reason     TEXT,
  created_at         TEXT NOT NULL
);

CREATE TABLE webhook_events (
  event_id    TEXT PRIMARY KEY,  -- deduplication guard
  type        TEXT NOT NULL,
  payload     TEXT NOT NULL,
  outcome     TEXT NOT NULL CHECK (outcome IN ('applied', 'stale', 'ignored')),
  received_at TEXT NOT NULL
);

-- Audit log. "from"/"to" are SQL keywords, hence from_status/to_status. NULL from_status = "(new)".
CREATE TABLE subscription_transitions (
  id              INTEGER PRIMARY KEY AUTOINCREMENT,
  subscription_id TEXT NOT NULL REFERENCES subscriptions(id),
  from_status     TEXT CHECK (from_status IN ('trialing', 'active', 'past_due', 'canceled')),
  to_status       TEXT NOT NULL CHECK (to_status IN ('trialing', 'active', 'past_due', 'canceled')),
  trigger         TEXT NOT NULL,
  event_id        TEXT REFERENCES webhook_events(event_id),
  at              TEXT NOT NULL
);
