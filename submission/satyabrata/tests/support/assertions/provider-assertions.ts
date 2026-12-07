import { expect } from 'vitest';
import type { ChargeRequest } from '../../../src/billing/payment-provider';
import type { FakePaymentProvider } from '../fake-payment-provider';

/** Assertions on what the service asked the payment provider to do — arguments, not just counts. */
export class ProviderAssertions {
  constructor(private readonly provider: FakePaymentProvider) {}

  expectNoCalls(): void {
    expect(this.provider.charge).not.toHaveBeenCalled();
  }

  expectCallCount(n: number): void {
    expect(this.provider.charge).toHaveBeenCalledTimes(n);
  }

  /** Exact match on every field of the n-th call (1-based, like Vitest's nthCalledWith). */
  expectNthCall(n: number, expected: ChargeRequest): void {
    expect(this.provider.charge).toHaveBeenNthCalledWith(n, expected);
  }

  expectLastCall(expected: ChargeRequest): void {
    expect(this.provider.charge).toHaveBeenLastCalledWith(expected);
  }

  /** Money moved exactly `n` times for this subscription (provider-side truth). */
  expectCapturedCharges(subscriptionId: string, n: number): void {
    expect(this.provider.capturedCharges.filter((c) => c.request.subscriptionId === subscriptionId)).toHaveLength(n);
  }

  idempotencyKeys(subscriptionId: string): string[] {
    return this.provider.callsFor(subscriptionId).map((c) => c.idempotencyKey);
  }
}
