import type {
  ChargeRequest,
  ChargeResult,
  PaymentProvider,
} from "./PaymentProvider";

export type MockPaymentOutcome =
  | "succeeded"
  | "declined"
  | "timeout";

export class MockPaymentProvider implements PaymentProvider {
  private outcome: MockPaymentOutcome = "succeeded";

  readonly calls: ChargeRequest[] = [];

  setOutcome(outcome: MockPaymentOutcome): void {
    this.outcome = outcome;
  }

  async charge(request: ChargeRequest): Promise<ChargeResult> {
    this.calls.push({ ...request });

    if (this.outcome === "timeout") {
      throw new Error("Payment provider timeout");
    }

    if (this.outcome === "declined") {
      return {
        status: "declined",
        providerReference: `mock_declined_${this.calls.length}`,
      };
    }

    return {
      status: "succeeded",
      providerReference: `mock_success_${this.calls.length}`,
    };
  }

  reset(): void {
    this.calls.length = 0;
    this.outcome = "succeeded";
  }
}