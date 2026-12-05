import Database from 'better-sqlite3';

import { randomUUID } from 'node:crypto';

import { BillingService } from './BillingService';

import {
    Subscription,
    SubscriptionStatus,
    SubscriptionEvent,
    CreateSubscriptionRequest,
    PlanType,
    PLANS
} from '../models/types';

import {
    SubscriptionRepository
} from '../repositories/SubscriptionRepository';

import {
    SubscriptionStateMachine
} from './SubscriptionStateMachine';

import {
    PaymentProvider
} from '../providers/PaymentProvider';

import {
    CustomerRepository
} from '../repositories/CustomerRepository';

export class SubscriptionService {

    private readonly repository: SubscriptionRepository;

    private readonly stateMachine: SubscriptionStateMachine;

    private readonly customers: CustomerRepository;

    constructor(
        private readonly db: Database.Database,
        private readonly paymentProvider: PaymentProvider,
        private readonly clock: () => Date = () => new Date()
    ) {

        this.repository = new SubscriptionRepository(db);

        this.stateMachine = new SubscriptionStateMachine();

        this.customers = new CustomerRepository(db);

    }

    public createSubscription(
        request: CreateSubscriptionRequest
    ): Subscription {

        // Validate customer ID
        if (
            typeof request.customer_id !== 'string' ||
            !request.customer_id.trim()
        ) {

            throw new Error('Customer ID is required');

        }

        // Validate payment method
        if (
            typeof request.payment_method_id !== 'string' ||
            !request.payment_method_id.trim()
        ) {

            throw new Error('Payment method is required');

        }

        // Validate subscription plan
        if (
            !Object.prototype.hasOwnProperty.call(
                PLANS,
                request.plan
            )
        ) {

            throw new Error('Invalid plan');

        }

        // Immediate billing will be implemented in Phase 3.5B
        if (request.trial === false) {

            throw new Error(
                'Use createPaidSubscription for immediate billing'
            );

        }

        if (!this.customers.exists(request.customer_id)) {

            throw new Error('Unknown customer');

        }

        if (!this.customers.ownsPaymentMethod(
            request.customer_id,
            request.payment_method_id
        )) {

            throw new Error('Invalid payment method');

        }

        const plan = PLANS[request.plan];

        const now = this.clock();

        const trialEnd = new Date(now.getTime());

        trialEnd.setUTCDate(
            trialEnd.getUTCDate() + plan.trialDays
        );

        const subscription: Subscription = {

            id: `sub_${randomUUID()}`,

            customer_id: request.customer_id,

            plan: request.plan,

            status: SubscriptionStatus.TRIALING,

            payment_method_id: request.payment_method_id,

            trial_end: trialEnd.toISOString(),

            next_billing_date: trialEnd.toISOString(),

            failed_attempts: 0,

            created_at: now.toISOString(),

            updated_at: now.toISOString()

        };

        return this.repository.create(subscription);

    }

    public getSubscription(id: string): Subscription {

        const subscription = this.repository.findById(id);

        if (!subscription) {

            throw new Error('Subscription not found');

        }

        return subscription;

    }

    public cancelSubscription(id: string): Subscription {

        return this.db.transaction(() => {

            const subscription = this.getSubscription(id);

            // Repeated cancellation is idempotent
            if (
                subscription.status ===
                SubscriptionStatus.CANCELED
            ) {

                return subscription;

            }

            const nextStatus = this.stateMachine.transition(
                subscription.status,
                SubscriptionEvent.CANCEL
            );

            this.repository.updateStatus(
                id,
                nextStatus,
                null,
                this.clock().toISOString()
            );

            return this.getSubscription(id);

        })();

    }

    public async createPaidSubscription(
        request: CreateSubscriptionRequest
    ): Promise<Subscription> {

        const subscription = this.createSubscription({
            ...request,
            trial: true
        });

        this.db.prepare(`
        UPDATE subscriptions
        SET trial_end = NULL,
            next_billing_date = ?
        WHERE id = ?
    `).run(
            this.clock().toISOString(),
            subscription.id
        );

        const billing = new BillingService(
            this.db,
            this.paymentProvider,
            this.clock
        );

        return billing.billSubscription(subscription.id);

    }

    public changePlan(
        subscriptionId: string,
        newPlan: unknown
    ): Subscription {

        // Validate requested plan

        if (
            typeof newPlan !== 'string' ||
            !Object.prototype.hasOwnProperty.call(
                PLANS,
                newPlan
            )
        ) {

            throw new Error('Invalid plan');

        }

        return this.db.transaction(() => {

            const subscription =
                this.getSubscription(subscriptionId);

            // Canceled subscriptions cannot change plan

            if (
                subscription.status ===
                SubscriptionStatus.CANCELED
            ) {

                throw new Error(
                    'Subscription is canceled'
                );

            }

            // Prevent changes while payment is overdue

            if (
                subscription.status ===
                SubscriptionStatus.PAST_DUE
            ) {

                throw new Error(
                    'Cannot change plan while payment is overdue'
                );

            }

            // Same plan request is idempotent

            if (subscription.plan === newPlan) {

                return subscription;

            }

            // Prevent changes while billing is unresolved

            const openInvoice = this.db.prepare(`
            SELECT id
            FROM invoices
            WHERE subscription_id = ?
            AND status = 'open'
            LIMIT 1
        `).get(subscriptionId);

            if (openInvoice) {

                throw new Error(
                    'Cannot change plan while billing is unresolved'
                );

            }

            // Update selected plan

            this.repository.updatePlan(
                subscriptionId,
                newPlan as PlanType,
                this.clock().toISOString()
            );

            // Return updated database record

            return this.getSubscription(subscriptionId);

        })();

    }

}
