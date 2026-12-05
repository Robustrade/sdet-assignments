import { createDb } from '../../../src/db/createDb';
import { SEED } from '../../../src/db/seed';

const EXPECTED_TABLES = [
  'customers',
  'invoices',
  'payment_methods',
  'payments',
  'subscription_transitions',
  'subscriptions',
  'webhook_events',
];

function tables(db: ReturnType<typeof createDb>): string[] {
  return (
    db
      .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name")
      .all() as { name: string }[]
  ).map((r) => r.name);
}

function insertSubscription(db: ReturnType<typeof createDb>, id: string, status = 'active') {
  const { customerId, paymentMethodId } = SEED.alice;
  db.prepare(
    `INSERT INTO subscriptions (id, customer_id, plan_id, payment_method_id, status, created_at)
     VALUES (?, ?, 'basic', ?, ?, '2026-01-01T00:00:00.000Z')`,
  ).run(id, customerId, paymentMethodId, status);
}

function insertInvoice(db: ReturnType<typeof createDb>, id: string, subId: string, amount = 999) {
  db.prepare(
    `INSERT INTO invoices (id, subscription_id, amount, currency, status, created_at)
     VALUES (?, ?, ?, 'USD', 'pending', '2026-01-01T00:00:00.000Z')`,
  ).run(id, subId, amount);
}

describe('createDb', () => {
  it('loads every table from schema.sql', () => {
    expect(tables(createDb())).toEqual(EXPECTED_TABLES);
  });

  it('is in-memory and fresh on every call', () => {
    const a = createDb();
    const b = createDb();
    expect(a.memory).toBe(true);
    insertSubscription(a, 'sub_1');
    expect(b.prepare('SELECT COUNT(*) AS n FROM subscriptions').get()).toEqual({ n: 0 });
  });

  it('seeds 2 customers, each with its own payment method', () => {
    const db = createDb();
    const rows = db
      .prepare(
        `SELECT c.id AS customerId, pm.id AS paymentMethodId
         FROM customers c JOIN payment_methods pm ON pm.customer_id = c.id ORDER BY c.id`,
      )
      .all();
    expect(rows).toEqual([SEED.alice, SEED.bob]);
    expect(SEED.alice.paymentMethodId).not.toBe(SEED.bob.paymentMethodId);
  });

  it('can be created without seed data', () => {
    const db = createDb({ seed: false });
    expect(db.prepare('SELECT COUNT(*) AS n FROM customers').get()).toEqual({ n: 0 });
  });
});

describe('schema integrity (STRATEGY.md 6)', () => {
  it('enforces the payment method -> customer foreign key', () => {
    const db = createDb();
    expect(() =>
      db.prepare("INSERT INTO payment_methods (id, customer_id) VALUES ('pm_x', 'cus_missing')").run(),
    ).toThrow(/FOREIGN KEY/);
  });

  it('rejects an unknown subscription status', () => {
    expect(() => insertSubscription(createDb(), 'sub_1', 'paused')).toThrow(/CHECK/);
  });

  it('rejects a non-positive invoice amount', () => {
    const db = createDb();
    insertSubscription(db, 'sub_1');
    expect(() => insertInvoice(db, 'inv_1', 'sub_1', 0)).toThrow(/CHECK/);
  });

  it('rejects an invoice for a missing subscription', () => {
    expect(() => insertInvoice(createDb(), 'inv_1', 'sub_missing')).toThrow(/FOREIGN KEY/);
  });

  it('rejects a duplicate provider_charge_id', () => {
    const db = createDb();
    insertSubscription(db, 'sub_1');
    insertInvoice(db, 'inv_1', 'sub_1');
    const pay = db.prepare(
      `INSERT INTO payments (id, invoice_id, provider_charge_id, amount, status, created_at)
       VALUES (?, 'inv_1', 'ch_1', 999, 'succeeded', '2026-01-01T00:00:00.000Z')`,
    );
    pay.run('pay_1');
    expect(() => pay.run('pay_2')).toThrow(/UNIQUE/);
  });

  it('rejects a duplicate webhook event_id (dedup guard)', () => {
    const db = createDb();
    const evt = db.prepare(
      `INSERT INTO webhook_events (event_id, type, payload, outcome, received_at)
       VALUES ('evt_1', 'payment.succeeded', '{}', 'applied', '2026-01-01T00:00:00.000Z')`,
    );
    evt.run();
    expect(() => evt.run()).toThrow(/UNIQUE|PRIMARY KEY/);
  });

  it('rejects an audit-log row with an unknown status', () => {
    const db = createDb();
    insertSubscription(db, 'sub_1');
    expect(() =>
      db
        .prepare(
          `INSERT INTO subscription_transitions (subscription_id, from_status, to_status, trigger, at)
           VALUES ('sub_1', NULL, 'paused', 'create', '2026-01-01T00:00:00.000Z')`,
        )
        .run(),
    ).toThrow(/CHECK/);
  });
});
