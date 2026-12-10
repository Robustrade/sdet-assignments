export interface ChargeRequest {
  amount: number;
  currency: string;
  customerId: string;
  paymentMethodId: string;
  /** Equals the invoice id, so a retried HTTP call to the provider can never double charge. */
  idempotencyKey: string;
}

export interface ChargeResult {
  status: 'succeeded' | 'declined';
  providerRef: string;
}

export interface RefundRequest {
  /** Provider charge reference (falls back to the invoice id when the charge outcome was never learned). */
  chargeRef: string;
  amount: number;
  currency: string;
  idempotencyKey: string;
}

export interface RefundResult {
  status: 'refunded';
  providerRef: string;
}

export class ProviderTimeoutError extends Error {
  constructor() {
    super('Payment provider timed out');
  }
}

/** The seam: production would plug in a real HTTP adapter, tests plug in a mock. */
export interface PaymentProvider {
  charge(request: ChargeRequest): Promise<ChargeResult>;
  refund(request: RefundRequest): Promise<RefundResult>;
}
