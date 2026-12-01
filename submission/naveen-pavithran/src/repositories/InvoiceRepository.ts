
import type { Database } from 'sql.js';
import type { Invoice } from '../domain/Invoice';

export class InvoiceRepository {

    constructor(private db: Database) { }

    save(invoice: Invoice): void {

        this.db.run(
            `INSERT INTO invoices (
                id,
                subscription_id,
                amount,
                currency,
                status,
                created_at,
                paid_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?)`,
            [
                invoice.id,
                invoice.subscriptionId,
                invoice.amount,
                invoice.currency,
                invoice.status,
                invoice.createdAt.toISOString(),
                invoice.paidAt?.toISOString() ?? null
            ]
        );
    }

    updateStatus(
        id: string,
        status: Invoice['status'],
        paidAt?: Date
    ): void {
        this.db.run(
            `UPDATE invoices
     SET status = ?, paid_at = ?
     WHERE id = ?`,
            [
                status,
                paidAt?.toISOString() ?? null,
                id
            ]
        );
    }

    findById(id: string): Invoice | null {

        const result = this.db.exec(
            'SELECT * FROM invoices WHERE id = ?',
            [id]
        );

        if (result.length === 0 || result[0].values.length === 0) {
            return null;
        }

        const row = result[0].values[0];

        return {
            id: row[0] as string,
            subscriptionId: row[1] as string,
            amount: row[2] as number,
            currency: row[3] as string,
            status: row[4] as Invoice['status'],
            createdAt: new Date(row[5] as string),
            paidAt: row[6] ? new Date(row[6] as string) : undefined
        };
    }

    findBySubscriptionId(subscriptionId: string): Invoice[] {

        const result = this.db.exec(
            'SELECT * FROM invoices WHERE subscription_id = ?',
            [subscriptionId]
        );

        if (result.length === 0) {
            return [];
        }

        return result[0].values.map((row) => ({
            id: row[0] as string,
            subscriptionId: row[1] as string,
            amount: row[2] as number,
            currency: row[3] as string,
            status: row[4] as Invoice['status'],
            createdAt: new Date(row[5] as string),
            paidAt: row[6] ? new Date(row[6] as string) : undefined
        }));
    }

    count(): number {

        const result = this.db.exec(
            'SELECT COUNT(*) FROM invoices'
        );

        return result[0].values[0][0] as number;
    }
}
