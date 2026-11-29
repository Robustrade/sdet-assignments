
export type PaymentResult =
  | { status: 'success'; transactionId: string }
  | { status: 'declined'; message: string }
  | { status: 'timeout'; message: string };

export interface PaymentRequest {
  amount: number;
  customerId: string;
  paymentMethodId: string;
  idempotencyKey: string;
}

export interface PaymentProvider {
  processPayment(request: PaymentRequest): Promise<PaymentResult>;
}

export class MockPaymentProvider implements PaymentProvider {
  private nextResult: 'success' | 'declined' | 'timeout' = 'success';
  private calls: PaymentRequest[] = [];
  private transactionCounter = 0;

  setNextResult(
    result: 'success' | 'declined' | 'timeout'
  ): void {
    this.nextResult = result;
  }

  getCalls(): PaymentRequest[] {
    return this.calls.map((call) => ({ ...call }));
  }

  getCallCount(): number {
    return this.calls.length;
  }

  getLastCall(): PaymentRequest | undefined {
    const call = this.calls[this.calls.length - 1];
    return call ? { ...call } : undefined;
  }

  reset(): void {
    this.calls = [];
    this.nextResult = 'success';
    this.transactionCounter = 0;
  }

  async processPayment(request: PaymentRequest): Promise<PaymentResult> {
    this.calls.push({ ...request });

    if (
      request.amount <= 0 ||
      !request.customerId ||
      !request.paymentMethodId ||
      !request.idempotencyKey
    ) {
      return {
        status: 'declined',
        message: 'Invalid payment request',
      };
    }

    const result = this.nextResult;
    this.nextResult = 'success';

    if (result === 'declined') {
      return {
        status: 'declined',
        message: 'Payment was declined',
      };
    }

    if (result === 'timeout') {
      return {
        status: 'timeout',
        message: 'Payment provider timed out',
      };
    }

    this.transactionCounter += 1;

    return {
      status: 'success',
      transactionId: `txn_test_${this.transactionCounter}`,
    };
  }
}
