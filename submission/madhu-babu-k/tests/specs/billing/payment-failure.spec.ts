import { aSubscriptionRequest } from '../../support/builders/CreateSubscriptionBuilder';
import { createTestContext, type TestContext } from '../../support/context';

const NOW = '2026-01-01T00:00:00.000Z';

describe('payment declined at creation (basic plan)', () => {
  let ctx: TestContext;
  beforeEach(() => {
    ctx = createTestContext({ now: NOW });
    ctx.provider.willDecline('insufficient_funds');
  });

  it('responds 201 past_due with a failed invoice, after exactly one provider call; GET returns the same', async () => {
    const res = await ctx.api.create(aSubscriptionRequest().forPlan('basic').build());

    expect(res.status).toBe(201);
    expect(res.body).toMatchObject({
      status: 'past_due',
      latestInvoice: { amount: 999, currency: 'USD', status: 'failed' },
    });
    expect(ctx.provider.calls).toEqual([expect.objectContaining({ amount: 999, idempotencyKey: res.body.latestInvoice!.id })]);
    expect(await ctx.api.get(res.body.id)).toEqual({ status: 200, body: res.body });
  });

  it('records a failed invoice, one failed payment with the reason, no succeeded payment, and (new) -> past_due', async () => {
    const sub = await ctx.api.createOk(aSubscriptionRequest().build());

    expect(ctx.inspect.invoicesFor(sub.id).map((i) => i.status)).toEqual(['failed']);
    expect(ctx.inspect.paymentsForSubscription(sub.id)).toEqual([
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
    expect(ctx.inspect.transitionsFor(sub.id)).toEqual([
      expect.objectContaining({ fromStatus: null, toStatus: 'past_due', trigger: 'create', eventId: null }),
    ]);
  });
});
