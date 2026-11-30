
import { MockPaymentProvider } from '../src/providers/paymentProvider';

describe('Additional Payment Provider Tests', () => {
  let provider: MockPaymentProvider;

  const validRequest = {
    amount: 99900,
    customerId: 'customer_test_001',
    paymentMethodId: 'pm_test_001',
    idempotencyKey: 'idem_test_001',
  };

  beforeEach(() => {
    provider = new MockPaymentProvider();
  });

  test('should successfully process a valid payment', async () => {
    const result = await provider.processPayment(validRequest);

    expect(result.status).toBe('success');

    if (result.status === 'success') {
      expect(result.transactionId).toBe('txn_test_1');
    }
  });

  test('should return declined when provider declines payment', async () => {
    provider.setNextResult('declined');

    const result = await provider.processPayment(validRequest);

    expect(result).toEqual({
      status: 'declined',
      message: 'Payment was declined',
    });
  });

  test('should return timeout when provider times out', async () => {
    provider.setNextResult('timeout');

    const result = await provider.processPayment(validRequest);

    expect(result).toEqual({
      status: 'timeout',
      message: 'Payment provider timed out',
    });
  });

  test('should reject payment with zero amount', async () => {
    const result = await provider.processPayment({
      ...validRequest,
      amount: 0,
    });

    expect(result).toEqual({
      status: 'declined',
      message: 'Invalid payment request',
    });
  });

  test('should reject payment without customer ID', async () => {
    const result = await provider.processPayment({
      ...validRequest,
      customerId: '',
    });

    expect(result).toEqual({
      status: 'declined',
      message: 'Invalid payment request',
    });
  });

  test('should reset provider calls and transaction counter', async () => {
    await provider.processPayment(validRequest);

    expect(provider.getCallCount()).toBe(1);

    provider.reset();

    expect(provider.getCallCount()).toBe(0);

    const result = await provider.processPayment(validRequest);

    expect(result.status).toBe('success');

    if (result.status === 'success') {
      expect(result.transactionId).toBe('txn_test_1');
    }
  });

  test('should reject payment with negative amount', async () => {
    const result = await provider.processPayment({
      ...validRequest,
      amount: -100,
    });

    expect(result).toEqual({
      status: 'declined',
      message: 'Invalid payment request',
    });
  });

  test('should reject payment without payment method ID', async () => {
    const result = await provider.processPayment({
      ...validRequest,
      paymentMethodId: '',
    });

    expect(result).toEqual({
      status: 'declined',
      message: 'Invalid payment request',
    });
  });

  test('should reject payment without idempotency key', async () => {
    const result = await provider.processPayment({
      ...validRequest,
      idempotencyKey: '',
    });

    expect(result).toEqual({
      status: 'declined',
      message: 'Invalid payment request',
    });
  });

  test('should generate unique transaction IDs for successful payments', async () => {
    const first = await provider.processPayment(validRequest);

    const second = await provider.processPayment({
      ...validRequest,
      idempotencyKey: 'idem_test_002',
    });

    expect(first.status).toBe('success');
    expect(second.status).toBe('success');

    if (first.status === 'success' && second.status === 'success') {
      expect(first.transactionId).toBe('txn_test_1');
      expect(second.transactionId).toBe('txn_test_2');
      expect(first.transactionId).not.toBe(second.transactionId);
    }
  });

  test('should return all recorded provider calls', async () => {
    await provider.processPayment(validRequest);

    await provider.processPayment({
      ...validRequest,
      idempotencyKey: 'idem_test_002',
    });

    expect(provider.getCalls()).toHaveLength(2);
    expect(provider.getCallCount()).toBe(2);
  });

  test('should return undefined when no provider call exists', () => {
    expect(provider.getLastCall()).toBeUndefined();
  });
});
