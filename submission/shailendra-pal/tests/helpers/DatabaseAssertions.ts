import Database from 'better-sqlite3';

import {
    Subscription,
    Invoice,
    Payment
} from '../../src/models/types';

export class DatabaseAssertions {

    constructor(
        private readonly db: Database.Database
    ) { }

    public getSubscription(
        subscriptionId: string
    ): Subscription {

        const subscription = this.db.prepare(`
            SELECT *
            FROM subscriptions
            WHERE id = ?
        `).get(subscriptionId) as Subscription | undefined;

        if (!subscription) {

            throw new Error(
                `Subscription not found: ${subscriptionId}`
            );

        }

        return subscription;

    }

    public getInvoices(
        subscriptionId: string
    ): Invoice[] {

        return this.db.prepare(`
            SELECT *
            FROM invoices
            WHERE subscription_id = ?
            ORDER BY rowid
        `).all(subscriptionId) as Invoice[];

    }

    public getPayments(
        subscriptionId: string
    ): Payment[] {

        return this.db.prepare(`
            SELECT p.*
            FROM payments p
            INNER JOIN invoices i
                ON p.invoice_id = i.id
            WHERE i.subscription_id = ?
            ORDER BY p.rowid
        `).all(subscriptionId) as Payment[];

    }

    public assertSubscriptionMatchesApi(
        apiResponse: Subscription
    ): void {

        const dbRecord = this.getSubscription(
            apiResponse.id
        );

        expect(dbRecord).toEqual(apiResponse);

    }

    public assertSubscriptionStatus(
        subscriptionId: string,
        expectedStatus: string
    ): void {

        const subscription = this.getSubscription(
            subscriptionId
        );

        expect(subscription.status)
            .toBe(expectedStatus);

    }

    public assertFinancialSummary(
        subscriptionId: string,
        expected: {
            invoices: number;
            attempts: number;
            successful: number;
            failed: number;
            totalCharged: number;
            refunded?: number;
            totalRefunded?: number;
        }
    ): void {

        const invoices = this.getInvoices(subscriptionId);

        const payments = this.getPayments(subscriptionId);

        const successful = payments.filter(
            p => p.status === 'succeeded'
        );

        const failed = payments.filter(
            p => p.status === 'failed'
        );

        const refunded = payments.filter(
            p => p.status === 'refunded'
        );

        const totalCharged = [
            ...successful,
            ...refunded
        ].reduce(
            (total, payment) => total + payment.amount,
            0
        );

        const totalRefunded = refunded.reduce(
            (total, payment) => total + payment.amount,
            0
        );

        expect(invoices).toHaveLength(expected.invoices);

        expect(payments).toHaveLength(expected.attempts);

        expect(successful).toHaveLength(expected.successful);

        expect(failed).toHaveLength(expected.failed);

        expect(refunded).toHaveLength(expected.refunded ?? 0);

        expect(totalCharged).toBe(expected.totalCharged);

        expect(totalRefunded).toBe(
            expected.totalRefunded ?? 0
        );

    }

    public assertNoDuplicateSuccessfulPayments(
        subscriptionId: string
    ): void {

        const duplicates = this.db.prepare(`
            SELECT
                p.invoice_id,
                COUNT(*) AS payment_count
            FROM payments p
            JOIN invoices i
                ON p.invoice_id = i.id
            WHERE i.subscription_id = ?
            AND p.status IN ('succeeded', 'refunded')
            GROUP BY p.invoice_id
            HAVING COUNT(*) > 1
        `).all(subscriptionId);

        expect(duplicates).toHaveLength(0);

    }

    public assertNoOrphanRecords(): void {

        const violations = this.db.prepare(`
            PRAGMA foreign_key_check
        `).all();

        expect(violations).toHaveLength(0);

    }

    public getBusinessSnapshot(
        subscriptionId: string
    ) {

        return {
            subscription: this.getSubscription(subscriptionId),
            invoices: this.getInvoices(subscriptionId),
            payments: this.getPayments(subscriptionId)
        };

    }

}
