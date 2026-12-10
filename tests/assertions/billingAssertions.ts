import { expect } from 'vitest';
import { BillingRepository } from '../../src/service/repositry';
import { SubscriptionStatus } from '../../src/service/types';
import { FakePaymentProvider } from '../doubles/fakePaymentProvider';

export class BillingAssertions {
  constructor(
    private readonly repo: BillingRepository,
    private readonly provider: FakePaymentProvider
  ) {}

  assertSubscriptionStateMatchesDb(
    apiResponseBody: { id: string; status: SubscriptionStatus; plan: string },
    expectedStatus: SubscriptionStatus
  ): void {
    expect(apiResponseBody.status).toBe(expectedStatus);

    const dbSub = this.repo.findSubscriptionById(apiResponseBody.id);
    expect(dbSub).toBeDefined();
    expect(dbSub!.status).toBe(expectedStatus);
    expect(dbSub!.plan).toBe(apiResponseBody.plan);

    if (expectedStatus === 'active') {
      const invoices = this.repo.findInvoicesBySubscription(apiResponseBody.id);
      expect(invoices.some((inv) => inv.status === 'paid')).toBe(true);
    }
  }

  assertInvoiceCount(subscriptionId: string, expectedCount: number): void {
    expect(this.repo.findInvoicesBySubscription(subscriptionId)).toHaveLength(expectedCount);
  }

  assertProviderCalledTimes(expectedCount: number): void {
    expect(this.provider.recordedCharges).toHaveLength(expectedCount);
  }

  assertLastProviderCharge(expected: {
    customerId: string;
    amount: number;
    paymentMethodId: string;
  }): void {
    const lastCharge = this.provider.recordedCharges.at(-1);
    expect(lastCharge).toBeDefined();
    expect(lastCharge).toMatchObject(expected);
    expect(lastCharge!.idempotencyKey).toBeTruthy();
  }

  assertAuditTrailContains(subscriptionId: string, expectedTransitions: string[]): void {
    const logs = this.repo.findAuditLogs(subscriptionId);
    const transitions = logs.map((l) => `${l.from_status ?? 'null'}->${l.to_status}`);
    expect(transitions).toEqual(expectedTransitions);
  }
}