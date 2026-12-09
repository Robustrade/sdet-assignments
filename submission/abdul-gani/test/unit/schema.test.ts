import { createDatabase, Db } from '../../src/persistence/schema';

/**
 * Schema / setup validation: the database itself refuses data the business rules forbid,
 * as a last line of defence behind the application code.
 */
describe('Database schema', () => {
  let db: Db;
  const now = '2026-01-01T00:00:00.000Z';

  beforeEach(() => {
    db = createDatabase();
    db.prepare(`INSERT INTO customers (id, email) VALUES ('c1', 'c1@example.com')`).run();
    db.prepare(`INSERT INTO payment_methods (id, customer_id) VALUES ('pm1', 'c1')`).run();
  });
  afterEach(() => db.close());

  const insertSub = (id: string, status: string) =>
    db
      .prepare(
        `INSERT INTO subscriptions (id, customer_id, payment_method_id, plan, status, price_amount, currency, created_at, updated_at)
         VALUES (?, 'c1', 'pm1', 'basic', ?, 999, 'USD', ?, ?)`,
      )
      .run(id, status, now, now);

  const insertInvoice = (id: string, periodStart: string) =>
    db
      .prepare(
        `INSERT INTO invoices (id, subscription_id, kind, amount, currency, status, period_start, period_end, created_at)
         VALUES (?, 's1', 'first', 999, 'USD', 'open', ?, ?, ?)`,
      )
      .run(id, periodStart, periodStart, now);

  const insertEvent = (eventId: string, result: string) =>
    db
      .prepare(`INSERT INTO webhook_events (event_id, type, result, received_at) VALUES (?, 'payment.succeeded', ?, ?)`)
      .run(eventId, result, now);

  it('creates every table the service and the tests rely on', () => {
    const tables = (db.prepare(`SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'`).all() as Array<{ name: string }>)
      .map((t) => t.name)
      .sort();
    expect(tables).toEqual(['audit_log', 'customers', 'invoices', 'notifications', 'payment_methods', 'payments', 'subscriptions', 'webhook_events']);
  });

  it('enforces foreign keys (no subscription for an unknown customer)', () => {
    expect(() =>
      db
        .prepare(
          `INSERT INTO subscriptions (id, customer_id, payment_method_id, plan, status, price_amount, currency, created_at, updated_at)
           VALUES ('s9', 'nobody', 'pm1', 'basic', 'trialing', 999, 'USD', ?, ?)`,
        )
        .run(now, now),
    ).toThrow(/FOREIGN KEY/);
  });

  it('rejects a status the state machine does not know', () => {
    expect(() => insertSub('s1', 'paused')).toThrow(/CHECK/);
  });

  it('allows only one invoice per subscription and billing period', () => {
    insertSub('s1', 'active');
    insertInvoice('i1', now);
    expect(() => insertInvoice('i2', now)).toThrow(/UNIQUE/);
  });

  it('lets an event_id be processed once, while still recording later duplicate deliveries', () => {
    insertEvent('evt_1', 'applied');
    expect(() => insertEvent('evt_1', 'applied')).toThrow(/UNIQUE/);
    expect(() => insertEvent('evt_1', 'duplicate')).not.toThrow();
    expect(() => insertEvent('evt_1', 'duplicate')).not.toThrow();
  });

  it('each createDatabase() call is an isolated, empty database', () => {
    insertSub('s1', 'trialing');
    const other = createDatabase();
    expect(other.prepare('SELECT COUNT(*) AS n FROM subscriptions').get()).toEqual({ n: 0 });
    other.close();
  });
});
