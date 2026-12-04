import { describe, it, expect, beforeEach } from 'vitest';
import { MockPaymentProvider } from '../../src/providers/mock-payment-provider';

describe('Mock Payment Provider', () => {
  const provider = new MockPaymentProvider();

  const request = {
    customerId: 'cus_001',
    amount: 1000,
    currency: 'INR',
    idempotencyKey: 'sub_001_initial'
  };

  beforeEach(() => {
    provider.reset();
  });

  it('should successfully process payment', async () => {
    const result = await provider.charge(request);

    expect(result.status).toBe('succeeded');
    expect(provider.callCount).toBe(1);
  });

  it('should return payment declined response', async () => {
    provider.setOutcome('declined');

    const result = await provider.charge(request);

    expect(result.status).toBe('declined');
    expect(provider.callCount).toBe(1);
  });

  it('should throw error on provider timeout', async () => {
    provider.setOutcome('timeout');

    await expect(provider.charge(request))
      .rejects.toThrow('Payment provider timeout');

    expect(provider.callCount).toBe(1);
  });

  it('should record payment request details', async () => {
    await provider.charge(request);

    expect(provider.calls[0]).toEqual(request);
  });
});