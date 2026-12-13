
export interface ChargeRequest {
  customerId: string;
  paymentMethodId: string;
  amountMinorUnits: number;
  billingReference: string;
}

export type ChargeOutcome = "succeeded" | "failed" | "timeout";

export interface ChargeResult {
  outcome: ChargeOutcome;
}

export interface PaymentProvider {
  charge(request: ChargeRequest): Promise<ChargeResult>;
}
