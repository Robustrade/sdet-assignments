export interface PaymentRequest {
  customerId: string;
  amount: number;
  currency: string;
  idempotencyKey: string;
}

export type PaymentResult =
  | {
      status: 'succeeded';
      transactionId: string;
    }
  | {
      status: 'declined';
      reason: string;
    };

export interface PaymentProvider {
  charge(request: PaymentRequest): Promise<PaymentResult>;
}