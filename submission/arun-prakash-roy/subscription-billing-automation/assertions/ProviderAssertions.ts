import { expect } from "vitest";
import type {
  MockPaymentProvider,
} from "../tests/doubles/MockPaymentProvider.js";

export class ProviderAssertions {
  constructor(private provider: MockPaymentProvider) {}

  expectCalls(count: number): void {
    expect(this.provider.chargeMock).toHaveBeenCalledTimes(count);
  }

  expectLastCall(expected: {
    customerId: string;
    paymentMethodId: string;
    amount: number;
    currency: string;
    idempotencyKey: string;
  }): void {
    expect(this.provider.chargeMock).toHaveBeenLastCalledWith(expected);
  }
}
