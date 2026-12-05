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

    public assertLifecycleInvariants(): void {

        // Every active subscription must have
        // a recorded successful payment history.

        const activeWithoutPayment = this.db.prepare(`
        SELECT s.id
        FROM subscriptions s
        WHERE s.status = 'active'
        AND NOT EXISTS (
            SELECT 1
            FROM invoices i
            JOIN payments p
                ON p.invoice_id = i.id
            WHERE i.subscription_id = s.id
            AND p.status IN ('succeeded', 'refunded')
        )
    `).all();

        expect(activeWithoutPayment).toHaveLength(0);

        // Canceled subscriptions cannot have
        // a future billing date.

        const canceledWithBillingDate = this.db.prepare(`
        SELECT id
        FROM subscriptions
        WHERE status = 'canceled'
        AND next_billing_date IS NOT NULL
    `).all();

        expect(canceledWithBillingDate).toHaveLength(0);

        // Active subscriptions should have
        // a scheduled billing date.

        const activeWithoutBillingDate = this.db.prepare(`
        SELECT id
        FROM subscriptions
        WHERE status = 'active'
        AND next_billing_date IS NULL
    `).all();

        expect(activeWithoutBillingDate).toHaveLength(0);

        // Successful recovery resets failed attempts.

        const activeWithFailedAttempts = this.db.prepare(`
        SELECT id
        FROM subscriptions
        WHERE status = 'active'
        AND failed_attempts != 0
    `).all();

        expect(activeWithFailedAttempts).toHaveLength(0);

        this.assertNoOrphanRecords();

    }

    public assertFinancialInvariants(): void {

        // One successful charge per invoice.

        const duplicatePayments = this.db.prepare(`
        SELECT invoice_id, COUNT(*) AS count
        FROM payments
        WHERE status IN ('succeeded', 'refunded')
        GROUP BY invoice_id
        HAVING COUNT(*) > 1
    `).all();

        expect(duplicatePayments).toHaveLength(0);

        // Payment amount and currency must match
        // the associated invoice.

        const mismatchedPayments = this.db.prepare(`
        SELECT p.id
        FROM payments p
        JOIN invoices i
            ON p.invoice_id = i.id
        WHERE p.amount != i.amount
        OR p.currency != i.currency
    `).all();

        expect(mismatchedPayments).toHaveLength(0);

        // Every paid invoice must have a recorded
        // successful or subsequently refunded payment.

        const paidWithoutPayment = this.db.prepare(`
        SELECT i.id
        FROM invoices i
        WHERE i.status = 'paid'
        AND NOT EXISTS (
            SELECT 1
            FROM payments p
            WHERE p.invoice_id = i.id
            AND p.status IN ('succeeded', 'refunded')
        )
    `).all();

        expect(paidWithoutPayment).toHaveLength(0);

        // Every successful or refunded payment
        // must belong to a paid invoice.

        const successfulWithoutPaidInvoice = this.db.prepare(`
        SELECT p.id
        FROM payments p
        JOIN invoices i
            ON p.invoice_id = i.id
        WHERE p.status IN ('succeeded', 'refunded')
        AND i.status != 'paid'
    `).all();

        expect(successfulWithoutPaidInvoice)
            .toHaveLength(0);

        // Finalized payments require provider references.

        const missingProviderReference = this.db.prepare(`
        SELECT id
        FROM payments
        WHERE status IN (
            'succeeded',
            'failed',
            'refunded'
        )
        AND (
            provider_reference IS NULL
            OR TRIM(provider_reference) = ''
        )
    `).all();

        expect(missingProviderReference)
            .toHaveLength(0);

        this.assertNoOrphanRecords();

    }

    public assertAllInvariants(): void {

        this.assertLifecycleInvariants();

        this.assertFinancialInvariants();

    }

}
