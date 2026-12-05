/** The only way the service reaches the payment provider (STRATEGY.md 8, Strategy / DI seam). */
export interface ChargeRequest {
  /** Minor units (A1). */
  amount: number;
  currency: 'USD';
  customerId: string;
  paymentMethodId: string;
  /** The invoice id (A5). */
  idempotencyKey: string;
}

export type ChargeResult =
  | { status: 'succeeded'; chargeId: string }
  | { status: 'declined'; chargeId: string; reason: string };

/** The provider did not answer in time. The charge outcome is unknown (A6). */
export class PaymentTimeoutError extends Error {
  constructor(readonly idempotencyKey: string) {
    super(`Payment provider timed out for ${idempotencyKey}`);
    this.name = 'PaymentTimeoutError';
  }
}

export interface PaymentProvider {
  /** Resolves on succeeded or declined; rejects with PaymentTimeoutError when the outcome is unknown. */
  charge(request: ChargeRequest): Promise<ChargeResult>;
}
