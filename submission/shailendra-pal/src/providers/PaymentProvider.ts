export interface PaymentRequest {

    customer_id: string;

    subscription_id: string;

    invoice_id: string;

    payment_method_id: string;

    amount: number;

    currency: string;

    idempotency_key: string;

}

export interface PaymentResult {
    provider_reference: string;
    status: 'succeeded' | 'failed';
    amount: number;
    currency: string;
    failure_reason?: string;
}

export interface PaymentProvider {

    charge(request: PaymentRequest): Promise<PaymentResult>;

    getPayment(
        idempotencyKey: string
    ): Promise<PaymentResult | undefined>;

}

export class PaymentTimeoutError extends Error {

    constructor() {
        super('Payment provider timeout');
        this.name = 'PaymentTimeoutError';
    }

}
