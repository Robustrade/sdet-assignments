/**
 * The seam around the external payment provider (Adapter / dependency-injection seam).
 *
 * BillingEngine depends only on this interface. Production would plug in an adapter over the
 * provider's HTTP SDK; tests plug in FakePaymentProvider, which is scriptable and records calls.
 */
export interface ChargeRequest {
  subscriptionId: string;
  invoiceId: string;
  customerId: string;
  paymentMethodId: string;
  amount: number; // minor units (cents)
  currency: string;
  /** Unique per payment attempt; re-sending the same attempt reuses it so the provider can dedupe. */
  idempotencyKey: string;
}

export type ChargeResult =
  | { status: 'succeeded'; chargeId: string }
  | { status: 'declined'; declineCode: string };

export interface PaymentProvider {
  /**
   * Resolves with a definitive result, or rejects when the outcome is unknown
   * (timeout / network error) — the charge may or may not have happened.
   */
  charge(request: ChargeRequest): Promise<ChargeResult>;
}

export class ProviderTimeoutError extends Error {
  constructor(message = 'Payment provider timed out') {
    super(message);
    this.name = 'ProviderTimeoutError';
  }
}
