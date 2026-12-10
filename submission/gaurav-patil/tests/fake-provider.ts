import type { ChargeInput, ChargeOutcome, PaymentProvider } from '../src/payment.js';

export class FakePaymentProvider implements PaymentProvider {
  readonly calls: ChargeInput[] = [];
  nextOutcome: ChargeOutcome = { kind: 'succeeded', providerRef: 'ch_test_1' };

  async charge(input: ChargeInput): Promise<ChargeOutcome> {
    this.calls.push(input);
    return this.nextOutcome;
  }
}