import { describe, expect, it } from 'vitest';
import { createDatabase } from '../../src/persistence/database';
import { EXPECTED_TABLES } from '../../src/persistence/schema';

describe('schema', () => {
  const db = createDatabase();
  const tables = db.prepare(`SELECT name FROM sqlite_master WHERE type = 'table'`).all().map((r: any) => r.name);

  it.each(EXPECTED_TABLES)('has table %s', (table) => {
    expect(tables).toContain(table);
  });

  it('enforces foreign keys', () => {
    expect(db.prepare('PRAGMA foreign_keys').get()).toEqual({ foreign_keys: 1 });
  });

  it('rejects an unknown subscription status at the DB level', () => {
    db.exec(`INSERT INTO customers VALUES ('c1', 'x'); INSERT INTO payment_methods VALUES ('pm1', 'c1');`);
    expect(() =>
      db.exec(`INSERT INTO subscriptions (id, customer_id, plan, payment_method_id, status, created_at, updated_at)
               VALUES ('s1', 'c1', 'pro', 'pm1', 'paused', 'now', 'now')`),
    ).toThrow(/CHECK constraint/);
  });

  it('webhook event_id is unique', () => {
    const insert = `INSERT INTO webhook_events (event_id, type, outcome, first_received_at, last_received_at)
                    VALUES ('evt_1', 'payment.succeeded', 'applied', 'now', 'now')`;
    db.exec(insert);
    expect(() => db.exec(insert)).toThrow(/UNIQUE/);
  });
});
