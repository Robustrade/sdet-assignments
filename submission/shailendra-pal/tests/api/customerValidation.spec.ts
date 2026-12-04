import Database from 'better-sqlite3';

import { createApp } from '../../src/app';
import { createDatabase } from '../../src/database/database';

import {
    SubscriptionBuilder
} from '../builders/SubscriptionBuilder';

import {
    SubscriptionApi
} from '../helpers/SubscriptionApi';

import {
    MockPaymentProvider
} from '../helpers/MockPaymentProvider';

describe('Customer and Payment Method Validation', () => {

    let db: Database.Database;
    let api: SubscriptionApi;
    let provider: MockPaymentProvider;

    beforeEach(() => {

        db = createDatabase();

        provider = new MockPaymentProvider();

        const secret = 'test-webhook-secret';

        const app = createApp(
            db,
            provider,
            () => new Date('2026-01-01T00:00:00Z'),
            secret
        );

        api = new SubscriptionApi(app, secret);

    });

    afterEach(() => {

        db.close();

    });

    function assertNoSideEffects(): void {

        for (const table of [
            'subscriptions',
            'invoices',
            'payments'
        ]) {

            const result = db.prepare(`
                SELECT COUNT(*) AS count
                FROM ${table}
            `).get() as { count: number };

            expect(result.count).toBe(0);

        }

        expect(provider.charge)
            .not.toHaveBeenCalled();

    }

    test('should reject unknown customer', async () => {

        const payload = new SubscriptionBuilder()
            .withCustomerId('unknown_customer')
            .build();

        const response = await api.create(payload)
            .expect(400);

        expect(response.body.error)
            .toBe('Unknown customer');

        assertNoSideEffects();

    });

    test('should reject unknown payment method', async () => {

        const payload = new SubscriptionBuilder()
            .withPaymentMethod('unknown_payment_method')
            .build();

        const response = await api.create(payload)
            .expect(400);

        expect(response.body.error)
            .toBe('Invalid payment method');

        assertNoSideEffects();

    });

    test('should reject payment method belonging to another customer', async () => {

        const payload = new SubscriptionBuilder()
            .withCustomerId('cust_001')
            .withPaymentMethod('pm_002')
            .build();

        const response = await api.create(payload)
            .expect(400);

        expect(response.body.error)
            .toBe('Invalid payment method');

        assertNoSideEffects();

    });

    test('should not initiate immediate billing for unknown customer', async () => {

        const payload = new SubscriptionBuilder()
            .withCustomerId('unknown_customer')
            .withTrial(false)
            .build();

        await api.create(payload)
            .expect(400);

        assertNoSideEffects();

    });

    test('should create subscription for valid customer and payment method', async () => {

        const payload = new SubscriptionBuilder()
            .withCustomerId('cust_002')
            .withPaymentMethod('pm_002')
            .build();

        const response = await api.create(payload)
            .expect(201);

        expect(response.body).toMatchObject({
            customer_id: 'cust_002',
            payment_method_id: 'pm_002',
            status: 'trialing'
        });

        expect(provider.charge)
            .not.toHaveBeenCalled();

    });

    test('should pass correct customer and payment details to provider', async () => {

        const payload = new SubscriptionBuilder()
            .withCustomerId('cust_002')
            .withPaymentMethod('pm_002')
            .withTrial(false)
            .build();

        const response = await api.create(payload)
            .expect(201);

        expect(response.body.status)
            .toBe('active');

        expect(provider.charge)
            .toHaveBeenCalledTimes(1);

        expect(provider.charge)
            .toHaveBeenCalledWith(
                expect.objectContaining({
                    customer_id: 'cust_002',
                    subscription_id: response.body.id,
                    payment_method_id: 'pm_002',
                    amount: 4900,
                    currency: 'USD',
                    idempotency_key: expect.any(String)
                })
            );

    });

});
