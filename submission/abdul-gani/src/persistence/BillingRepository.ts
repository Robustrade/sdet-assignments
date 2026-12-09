import type { Db } from './schema';
import type { InvoiceRow, NotificationKind, PaymentRow } from './rows';

/** Repository for invoices, payments and the notification outbox. */
export class BillingRepository {
  constructor(private readonly db: Db) {}

  insertInvoice(invoice: Omit<InvoiceRow, 'status' | 'paid_at'>): InvoiceRow {
    this.db
      .prepare(
        `INSERT INTO invoices (id, subscription_id, kind, amount, currency, status, period_start, period_end, created_at)
         VALUES (@id, @subscription_id, @kind, @amount, @currency, 'open', @period_start, @period_end, @created_at)`,
      )
      .run(invoice);
    return this.getInvoice(invoice.id);
  }

  findInvoice(id: string): InvoiceRow | undefined {
    return this.db.prepare('SELECT * FROM invoices WHERE id = ?').get(id) as InvoiceRow | undefined;
  }

  getInvoice(id: string): InvoiceRow {
    const row = this.findInvoice(id);
    if (!row) throw new Error(`Invoice ${id} not found`);
    return row;
  }

  findOpenInvoice(subscriptionId: string): InvoiceRow | undefined {
    return this.db
      .prepare(`SELECT * FROM invoices WHERE subscription_id = ? AND status = 'open'`)
      .get(subscriptionId) as InvoiceRow | undefined;
  }

  markInvoice(id: string, status: 'paid' | 'void', at: Date): void {
    this.db
      .prepare(`UPDATE invoices SET status = ?, paid_at = ? WHERE id = ? AND status = 'open'`)
      .run(status, status === 'paid' ? at.toISOString() : null, id);
  }

  insertPayment(payment: Omit<PaymentRow, 'status' | 'failure_reason' | 'provider_payment_id' | 'refunded_at' | 'updated_at'>): PaymentRow {
    this.db
      .prepare(
        `INSERT INTO payments (id, invoice_id, subscription_id, attempt_no, amount, currency, status, created_at, updated_at)
         VALUES (@id, @invoice_id, @subscription_id, @attempt_no, @amount, @currency, 'pending', @created_at, @created_at)`,
      )
      .run(payment);
    return this.getPayment(payment.id);
  }

  getPayment(id: string): PaymentRow {
    const row = this.db.prepare('SELECT * FROM payments WHERE id = ?').get(id) as PaymentRow | undefined;
    if (!row) throw new Error(`Payment ${id} not found`);
    return row;
  }

  paymentsForInvoice(invoiceId: string): PaymentRow[] {
    return this.db
      .prepare('SELECT * FROM payments WHERE invoice_id = ? ORDER BY attempt_no')
      .all(invoiceId) as PaymentRow[];
  }

  findPendingPayment(invoiceId: string): PaymentRow | undefined {
    return this.db
      .prepare(`SELECT * FROM payments WHERE invoice_id = ? AND status = 'pending'`)
      .get(invoiceId) as PaymentRow | undefined;
  }

  /** Only a pending payment can be settled; returns false when it was already final. */
  settlePayment(
    id: string,
    result: { status: 'succeeded'; providerPaymentId: string | null } | { status: 'failed'; reason: string },
    at: Date,
  ): boolean {
    const info =
      result.status === 'succeeded'
        ? this.db
            .prepare(
              `UPDATE payments SET status = 'succeeded', provider_payment_id = ?, updated_at = ? WHERE id = ? AND status = 'pending'`,
            )
            .run(result.providerPaymentId, at.toISOString(), id)
        : this.db
            .prepare(
              `UPDATE payments SET status = 'failed', failure_reason = ?, updated_at = ? WHERE id = ? AND status = 'pending'`,
            )
            .run(result.reason, at.toISOString(), id);
    return info.changes === 1;
  }

  markRefunded(paymentId: string, at: Date): boolean {
    const info = this.db
      .prepare(
        `UPDATE payments SET refunded_at = ?, updated_at = ? WHERE id = ? AND status = 'succeeded' AND refunded_at IS NULL`,
      )
      .run(at.toISOString(), at.toISOString(), paymentId);
    return info.changes === 1;
  }

  succeededPayment(invoiceId: string): PaymentRow | undefined {
    return this.db
      .prepare(`SELECT * FROM payments WHERE invoice_id = ? AND status = 'succeeded'`)
      .get(invoiceId) as PaymentRow | undefined;
  }

  notify(subscriptionId: string, kind: NotificationKind, reference: string, at: Date): void {
    this.db
      .prepare('INSERT INTO notifications (subscription_id, kind, reference, created_at) VALUES (?, ?, ?, ?)')
      .run(subscriptionId, kind, reference, at.toISOString());
  }
}
