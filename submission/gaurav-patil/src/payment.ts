export interface ChargeInput {
  customerId: string;
  paymentMethodId: string;
  amount: number;
  currency: string;
  reference: string;
}

export type ChargeOutcome =
  | { kind: 'succeeded'; providerRef: string }
  | { kind: 'declined'; reason: string }
  | { kind: 'timeout' };

export interface PaymentProvider {
  charge(input: ChargeInput): Promise<ChargeOutcome>;
}