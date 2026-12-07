export type ProviderResult =
  | { outcome: "succeeded"; providerReference: string }
  | { outcome: "declined"; providerReference: string }
  | { outcome: "timeout"; providerReference: string };

export interface ChargeRequest {
  customerId: string;
  paymentMethodId: string;
  amount: number;
  currency: "USD";
  idempotencyKey: string;
}

export interface PaymentProvider {
  charge(request: ChargeRequest): Promise<ProviderResult>;
}

export class MockPaymentProvider implements PaymentProvider {
  readonly calls: ChargeRequest[] = [];
  private outcome: ProviderResult["outcome"] = "succeeded";

  setOutcome(outcome: ProviderResult["outcome"]): void {
    this.outcome = outcome;
  }

  reset(): void {
    this.calls.length = 0;
    this.outcome = "succeeded";
  }

  async charge(request: ChargeRequest): Promise<ProviderResult> {
    this.calls.push({ ...request });
    const providerReference = `pay_${this.calls.length.toString().padStart(4, "0")}`;
    return { outcome: this.outcome, providerReference };
  }
}
