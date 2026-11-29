
import { PaymentService } from '../src/services/paymentService';
import { MockPaymentProvider, PaymentRequest } from '../src/providers/paymentProvider';

describe('PaymentService', () => {
  let provider: MockPaymentProvider;
  let service: PaymentService;

  const paymentRequest: PaymentRequest = {
    amount: 99900,
    customerId: 'customer_test_001',
    paymentMethodId: 'pm_test_001',
    idempotencyKey: 'idem_test_001',
  };

  beforeEach(() => {
    provider = new MockPaymentProvider();
    service = new PaymentService(provider);
  });

  test('should process successful payment', async () => {
    const result = await service.makePayment(paymentRequest);

    expect(result.status).toBe('success');
    expect(provider.getCallCount()).toBe(1);
  });

  test('should handle declined payment', async () => {
    provider.setNextResult('declined');

    const result = await service.makePayment(paymentRequest);

    expect(result.status).toBe('declined');
    expect(provider.getCallCount()).toBe(1);
  });

  test('should handle payment timeout', async () => {
    provider.setNextResult('timeout');

    const result = await service.makePayment(paymentRequest);

    expect(result.status).toBe('timeout');
    expect(provider.getCallCount()).toBe(1);
  });

  test('should reject invalid payment amount without calling provider', async () => {
    const result = await service.makePayment({
      ...paymentRequest,
      amount: 0,
    });

    expect(result.status).toBe('declined');
    expect(provider.getCallCount()).toBe(0);
  });

  test('should pass customer, payment method and idempotency key to provider', async () => {
    await service.makePayment(paymentRequest);

    expect(provider.getLastCall()).toEqual(paymentRequest);
  });

  test('should reject missing customer details without calling provider', async () => {
    const result = await service.makePayment({
      ...paymentRequest,
      customerId: '',
    });

    expect(result.status).toBe('declined');
    expect(provider.getCallCount()).toBe(0);
  });
});
