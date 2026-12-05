import Database from 'better-sqlite3';

import request from 'supertest';

import { Express } from 'express';

import { createHmac } from 'node:crypto';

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
    WebhookEventBuilder
} from '../builders/WebhookEventBuilder';

import {
    SubscriptionApi
} from '../helpers/SubscriptionApi';

import {
    DatabaseAssertions
} from '../helpers/DatabaseAssertions';

import {
    MockPaymentProvider
} from '../helpers/MockPaymentProvider';

describe('Business Invariants and Webhook Integrity', () => {

    let db: Database.Database;

    let app: Express;

    let api: SubscriptionApi;

    let database: DatabaseAssertions;

    let provider: MockPaymentProvider;

    let now: Date;

    const secret = 'invariant-webhook-secret';

    beforeEach(() => {

        db = createDatabase();

        provider = new MockPaymentProvider();

        now = new Date('2026-01-01T00:00:00Z');

        app = createApp(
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

        const response = await api.create(
            new SubscriptionBuilder()
                .withPlan(plan)
                .build()
        ).expect(201);

        return response.body.id;

    }

    async function createActive(): Promise<string> {

        const id = await createTrial();

        advanceClock('2026-01-15T00:00:00Z');

        await api.bill(id).expect(200);

        expect(
            database.getSubscription(id).status
        ).toBe('active');

        return id;

    }

    // INV-01

    test('should preserve invariants throughout complete lifecycle', async () => {

        const id = await createTrial();

        database.assertAllInvariants();

        advanceClock('2026-01-15T00:00:00Z');

        await api.bill(id).expect(200);

        database.assertAllInvariants();

        advanceClock('2026-02-15T00:00:00Z');

        provider.setNextOutcome('failed');

        await api.bill(id).expect(200);

        database.assertAllInvariants();

        await api.retry(id).expect(200);

        database.assertAllInvariants();

        await api.changePlan(
            id,
            PlanType.BASIC
        ).expect(200);

        database.assertAllInvariants();

        advanceClock('2026-03-15T00:00:00Z');

        await api.bill(id).expect(200);

        database.assertAllInvariants();

        await api.cancel(id).expect(200);

        database.assertAllInvariants();

        database.assertFinancialSummary(id, {
            invoices: 3,
            attempts: 4,
            successful: 3,
            failed: 1,
            totalCharged: 11700
        });

        expect(
            database.getSubscription(id).status
        ).toBe('canceled');

        expect(provider.getSuccessfulChargeCount())
            .toBe(3);

    });

    // INV-02

    test('should maintain financial integrity across multiple customers', async () => {

        const first = await api.create(
            new SubscriptionBuilder()
                .withPlan(PlanType.BASIC)
                .build()
        ).expect(201);

        const second = await api.create(
            new SubscriptionBuilder()
                .withCustomerId('cust_002')
                .withPaymentMethod('pm_002')
                .withPlan(PlanType.PRO)
                .build()
        ).expect(201);

        advanceClock('2026-01-15T00:00:00Z');

        await Promise.all([
            api.bill(first.body.id).expect(200),
            api.bill(second.body.id).expect(200)
        ]);

        database.assertAllInvariants();

        database.assertFinancialSummary(
            first.body.id,
            {
                invoices: 1,
                attempts: 1,
                successful: 1,
                failed: 0,
                totalCharged: 1900
            }
        );

        database.assertFinancialSummary(
            second.body.id,
            {
                invoices: 1,
                attempts: 1,
                successful: 1,
                failed: 0,
                totalCharged: 4900
            }
        );

        expect(provider.getSuccessfulChargeCount())
            .toBe(2);

    });

    // INV-03

    test('should detect active subscription without successful payment', async () => {

        const id = await createTrial();

        // Deliberately introduce invalid business data.

        db.prepare(`
            UPDATE subscriptions
            SET status = 'active'
            WHERE id = ?
        `).run(id);

        expect(() => {

            database.assertLifecycleInvariants();

        }).toThrow();

    });

    // INV-04

    test('should detect inconsistent payment amount', async () => {

        const id = await createActive();

        const payment = database.getPayments(id)[0];

        // Deliberately corrupt the payment amount.

        db.prepare(`
            UPDATE payments
            SET amount = 1
            WHERE id = ?
        `).run(payment.id);

        expect(() => {

            database.assertFinancialInvariants();

        }).toThrow();

    });

    // WH-11

    test('should reject correctly signed but malformed webhook JSON', async () => {

        const id = await createActive();

        const before =
            database.getBusinessSnapshot(id);

        const body = '{"event_id":';

        const signature = createHmac(
            'sha256',
            secret
        )
            .update(body)
            .digest('hex');

        const response = await request(app)
            .post('/webhooks/payment-provider')
            .set('Content-Type', 'application/json')
            .set('X-Webhook-Signature', signature)
            .send(body)
            .expect(400);

        expect(response.body.error)
            .toBe('Malformed webhook JSON');

        expect(database.getBusinessSnapshot(id))
            .toEqual(before);

        const audit = db.prepare(`
            SELECT outcome
            FROM delivery_audit
            WHERE outcome = 'invalid_payload'
        `).all();

        expect(audit).toHaveLength(1);

        expect(provider.charge)
            .toHaveBeenCalledTimes(1);

        database.assertAllInvariants();

    });

    // WH-12

    test('should reject webhook with incorrect currency', async () => {

        const id = await createActive();

        const payment = database.getPayments(id)[0];

        const before =
            database.getBusinessSnapshot(id);

        const event = new WebhookEventBuilder()
            .fromPayment(id, payment)
            .withEventType('payment.refunded')
            .withCurrency('EUR')
            .build();

        const response = await api.sendWebhook(event)
            .expect(409);

        expect(response.body.error)
            .toBe('Payment amount or currency mismatch');

        expect(database.getBusinessSnapshot(id))
            .toEqual(before);

        database.assertAllInvariants();

    });

    // WH-13

    test('should reject webhook with incorrect provider reference', async () => {

        const id = await createActive();

        const payment = database.getPayments(id)[0];

        const before =
            database.getBusinessSnapshot(id);

        const event = new WebhookEventBuilder()
            .fromPayment(id, payment)
            .withEventType('payment.refunded')
            .withProviderReference('incorrect_reference')
            .build();

        const response = await api.sendWebhook(event)
            .expect(409);

        expect(response.body.error)
            .toBe('Provider reference mismatch');

        expect(database.getBusinessSnapshot(id))
            .toEqual(before);

        database.assertAllInvariants();

    });

    // WH-14

    test('should ignore delayed failure after successful retry', async () => {

        const id = await createTrial();

        advanceClock('2026-01-15T00:00:00Z');

        provider.setNextOutcome('failed');

        await api.bill(id).expect(200);

        const failedPayment =
            database.getPayments(id)[0];

        await api.retry(id).expect(200);

        expect(
            database.getSubscription(id).status
        ).toBe('active');

        const before =
            database.getBusinessSnapshot(id);

        const event = new WebhookEventBuilder()
            .fromPayment(id, failedPayment)
            .withEventType('payment.failed')
            .build();

        const response = await api.sendWebhook(event)
            .expect(200);

        expect(response.body.status)
            .toBe('ignored');

        expect(database.getBusinessSnapshot(id))
            .toEqual(before);

        expect(
            database.getSubscription(id).failed_attempts
        ).toBe(0);

        expect(provider.getSuccessfulChargeCount())
            .toBe(1);

        database.assertAllInvariants();

    });

    // WH-15

    test('should not reactivate subscription after retry exhaustion', async () => {

        const id = await createTrial();

        advanceClock('2026-01-15T00:00:00Z');

        provider.setNextOutcome('failed');

        await api.bill(id).expect(200);

        provider.setNextOutcome('failed');

        await api.retry(id).expect(200);

        provider.setNextOutcome('failed');

        await api.retry(id).expect(200);

        expect(
            database.getSubscription(id).status
        ).toBe('canceled');

        const before =
            database.getBusinessSnapshot(id);

        const payment = database.getPayments(id)[0];

        const lateEvent = new WebhookEventBuilder()
            .fromPayment(id, payment)
            .withEventType('payment.succeeded')
            .build();

        const response = await api.sendWebhook(
            lateEvent
        ).expect(200);

        expect(response.body.status)
            .toBe('ignored');

        expect(database.getBusinessSnapshot(id))
            .toEqual(before);

        expect(
            database.getSubscription(id).status
        ).toBe('canceled');

        expect(provider.getSuccessfulChargeCount())
            .toBe(0);

        database.assertAllInvariants();

    });

    // WH-16

    test('should audit duplicate deliveries without duplicating financial effects', async () => {

        const id = await createActive();

        const payment = database.getPayments(id)[0];

        const event = new WebhookEventBuilder()
            .fromPayment(id, payment)
            .withEventType('payment.refunded')
            .build();

        const first = await api.sendWebhook(event)
            .expect(200);

        expect(first.body.status)
            .toBe('processed');

        const before =
            database.getBusinessSnapshot(id);

        const duplicate = await api.sendWebhook(event)
            .expect(200);

        expect(duplicate.body.status)
            .toBe('duplicate');

        expect(database.getBusinessSnapshot(id))
            .toEqual(before);

        const processedEvents = db.prepare(`
            SELECT event_id, processing_status
            FROM webhook_events
            WHERE event_id = ?
        `).all(event.event_id);

        expect(processedEvents).toEqual([
            {
                event_id: event.event_id,
                processing_status: 'processed'
            }
        ]);

        const deliveries = db.prepare(`
            SELECT outcome
            FROM delivery_audit
            WHERE event_id = ?
            ORDER BY id
        `).all(event.event_id);

        expect(deliveries).toEqual([
            { outcome: 'processed' },
            { outcome: 'duplicate' }
        ]);

        expect(provider.charge)
            .toHaveBeenCalledTimes(1);

        database.assertAllInvariants();

    });

});
