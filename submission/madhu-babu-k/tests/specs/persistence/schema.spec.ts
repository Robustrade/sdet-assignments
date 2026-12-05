import { createDb } from '../../../src/db/createDb';
import { SEED } from '../../../src/db/seed';

const T = '2026-01-01T00:00:00.000Z';

describe('createDb', () => {
  it('builds every table from schema.sql in a fresh in-memory database on each call', () => {
    const a = createDb();
    const b = createDb();
    const tables = a
      .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name")
      .all()
      .map((r) => (r as { name: string }).name);

    expect(tables).toEqual(['customers', 'invoices', 'payment_methods', 'payments', 'subscription_transitions', 'subscriptions', 'webhook_events']);
    expect(a.memory).toBe(true);
    a.exec("DELETE FROM payment_methods WHERE customer_id = 'cus_bob'");
    expect(b.prepare('SELECT COUNT(*) AS n FROM payment_methods').get()).toEqual({ n: 2 });
  });

  it('seeds 2 customers, each with its own payment method', () => {
    const rows = createDb()
      .prepare(
        `SELECT c.id AS customerId, pm.id AS paymentMethodId
         FROM customers c JOIN payment_methods pm ON pm.customer_id = c.id ORDER BY c.id`,
      )
      .all();

    expect(rows).toEqual([SEED.alice, SEED.bob]);
  });
});

describe('schema integrity (STRATEGY.md 6)', () => {
  it('rejects bad foreign keys, statuses and amounts, and duplicate charge or event ids', () => {
    const db = createDb();
    const { customerId, paymentMethodId } = SEED.alice;
    const insertSub = db.prepare(
      `INSERT INTO subscriptions (id, customer_id, plan_id, payment_method_id, status, created_at) VALUES (?, ?, 'basic', ?, ?, '${T}')`,
    );
    const insertInvoice = db.prepare(
      `INSERT INTO invoices (id, subscription_id, amount, currency, status, created_at) VALUES (?, ?, ?, 'USD', 'pending', '${T}')`,
    );
    const insertPayment = db.prepare(
      `INSERT INTO payments (id, invoice_id, provider_charge_id, amount, status, created_at) VALUES (?, 'inv_1', 'ch_1', 999, 'succeeded', '${T}')`,
    );
    const insertEvent = db.prepare(
      `INSERT INTO webhook_events (event_id, type, payload, outcome, received_at) VALUES ('evt_1', 'payment.succeeded', '{}', 'applied', '${T}')`,
    );
    insertSub.run('sub_1', customerId, paymentMethodId, 'active');
    insertInvoice.run('inv_1', 'sub_1', 999);
    insertPayment.run('pay_1');
    insertEvent.run();

    expect(() => db.prepare("INSERT INTO payment_methods (id, customer_id) VALUES ('pm_x', 'cus_missing')").run()).toThrow(/FOREIGN KEY/);
    expect(() => insertSub.run('sub_2', customerId, paymentMethodId, 'paused')).toThrow(/CHECK/);
    expect(() => insertInvoice.run('inv_2', 'sub_1', 0)).toThrow(/CHECK/);
    expect(() => insertPayment.run('pay_2')).toThrow(/UNIQUE/);
    expect(() => insertEvent.run()).toThrow(/UNIQUE|PRIMARY KEY/);
  });
});
