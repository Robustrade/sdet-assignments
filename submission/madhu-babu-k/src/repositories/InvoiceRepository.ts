import type { Database } from 'better-sqlite3';

export type InvoiceStatus = 'pending' | 'paid' | 'failed' | 'refunded';

export interface Invoice {
  id: string;
  subscriptionId: string;
  amount: number;
  currency: 'USD';
  status: InvoiceStatus;
  createdAt: string;
}

const COLS = `id, subscription_id AS subscriptionId, amount, currency, status, created_at AS createdAt`;

export class InvoiceRepository {
  constructor(private readonly db: Database) {}

  insert(inv: Invoice): void {
    this.db
      .prepare(`INSERT INTO invoices (id, subscription_id, amount, currency, status, created_at) VALUES (?, ?, ?, ?, ?, ?)`)
      .run(inv.id, inv.subscriptionId, inv.amount, inv.currency, inv.status, inv.createdAt);
  }

  findById(id: string): Invoice | undefined {
    return this.db.prepare(`SELECT ${COLS} FROM invoices WHERE id = ?`).get(id) as Invoice | undefined;
  }

  setStatus(id: string, status: InvoiceStatus): void {
    this.db.prepare('UPDATE invoices SET status = ? WHERE id = ?').run(status, id);
  }

  latestFor(subscriptionId: string): Invoice | undefined {
    return this.db
      .prepare(`SELECT ${COLS} FROM invoices WHERE subscription_id = ? ORDER BY rowid DESC LIMIT 1`)
      .get(subscriptionId) as Invoice | undefined;
  }
}
