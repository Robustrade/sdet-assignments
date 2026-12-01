
import type { Subscription } from '../domain/Subscription';
import { PLAN_CATALOG } from '../domain/PlanCatalog';
import { SubscriptionRepository } from '../repositories/SubscriptionRepository';
import { InvoiceRepository } from '../repositories/InvoiceRepository';
import { PaymentProvider } from '../payment/PaymentProvider';
import { randomUUID } from 'crypto';
import type { Invoice } from '../domain/Invoice';
import { SubscriptionStateMachine } from '../domain/SubscriptionStateMachine';

export interface CreateSubscriptionRequest {
    customerId: string;
    plan: Subscription['plan'];
    paymentMethodId: string;
}

export class SubscriptionService {
    constructor(
        private subscriptionRepository: SubscriptionRepository,
        private invoiceRepository: InvoiceRepository,
        private paymentProvider: PaymentProvider
    ) { }
    private stateMachine = new SubscriptionStateMachine();
    createSubscription(
        request: CreateSubscriptionRequest
    ): Subscription {

        const planConfig = PLAN_CATALOG[request.plan];

        if (!planConfig) {
            throw new Error('Invalid subscription plan');
        }

        if (!request.customerId?.trim()) {
            throw new Error('Customer ID is required');
        }

        if (!request.paymentMethodId?.trim()) {
            throw new Error('Payment method ID is required');
        }

        const now = new Date();

        const subscription: Subscription = {
            id: randomUUID(),
            customerId: request.customerId,
            plan: request.plan,
            paymentMethodId: request.paymentMethodId,
            status: 'trialing',
            createdAt: now,
            updatedAt: now
        };

        this.subscriptionRepository.save(subscription);

        return subscription;

    }

    async processPayment(subscriptionId: string): Promise<Subscription> {
        const subscription =
            this.subscriptionRepository.findById(subscriptionId);

        if (!subscription) {
            throw new Error('Subscription not found');
        }
        if (
            subscription.status !== 'trialing' &&
            subscription.status !== 'past_due'
        ) {
            throw new Error('Payment cannot be processed for this subscription status');
        }
        const planConfig = PLAN_CATALOG[subscription.plan];

        const now = new Date();

        const invoice: Invoice = {
            id: randomUUID(),
            subscriptionId: subscription.id,
            amount: planConfig.amount,
            currency: planConfig.currency,
            status: 'pending',
            createdAt: now
        };

        this.invoiceRepository.save(invoice);

        const result = await this.paymentProvider.charge({
            customerId: subscription.customerId,
            paymentMethodId: subscription.paymentMethodId,
            amount: invoice.amount,
            currency: invoice.currency,
            invoiceId: invoice.id,
            idempotencyKey: invoice.id
        });

        const event = result.success
            ? 'payment.succeeded'
            : 'payment.failed';

        const newStatus = this.stateMachine.transition(
            subscription.status,
            event
        );

        const updatedAt = new Date();

        this.invoiceRepository.updateStatus(
            invoice.id,
            result.success ? 'paid' : 'failed',
            result.success ? updatedAt : undefined
        );

        this.subscriptionRepository.updateStatus(
            subscription.id,
            newStatus
        );

        return {
            ...subscription,
            status: newStatus,
            updatedAt
        };
    }

    async retryPayment(subscriptionId: string): Promise<Subscription> {
        const subscription = this.subscriptionRepository.findById(subscriptionId);

        if (!subscription) {
            throw new Error('Subscription not found');
        }

        if (subscription.status !== 'past_due') {
            throw new Error('Payment retry is only allowed for past_due subscriptions');
        }

        return this.processPayment(subscriptionId);
    }

    cancelSubscription(subscriptionId: string): Subscription {
        const subscription = this.subscriptionRepository.findById(subscriptionId);

        if (!subscription) {
            throw new Error('Subscription not found');
        }

        const newStatus = this.stateMachine.transition(
            subscription.status,
            'customer.canceled'
        );

        this.subscriptionRepository.updateStatus(subscriptionId, newStatus);

        return {
            ...subscription,
            status: newStatus,
            updatedAt: new Date()
        };
    }

    exhaustRetries(subscriptionId: string): Subscription {
        const subscription = this.subscriptionRepository.findById(subscriptionId);

        if (!subscription) {
            throw new Error('Subscription not found');
        }

        const newStatus = this.stateMachine.transition(
            subscription.status,
            'retries.exhausted'
        );

        this.subscriptionRepository.updateStatus(subscriptionId, newStatus);

        return {
            ...subscription,
            status: newStatus,
            updatedAt: new Date()
        };
    }
}
