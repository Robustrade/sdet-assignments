import { aSubscriptionRequest } from '../../support/builders/CreateSubscriptionBuilder';
import { aWebhook } from '../../support/builders/WebhookEventBuilder';
import { createTestContext, type TestContext } from '../../support/context';

const NOW = '2026-01-01T00:00:00.000Z';

describe('provider timeout at creation (basic plan, outcome unknown – A6)', () => {
  let ctx: TestContext;
  beforeEach(() => {
    ctx = createTestContext({ now: NOW });
    ctx.provider.willTimeout();
  });

  it('responds 201 past_due; invoice stays pending, no payment row, one provider call and no retry', async () => {
    const res = await ctx.api.create(aSubscriptionRequest().forPlan('basic').build());

    expect(res.status).toBe(201);
    expect(res.body).toMatchObject({ status: 'past_due', latestInvoice: { amount: 999, status: 'pending' } });
    expect(ctx.provider.calls).toEqual([expect.objectContaining({ amount: 999, idempotencyKey: res.body.latestInvoice!.id })]);
    expect(ctx.inspect.invoicesFor(res.body.id).map((i) => i.status)).toEqual(['pending']);
    expect(ctx.inspect.paymentsForSubscription(res.body.id)).toEqual([]);
    expect(ctx.inspect.transitionsFor(res.body.id)).toEqual([
      expect.objectContaining({ fromStatus: null, toStatus: 'past_due', trigger: 'create' }),
    ]);
  });

  it('a later payment.succeeded webhook settles the invoice to paid and the subscription to active', async () => {
    const sub = await ctx.api.createOk(aSubscriptionRequest().build());
    const event = aWebhook().succeeded().forInvoice(sub.latestInvoice!.id).withChargeId('ch_settled').build();

    const res = await ctx.webhooks.send(event);

    expect(res.body.outcome).toBe('applied');
    expect(await ctx.api.get(sub.id)).toMatchObject({
      status: 200,
      body: { status: 'active', latestInvoice: { id: sub.latestInvoice!.id, status: 'paid' } },
    });
    expect(ctx.inspect.paymentsForSubscription(sub.id)).toEqual([
      expect.objectContaining({ providerChargeId: 'ch_settled', status: 'succeeded', amount: 999 }),
    ]);
    expect(ctx.inspect.transitionsFor(sub.id).map((t) => [t.fromStatus, t.toStatus, t.eventId])).toEqual([
      [null, 'past_due', null],
      ['past_due', 'active', event.id],
    ]);
    expect(ctx.provider.calls).toHaveLength(1);
  });
});
