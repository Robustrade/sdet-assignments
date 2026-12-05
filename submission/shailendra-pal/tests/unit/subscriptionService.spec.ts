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
    MockPaymentProvider
} from '../helpers/MockPaymentProvider';

describe('Subscription Service', () => {

    let db: Database.Database;
    let service: SubscriptionService;
    let provider: MockPaymentProvider;

    const fixedDate = new Date('2026-01-01T00:00:00Z');

    beforeEach(() => {

        db = createDatabase();

        provider = new MockPaymentProvider();

        service = new SubscriptionService(
            db,
            provider,
            () => new Date(fixedDate)
        );

    });

    afterEach(() => {
        db.close();
    });

    function createTrial(plan = PlanType.PRO) {

        return service.createSubscription({
            customer_id: 'cust_001',
            plan: plan,
            payment_method_id: 'pm_001',
            trial: true
        });

    }

    describe('Subscription Creation', () => {

        test('should create a trial subscription', () => {

            const subscription = createTrial();

            expect(subscription).toMatchObject({
                customer_id: 'cust_001',
                plan: PlanType.PRO,
                status: SubscriptionStatus.TRIALING,
                failed_attempts: 0,
                payment_method_id: 'pm_001'
            });

            expect(subscription.id).toBeDefined();

        });

        test.each([
            [PlanType.BASIC, '2026-01-08T00:00:00.000Z'],
            [PlanType.PRO, '2026-01-15T00:00:00.000Z']
        ])(
            'should calculate the correct trial end date for %s',
            (plan, expectedDate) => {

                const subscription = createTrial(plan);

                expect(subscription.trial_end)
                    .toBe(expectedDate);

                expect(subscription.next_billing_date)
                    .toBe(expectedDate);

            }
        );

        test('should persist subscription details in the database', () => {

            const subscription = createTrial();

            const dbRecord = db.prepare(`
                SELECT * FROM subscriptions
                WHERE id = ?
            `).get(subscription.id);

            expect(dbRecord).toEqual(subscription);

        });

        test('should not charge the customer during trial creation', () => {

            createTrial();

            expect(provider.charge).not.toHaveBeenCalled();

            expect(provider.getSuccessfulChargeCount())
                .toBe(0);

            const result = db.prepare(`
                SELECT COUNT(*) AS count FROM invoices
            `).get() as { count: number };

            expect(result.count).toBe(0);

        });

        test('should generate unique subscription IDs', () => {

            const first = createTrial();

            const second = createTrial();

            expect(first.id).not.toBe(second.id);

        });

        test('should reject an invalid plan', () => {

            expect(() => {

                service.createSubscription({
                    customer_id: 'cust_001',
                    plan: 'invalid' as PlanType,
                    payment_method_id: 'pm_001'
                });

            }).toThrow('Invalid plan');

        });

        test('should reject an empty customer ID', () => {

            expect(() => {

                service.createSubscription({
                    customer_id: '',
                    plan: PlanType.PRO,
                    payment_method_id: 'pm_001'
                });

            }).toThrow('Customer ID is required');

        });

        test('should reject an empty payment method', () => {

            expect(() => {

                service.createSubscription({
                    customer_id: 'cust_001',
                    plan: PlanType.PRO,
                    payment_method_id: ''
                });

            }).toThrow('Payment method is required');

        });

    });

    describe('Subscription Retrieval', () => {

        test('should retrieve an existing subscription', () => {

            const subscription = createTrial();

            const result = service.getSubscription(
                subscription.id
            );

            expect(result).toEqual(subscription);

        });

        test('should reject an unknown subscription ID', () => {

            expect(() => {

                service.getSubscription('invalid_id');

            }).toThrow('Subscription not found');

        });

    });

    describe('Subscription Cancellation', () => {

        test.each([
            SubscriptionStatus.TRIALING,
            SubscriptionStatus.ACTIVE
        ])(
            'should cancel a subscription in %s state',
            (status) => {

                const subscription = createTrial();

                // Prepare the required starting state
                db.prepare(`
                    UPDATE subscriptions
                    SET status = ?
                    WHERE id = ?
                `).run(status, subscription.id);

                const canceled = service.cancelSubscription(
                    subscription.id
                );

                expect(canceled.status)
                    .toBe(SubscriptionStatus.CANCELED);

                expect(canceled.next_billing_date)
                    .toBeNull();

                const dbRecord = db.prepare(`
                    SELECT status, next_billing_date
                    FROM subscriptions
                    WHERE id = ?
                `).get(subscription.id);

                expect(dbRecord).toEqual({
                    status: SubscriptionStatus.CANCELED,
                    next_billing_date: null
                });

                expect(provider.charge)
                    .not.toHaveBeenCalled();

            }
        );

        test('should handle repeated cancellation safely', () => {

            const subscription = createTrial();

            const firstResult = service.cancelSubscription(
                subscription.id
            );

            const secondResult = service.cancelSubscription(
                subscription.id
            );

            expect(secondResult).toEqual(firstResult);

            expect(secondResult.status)
                .toBe(SubscriptionStatus.CANCELED);

        });

        test('should reject cancellation of an unknown subscription', () => {

            expect(() => {

                service.cancelSubscription('invalid_id');

            }).toThrow('Subscription not found');

        });

    });

});
