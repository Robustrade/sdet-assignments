import { PaymentTimeoutError, type ChargeRequest } from '../../../src/payment/PaymentProvider';
import { MockPaymentProvider } from '../../support/mocks/MockPaymentProvider';

const request = (overrides: Partial<ChargeRequest> = {}): ChargeRequest => ({
  amount: 999,
  currency: 'USD',
  customerId: 'cus_alice',
  paymentMethodId: 'pm_alice_visa',
  idempotencyKey: 'inv_1',
  ...overrides,
});

describe('MockPaymentProvider', () => {
  it('plays queued outcomes in order (decline, timeout, succeed), then falls back to success', async () => {
    const mock = new MockPaymentProvider().willDecline('insufficient_funds').willTimeout().willSucceed();

    expect(await mock.charge(request())).toEqual({ status: 'declined', chargeId: 'ch_mock_1', reason: 'insufficient_funds' });
    await expect(mock.charge(request())).rejects.toBeInstanceOf(PaymentTimeoutError);
    expect(await mock.charge(request())).toEqual({ status: 'succeeded', chargeId: 'ch_mock_2' });
    expect((await mock.charge(request())).status).toBe('succeeded');
  });

  it('records a copy of every call, including timed-out ones, in order', async () => {
    const mock = new MockPaymentProvider().willTimeout();
    const second = request({ idempotencyKey: 'inv_2', amount: 2999 });
    await mock.charge(request()).catch(() => {});
    await mock.charge(second);
    second.amount = 1;

    expect(mock.calls).toEqual([request(), request({ idempotencyKey: 'inv_2', amount: 2999 })]);
    expect(mock.charge).toHaveBeenCalledTimes(2);
  });
});
