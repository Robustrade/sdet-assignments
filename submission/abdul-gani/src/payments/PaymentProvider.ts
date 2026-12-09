/**
 * The seam around the external payment provider (dependency injection).
 *
 * The service only knows this interface. Production would plug in an HTTP adapter;
 * tests plug in MockPaymentProvider. Nothing in the service makes a network call.
 */

export interface ChargeRequest {
  readonly customerId: string;
  readonly paymentMethodId: string;
  readonly amount: number; // minor units
  readonly currency: string;
  /** The provider must never charge the same key twice (one key = one billing attempt). */
  readonly idempotencyKey: string;
  /** Our invoice id, echoed back by the provider in webhooks. */
  readonly reference: string;
}

export type ChargeResult =
  | { readonly outcome: 'succeeded'; readonly providerPaymentId: string }
  | { readonly outcome: 'declined'; readonly reason: string };

/** The provider did not answer in time. We do NOT know whether money moved. */
export class ProviderTimeoutError extends Error {
  constructor(message = 'Payment provider timed out') {
    super(message);
    this.name = 'ProviderTimeoutError';
  }
}

export interface PaymentProvider {
  /** Resolves with the outcome, or rejects (e.g. ProviderTimeoutError) when the outcome is unknown. */
  charge(request: ChargeRequest): Promise<ChargeResult>;
}
