import type {
  PaymentOutcome,
  PaymentRequest,
  PaymentResult,
} from "../../src/types/billing.types.js";
import type { PaymentProvider } from "../../src/providers/PaymentProvider.js";
import { vi } from "vitest";

export class MockPaymentProvider implements PaymentProvider {
  readonly calls: PaymentRequest[] = [];
  private outcome: PaymentOutcome = "success";
  readonly chargeMock = vi.fn(
    async (request: PaymentRequest): Promise<PaymentResult> => {
      this.calls.push({ ...request });

      if (this.outcome === "timeout") {
        throw new Error("Payment provider timeout");
      }

      return {
        outcome: this.outcome,
        reference: `pay_${this.calls.length}`,
      };
    }
  );

  setOutcome(outcome: PaymentOutcome): void {
    this.outcome = outcome;
  }

  reset(): void {
    this.calls.length = 0;
    this.outcome = "success";
    this.chargeMock.mockClear();
  }

  async charge(request: PaymentRequest): Promise<PaymentResult> {
    return this.chargeMock(request);
  }
}
