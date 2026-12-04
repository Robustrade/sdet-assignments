import Database from 'better-sqlite3';

import { createApp } from '../../src/app';

import {
    createDatabase
} from '../../src/database/database';

import {
    PlanType,
    Payment
} from '../../src/models/types';

import {
    WebhookEventPayload
} from '../../src/services/WebhookService';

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

describe('Subscription End-to-End Lifecycle', () => {

    let db: Database.Database;

    let api: SubscriptionApi;

    let database: DatabaseAssertions;

    let provider: MockPaymentProvider;

    let now: Date;

    const secret = 'e2e-webhook-secret';

    beforeEach(() => {

        db = createDatabase();

        provider = new MockPaymentProvider();

        now = new Date('2026-01-01T00:00:00Z');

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
        plan: PlanType = PlanType.PRO
    ): Promise<string> {

        const payload = new SubscriptionBuilder()
            .withPlan(plan)
            .build();

        const response = await api.create(payload)
            .expect(201);

        database.assertSubscriptionMatchesApi(
            response.body
        );

        expect(response.body.status).toBe('trialing');

        return response.body.id;

    }

    async function assertState(
        subscriptionId: string,
        expectedStatus: string
    ): Promise<void> {

        const response = await api.get(subscriptionId)
            .expect(200);

        expect(response.body.status)
            .toBe(expectedStatus);

        database.assertSubscriptionMatchesApi(
            response.body
        );

        database.assertNoDuplicateSuccessfulPayments(
            subscriptionId
        );

        database.assertNoOrphanRecords();

    }

    function createEvent(
        subscriptionId: string,
        payment: Payment,
        eventId: string,
        eventType: WebhookEventPayload['event_type']
    ): WebhookEventPayload {

        if (!payment.provider_reference) {

            throw new Error(
                'Payment provider reference is required'
            );

        }

        return {
            event_id: eventId,
            event_type: eventType,
            subscription_id: subscriptionId,
            idempotency_key: payment.idempotency_key,
            provider_reference: payment.provider_reference,
            amount: payment.amount,
            currency: payment.currency
        };

    }

    test('E2E-01: complete subscription lifecycle with financial reconciliation', async () => {

        // STEP 1: Create trial subscription

        const id = await createTrial();

        await assertState(id, 'trialing');

        database.assertFinancialSummary(id, {
            invoices: 0,
            attempts: 0,
            successful: 0,
            failed: 0,
            totalCharged: 0
        });

        expect(provider.charge)
            .not.toHaveBeenCalled();

        // STEP 2: First successful payment

        advanceClock('2026-01-15T00:00:00Z');

        await api.bill(id).expect(200);

        await assertState(id, 'active');

        database.assertFinancialSummary(id, {
            invoices: 1,
            attempts: 1,
            successful: 1,
            failed: 0,
            totalCharged: 4900
        });

        expect(
            database.getSubscription(id).next_billing_date
        ).toBe('2026-02-15T00:00:00.000Z');

        // STEP 3: Monthly renewal fails

        advanceClock('2026-02-15T00:00:00Z');

        provider.setNextOutcome('failed');

        await api.bill(id).expect(200);

        await assertState(id, 'past_due');

        database.assertFinancialSummary(id, {
            invoices: 2,
            attempts: 2,
            successful: 1,
            failed: 1,
            totalCharged: 4900
        });

        expect(
            database.getSubscription(id).failed_attempts
        ).toBe(1);

        // STEP 4: Successful payment retry

        provider.setNextOutcome('succeeded');

        await api.retry(id).expect(200);

        await assertState(id, 'active');

        database.assertFinancialSummary(id, {
            invoices: 2,
            attempts: 3,
            successful: 2,
            failed: 1,
            totalCharged: 9800
        });

        expect(
            database.getSubscription(id).failed_attempts
        ).toBe(0);

        const payments = database.getPayments(id);

        expect(payments[1].invoice_id)
            .toBe(payments[2].invoice_id);

        expect(payments[1].idempotency_key)
            .not.toBe(payments[2].idempotency_key);

        // STEP 5: Customer cancellation

        await api.cancel(id).expect(200);

        await assertState(id, 'canceled');

        expect(
            database.getSubscription(id).next_billing_date
        ).toBeNull();

        const before = database.getBusinessSnapshot(id);

        // STEP 6: Late success webhook

        const lateEvent = createEvent(
            id,
            payments[2],
            'evt_late_success',
            'payment.succeeded'
        );

        const webhook = await api.sendWebhook(lateEvent)
            .expect(200);

        expect(webhook.body.status).toBe('ignored');

        await assertState(id, 'canceled');

        // STEP 7: Verify future billing is prevented

        advanceClock('2026-04-15T00:00:00Z');

        await api.bill(id).expect(409);

        expect(database.getBusinessSnapshot(id))
            .toEqual(before);

        // STEP 8: Final financial reconciliation

        const invoicesResponse = await api.getInvoices(id)
            .expect(200);

        const paymentsResponse = await api.getPayments(id)
            .expect(200);

        expect(invoicesResponse.body)
            .toEqual(database.getInvoices(id));

        expect(paymentsResponse.body)
            .toEqual(database.getPayments(id));

        expect(invoicesResponse.body).toHaveLength(2);

        for (const invoice of invoicesResponse.body) {

            expect(invoice.status).toBe('paid');

            expect(invoice.amount).toBe(4900);

            expect(invoice.currency).toBe('USD');

        }

        expect(provider.charge)
            .toHaveBeenCalledTimes(3);

        expect(provider.getSuccessfulChargeCount())
            .toBe(2);

        database.assertFinancialSummary(id, {
            invoices: 2,
            attempts: 3,
            successful: 2,
            failed: 1,
            totalCharged: 9800
        });

    });

    test.each([
        {
            plan: PlanType.BASIC,
            before: '2026-01-07T23:59:59.999Z',
            due: '2026-01-08T00:00:00Z',
            amount: 1900
        },
        {
            plan: PlanType.PRO,
            before: '2026-01-14T23:59:59.999Z',
            due: '2026-01-15T00:00:00Z',
            amount: 4900
        }
    ])(
        'PLAN-01: $plan billing boundary and pricing',
        async ({ plan, before, due, amount }) => {

            const id = await createTrial(plan);

            advanceClock(before);

            await api.bill(id).expect(200);

            await assertState(id, 'trialing');

            expect(provider.charge)
                .not.toHaveBeenCalled();

            expect(database.getInvoices(id))
                .toHaveLength(0);

            advanceClock(due);

            await api.bill(id).expect(200);

            await assertState(id, 'active');

            const invoice = database.getInvoices(id)[0];

            const payment = database.getPayments(id)[0];

            expect(provider.charge)
                .toHaveBeenCalledTimes(1);

            expect(provider.charge)
                .toHaveBeenCalledWith({
                    customer_id: 'cust_001',

                    subscription_id: id,

                    invoice_id: invoice.id,

                    payment_method_id: 'pm_001',

                    amount,

                    currency: 'USD',

                    idempotency_key: payment.idempotency_key
                });

            expect(invoice.amount).toBe(amount);

            expect(payment.amount).toBe(amount);

            expect(invoice.status).toBe('paid');

            expect(payment.status).toBe('succeeded');

            database.assertFinancialSummary(id, {
                invoices: 1,
                attempts: 1,
                successful: 1,
                failed: 0,
                totalCharged: amount
            });

        }
    );

    test('LIFE-05: cancel subscription after three confirmed payment failures', async () => {

        const id = await createTrial();

        advanceClock('2026-01-15T00:00:00Z');

        provider.setNextOutcome('failed');

        await api.bill(id).expect(200);

        await assertState(id, 'past_due');

        provider.setNextOutcome('failed');

        await api.retry(id).expect(200);

        await assertState(id, 'past_due');

        expect(
            database.getSubscription(id).failed_attempts
        ).toBe(2);

        provider.setNextOutcome('failed');

        await api.retry(id).expect(200);

        await assertState(id, 'canceled');

        expect(
            database.getSubscription(id).failed_attempts
        ).toBe(3);

        expect(
            database.getSubscription(id).next_billing_date
        ).toBeNull();

        const before = database.getBusinessSnapshot(id);

        advanceClock('2026-03-15T00:00:00Z');

        await api.retry(id).expect(409);

        await api.bill(id).expect(409);

        expect(database.getBusinessSnapshot(id))
            .toEqual(before);

        expect(provider.charge)
            .toHaveBeenCalledTimes(3);

        expect(provider.getSuccessfulChargeCount())
            .toBe(0);

        expect(database.getInvoices(id)[0].status)
            .toBe('void');

        database.assertFinancialSummary(id, {
            invoices: 1,
            attempts: 3,
            successful: 0,
            failed: 3,
            totalCharged: 0
        });

    });

    test('LIFE-07: cancel during trial without charging customer', async () => {

        const id = await createTrial();

        await api.cancel(id).expect(200);

        await assertState(id, 'canceled');

        const before = database.getBusinessSnapshot(id);

        advanceClock('2026-02-15T00:00:00Z');

        await api.bill(id).expect(409);

        expect(database.getBusinessSnapshot(id))
            .toEqual(before);

        expect(provider.charge)
            .not.toHaveBeenCalled();

        database.assertFinancialSummary(id, {
            invoices: 0,
            attempts: 0,
            successful: 0,
            failed: 0,
            totalCharged: 0
        });

    });

    test('PAY-03: recover provider timeout through webhook without duplicate charge', async () => {

        const id = await createTrial();

        advanceClock('2026-01-15T00:00:00Z');

        provider.setNextOutcome('timeout_after_charge');

        await api.bill(id).expect(504);

        await assertState(id, 'trialing');

        const pending = database.getPayments(id)[0];

        expect(pending.status).toBe('pending');

        expect(
            database.getSubscription(id).failed_attempts
        ).toBe(0);

        const providerResult = await provider.getPayment(
            pending.idempotency_key
        );

        expect(providerResult?.status).toBe('succeeded');

        if (!providerResult) {

            throw new Error('Provider payment not found');

        }

        const event = createEvent(
            id,
            {
                ...pending,
                provider_reference:
                    providerResult.provider_reference
            },
            'evt_timeout_recovery',
            'payment.succeeded'
        );

        await api.sendWebhook(event).expect(200);

        await assertState(id, 'active');

        const before = database.getBusinessSnapshot(id);

        const duplicate = await api.sendWebhook(event)
            .expect(200);

        expect(duplicate.body.status).toBe('duplicate');

        expect(database.getBusinessSnapshot(id))
            .toEqual(before);

        expect(provider.charge)
            .toHaveBeenCalledTimes(1);

        expect(provider.getSuccessfulChargeCount())
            .toBe(1);

        database.assertFinancialSummary(id, {
            invoices: 1,
            attempts: 1,
            successful: 1,
            failed: 0,
            totalCharged: 4900
        });

    });

    test('WH-07: reconcile full refund without duplicate financial effect', async () => {

        const id = await createTrial();

        advanceClock('2026-01-15T00:00:00Z');

        await api.bill(id).expect(200);

        await assertState(id, 'active');

        const payment = database.getPayments(id)[0];

        const refund = createEvent(
            id,
            payment,
            'evt_refund_e2e',
            'payment.refunded'
        );

        await api.sendWebhook(refund).expect(200);

        await assertState(id, 'active');

        const before = database.getBusinessSnapshot(id);

        await api.sendWebhook(refund).expect(200);

        const secondEvent = await api.sendWebhook({
            ...refund,
            event_id: 'evt_refund_second'
        }).expect(200);

        expect(secondEvent.body.status).toBe('ignored');

        expect(database.getBusinessSnapshot(id))
            .toEqual(before);

        database.assertFinancialSummary(id, {
            invoices: 1,
            attempts: 1,
            successful: 0,
            failed: 0,
            refunded: 1,
            totalCharged: 4900,
            totalRefunded: 4900
        });

        expect(provider.charge)
            .toHaveBeenCalledTimes(1);

    });

    test('DB-01: prevent webhook from modifying another subscription payment', async () => {

        const firstId = await createTrial();

        const secondResponse = await api.create(
            new SubscriptionBuilder()
                .withCustomerId('cust_002')
                .withPaymentMethod('pm_002')
                .build()
        ).expect(201);

        const secondId = secondResponse.body.id;

        advanceClock('2026-01-15T00:00:00Z');

        await api.bill(firstId).expect(200);

        const firstPayment = database.getPayments(firstId)[0];

        const firstBefore =
            database.getBusinessSnapshot(firstId);

        const secondBefore =
            database.getBusinessSnapshot(secondId);

        const invalidEvent = createEvent(
            secondId,
            firstPayment,
            'evt_wrong_subscription',
            'payment.refunded'
        );

        await api.sendWebhook(invalidEvent).expect(404);

        expect(database.getBusinessSnapshot(firstId))
            .toEqual(firstBefore);

        expect(database.getBusinessSnapshot(secondId))
            .toEqual(secondBefore);

        await assertState(firstId, 'active');

        await assertState(secondId, 'trialing');

        expect(provider.charge)
            .toHaveBeenCalledTimes(1);

    });

    test('API-02: immediate billing for subscription without trial', async () => {

        const response = await api.create(
            new SubscriptionBuilder()
                .withPlan(PlanType.BASIC)
                .withTrial(false)
                .build()
        ).expect(201);

        const id = response.body.id;

        await assertState(id, 'active');

        expect(response.body.trial_end).toBeNull();

        expect(response.body.next_billing_date)
            .toBe('2026-02-01T00:00:00.000Z');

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
