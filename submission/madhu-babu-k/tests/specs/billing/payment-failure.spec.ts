import { SEED } from '../../../src/db/seed';
import { aSubscriptionRequest } from '../../support/builders/CreateSubscriptionBuilder';
import { createTestContext, type TestContext } from '../../support/context';

const NOW = '2026-01-01T00:00:00.000Z';

describe('payment declined at creation (basic plan)', () => {
  let ctx: TestContext;
  beforeEach(() => {
    ctx = createTestContext({ now: NOW });
    ctx.provider.willDecline('insufficient_funds');
  });

  it('responds 201 with a past_due subscription and a failed invoice', async () => {
    const res = await ctx.api.create(aSubscriptionRequest().forPlan('basic').build());

    expect(res.status).toBe(201);
    expect(res.body).toMatchObject({
      planId: 'basic',
      status: 'past_due',
      trialEndsAt: null,
      canceledAt: null,
      latestInvoice: { amount: 999, currency: 'USD', status: 'failed' },
    });
  });

  it('calls the provider exactly once, with the invoice id as idempotency key', async () => {
    const sub = await ctx.api.createOk(aSubscriptionRequest().build());

    expect(ctx.provider.calls).toEqual([
      {
        amount: 999,
        currency: 'USD',
        customerId: SEED.alice.customerId,
        paymentMethodId: SEED.alice.paymentMethodId,
        idempotencyKey: sub.latestInvoice!.id,
      },
    ]);
  });

  it('records one failed invoice and one failed payment with the reason, and no succeeded payment', async () => {
    const sub = await ctx.api.createOk(aSubscriptionRequest().build());

    expect(ctx.inspect.subscription(sub.id)).toMatchObject({ status: 'past_due', lastEventAt: null });
    expect(ctx.inspect.invoicesFor(sub.id)).toEqual([
      { id: sub.latestInvoice!.id, subscriptionId: sub.id, amount: 999, currency: 'USD', status: 'failed', createdAt: NOW },
    ]);
    const payments = ctx.inspect.paymentsForSubscription(sub.id);
    expect(payments).toEqual([
      {
        id: expect.stringMatching(/^pay_/),
        invoiceId: sub.latestInvoice!.id,
        providerChargeId: 'ch_mock_1',
        amount: 999,
        status: 'failed',
        failureReason: 'insufficient_funds',
        createdAt: NOW,
      },
    ]);
    expect(payments.filter((p) => p.status === 'succeeded')).toEqual([]);
  });

  it('writes a single (new) -> past_due audit row', async () => {
    const sub = await ctx.api.createOk(aSubscriptionRequest().build());

    expect(ctx.inspect.transitionsFor(sub.id)).toEqual([
      expect.objectContaining({ fromStatus: null, toStatus: 'past_due', trigger: 'create', eventId: null, at: NOW }),
    ]);
  });

  it('GET returns the same past_due subscription', async () => {
    const created = await ctx.api.createOk(aSubscriptionRequest().build());

    expect(await ctx.api.get(created.id)).toEqual({ status: 200, body: created });
  });
});

describe('payment declined at creation – isolation', () => {
  it('uses the default reason card_declined when the provider gives that', async () => {
    const ctx = createTestContext();
    ctx.provider.willDecline();

    const sub = await ctx.api.createOk(aSubscriptionRequest().build());

    expect(ctx.inspect.paymentsForSubscription(sub.id)[0].failureReason).toBe('card_declined');
  });

  it('a decline for one subscription does not affect the next one', async () => {
    const ctx = createTestContext();
    ctx.provider.willDecline();

    const declined = await ctx.api.createOk(aSubscriptionRequest().forCustomer(SEED.alice).build());
    const paid = await ctx.api.createOk(aSubscriptionRequest().forCustomer(SEED.bob).build());

    expect([declined.status, paid.status]).toEqual(['past_due', 'active']);
    expect(ctx.inspect.paymentsForSubscription(paid.id).map((p) => p.status)).toEqual(['succeeded']);
    expect(ctx.provider.calls).toHaveLength(2);
  });
});
