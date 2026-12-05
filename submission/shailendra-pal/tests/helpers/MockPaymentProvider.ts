import { randomUUID } from 'node:crypto';

import {
    PaymentProvider,
    PaymentRequest,
    PaymentResult,
    PaymentTimeoutError
} from '../../src/providers/PaymentProvider';

type PaymentOutcome =
    | 'succeeded'
    | 'failed'
    | 'timeout'
    | 'timeout_after_charge';

interface StoredPayment {
    request: PaymentRequest;
    result: PaymentResult;
}

export class MockPaymentProvider implements PaymentProvider {

    private nextOutcome: PaymentOutcome = 'succeeded';

    private readonly payments =
        new Map<string, StoredPayment>();

    public setNextOutcome(outcome: PaymentOutcome): void {

        this.nextOutcome = outcome;

    }

    public charge = jest.fn(
        async (request: PaymentRequest): Promise<PaymentResult> => {

            const existingPayment = this.payments.get(
                request.idempotency_key
            );

            // Handle duplicate requests
            if (existingPayment) {

                const original = existingPayment.request;

                if (
                    original.customer_id !== request.customer_id ||
                    original.amount !== request.amount ||
                    original.currency !== request.currency ||
                    original.invoice_id !== request.invoice_id ||
                    original.subscription_id !== request.subscription_id ||
                    original.payment_method_id !== request.payment_method_id
                ) {
                    throw new Error('Idempotency key conflict');
                }

                return { ...existingPayment.result };
            }

            const outcome = this.nextOutcome;

            // Reset the outcome for the next new request
            this.nextOutcome = 'succeeded';

            // Simulate timeout before processing payment
            if (outcome === 'timeout') {

                throw new PaymentTimeoutError();

            }

            const result: PaymentResult = {

                provider_reference: `pay_${randomUUID()}`,

                status: outcome === 'failed'
                    ? 'failed'
                    : 'succeeded',

                amount: request.amount,

                currency: request.currency,

                ...(outcome === 'failed'
                    ? { failure_reason: 'card_declined' }
                    : {})

            };

            // Store payment result using the idempotency key
            this.payments.set(request.idempotency_key, {
                request: { ...request },
                result: { ...result }
            });

            // Payment processed, but response is lost
            if (outcome === 'timeout_after_charge') {

                throw new PaymentTimeoutError();

            }

            return { ...result };

        }
    );

    public getPayment = jest.fn(
        async (
            idempotencyKey: string
        ): Promise<PaymentResult | undefined> => {

            const payment = this.payments.get(idempotencyKey);

            return payment
                ? { ...payment.result }
                : undefined;

        }
    );

    public getSuccessfulChargeCount(): number {

        return Array.from(this.payments.values())
            .filter(payment =>
                payment.result.status === 'succeeded'
            ).length;

    }

}
