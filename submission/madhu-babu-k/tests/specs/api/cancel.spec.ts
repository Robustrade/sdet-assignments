import { aSubscriptionRequest } from '../../support/builders/CreateSubscriptionBuilder';
import { createTestContext, type TestContext } from '../../support/context';

const CREATED = '2026-01-01T00:00:00.000Z';
const CANCELED = '2026-01-03T00:00:00.000Z';

/** One subscription in each cancellable state (STRATEGY.md 4.2). */
const setups: Array<[string, string, (ctx: TestContext) => void]> = [
  ['trialing', 'pro', () => {}],
  ['active', 'basic', () => {}],
  ['past_due', 'basic', (ctx) => ctx.provider.willDecline()],
];

describe.each(setups)('POST /subscriptions/:id/cancel from %s', (fromStatus, planId, arrange) => {
  let ctx: TestContext;
  let subId: string;
  beforeEach(async () => {
    ctx = createTestContext({ now: CREATED });
    arrange(ctx);
    const sub = await ctx.api.createOk(aSubscriptionRequest().forPlan(planId).build());
    expect(sub.status).toBe(fromStatus);
    subId = sub.id;
    ctx.clock.advance({ days: 2 });
  });

  it('responds 200 with status canceled and canceledAt set to now', async () => {
    const res = await ctx.api.cancel(subId);

    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ id: subId, status: 'canceled', canceledAt: CANCELED });
  });

  it(`persists the row and a ${fromStatus} -> canceled audit entry`, async () => {
    await ctx.api.cancel(subId);

    expect(ctx.inspect.subscription(subId)).toMatchObject({ status: 'canceled', canceledAt: CANCELED });
    expect(ctx.inspect.transitionsFor(subId).at(-1)).toMatchObject({
      fromStatus,
      toStatus: 'canceled',
      trigger: 'cancel',
      eventId: null,
      at: CANCELED,
    });
    expect(ctx.inspect.transitionsFor(subId)).toHaveLength(2);
  });

  it('does not call the provider or touch invoices and payments', async () => {
    const callsBefore = ctx.provider.calls.length;
    const invoicesBefore = ctx.inspect.invoicesFor(subId);
    const paymentsBefore = ctx.inspect.paymentsForSubscription(subId);

    await ctx.api.cancel(subId);

    expect(ctx.provider.calls).toHaveLength(callsBefore);
    expect(ctx.inspect.invoicesFor(subId)).toEqual(invoicesBefore);
    expect(ctx.inspect.paymentsForSubscription(subId)).toEqual(paymentsBefore);
  });

  it('GET returns the canceled subscription', async () => {
    const canceled = await ctx.api.cancel(subId);

    expect(await ctx.api.get(subId)).toEqual({ status: 200, body: canceled.body });
  });
});

describe('cancel – isolation', () => {
  it('cancels only the given subscription', async () => {
    const ctx = createTestContext();
    const a = await ctx.api.createOk(aSubscriptionRequest().build());
    const b = await ctx.api.createOk(aSubscriptionRequest().build());

    await ctx.api.cancel(a.id);

    expect(ctx.inspect.subscription(b.id)).toMatchObject({ status: 'active', canceledAt: null });
    expect(ctx.inspect.transitionsFor(b.id)).toHaveLength(1);
  });
});
