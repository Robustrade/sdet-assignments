import { describe, it, expect } from 'vitest';
import { db } from '../../src/database/database';

describe('Database setup', () => {
  it('should create all required tables', () => {
    const tables = db.prepare(`
      SELECT name
      FROM sqlite_master
      WHERE type = 'table'
    `).all() as { name: string }[];

    const tableNames = tables.map(table => table.name);

    expect(tableNames).toEqual(
      expect.arrayContaining([
        'subscriptions',
        'invoices',
        'payments',
        'webhook_events',
        'audit_events'
      ])
    );
  });
});