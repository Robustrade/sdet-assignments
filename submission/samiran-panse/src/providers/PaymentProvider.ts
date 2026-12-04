export interface ChargeRequest {
  customerId: string;
  paymentMethodId: string;
  amount: number;
  currency: string;
  idempotencyKey: string;
}

export type ChargeStatus = "succeeded" | "declined";

export interface ChargeResult {
  status: ChargeStatus;
  providerReference: string;
}

export interface PaymentProvider {
  charge(request: ChargeRequest): Promise<ChargeResult>;
}