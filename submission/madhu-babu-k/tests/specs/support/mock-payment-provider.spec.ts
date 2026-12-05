import { PaymentTimeoutError, type ChargeRequest, type PaymentProvider } from '../../../src/payment/PaymentProvider';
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
  it('is usable wherever a PaymentProvider is expected', () => {
    const provider: PaymentProvider = new MockPaymentProvider();
    expect(typeof provider.charge).toBe('function');
  });

  it('succeeds by default with a unique charge id', async () => {
    const mock = new MockPaymentProvider();
    const a = await mock.charge(request({ idempotencyKey: 'inv_1' }));
    const b = await mock.charge(request({ idempotencyKey: 'inv_2' }));
    expect(a).toEqual({ status: 'succeeded', chargeId: expect.stringMatching(/^ch_/) });
    expect(b.chargeId).not.toBe(a.chargeId);
  });

  it('declines with a reason when told to', async () => {
    const mock = new MockPaymentProvider().willDecline('insufficient_funds');
    expect(await mock.charge(request())).toEqual({
      status: 'declined',
      chargeId: expect.stringMatching(/^ch_/),
      reason: 'insufficient_funds',
    });
  });

  it('uses card_declined as the default decline reason', async () => {
    const mock = new MockPaymentProvider().willDecline();
    expect(await mock.charge(request())).toMatchObject({ status: 'declined', reason: 'card_declined' });
  });

  it('rejects with PaymentTimeoutError on timeout (outcome unknown, A6)', async () => {
    const mock = new MockPaymentProvider().willTimeout();
    await expect(mock.charge(request())).rejects.toBeInstanceOf(PaymentTimeoutError);
  });

  it('plays queued outcomes in order, then falls back to success', async () => {
    const mock = new MockPaymentProvider().willDecline().willTimeout().willSucceed();
    expect((await mock.charge(request())).status).toBe('declined');
    await expect(mock.charge(request())).rejects.toBeInstanceOf(PaymentTimeoutError);
    expect((await mock.charge(request())).status).toBe('succeeded');
    expect((await mock.charge(request())).status).toBe('succeeded');
  });

  it('records every call, including timed-out ones, in order', async () => {
    const mock = new MockPaymentProvider().willTimeout();
    await mock.charge(request({ idempotencyKey: 'inv_1' })).catch(() => {});
    await mock.charge(request({ idempotencyKey: 'inv_2', amount: 2999 }));
    expect(mock.calls).toEqual([request({ idempotencyKey: 'inv_1' }), request({ idempotencyKey: 'inv_2', amount: 2999 })]);
    expect(mock.charge).toHaveBeenCalledTimes(2);
  });

  it('records a copy, so later mutation by the caller does not rewrite history', async () => {
    const mock = new MockPaymentProvider();
    const req = request();
    await mock.charge(req);
    req.amount = 1;
    expect(mock.calls[0].amount).toBe(999);
  });

  it('starts with no calls and an independent queue per instance', async () => {
    const a = new MockPaymentProvider().willDecline();
    const b = new MockPaymentProvider();
    expect(a.calls).toEqual([]);
    expect((await b.charge(request())).status).toBe('succeeded');
    expect((await a.charge(request())).status).toBe('declined');
  });
});
