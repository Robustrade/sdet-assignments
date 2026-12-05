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

describe('POST /subscriptions/:id/cancel', () => {
  it.each(setups)('from %s: 200 canceled, row and audit entry written, no provider call, invoices untouched', async (fromStatus, planId, arrange) => {
    const ctx = createTestContext({ now: CREATED });
    arrange(ctx);
    const sub = await ctx.api.createOk(aSubscriptionRequest().forPlan(planId).build());
    expect(sub.status).toBe(fromStatus);
    ctx.clock.advance({ days: 2 });
    const callsBefore = ctx.provider.calls.length;
    const invoicesBefore = ctx.inspect.invoicesFor(sub.id);
    const paymentsBefore = ctx.inspect.paymentsForSubscription(sub.id);

    const res = await ctx.api.cancel(sub.id);

    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ id: sub.id, status: 'canceled', canceledAt: CANCELED });
    expect(await ctx.api.get(sub.id)).toEqual({ status: 200, body: res.body });
    expect(ctx.inspect.subscription(sub.id)).toMatchObject({ status: 'canceled', canceledAt: CANCELED });
    expect(ctx.inspect.transitionsFor(sub.id).map((t) => [t.fromStatus, t.toStatus, t.trigger])).toEqual([
      [null, fromStatus, 'create'],
      [fromStatus, 'canceled', 'cancel'],
    ]);
    expect(ctx.provider.calls).toHaveLength(callsBefore);
    expect(ctx.inspect.invoicesFor(sub.id)).toEqual(invoicesBefore);
    expect(ctx.inspect.paymentsForSubscription(sub.id)).toEqual(paymentsBefore);
  });
});
