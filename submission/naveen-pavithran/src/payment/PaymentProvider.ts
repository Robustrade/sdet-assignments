
export interface ChargeRequest {
    customerId: string;
    paymentMethodId: string;
    amount: number;
    currency: string;
    invoiceId: string;
    idempotencyKey: string;
}

export interface ChargeResult {
    success: boolean;
    transactionId?: string;
    failureReason?: string;
}

export interface PaymentProvider {
    charge(request: ChargeRequest): Promise<ChargeResult>;
}
