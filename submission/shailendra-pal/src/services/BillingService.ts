import Database from 'better-sqlite3';

import { randomUUID } from 'node:crypto';

import {
    Subscription,
    SubscriptionStatus,
    SubscriptionEvent,
    Invoice,
    InvoiceStatus,
    Payment,
    PaymentStatus,
    PLANS,
    MAX_PAYMENT_ATTEMPTS
} from '../models/types';

import {
    SubscriptionRepository
} from '../repositories/SubscriptionRepository';

import {
    BillingRepository
} from '../repositories/BillingRepository';

import {
    SubscriptionStateMachine
} from './SubscriptionStateMachine';

import {
    PaymentProvider,
    PaymentRequest,
    PaymentResult
} from '../providers/PaymentProvider';

export class BillingService {

    private readonly subscriptions: SubscriptionRepository;

    private readonly billing: BillingRepository;

    private readonly stateMachine =
        new SubscriptionStateMachine();

    private readonly inFlight =
        new Map<string, Promise<Subscription>>();

    constructor(
        private readonly db: Database.Database,
        private readonly provider: PaymentProvider,
        private readonly clock: () => Date = () => new Date()
    ) {

        this.subscriptions =
            new SubscriptionRepository(db);

        this.billing =
            new BillingRepository(db);

    }

    public getInvoices(subscriptionId: string): Invoice[] {

        return this.billing.getInvoices(subscriptionId);

    }

    public getPayments(subscriptionId: string): Payment[] {

        return this.billing.getPayments(subscriptionId);

    }

    private getSubscription(id: string): Subscription {

        const subscription = this.subscriptions.findById(id);

        if (!subscription) {
            throw new Error('Subscription not found');
        }

        return subscription;

    }

    public billSubscription(
        subscriptionId: string
    ): Promise<Subscription> {

        return this.runOnce(
            subscriptionId,
            () => this.processBilling(subscriptionId, false)
        );

    }

    public retryPayment(
        subscriptionId: string
    ): Promise<Subscription> {

        return this.runOnce(
            subscriptionId,
            () => this.processBilling(subscriptionId, true)
        );

    }

    private runOnce(
        subscriptionId: string,
        operation: () => Promise<Subscription>
    ): Promise<Subscription> {

        const existing = this.inFlight.get(subscriptionId);

        if (existing) {
            return existing;
        }

        const promise = Promise.resolve()
            .then(operation)
            .finally(() => {
                this.inFlight.delete(subscriptionId);
            });

        this.inFlight.set(subscriptionId, promise);

        return promise;

    }

    private async processBilling(
        subscriptionId: string,
        retry: boolean
    ): Promise<Subscription> {

        const subscription =
            this.getSubscription(subscriptionId);

        if (
            subscription.status ===
            SubscriptionStatus.CANCELED
        ) {
            throw new Error('Subscription is canceled');
        }

        let invoice =
            this.billing.findOpenInvoice(subscriptionId);

        if (retry && !invoice) {
            throw new Error('No payment available for retry');
        }

        if (!invoice) {

            const dueDate = subscription.next_billing_date;

            if (
                !dueDate ||
                new Date(dueDate).getTime() >
                this.clock().getTime()
            ) {
                return subscription;
            }

        }

        const prepared = this.db.transaction(() => {

            if (!invoice) {

                const plan = PLANS[subscription.plan];

                invoice = this.billing.createInvoice({
                    id: `inv_${randomUUID()}`,
                    subscription_id: subscriptionId,
                    amount: plan.amount,
                    currency: plan.currency,
                    status: InvoiceStatus.OPEN,
                    created_at: this.clock().toISOString()
                });

            }

            const currentInvoice = invoice;

            const latestPayment =
                this.billing.getLatestPayment(
                    currentInvoice.id
                );

            // Unknown payment outcome: reuse existing attempt
            if (
                latestPayment?.status ===
                PaymentStatus.PENDING
            ) {

                return {
                    invoice: currentInvoice,
                    payment: latestPayment,
                    recovery: true
                };

            }

            // Duplicate billing must not trigger a new retry
            if (
                latestPayment?.status ===
                PaymentStatus.FAILED &&
                !retry
            ) {
                return undefined;
            }

            const attemptNumber =
                this.billing.countAttempts(
                    currentInvoice.id
                ) + 1;

            const payment = this.billing.createPayment({

                id: `payment_${randomUUID()}`,

                invoice_id: currentInvoice.id,

                provider_reference: null,

                idempotency_key:
                    `${currentInvoice.id}_attempt_${attemptNumber}`,

                amount: currentInvoice.amount,

                currency: currentInvoice.currency,

                status: PaymentStatus.PENDING,

                created_at: this.clock().toISOString()

            });

            return {
                invoice: currentInvoice,
                payment,
                recovery: false
            };

        })();

        if (!prepared) {
            return this.getSubscription(subscriptionId);
        }

        const { payment, recovery } = prepared;

        const request: PaymentRequest = {

            customer_id: subscription.customer_id,

            subscription_id: subscriptionId,

            invoice_id: payment.invoice_id,

            payment_method_id: subscription.payment_method_id,

            amount: payment.amount,

            currency: payment.currency,

            idempotency_key: payment.idempotency_key

        };

        let result: PaymentResult | undefined;

        // Check whether the provider already processed it
        if (recovery) {

            result = await this.provider.getPayment(
                payment.idempotency_key
            );

        }

        // Charge only when no existing result is available
        if (!result) {

            result = await this.provider.charge(request);

        }

        return this.finalizePayment(
            subscriptionId,
            payment,
            result
        );

    }

    public finalizePayment(
        subscriptionId: string,
        payment: Payment,
        result: PaymentResult
    ): Subscription {

        return this.db.transaction(() => {

            const subscription =
                this.getSubscription(subscriptionId);

            const currentPayment =
                this.billing.getPayment(payment.id);

            if (!currentPayment) {
                throw new Error('Payment not found');
            }

            // Prevent repeated finalization
            if (
                currentPayment.status !==
                PaymentStatus.PENDING
            ) {
                return subscription;
            }

            if (
                result.amount !== payment.amount ||
                result.currency !== payment.currency
            ) {
                throw new Error('Payment result mismatch');
            }

            const succeeded =
                result.status === 'succeeded';

            this.billing.updatePayment(
                payment.id,
                succeeded
                    ? PaymentStatus.SUCCEEDED
                    : PaymentStatus.FAILED,
                result.provider_reference
            );

            // Record the financial outcome, but never
            // reactivate a canceled subscription.
            if (
                subscription.status ===
                SubscriptionStatus.CANCELED
            ) {

                this.billing.updateInvoiceStatus(
                    payment.invoice_id,
                    succeeded
                        ? InvoiceStatus.PAID
                        : InvoiceStatus.VOID
                );

                return subscription;

            }

            let nextStatus: SubscriptionStatus = subscription.status;

            let failedAttempts =
                subscription.failed_attempts;

            let nextBillingDate =
                subscription.next_billing_date;

            if (succeeded) {

                this.billing.updateInvoiceStatus(
                    payment.invoice_id,
                    InvoiceStatus.PAID
                );

                if (
                    this.stateMachine.canTransition(
                        subscription.status,
                        SubscriptionEvent.PAYMENT_SUCCEEDED
                    )
                ) {

                    nextStatus =
                        this.stateMachine.transition(
                            subscription.status,
                            SubscriptionEvent.PAYMENT_SUCCEEDED
                        );

                }

                failedAttempts = 0;

                nextBillingDate = this.addBillingMonth(
                    subscription.next_billing_date
                        ? new Date(subscription.next_billing_date)
                        : this.clock()
                );

            } else {

                failedAttempts++;

                if (
                    this.stateMachine.canTransition(
                        subscription.status,
                        SubscriptionEvent.PAYMENT_FAILED
                    )
                ) {

                    nextStatus =
                        this.stateMachine.transition(
                            subscription.status,
                            SubscriptionEvent.PAYMENT_FAILED
                        );

                }

                if (
                    failedAttempts >= MAX_PAYMENT_ATTEMPTS
                ) {

                    nextStatus =
                        this.stateMachine.transition(
                            nextStatus,
                            SubscriptionEvent.RETRIES_EXHAUSTED
                        );

                    nextBillingDate = null;

                    this.billing.updateInvoiceStatus(
                        payment.invoice_id,
                        InvoiceStatus.VOID
                    );

                }

            }

            this.db.prepare(`
                UPDATE subscriptions
                SET status = ?,
                    failed_attempts = ?,
                    next_billing_date = ?,
                    updated_at = ?
                WHERE id = ?
            `).run(
                nextStatus,
                failedAttempts,
                nextBillingDate,
                this.clock().toISOString(),
                subscriptionId
            );

            return this.getSubscription(subscriptionId);

        })();

    }

    private addBillingMonth(date: Date): string {

        const next = new Date(date.getTime());

        const originalDay = next.getUTCDate();

        next.setUTCDate(1);

        next.setUTCMonth(next.getUTCMonth() + 1);

        const lastDay = new Date(Date.UTC(
            next.getUTCFullYear(),
            next.getUTCMonth() + 1,
            0
        )).getUTCDate();

        next.setUTCDate(
            Math.min(originalDay, lastDay)
        );

        return next.toISOString();

    }

}
