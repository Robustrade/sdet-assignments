import type {
  PaymentProvider,
  PaymentRequest,
  PaymentResult
} from './payment-provider';

export type MockOutcome = 'success' | 'declined' | 'timeout';

export class MockPaymentProvider implements PaymentProvider {
  private outcome: MockOutcome = 'success';

  readonly calls: PaymentRequest[] = [];

  setOutcome(outcome: MockOutcome): void {
    this.outcome = outcome;
  }

  async charge(request: PaymentRequest): Promise<PaymentResult> {
    this.calls.push(request);

    if (this.outcome === 'timeout') {
      throw new Error('Payment provider timeout');
    }

    if (this.outcome === 'declined') {
      return {
        status: 'declined',
        reason: 'Payment declined'
      };
    }

    return {
      status: 'succeeded',
      transactionId: `txn_${request.idempotencyKey}`
    };
  }

  get callCount(): number {
    return this.calls.length;
  }

  reset(): void {
    this.calls.length = 0;
    this.outcome = 'success';
  }
}