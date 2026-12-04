import Database from 'better-sqlite3';
import request from 'supertest';
import { Express } from 'express';

import { createApp } from '../../src/app';
import { createDatabase } from '../../src/database/database';

import {
    MockPaymentProvider
} from '../helpers/MockPaymentProvider';

describe('Subscription REST API', () => {

    let db: Database.Database;
    let app: Express;
    let provider: MockPaymentProvider;
    let now: Date;

    const validRequest = {
        customer_id: 'cust_001',
        plan: 'pro',
        payment_method_id: 'pm_001',
        trial: true
    };

    beforeEach(() => {

        db = createDatabase();

        provider = new MockPaymentProvider();

        now = new Date('2026-01-01T00:00:00Z');

        app = createApp(
            db,
            provider,
            () => new Date(now)
        );

    });

    afterEach(() => {
        db.close();
    });

    async function createSubscription() {

        const response = await request(app)
            .post('/subscriptions')
            .send(validRequest)
            .expect(201);

        return response.body;

    }

    describe('POST /subscriptions', () => {

        test('should create a trial subscription', async () => {

            const response = await request(app)
                .post('/subscriptions')
                .send(validRequest)
                .expect(201);

            expect(response.body).toMatchObject({
                customer_id: 'cust_001',
                plan: 'pro',
                status: 'trialing',
                failed_attempts: 0,
                trial_end: '2026-01-15T00:00:00.000Z'
            });

            expect(response.body.id).toBeDefined();

            expect(provider.charge)
                .not.toHaveBeenCalled();

        });

        test('should validate API response against database', async () => {

            const subscription =
                await createSubscription();

            const dbRecord = db.prepare(`
                SELECT * FROM subscriptions
                WHERE id = ?
            `).get(subscription.id);

            expect(dbRecord).toEqual(subscription);

        });

        test('should create an immediately paid subscription', async () => {

            const response = await request(app)
                .post('/subscriptions')
                .send({
                    ...validRequest,
                    trial: false
                })
                .expect(201);

            expect(response.body.status).toBe('active');

            expect(response.body.trial_end).toBeNull();

            expect(provider.getSuccessfulChargeCount())
                .toBe(1);

        });

        test.each([
            [
                { ...validRequest, plan: 'invalid' },
                'Invalid plan'
            ],
            [
                { ...validRequest, customer_id: '' },
                'Customer ID is required'
            ],
            [
                { ...validRequest, payment_method_id: '' },
                'Payment method is required'
            ],
            [
                { ...validRequest, trial: 'yes' },
                'Trial must be a boolean'
            ]
        ])(
            'should reject invalid request %j',
            async (payload, expectedError) => {

                const response = await request(app)
                    .post('/subscriptions')
                    .send(payload)
                    .expect(400);

                expect(response.body.error)
                    .toBe(expectedError);

                const result = db.prepare(`
                    SELECT COUNT(*) AS count
                    FROM subscriptions
                `).get() as { count: number };

                expect(result.count).toBe(0);

                expect(provider.charge)
                    .not.toHaveBeenCalled();

            }
        );

    });

    describe('GET /subscriptions/:id', () => {

        test('should retrieve an existing subscription', async () => {

            const subscription =
                await createSubscription();

            const response = await request(app)
                .get(`/subscriptions/${subscription.id}`)
                .expect(200);

            expect(response.body).toEqual(subscription);

        });

        test('should return 404 for unknown subscription', async () => {

            const response = await request(app)
                .get('/subscriptions/invalid_id')
                .expect(404);

            expect(response.body.error)
                .toBe('Subscription not found');

        });

    });

    describe('POST /subscriptions/:id/cancel', () => {

        test('should cancel a trial subscription', async () => {

            const subscription =
                await createSubscription();

            const response = await request(app)
                .post(`/subscriptions/${subscription.id}/cancel`)
                .expect(200);

            expect(response.body.status)
                .toBe('canceled');

            expect(response.body.next_billing_date)
                .toBeNull();

            const dbRecord = db.prepare(`
                SELECT status FROM subscriptions
                WHERE id = ?
            `).get(subscription.id);

            expect(dbRecord).toEqual({
                status: 'canceled'
            });

        });

        test('should handle duplicate cancellation requests', async () => {

            const subscription =
                await createSubscription();

            const endpoint =
                `/subscriptions/${subscription.id}/cancel`;

            const first = await request(app)
                .post(endpoint)
                .expect(200);

            const second = await request(app)
                .post(endpoint)
                .expect(200);

            expect(second.body).toEqual(first.body);

        });

    });

    describe('Billing and Payment Retry APIs', () => {

        test('should activate subscription through billing API', async () => {

            const subscription =
                await createSubscription();

            now = new Date('2026-01-15T00:00:00Z');

            const response = await request(app)
                .post(`/subscriptions/${subscription.id}/bill`)
                .expect(200);

            expect(response.body.status).toBe('active');

            expect(provider.getSuccessfulChargeCount())
                .toBe(1);

            const invoice = db.prepare(`
                SELECT * FROM invoices
                WHERE subscription_id = ?
            `).get(subscription.id);

            expect(invoice).toMatchObject({
                amount: 4900,
                status: 'paid'
            });

        });

        test('should recover failed payment through retry API', async () => {

            const subscription =
                await createSubscription();

            now = new Date('2026-01-15T00:00:00Z');

            provider.setNextOutcome('failed');

            const failed = await request(app)
                .post(`/subscriptions/${subscription.id}/bill`)
                .expect(200);

            expect(failed.body.status).toBe('past_due');

            provider.setNextOutcome('succeeded');

            const recovered = await request(app)
                .post(`/subscriptions/${subscription.id}/retry`)
                .expect(200);

            expect(recovered.body.status).toBe('active');

            expect(recovered.body.failed_attempts).toBe(0);

            expect(provider.getSuccessfulChargeCount())
                .toBe(1);

        });

        test('should reject billing for canceled subscription', async () => {

            const subscription =
                await createSubscription();

            await request(app)
                .post(`/subscriptions/${subscription.id}/cancel`)
                .expect(200);

            const response = await request(app)
                .post(`/subscriptions/${subscription.id}/bill`)
                .expect(409);

            expect(response.body.error)
                .toBe('Subscription is canceled');

            expect(provider.charge)
                .not.toHaveBeenCalled();

        });

        test('should prevent duplicate billing through concurrent API requests', async () => {

            const subscription =
                await createSubscription();

            now = new Date('2026-01-15T00:00:00Z');

            const endpoint =
                `/subscriptions/${subscription.id}/bill`;

            const responses = await Promise.all([
                request(app).post(endpoint),
                request(app).post(endpoint)
            ]);

            responses.forEach(response => {
                expect(response.status).toBe(200);
                expect(response.body.status).toBe('active');
            });

            expect(provider.getSuccessfulChargeCount())
                .toBe(1);

            const result = db.prepare(`
                SELECT COUNT(*) AS count
                FROM invoices
                WHERE subscription_id = ?
            `).get(subscription.id);

            expect(result).toEqual({ count: 1 });

        });

        test('should return 504 on payment timeout and recover safely', async () => {

            const subscription =
                await createSubscription();

            now = new Date('2026-01-15T00:00:00Z');

            provider.setNextOutcome('timeout_after_charge');

            await request(app)
                .post(`/subscriptions/${subscription.id}/bill`)
                .expect(504);

            expect(provider.getSuccessfulChargeCount())
                .toBe(1);

            const response = await request(app)
                .post(`/subscriptions/${subscription.id}/retry`)
                .expect(200);

            expect(response.body.status).toBe('active');

            expect(provider.getSuccessfulChargeCount())
                .toBe(1);

            expect(provider.charge)
                .toHaveBeenCalledTimes(1);

        });

    });

    describe('Invoice and Payment APIs', () => {

        test('should retrieve invoice history', async () => {

            const subscription =
                await createSubscription();

            now = new Date('2026-01-15T00:00:00Z');

            await request(app)
                .post(`/subscriptions/${subscription.id}/bill`)
                .expect(200);

            const response = await request(app)
                .get(`/subscriptions/${subscription.id}/invoices`)
                .expect(200);

            expect(response.body).toHaveLength(1);

            expect(response.body[0]).toMatchObject({
                subscription_id: subscription.id,
                amount: 4900,
                currency: 'USD',
                status: 'paid'
            });

        });

        test('should retrieve payment history', async () => {

            const subscription =
                await createSubscription();

            now = new Date('2026-01-15T00:00:00Z');

            await request(app)
                .post(`/subscriptions/${subscription.id}/bill`)
                .expect(200);

            const response = await request(app)
                .get(`/subscriptions/${subscription.id}/payments`)
                .expect(200);

            expect(response.body).toHaveLength(1);

            expect(response.body[0]).toMatchObject({
                amount: 4900,
                currency: 'USD',
                status: 'succeeded'
            });

        });

    });

    test('should return 404 for an unknown endpoint', async () => {

        await request(app)
            .get('/unknown-endpoint')
            .expect(404);

    });

    test('should reject malformed JSON', async () => {

        await request(app)
            .post('/subscriptions')
            .set('Content-Type', 'application/json')
            .send('{"invalid":')
            .expect(400);

    });

});
