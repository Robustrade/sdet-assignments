import { aSubscriptionRequest } from '../../support/builders/CreateSubscriptionBuilder';
import { aWebhook } from '../../support/builders/WebhookEventBuilder';
import { createTestContext, type TestContext } from '../../support/context';

const T1 = '2026-01-01T10:00:00.000Z';
const T2 = '2026-01-01T11:00:00.000Z';
const T3 = '2026-01-01T12:00:00.000Z';

/** Basic subscription whose creation charge timed out: past_due, invoice pending. */
async function pendingSubscription(ctx: TestContext) {
  ctx.provider.willTimeout();
  const sub = await ctx.api.createOk(aSubscriptionRequest().build());
  return { subId: sub.id, invoiceId: sub.latestInvoice!.id };
}

describe('out-of-order webhooks (A9: older than the last applied event = stale)', () => {
  let ctx: TestContext;
  let subId: string;
  let invoiceId: string;
  beforeEach(async () => {
    ctx = createTestContext();
    ({ subId, invoiceId } = await pendingSubscription(ctx));
  });

  it('a stale payment.failed cannot regress active', async () => {
    await ctx.webhooks.send(aWebhook().succeeded().forInvoice(invoiceId).at(T2).build());
    const stale = aWebhook().failed().forInvoice(invoiceId).at(T1).build();

    const res = await ctx.webhooks.send(stale);

    expect(res).toEqual({ status: 200, body: { received: true, outcome: 'stale' } });
    expect(ctx.inspect.subscription(subId)).toMatchObject({ status: 'active', lastEventAt: T2 });
    expect(ctx.inspect.invoicesFor(subId).map((i) => i.status)).toEqual(['paid']);
    expect(ctx.inspect.paymentsForSubscription(subId).map((p) => p.status)).toEqual(['succeeded']);
    expect(ctx.inspect.transitionsFor(subId).map((t) => t.toStatus)).toEqual(['past_due', 'active']);
  });

  it('records the stale event with outcome stale, and a redelivery of it is a duplicate', async () => {
    await ctx.webhooks.send(aWebhook().succeeded().forInvoice(invoiceId).at(T2).build());
    const stale = aWebhook().failed().forInvoice(invoiceId).at(T1).build();
    await ctx.webhooks.send(stale);

    expect(ctx.inspect.webhookEvent(stale.id)?.outcome).toBe('stale');
    expect((await ctx.webhooks.send(stale)).body.outcome).toBe('duplicate');
  });

  it('in order, failed then succeeded: past_due stays, then the newer success settles the failed invoice', async () => {
    const failed = await ctx.webhooks.send(aWebhook().failed().forInvoice(invoiceId).at(T1).build());
    const succeeded = await ctx.webhooks.send(aWebhook().succeeded().forInvoice(invoiceId).at(T2).build());

    expect([failed.body.outcome, succeeded.body.outcome]).toEqual(['applied', 'applied']);
    expect(ctx.inspect.subscription(subId)).toMatchObject({ status: 'active', lastEventAt: T2 });
    expect(ctx.inspect.invoicesFor(subId).map((i) => i.status)).toEqual(['paid']);
    expect(ctx.inspect.paymentsForSubscription(subId).map((p) => p.status)).toEqual(['failed', 'succeeded']);
  });

  it('reversed, succeeded (newer) then failed (older): ends active, same as the in-order result', async () => {
    await ctx.webhooks.send(aWebhook().succeeded().forInvoice(invoiceId).at(T2).build());
    await ctx.webhooks.send(aWebhook().failed().forInvoice(invoiceId).at(T1).build());

    expect(ctx.inspect.subscription(subId)?.status).toBe('active');
    expect(ctx.inspect.invoicesFor(subId).map((i) => i.status)).toEqual(['paid']);
  });

  it('a stale event never moves last_event_at backwards', async () => {
    await ctx.webhooks.send(aWebhook().failed().forInvoice(invoiceId).at(T3).build());
    await ctx.webhooks.send(aWebhook().succeeded().forInvoice(invoiceId).at(T1).build());

    expect(ctx.inspect.subscription(subId)).toMatchObject({ status: 'past_due', lastEventAt: T3 });
  });

  it('an event with the same timestamp as the last one is not stale', async () => {
    await ctx.webhooks.send(aWebhook().failed().forInvoice(invoiceId).at(T1).build());

    const res = await ctx.webhooks.send(aWebhook().succeeded().forInvoice(invoiceId).at(T1).build());

    expect(res.body.outcome).toBe('applied');
    expect(ctx.inspect.subscription(subId)?.status).toBe('active');
  });

  it('compares instants, not strings: an offset timestamp that is older is still stale', async () => {
    await ctx.webhooks.send(aWebhook().succeeded().forInvoice(invoiceId).at(T2).build());
    const offsetOlder = { ...aWebhook().failed().forInvoice(invoiceId).build(), created_at: '2026-01-01T12:30:00+02:00' }; // 10:30Z

    const res = await ctx.webhooks.send(offsetOlder);

    expect(res.body.outcome).toBe('stale');
  });
});

describe('late webhooks after cancel (canceled is terminal)', () => {
  let ctx: TestContext;
  let subId: string;
  let invoiceId: string;
  let canceledAt: string;
  beforeEach(async () => {
    ctx = createTestContext();
    ({ subId, invoiceId } = await pendingSubscription(ctx));
    canceledAt = (await ctx.api.cancel(subId)).body.canceledAt!;
  });

  it('a late payment.succeeded does not reactivate: stays canceled, no transition out of canceled', async () => {
    const event = aWebhook().succeeded().forInvoice(invoiceId).withChargeId('ch_late').at(T3).build();

    const res = await ctx.webhooks.send(event);

    expect(res.status).toBe(200);
    expect(ctx.inspect.subscription(subId)).toMatchObject({ status: 'canceled', canceledAt });
    expect(ctx.inspect.transitionsFor(subId).map((t) => [t.fromStatus, t.toStatus])).toEqual([
      [null, 'past_due'],
      ['past_due', 'canceled'],
    ]);
    expect((await ctx.api.get(subId)).body.status).toBe('canceled');
  });

  it('still records the money that moved: invoice paid and a succeeded payment', async () => {
    const res = await ctx.webhooks.send(aWebhook().succeeded().forInvoice(invoiceId).withChargeId('ch_late').at(T3).build());

    expect(res.body.outcome).toBe('applied');
    expect(ctx.inspect.invoicesFor(subId).map((i) => i.status)).toEqual(['paid']);
    expect(ctx.inspect.paymentsForSubscription(subId)).toEqual([
      expect.objectContaining({ providerChargeId: 'ch_late', status: 'succeeded' }),
    ]);
  });

  it('a late payment.failed leaves it canceled too', async () => {
    await ctx.webhooks.send(aWebhook().failed().forInvoice(invoiceId).at(T3).build());

    expect(ctx.inspect.subscription(subId)?.status).toBe('canceled');
    expect(ctx.inspect.transitionsFor(subId).at(-1)).toMatchObject({ toStatus: 'canceled' });
  });

  it('cancel after a late success is still a 409', async () => {
    await ctx.webhooks.send(aWebhook().succeeded().forInvoice(invoiceId).at(T3).build());

    expect((await ctx.api.cancel(subId)).status).toBe(409);
  });
});
