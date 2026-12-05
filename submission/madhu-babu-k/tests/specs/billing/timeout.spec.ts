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

  it('responds 201 with a past_due subscription and a pending invoice', async () => {
    const res = await ctx.api.create(aSubscriptionRequest().forPlan('basic').build());

    expect(res.status).toBe(201);
    expect(res.body).toMatchObject({
      status: 'past_due',
      latestInvoice: { amount: 999, currency: 'USD', status: 'pending' },
    });
  });

  it('called the provider exactly once and does not retry (A5)', async () => {
    const sub = await ctx.api.createOk(aSubscriptionRequest().build());

    expect(ctx.provider.charge).toHaveBeenCalledTimes(1);
    expect(ctx.provider.calls[0]).toMatchObject({ amount: 999, idempotencyKey: sub.latestInvoice!.id });
  });

  it('keeps the invoice pending and records no payment at all – neither failed nor succeeded', async () => {
    const sub = await ctx.api.createOk(aSubscriptionRequest().build());

    expect(ctx.inspect.invoicesFor(sub.id)).toEqual([
      { id: sub.latestInvoice!.id, subscriptionId: sub.id, amount: 999, currency: 'USD', status: 'pending', createdAt: NOW },
    ]);
    expect(ctx.inspect.paymentsForSubscription(sub.id)).toEqual([]);
  });

  it('writes a single (new) -> past_due audit row', async () => {
    const sub = await ctx.api.createOk(aSubscriptionRequest().build());

    expect(ctx.inspect.subscription(sub.id)?.status).toBe('past_due');
    expect(ctx.inspect.transitionsFor(sub.id)).toEqual([
      expect.objectContaining({ fromStatus: null, toStatus: 'past_due', trigger: 'create' }),
    ]);
  });

  it('GET returns the same subscription', async () => {
    const created = await ctx.api.createOk(aSubscriptionRequest().build());

    expect(await ctx.api.get(created.id)).toEqual({ status: 200, body: created });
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
