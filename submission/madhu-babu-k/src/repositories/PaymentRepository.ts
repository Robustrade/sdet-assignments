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

  insert(p: Payment): void {
    this.db
      .prepare(
        `INSERT INTO payments (id, invoice_id, provider_charge_id, amount, status, failure_reason, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(p.id, p.invoiceId, p.providerChargeId, p.amount, p.status, p.failureReason, p.createdAt);
  }
}
