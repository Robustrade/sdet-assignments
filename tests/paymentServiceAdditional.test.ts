
import { PaymentService } from '../src/services/paymentService';
import {
  PaymentProvider,
  PaymentRequest,
  PaymentResult,
} from '../src/providers/paymentProvider';

describe('Additional Payment Service Tests', () => {
  let service: PaymentService;
  let provider: jest.Mocked<PaymentProvider>;

  const validRequest: PaymentRequest = {
    amount: 99900,
    customerId: 'customer_001',
    paymentMethodId: 'pm_001',
    idempotencyKey: 'idem_001',
  };

  beforeEach(() => {
    provider = {
      processPayment: jest.fn(),
    };

    service = new PaymentService(provider);
  });

  test('should process successful payment', async () => {
    const result: PaymentResult = {
      status: 'success',
      transactionId: 'txn_001',
    };

    provider.processPayment.mockResolvedValue(result);

    await expect(service.makePayment(validRequest))
      .resolves.toEqual(result);
  });

  test('should call provider with correct request', async () => {
    provider.processPayment.mockResolvedValue({
      status: 'success',
      transactionId: 'txn_002',
    });

    await service.makePayment(validRequest);

    expect(provider.processPayment)
      .toHaveBeenCalledWith(validRequest);
  });

  test('should return provider declined result', async () => {
    const result: PaymentResult = {
      status: 'declined',
      message: 'Payment was declined',
    };

    provider.processPayment.mockResolvedValue(result);

    await expect(service.makePayment(validRequest))
      .resolves.toEqual(result);
  });

  test('should return provider timeout result', async () => {
    const result: PaymentResult = {
      status: 'timeout',
      message: 'Payment provider timed out',
    };

    provider.processPayment.mockResolvedValue(result);

    await expect(service.makePayment(validRequest))
      .resolves.toEqual(result);
  });

  test('should reject zero amount', async () => {
    const result = await service.makePayment({
      ...validRequest,
      amount: 0,
    });

    expect(result.status).toBe('declined');
    expect(provider.processPayment).not.toHaveBeenCalled();
  });

  test('should reject negative amount', async () => {
    const result = await service.makePayment({
      ...validRequest,
      amount: -100,
    });

    expect(result.status).toBe('declined');
    expect(provider.processPayment).not.toHaveBeenCalled();
  });

  test('should reject missing customer ID', async () => {
    const result = await service.makePayment({
      ...validRequest,
      customerId: '',
    });

    expect(result.status).toBe('declined');
    expect(provider.processPayment).not.toHaveBeenCalled();
  });

  test('should reject missing idempotency key', async () => {
    const result = await service.makePayment({
      ...validRequest,
      idempotencyKey: '',
    });

    expect(result.status).toBe('declined');
    expect(provider.processPayment).not.toHaveBeenCalled();
  });
});
