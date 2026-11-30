
import { MockPaymentProvider, PaymentRequest } from '../src/providers/paymentProvider';

describe('Mock Payment Provider', () => {
  let provider: MockPaymentProvider;

  const paymentRequest: PaymentRequest = {
    amount: 99900,
    customerId: 'customer_test_001',
    paymentMethodId: 'pm_test_001',
    idempotencyKey: 'idem_test_001',
  };

  beforeEach(() => {
    provider = new MockPaymentProvider();
  });

  it('should return success for successful payment', async () => {
    provider.setNextResult('success');

    const result = await provider.processPayment(paymentRequest);

    expect(result.status).toBe('success');

    if (result.status === 'success') {
      expect(result.transactionId).toBeDefined();
    }
  });

  it('should return declined for declined payment', async () => {
    provider.setNextResult('declined');

    const result = await provider.processPayment(paymentRequest);

    expect(result.status).toBe('declined');

    if (result.status === 'declined') {
      expect(result.message).toBe('Payment was declined');
    }
  });

  it('should return timeout for timed out payment', async () => {
    provider.setNextResult('timeout');

    const result = await provider.processPayment(paymentRequest);

    expect(result.status).toBe('timeout');

    if (result.status === 'timeout') {
      expect(result.message).toBe('Payment provider timed out');
    }
  });

  it('should decline payment when amount is zero or negative', async () => {
    const result = await provider.processPayment({
      ...paymentRequest,
      amount: 0,
    });

    expect(result.status).toBe('declined');
  });

  it('should reset next result to success after processing', async () => {
    provider.setNextResult('declined');

    await provider.processPayment(paymentRequest);

    const result = await provider.processPayment(paymentRequest);

    expect(result.status).toBe('success');
  });

  it('should record provider calls and their payment details', async () => {
    await provider.processPayment(paymentRequest);

    expect(provider.getCallCount()).toBe(1);
    expect(provider.getLastCall()).toEqual(paymentRequest);
  });

  it('should reset recorded calls', async () => {
    await provider.processPayment(paymentRequest);

    provider.reset();

    expect(provider.getCallCount()).toBe(0);
    expect(provider.getCalls()).toEqual([]);
  });
});
