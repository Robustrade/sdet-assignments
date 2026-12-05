import Database from 'better-sqlite3';

import { createApp } from '../../src/app';

import {
    createDatabase
} from '../../src/database/database';

import {
    PlanType
} from '../../src/models/types';

import {
    SubscriptionBuilder
} from '../builders/SubscriptionBuilder';

import {
    SubscriptionApi
} from '../helpers/SubscriptionApi';

import {
    DatabaseAssertions
} from '../helpers/DatabaseAssertions';

import {
    MockPaymentProvider
} from '../helpers/MockPaymentProvider';

describe('Subscription Plan Change', () => {

    let db: Database.Database;

    let api: SubscriptionApi;

    let database: DatabaseAssertions;

    let provider: MockPaymentProvider;

    let now: Date;

    beforeEach(() => {

        db = createDatabase();

        provider = new MockPaymentProvider();

        now = new Date('2026-01-01T00:00:00Z');

        const secret = 'test-webhook-secret';

        const app = createApp(
            db,
            provider,
            () => new Date(now),
            secret
        );

        api = new SubscriptionApi(app, secret);

        database = new DatabaseAssertions(db);

    });

    afterEach(() => {

        db.close();

    });

    function advanceClock(date: string): void {

        now = new Date(date);

    }

    async function createTrial(
        plan: PlanType = PlanType.BASIC
    ): Promise<string> {

        const response = await api.create(
            new SubscriptionBuilder()
                .withPlan(plan)
                .build()
        ).expect(201);

        return response.body.id;

    }

    async function createActive(
        plan: PlanType = PlanType.BASIC
    ): Promise<string> {

        const id = await createTrial(plan);

        const subscription =
            database.getSubscription(id);

        advanceClock(subscription.trial_end!);

        await api.bill(id).expect(200);

        expect(
            database.getSubscription(id).status
        ).toBe('active');

        return id;

    }

    // PLAN-02.01 and PLAN-02.02

    test.each([
        {
            from: PlanType.BASIC,
            to: PlanType.PRO
        },
        {
            from: PlanType.PRO,
            to: PlanType.BASIC
        }
    ])(
        'should change active subscription from $from to $to without immediate charge',
        async ({ from, to }) => {

            const id = await createActive(from);

            advanceClock('2026-01-20T00:00:00Z');

            const before =
                database.getBusinessSnapshot(id);

            const response = await api.changePlan(
                id,
                to
            ).expect(200);

            expect(response.body.plan).toBe(to);

            expect(response.body.status)
                .toBe('active');

            expect(response.body.next_billing_date)
                .toBe(
                    before.subscription.next_billing_date
                );

            database.assertSubscriptionMatchesApi(
                response.body
            );

            expect(database.getSubscription(id))
                .toEqual({
                    ...before.subscription,
                    plan: to,
                    updated_at: now.toISOString()
                });

            expect(database.getInvoices(id))
                .toEqual(before.invoices);

            expect(database.getPayments(id))
                .toEqual(before.payments);

            expect(provider.charge)
                .toHaveBeenCalledTimes(1);

        }
    );

    // PLAN-02.03 and PLAN-02.04

    test.each([
        {
            from: PlanType.BASIC,
            to: PlanType.PRO,
            originalAmount: 1900,
            renewalAmount: 4900
        },
        {
            from: PlanType.PRO,
            to: PlanType.BASIC,
            originalAmount: 4900,
            renewalAmount: 1900
        }
    ])(
        'should charge correct renewal amount after changing $from to $to',
        async ({
            from,
            to,
            originalAmount,
            renewalAmount
        }) => {

            const id = await createActive(from);

            const originalInvoice =
                database.getInvoices(id)[0];

            const originalPayment =
                database.getPayments(id)[0];

            advanceClock('2026-01-20T00:00:00Z');

            await api.changePlan(id, to)
                .expect(200);

            expect(provider.charge)
                .toHaveBeenCalledTimes(1);

            const nextBillingDate =
                database.getSubscription(id)
                    .next_billing_date!;

            advanceClock(nextBillingDate);

            await api.bill(id).expect(200);

            const invoices =
                database.getInvoices(id);

            const payments =
                database.getPayments(id);

            expect(invoices).toHaveLength(2);

            expect(payments).toHaveLength(2);

            expect(invoices[0])
                .toEqual(originalInvoice);

            expect(payments[0])
                .toEqual(originalPayment);

            expect(invoices[0].amount)
                .toBe(originalAmount);

            expect(invoices[1].amount)
                .toBe(renewalAmount);

            expect(payments[1].amount)
                .toBe(renewalAmount);

            expect(invoices[1].status)
                .toBe('paid');

            expect(payments[1].status)
                .toBe('succeeded');

            expect(provider.charge)
                .toHaveBeenNthCalledWith(
                    2,
                    {
                        customer_id: 'cust_001',
                        subscription_id: id,
                        invoice_id: invoices[1].id,
                        payment_method_id: 'pm_001',
                        amount: renewalAmount,
                        currency: 'USD',
                        idempotency_key:
                            payments[1].idempotency_key
                    }
                );

            database.assertFinancialSummary(id, {
                invoices: 2,
                attempts: 2,
                successful: 2,
                failed: 0,
                totalCharged:
                    originalAmount + renewalAmount
            });

            database.assertNoDuplicateSuccessfulPayments(
                id
            );

            database.assertNoOrphanRecords();

            expect(provider.getSuccessfulChargeCount())
                .toBe(2);

            expect(
                database.getSubscription(id).status
            ).toBe('active');

        }
    );

    // PLAN-02.05

    test('should preserve original trial expiry when changing plan during trial', async () => {

        const id = await createTrial(PlanType.BASIC);

        const before =
            database.getSubscription(id);

        advanceClock('2026-01-04T00:00:00Z');

        const response = await api.changePlan(
            id,
            PlanType.PRO
        ).expect(200);

        expect(response.body.plan)
            .toBe(PlanType.PRO);

        expect(response.body.status)
            .toBe('trialing');

        expect(response.body.trial_end)
            .toBe(before.trial_end);

        expect(response.body.next_billing_date)
            .toBe(before.next_billing_date);

        database.assertSubscriptionMatchesApi(
            response.body
        );

        expect(provider.charge)
            .not.toHaveBeenCalled();

        expect(database.getInvoices(id))
            .toHaveLength(0);

        advanceClock(before.trial_end!);

        await api.bill(id).expect(200);

        expect(
            database.getSubscription(id).status
        ).toBe('active');

        database.assertFinancialSummary(id, {
            invoices: 1,
            attempts: 1,
            successful: 1,
            failed: 0,
            totalCharged: 4900
        });

    });

    // PLAN-02.06

    test('should handle same plan request without changing business state', async () => {

        const id = await createActive();

        const before =
            database.getBusinessSnapshot(id);

        advanceClock('2026-01-20T00:00:00Z');

        await api.changePlan(
            id,
            PlanType.BASIC
        ).expect(200);

        await api.changePlan(
            id,
            PlanType.BASIC
        ).expect(200);

        expect(database.getBusinessSnapshot(id))
            .toEqual(before);

        expect(provider.charge)
            .toHaveBeenCalledTimes(1);

    });

    // PLAN-03.01 and PLAN-03.02

    test.each([
        {
            name: 'invalid plan',
            plan: 'enterprise'
        },
        {
            name: 'missing plan',
            plan: undefined
        }
    ])(
        'should reject $name without side effects',
        async ({ plan }) => {

            const id = await createTrial();

            const before =
                database.getBusinessSnapshot(id);

            const response = await api.changePlan(
                id,
                plan
            ).expect(400);

            expect(response.body.error)
                .toBe('Invalid plan');

            expect(database.getBusinessSnapshot(id))
                .toEqual(before);

            expect(provider.charge)
                .not.toHaveBeenCalled();

        }
    );

    // PLAN-03.03

    test('should reject plan change for unknown subscription', async () => {

        const response = await api.changePlan(
            'unknown_subscription',
            PlanType.PRO
        ).expect(404);

        expect(response.body.error)
            .toBe('Subscription not found');

        expect(provider.charge)
            .not.toHaveBeenCalled();

        const result = db.prepare(`
            SELECT COUNT(*) AS count
            FROM subscriptions
        `).get() as { count: number };

        expect(result.count).toBe(0);

    });

    // PLAN-03.04

    test('should reject plan change for canceled subscription', async () => {

        const id = await createTrial();

        await api.cancel(id).expect(200);

        const before =
            database.getBusinessSnapshot(id);

        await api.changePlan(
            id,
            PlanType.PRO
        ).expect(409);

        expect(database.getBusinessSnapshot(id))
            .toEqual(before);

        expect(provider.charge)
            .not.toHaveBeenCalled();

    });

    // PLAN-03.05

    test('should reject plan change for past-due subscription', async () => {

        const id = await createTrial();

        advanceClock('2026-01-08T00:00:00Z');

        provider.setNextOutcome('failed');

        await api.bill(id).expect(200);

        expect(
            database.getSubscription(id).status
        ).toBe('past_due');

        const before =
            database.getBusinessSnapshot(id);

        await api.changePlan(
            id,
            PlanType.PRO
        ).expect(409);

        expect(database.getBusinessSnapshot(id))
            .toEqual(before);

        expect(provider.charge)
            .toHaveBeenCalledTimes(1);

    });

    // PLAN-03.06

    test('should reject plan change while a payment is unresolved', async () => {

        const id = await createTrial();

        advanceClock('2026-01-08T00:00:00Z');

        provider.setNextOutcome(
            'timeout_after_charge'
        );

        await api.bill(id).expect(504);

        expect(database.getPayments(id)[0].status)
            .toBe('pending');

        const before =
            database.getBusinessSnapshot(id);

        await api.changePlan(
            id,
            PlanType.PRO
        ).expect(409);

        expect(database.getBusinessSnapshot(id))
            .toEqual(before);

        // Recover the original payment

        await api.retry(id).expect(200);

        expect(
            database.getSubscription(id).status
        ).toBe('active');

        expect(
            database.getSubscription(id).plan
        ).toBe(PlanType.BASIC);

        database.assertFinancialSummary(id, {
            invoices: 1,
            attempts: 1,
            successful: 1,
            failed: 0,
            totalCharged: 1900
        });

        expect(provider.charge)
            .toHaveBeenCalledTimes(1);

        expect(provider.getSuccessfulChargeCount())
            .toBe(1);

    });

});
