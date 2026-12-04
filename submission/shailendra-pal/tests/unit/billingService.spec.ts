import Database from 'better-sqlite3';

import { createDatabase } from '../../src/database/database';

import {
    PlanType,
    SubscriptionStatus
} from '../../src/models/types';

import {
    SubscriptionService
} from '../../src/services/SubscriptionService';

import {
    BillingService
} from '../../src/services/BillingService';

import {
    MockPaymentProvider
} from '../helpers/MockPaymentProvider';

import {
    PaymentTimeoutError
} from '../../src/providers/PaymentProvider';

describe('Billing Service', () => {

    let db: Database.Database;
    let provider: MockPaymentProvider;
    let subscriptions: SubscriptionService;
    let billing: BillingService;
    let subscriptionId: string;
    let now: Date;

    beforeEach(() => {

        db = createDatabase();

        provider = new MockPaymentProvider();

        now = new Date('2026-01-01T00:00:00Z');

        const clock = () => new Date(now);

        subscriptions = new SubscriptionService(
            db,
            provider,
            clock
        );

        billing = new BillingService(
            db,
            provider,
            clock
        );

        const subscription =
            subscriptions.createSubscription({
                customer_id: 'cust_001',
                plan: PlanType.PRO,
                payment_method_id: 'pm_001',
                trial: true
            });

        subscriptionId = subscription.id;

        // Advance the clock to trial expiry
        now = new Date('2026-01-15T00:00:00Z');

    });

    afterEach(() => {
        db.close();
    });

    test('should activate subscription after successful payment', async () => {

        await billing.billSubscription(subscriptionId);

        const subscription =
            subscriptions.getSubscription(subscriptionId);

        expect(subscription.status)
            .toBe(SubscriptionStatus.ACTIVE);

        expect(subscription.failed_attempts).toBe(0);

        expect(subscription.next_billing_date)
            .toBe('2026-02-15T00:00:00.000Z');

        expect(billing.getInvoices(subscriptionId))
            .toHaveLength(1);

        expect(billing.getInvoices(subscriptionId)[0])
            .toMatchObject({
                amount: 4900,
                currency: 'USD',
                status: 'paid'
            });

        expect(billing.getPayments(subscriptionId)[0])
            .toMatchObject({
                amount: 4900,
                status: 'succeeded'
            });

        expect(provider.getSuccessfulChargeCount())
            .toBe(1);

    });

    test('should move subscription to past due after payment failure', async () => {

        provider.setNextOutcome('failed');

        await billing.billSubscription(subscriptionId);

        const subscription =
            subscriptions.getSubscription(subscriptionId);

        expect(subscription.status)
            .toBe(SubscriptionStatus.PAST_DUE);

        expect(subscription.failed_attempts).toBe(1);

        expect(billing.getInvoices(subscriptionId)[0].status)
            .toBe('open');

        expect(billing.getPayments(subscriptionId)[0].status)
            .toBe('failed');

    });

    test('should activate subscription after successful retry', async () => {

        provider.setNextOutcome('failed');

        await billing.billSubscription(subscriptionId);

        provider.setNextOutcome('succeeded');

        await billing.retryPayment(subscriptionId);

        expect(
            subscriptions.getSubscription(subscriptionId)
        ).toMatchObject({
            status: SubscriptionStatus.ACTIVE,
            failed_attempts: 0
        });

        expect(billing.getInvoices(subscriptionId))
            .toHaveLength(1);

        expect(billing.getPayments(subscriptionId))
            .toHaveLength(2);

        expect(provider.getSuccessfulChargeCount())
            .toBe(1);

    });

    test('should cancel subscription after three failed attempts', async () => {

        provider.setNextOutcome('failed');
        await billing.billSubscription(subscriptionId);

        provider.setNextOutcome('failed');
        await billing.retryPayment(subscriptionId);

        provider.setNextOutcome('failed');
        await billing.retryPayment(subscriptionId);

        expect(
            subscriptions.getSubscription(subscriptionId)
        ).toMatchObject({
            status: SubscriptionStatus.CANCELED,
            failed_attempts: 3,
            next_billing_date: null
        });

        expect(billing.getPayments(subscriptionId))
            .toHaveLength(3);

        expect(billing.getInvoices(subscriptionId)[0].status)
            .toBe('void');

        expect(provider.getSuccessfulChargeCount())
            .toBe(0);

    });

    test('should not generate duplicate invoice or charge', async () => {

        await billing.billSubscription(subscriptionId);

        await billing.billSubscription(subscriptionId);

        expect(billing.getInvoices(subscriptionId))
            .toHaveLength(1);

        expect(billing.getPayments(subscriptionId))
            .toHaveLength(1);

        expect(provider.charge)
            .toHaveBeenCalledTimes(1);

    });

    test('should reject billing for canceled subscription', async () => {

        subscriptions.cancelSubscription(subscriptionId);

        await expect(
            billing.billSubscription(subscriptionId)
        ).rejects.toThrow('Subscription is canceled');

        expect(provider.charge).not.toHaveBeenCalled();

    });

    test('should not charge before trial expiry', async () => {

        now = new Date('2026-01-10T00:00:00Z');

        await billing.billSubscription(subscriptionId);

        expect(provider.charge).not.toHaveBeenCalled();

        expect(billing.getInvoices(subscriptionId))
            .toHaveLength(0);

    });

    test('should process the next monthly renewal', async () => {

        await billing.billSubscription(subscriptionId);

        now = new Date('2026-02-15T00:00:00Z');

        await billing.billSubscription(subscriptionId);

        expect(billing.getInvoices(subscriptionId))
            .toHaveLength(2);

        expect(billing.getPayments(subscriptionId))
            .toHaveLength(2);

        expect(provider.getSuccessfulChargeCount())
            .toBe(2);

        expect(
            subscriptions.getSubscription(subscriptionId)
                .next_billing_date
        ).toBe('2026-03-15T00:00:00.000Z');

    });

    test('should move active subscription to past due on renewal failure', async () => {

        await billing.billSubscription(subscriptionId);

        now = new Date('2026-02-15T00:00:00Z');

        provider.setNextOutcome('failed');

        await billing.billSubscription(subscriptionId);

        expect(
            subscriptions.getSubscription(subscriptionId).status
        ).toBe(SubscriptionStatus.PAST_DUE);

    });

    test('should preserve pending payment after timeout', async () => {

        provider.setNextOutcome('timeout');

        await expect(
            billing.billSubscription(subscriptionId)
        ).rejects.toThrow(PaymentTimeoutError);

        expect(billing.getPayments(subscriptionId)[0].status)
            .toBe('pending');

        expect(
            subscriptions.getSubscription(subscriptionId).status
        ).toBe(SubscriptionStatus.TRIALING);

        expect(provider.getSuccessfulChargeCount())
            .toBe(0);

    });

    test('should recover safely after timeout before charge', async () => {

        provider.setNextOutcome('timeout');

        await expect(
            billing.billSubscription(subscriptionId)
        ).rejects.toThrow(PaymentTimeoutError);

        await billing.retryPayment(subscriptionId);

        expect(billing.getPayments(subscriptionId))
            .toHaveLength(1);

        expect(billing.getPayments(subscriptionId)[0].status)
            .toBe('succeeded');

        expect(provider.getSuccessfulChargeCount())
            .toBe(1);

    });

    test('should recover payment processed before timeout without duplicate charge', async () => {

        provider.setNextOutcome('timeout_after_charge');

        await expect(
            billing.billSubscription(subscriptionId)
        ).rejects.toThrow(PaymentTimeoutError);

        expect(provider.getSuccessfulChargeCount())
            .toBe(1);

        await billing.retryPayment(subscriptionId);

        expect(provider.getSuccessfulChargeCount())
            .toBe(1);

        expect(provider.charge)
            .toHaveBeenCalledTimes(1);

        expect(billing.getPayments(subscriptionId))
            .toHaveLength(1);

        expect(
            subscriptions.getSubscription(subscriptionId).status
        ).toBe(SubscriptionStatus.ACTIVE);

    });

    test('should rollback database changes after partial failure and recover safely', async () => {

        // Inject a real database failure
        db.exec(`
            CREATE TRIGGER simulate_invoice_failure
            BEFORE UPDATE OF status ON invoices
            WHEN NEW.status = 'paid'
            BEGIN
                SELECT RAISE(ABORT, 'Simulated database failure');
            END;
        `);

        await expect(
            billing.billSubscription(subscriptionId)
        ).rejects.toThrow('Simulated database failure');

        // External payment has already succeeded
        expect(provider.getSuccessfulChargeCount())
            .toBe(1);

        // Local transaction must be rolled back
        expect(billing.getPayments(subscriptionId)[0].status)
            .toBe('pending');

        expect(billing.getInvoices(subscriptionId)[0].status)
            .toBe('open');

        expect(
            subscriptions.getSubscription(subscriptionId).status
        ).toBe(SubscriptionStatus.TRIALING);

        // Remove failure and recover
        db.exec('DROP TRIGGER simulate_invoice_failure');

        await billing.retryPayment(subscriptionId);

        expect(provider.getSuccessfulChargeCount())
            .toBe(1);

        expect(billing.getPayments(subscriptionId)[0].status)
            .toBe('succeeded');

        expect(billing.getInvoices(subscriptionId)[0].status)
            .toBe('paid');

        expect(
            subscriptions.getSubscription(subscriptionId).status
        ).toBe(SubscriptionStatus.ACTIVE);

    });

    test('should prevent concurrent duplicate billing', async () => {

        await Promise.all([
            billing.billSubscription(subscriptionId),
            billing.billSubscription(subscriptionId)
        ]);

        expect(billing.getInvoices(subscriptionId))
            .toHaveLength(1);

        expect(billing.getPayments(subscriptionId))
            .toHaveLength(1);

        expect(provider.getSuccessfulChargeCount())
            .toBe(1);

        expect(provider.charge)
            .toHaveBeenCalledTimes(1);

    });

    test('should reject retry when no pending or failed payment exists', async () => {

        await expect(
            billing.retryPayment(subscriptionId)
        ).rejects.toThrow('No payment available for retry');

        expect(provider.charge).not.toHaveBeenCalled();

    });

    test('should support immediate billing without a trial', async () => {

        const subscription =
            await subscriptions.createPaidSubscription({
                customer_id: 'cust_002',
                plan: PlanType.BASIC,
                payment_method_id: 'pm_002',
                trial: false
            });

        expect(subscription.status)
            .toBe(SubscriptionStatus.ACTIVE);

        expect(subscription.trial_end).toBeNull();

        expect(billing.getInvoices(subscription.id)[0])
            .toMatchObject({
                amount: 1900,
                status: 'paid'
            });

    });

});
