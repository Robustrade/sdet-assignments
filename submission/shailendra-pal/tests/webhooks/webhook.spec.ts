import Database from 'better-sqlite3';
import request from 'supertest';
import { Express } from 'express';
import { createHmac } from 'node:crypto';

import { createApp } from '../../src/app';
import { createDatabase } from '../../src/database/database';

import {
    MockPaymentProvider
} from '../helpers/MockPaymentProvider';

describe('Payment Provider Webhooks', () => {

    let db: Database.Database;
    let app: Express;
    let provider: MockPaymentProvider;
    let now: Date;
    let subscriptionId: string;

    const secret = 'test-webhook-secret';

    const endpoint = '/webhooks/payment-provider';

    beforeEach(async () => {

        db = createDatabase();

        provider = new MockPaymentProvider();

        now = new Date('2026-01-01T00:00:00Z');

        app = createApp(
            db,
            provider,
            () => new Date(now),
            secret
        );

        const response = await request(app)
            .post('/subscriptions')
            .send({
                customer_id: 'cust_001',
                plan: 'pro',
                payment_method_id: 'pm_001',
                trial: true
            })
            .expect(201);

        subscriptionId = response.body.id;

        now = new Date('2026-01-15T00:00:00Z');

    });

    afterEach(() => {
        db.close();
    });

    function sign(body: string): string {

        return createHmac('sha256', secret)
            .update(body)
            .digest('hex');

    }

    function sendWebhook(event: object) {

        const body = JSON.stringify(event);

        return request(app)
            .post(endpoint)
            .set('Content-Type', 'application/json')
            .set('X-Webhook-Signature', sign(body))
            .send(body);

    }

    async function prepareEvent(
        eventType = 'payment.succeeded'
    ) {

        // Create a pending local payment
        provider.setNextOutcome('timeout');

        await request(app)
            .post(`/subscriptions/${subscriptionId}/bill`)
            .expect(504);

        const payment = db.prepare(`
            SELECT p.*
            FROM payments p
            JOIN invoices i ON p.invoice_id = i.id
            WHERE i.subscription_id = ?
        `).get(subscriptionId) as {
            invoice_id: string;
            idempotency_key: string;
            amount: number;
            currency: string;
        };

        // Simulate payment processing outside our application
        provider.setNextOutcome(
            eventType === 'payment.failed'
                ? 'failed'
                : 'succeeded'
        );

        const result = await provider.charge({
            customer_id: 'cust_001',

            subscription_id: subscriptionId,

            invoice_id: payment.invoice_id,

            payment_method_id: 'pm_001',

            amount: payment.amount,

            currency: payment.currency,

            idempotency_key: payment.idempotency_key
        });

        return {
            event_id: 'evt_001',
            event_type: eventType,
            subscription_id: subscriptionId,
            idempotency_key: payment.idempotency_key,
            provider_reference: result.provider_reference,
            amount: result.amount,
            currency: result.currency
        };

    }

    function getSubscriptionStatus(): string {

        const result = db.prepare(`
            SELECT status FROM subscriptions
            WHERE id = ?
        `).get(subscriptionId) as { status: string };

        return result.status;

    }

    function countEvents(): number {

        const result = db.prepare(`
            SELECT COUNT(*) AS count
            FROM webhook_events
        `).get() as { count: number };

        return result.count;

    }

    test('should process a valid successful payment webhook', async () => {

        const event = await prepareEvent();

        const response = await sendWebhook(event)
            .expect(200);

        expect(response.body.status).toBe('processed');

        expect(getSubscriptionStatus()).toBe('active');

        expect(countEvents()).toBe(1);

        const payment = db.prepare(`
            SELECT * FROM payments
            WHERE idempotency_key = ?
        `).get(event.idempotency_key);

        expect(payment).toMatchObject({
            status: 'succeeded',
            provider_reference: event.provider_reference
        });

        const invoice = db.prepare(`
            SELECT status FROM invoices
            WHERE subscription_id = ?
        `).get(subscriptionId);

        expect(invoice).toEqual({ status: 'paid' });

        expect(provider.getSuccessfulChargeCount())
            .toBe(1);

    });

    test('should reject webhook with invalid signature', async () => {

        const event = await prepareEvent();

        await request(app)
            .post(endpoint)
            .set('Content-Type', 'application/json')
            .set('X-Webhook-Signature', 'invalid')
            .send(JSON.stringify(event))
            .expect(401);

        expect(countEvents()).toBe(0);

        expect(getSubscriptionStatus()).toBe('trialing');

    });

    test('should reject webhook with missing signature', async () => {

        const event = await prepareEvent();

        await request(app)
            .post(endpoint)
            .send(event)
            .expect(401);

        expect(countEvents()).toBe(0);

    });

    test('should reject payload modified after signing', async () => {

        const event = await prepareEvent();

        const signature = sign(JSON.stringify(event));

        await request(app)
            .post(endpoint)
            .set('Content-Type', 'application/json')
            .set('X-Webhook-Signature', signature)
            .send(JSON.stringify({
                ...event,
                amount: 9999
            }))
            .expect(401);

        expect(countEvents()).toBe(0);

    });

    test('should ignore duplicate webhook delivery', async () => {

        const event = await prepareEvent();

        await sendWebhook(event).expect(200);

        const response = await sendWebhook(event)
            .expect(200);

        expect(response.body.status).toBe('duplicate');

        expect(countEvents()).toBe(1);

        expect(provider.getSuccessfulChargeCount())
            .toBe(1);

        const audit = db.prepare(`
            SELECT outcome FROM delivery_audit
            WHERE event_id = ?
            ORDER BY id
        `).all(event.event_id);

        expect(audit).toEqual([
            { outcome: 'processed' },
            { outcome: 'duplicate' }
        ]);

    });

    test('should handle concurrent duplicate webhooks', async () => {

        const event = await prepareEvent();

        const responses = await Promise.all([
            sendWebhook(event),
            sendWebhook(event)
        ]);

        expect(responses.map(r => r.status))
            .toEqual([200, 200]);

        expect(responses.map(r => r.body.status).sort())
            .toEqual(['duplicate', 'processed']);

        expect(countEvents()).toBe(1);

        expect(provider.getSuccessfulChargeCount())
            .toBe(1);

    });

    test('should process failed payment webhook', async () => {

        const event = await prepareEvent('payment.failed');

        await sendWebhook(event).expect(200);

        expect(getSubscriptionStatus()).toBe('past_due');

        const subscription = db.prepare(`
            SELECT failed_attempts FROM subscriptions
            WHERE id = ?
        `).get(subscriptionId);

        expect(subscription).toEqual({
            failed_attempts: 1
        });

    });

    test('should not increment failed attempts for duplicate failure event', async () => {

        const event = await prepareEvent('payment.failed');

        await sendWebhook(event).expect(200);
        await sendWebhook(event).expect(200);

        const subscription = db.prepare(`
            SELECT failed_attempts FROM subscriptions
            WHERE id = ?
        `).get(subscriptionId);

        expect(subscription).toEqual({
            failed_attempts: 1
        });

    });

    test('should ignore late failure for an already successful payment', async () => {

        const event = await prepareEvent();

        await sendWebhook(event).expect(200);

        const response = await sendWebhook({
            ...event,
            event_id: 'evt_late_failure',
            event_type: 'payment.failed'
        }).expect(200);

        expect(response.body.status).toBe('ignored');

        expect(getSubscriptionStatus()).toBe('active');

        const payment = db.prepare(`
            SELECT status FROM payments
            WHERE idempotency_key = ?
        `).get(event.idempotency_key);

        expect(payment).toEqual({
            status: 'succeeded'
        });

    });

    test('should never reactivate canceled subscription', async () => {

        const event = await prepareEvent();

        await request(app)
            .post(`/subscriptions/${subscriptionId}/cancel`)
            .expect(200);

        await sendWebhook(event).expect(200);

        expect(getSubscriptionStatus()).toBe('canceled');

        const payment = db.prepare(`
            SELECT status FROM payments
            WHERE idempotency_key = ?
        `).get(event.idempotency_key);

        // Financial result must still be recorded
        expect(payment).toEqual({
            status: 'succeeded'
        });

    });

    test('should reject unknown subscription', async () => {

        const event = await prepareEvent();

        await sendWebhook({
            ...event,
            subscription_id: 'unknown_subscription'
        }).expect(404);

        expect(countEvents()).toBe(0);

    });

    test('should reject unknown payment attempt', async () => {

        const event = await prepareEvent();

        await sendWebhook({
            ...event,
            idempotency_key: 'unknown_payment'
        }).expect(404);

        expect(countEvents()).toBe(0);

    });

    test('should reject payment amount mismatch', async () => {

        const event = await prepareEvent();

        await sendWebhook({
            ...event,
            amount: 1900
        }).expect(409);

        expect(countEvents()).toBe(0);

        expect(getSubscriptionStatus()).toBe('trialing');

    });

    test('should reject unsupported event type', async () => {

        const event = await prepareEvent();

        await sendWebhook({
            ...event,
            event_type: 'unknown.event'
        }).expect(400);

        expect(countEvents()).toBe(0);

    });

    test('should reject missing mandatory fields', async () => {

        await sendWebhook({
            event_id: 'evt_invalid'
        }).expect(400);

        expect(countEvents()).toBe(0);

    });

    test('should rollback webhook processing and recover on redelivery', async () => {

        const event = await prepareEvent();

        db.exec(`
            CREATE TRIGGER simulate_webhook_failure
            BEFORE INSERT ON webhook_events
            BEGIN
                SELECT RAISE(
                    ABORT,
                    'Simulated webhook database failure'
                );
            END;
        `);

        await sendWebhook(event).expect(500);

        expect(countEvents()).toBe(0);

        expect(getSubscriptionStatus()).toBe('trialing');

        const payment = db.prepare(`
            SELECT status FROM payments
            WHERE idempotency_key = ?
        `).get(event.idempotency_key);

        expect(payment).toEqual({
            status: 'pending'
        });

        db.exec('DROP TRIGGER simulate_webhook_failure');

        await sendWebhook(event).expect(200);

        expect(countEvents()).toBe(1);

        expect(getSubscriptionStatus()).toBe('active');

        expect(provider.getSuccessfulChargeCount())
            .toBe(1);

        const audit = db.prepare(`
            SELECT outcome FROM delivery_audit
            WHERE event_id = ?
            ORDER BY id
        `).all(event.event_id);

        expect(audit).toEqual([
            { outcome: 'failed' },
            { outcome: 'processed' }
        ]);

    });

    test('should process full refund against successful payment', async () => {

        const event = await prepareEvent();

        await sendWebhook(event).expect(200);

        await sendWebhook({
            ...event,
            event_id: 'evt_refund_001',
            event_type: 'payment.refunded'
        }).expect(200);

        const payment = db.prepare(`
            SELECT status FROM payments
            WHERE idempotency_key = ?
        `).get(event.idempotency_key);

        expect(payment).toEqual({
            status: 'refunded'
        });

        expect(countEvents()).toBe(2);

        expect(getSubscriptionStatus()).toBe('active');

    });

    test('should handle duplicate refund safely', async () => {

        const event = await prepareEvent();

        await sendWebhook(event).expect(200);

        const refund = {
            ...event,
            event_id: 'evt_refund_001',
            event_type: 'payment.refunded'
        };

        await sendWebhook(refund).expect(200);

        const duplicate = await sendWebhook(refund)
            .expect(200);

        expect(duplicate.body.status).toBe('duplicate');

        expect(countEvents()).toBe(2);

    });

    test('should reject refund against pending payment', async () => {

        const event = await prepareEvent();

        await sendWebhook({
            ...event,
            event_type: 'payment.refunded'
        }).expect(409);

        expect(countEvents()).toBe(0);

    });

    test('should not call payment provider during webhook processing', async () => {

        const event = await prepareEvent();

        const calls = provider.charge.mock.calls.length;

        await sendWebhook(event).expect(200);

        expect(provider.charge)
            .toHaveBeenCalledTimes(calls);

    });

});
