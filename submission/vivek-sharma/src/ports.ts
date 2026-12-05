/**
 * PATTERN: Adapter / dependency-injection seams. The service depends only on these
 * interfaces; tests inject doubles. Nothing here touches the network.
 */

// ---- Payment provider -------------------------------------------------------
export interface ChargeRequest {
  customerId: string;
  paymentMethodId: string;
  amountCents: number;
  currency: string;
  /** Idempotency / reference key so a retried charge is not double-billed. */
  idempotencyKey: string;
}

export type ChargeResult = { status: 'succeeded'; providerRef: string } | { status: 'declined'; reason: string };

export class ProviderTimeoutError extends Error {
  constructor() {
    super('Payment provider timed out');
    this.name = 'ProviderTimeoutError';
  }
}

export interface PaymentProvider {
  /** Resolves with a result, or rejects with ProviderTimeoutError. */
  charge(request: ChargeRequest): Promise<ChargeResult>;
}

// ---- Clock ------------------------------------------------------------------
/** Injectable time source so trial end / retry logic never needs real sleeping. */
export interface Clock {
  now(): Date;
}

export class SystemClock implements Clock {
  now(): Date {
    return new Date();
  }
}

// ---- Notifier (side effect) -------------------------------------------------
/** Lets tests prove duplicate webhooks fire side effects at most once. */
export interface Notifier {
  notify(event: { subscriptionId: string; kind: string }): void;
}

export class NoopNotifier implements Notifier {
  notify(): void {
    /* intentionally empty */
  }
}
