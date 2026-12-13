
import type {
  ChargeOutcome,
  ChargeRequest,
  PaymentProvider,
} from "../../../src/ports/payment-provider.js";

export class FakePaymentProvider implements PaymentProvider {
  readonly calls: ChargeRequest[] = [];

  private outcome: ChargeOutcome = "succeeded";

  setOutcome(outcome: ChargeOutcome): void {
    this.outcome = outcome;
  }

  async charge(request: ChargeRequest) {
    this.calls.push(request);

    return { outcome: this.outcome };
  }
}
