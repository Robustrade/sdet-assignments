/**
 * Seam around the external payment provider.
 * The service only depends on this interface; tests inject a fake.
 */
export interface ChargeRequest {
  customerId: string;
  paymentMethodId: string;
  amount: number;
  currency: string;
  /** we pass the invoice id so the provider can dedupe retries of the same attempt */
  idempotencyKey: string;
}

export type ChargeResult =
  | { outcome: 'succeeded'; providerChargeId: string }
  | { outcome: 'declined'; declineCode: string };

export class ProviderTimeoutError extends Error {
  constructor() {
    super('payment provider did not respond in time');
  }
}

export interface PaymentProvider {
  charge(request: ChargeRequest): Promise<ChargeResult>;
}
