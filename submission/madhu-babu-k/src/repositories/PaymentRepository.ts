import type { Database } from 'better-sqlite3';

export interface Payment {
  id: string;
  invoiceId: string;
  providerChargeId: string | null;
  amount: number;
  status: 'succeeded' | 'failed' | 'refunded';
  failureReason: string | null;
  createdAt: string;
}

export class PaymentRepository {
  constructor(private readonly db: Database) {}

  /** The succeeded payment for this invoice with this provider charge id, if any. */
  findSucceeded(invoiceId: string, providerChargeId: string): { id: string } | undefined {
    return this.db
      .prepare(`SELECT id FROM payments WHERE invoice_id = ? AND provider_charge_id = ? AND status = 'succeeded'`)
      .get(invoiceId, providerChargeId) as { id: string } | undefined;
  }

  markRefunded(id: string): void {
    this.db.prepare(`UPDATE payments SET status = 'refunded' WHERE id = ?`).run(id);
  }

  insert(p: Payment): void {
    this.db
      .prepare(
        `INSERT INTO payments (id, invoice_id, provider_charge_id, amount, status, failure_reason, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(p.id, p.invoiceId, p.providerChargeId, p.amount, p.status, p.failureReason, p.createdAt);
  }
}
