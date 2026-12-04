import Database from 'better-sqlite3';

import {
    Invoice,
    Payment,
    PaymentStatus,
    InvoiceStatus
} from '../models/types';

export class BillingRepository {

    constructor(
        private readonly db: Database.Database
    ) { }

    public createInvoice(invoice: Invoice): Invoice {

        this.db.prepare(`
            INSERT INTO invoices (
                id, subscription_id, amount,
                currency, status, created_at
            )
            VALUES (
                @id, @subscription_id, @amount,
                @currency, @status, @created_at
            )
        `).run(invoice);

        return invoice;

    }

    public findOpenInvoice(
        subscriptionId: string
    ): Invoice | undefined {

        return this.db.prepare(`
            SELECT * FROM invoices
            WHERE subscription_id = ?
            AND status = 'open'
            ORDER BY rowid DESC
            LIMIT 1
        `).get(subscriptionId) as Invoice | undefined;

    }

    public getInvoices(subscriptionId: string): Invoice[] {

        return this.db.prepare(`
            SELECT * FROM invoices
            WHERE subscription_id = ?
            ORDER BY rowid
        `).all(subscriptionId) as Invoice[];

    }

    public updateInvoiceStatus(
        invoiceId: string,
        status: InvoiceStatus
    ): void {

        this.db.prepare(`
            UPDATE invoices
            SET status = ?
            WHERE id = ?
        `).run(status, invoiceId);

    }

    public createPayment(payment: Payment): Payment {

        this.db.prepare(`
            INSERT INTO payments (
                id, invoice_id, provider_reference,
                idempotency_key, amount, currency,
                status, created_at
            )
            VALUES (
                @id, @invoice_id, @provider_reference,
                @idempotency_key, @amount, @currency,
                @status, @created_at
            )
        `).run(payment);

        return payment;

    }

    public getLatestPayment(
        invoiceId: string
    ): Payment | undefined {

        return this.db.prepare(`
            SELECT * FROM payments
            WHERE invoice_id = ?
            ORDER BY rowid DESC
            LIMIT 1
        `).get(invoiceId) as Payment | undefined;

    }

    public getPayment(paymentId: string): Payment | undefined {

        return this.db.prepare(`
            SELECT * FROM payments
            WHERE id = ?
        `).get(paymentId) as Payment | undefined;

    }

    public getPayments(subscriptionId: string): Payment[] {

        return this.db.prepare(`
            SELECT p.*
            FROM payments p
            INNER JOIN invoices i
                ON p.invoice_id = i.id
            WHERE i.subscription_id = ?
            ORDER BY p.rowid
        `).all(subscriptionId) as Payment[];

    }

    public countAttempts(invoiceId: string): number {

        const result = this.db.prepare(`
            SELECT COUNT(*) AS count
            FROM payments
            WHERE invoice_id = ?
        `).get(invoiceId) as { count: number };

        return result.count;

    }

    public updatePayment(
        paymentId: string,
        status: PaymentStatus,
        providerReference: string
    ): void {

        this.db.prepare(`
            UPDATE payments
            SET status = ?,
                provider_reference = ?
            WHERE id = ?
        `).run(
            status,
            providerReference,
            paymentId
        );

    }

}
