import { SEED } from '../../../src/db/seed';
import { aSubscriptionRequest } from '../../support/builders/CreateSubscriptionBuilder';
import { aWebhook } from '../../support/builders/WebhookEventBuilder';
import { createTestContext, type TestContext } from '../../support/context';

const START = '2026-01-01T00:00:00.000Z';
const TRIAL_END = '2026-01-15T00:00:00.000Z';

async function proTrial(ctx: TestContext, customer: { customerId: string; paymentMethodId: string } = SEED.alice) {
  return ctx.api.createOk(aSubscriptionRequest().forPlan('pro').forCustomer(customer).build());
}

describe('POST /internal/billing/run – trial-end billing (A4)', () => {
  let ctx: TestContext;
  let subId: string;
  beforeEach(async () => {
    ctx = createTestContext({ now: START });
    subId = (await proTrial(ctx)).id;
  });

  it('does nothing before the trial ends', async () => {
    ctx.clock.set(TRIAL_END).advance({ ms: -1 });

    const res = await ctx.api.runBilling();

    expect(res).toEqual({ status: 200, body: { attempted: 0 } });
    expect(ctx.provider.charge).not.toHaveBeenCalled();
    expect(ctx.inspect.invoicesFor(subId)).toEqual([]);
  });

  it('bills exactly at trial end: one provider call for 2999 with the new invoice id as idempotency key', async () => {
    ctx.clock.set(TRIAL_END);

    const res = await ctx.api.runBilling();

    expect(res).toEqual({ status: 200, body: { attempted: 1 } });
    const [invoice] = ctx.inspect.invoicesFor(subId);
    expect(ctx.provider.calls).toEqual([
      {
        amount: 2999,
        currency: 'USD',
        customerId: SEED.alice.customerId,
        paymentMethodId: SEED.alice.paymentMethodId,
        idempotencyKey: invoice.id,
      },
    ]);
  });

  it('success: invoice paid, payment recorded, trialing -> active', async () => {
    ctx.clock.set(TRIAL_END).advance({ days: 1 });

    await ctx.api.runBilling();

    expect(ctx.inspect.invoicesFor(subId)).toEqual([expect.objectContaining({ amount: 2999, currency: 'USD', status: 'paid' })]);
    expect(ctx.inspect.paymentsForSubscription(subId)).toEqual([
      expect.objectContaining({ providerChargeId: 'ch_mock_1', amount: 2999, status: 'succeeded' }),
    ]);
    expect(ctx.inspect.transitionsFor(subId).at(-1)).toMatchObject({
      fromStatus: 'trialing',
      toStatus: 'active',
      trigger: 'trial_end_billing',
      at: '2026-01-16T00:00:00.000Z',
    });
    expect((await ctx.api.get(subId)).body).toMatchObject({ status: 'active', latestInvoice: { amount: 2999, status: 'paid' } });
  });

  it('decline: invoice failed, failed payment with reason, trialing -> past_due', async () => {
    ctx.provider.willDecline('insufficient_funds');
    ctx.clock.set(TRIAL_END);

    await ctx.api.runBilling();

    expect(ctx.inspect.subscription(subId)?.status).toBe('past_due');
    expect(ctx.inspect.invoicesFor(subId).map((i) => i.status)).toEqual(['failed']);
    expect(ctx.inspect.paymentsForSubscription(subId)).toEqual([
      expect.objectContaining({ status: 'failed', failureReason: 'insufficient_funds' }),
    ]);
  });

  it('timeout: invoice stays pending, no payment, trialing -> past_due (A6)', async () => {
    ctx.provider.willTimeout();
    ctx.clock.set(TRIAL_END);

    await ctx.api.runBilling();

    expect(ctx.inspect.subscription(subId)?.status).toBe('past_due');
    expect(ctx.inspect.invoicesFor(subId).map((i) => i.status)).toEqual(['pending']);
    expect(ctx.inspect.paymentsForSubscription(subId)).toEqual([]);
  });

  it.each([
    ['success', (c: TestContext) => c.provider.willSucceed()],
    ['decline', (c: TestContext) => c.provider.willDecline()],
    ['timeout', (c: TestContext) => c.provider.willTimeout()],
  ])('a second run after a %s does not bill again (A5: no retries)', async (_name, script) => {
    script(ctx);
    ctx.clock.set(TRIAL_END);
    await ctx.api.runBilling();

    ctx.clock.advance({ days: 1 });
    const second = await ctx.api.runBilling();

    expect(second.body).toEqual({ attempted: 0 });
    expect(ctx.provider.calls).toHaveLength(1);
    expect(ctx.inspect.invoicesFor(subId)).toHaveLength(1);
  });

  it('two overlapping runs charge once', async () => {
    ctx.clock.set(TRIAL_END);

    const [a, b] = await Promise.all([ctx.api.runBilling(), ctx.api.runBilling()]);

    expect(a.body.attempted + b.body.attempted).toBe(1);
    expect(ctx.provider.calls).toHaveLength(1);
    expect(ctx.inspect.invoicesFor(subId)).toHaveLength(1);
  });
});

describe('billing run – selects only due trials', () => {
  it('skips trials not yet due, canceled trials and non-trial subscriptions', async () => {
    const ctx = createTestContext({ now: START });
    const due = await proTrial(ctx, SEED.alice);
    const canceled = await proTrial(ctx, SEED.bob);
    await ctx.api.cancel(canceled.id);
    const basic = await ctx.api.createOk(aSubscriptionRequest().forPlan('basic').build());
    ctx.clock.advance({ days: 1 });
    const notDue = await proTrial(ctx, SEED.bob);
    ctx.clock.set(TRIAL_END);
    const callsBefore = ctx.provider.calls.length;

    const res = await ctx.api.runBilling();

    expect(res.body).toEqual({ attempted: 1 });
    expect(ctx.provider.calls.slice(callsBefore).map((c) => c.idempotencyKey)).toEqual([ctx.inspect.invoicesFor(due.id)[0].id]);
    expect(ctx.inspect.subscription(canceled.id)?.status).toBe('canceled');
    expect(ctx.inspect.invoicesFor(canceled.id)).toEqual([]);
    expect(ctx.inspect.subscription(notDue.id)?.status).toBe('trialing');
    expect(ctx.inspect.invoicesFor(basic.id)).toHaveLength(1);
  });
});

describe('provider interaction across a lifecycle – one call per billing attempt', () => {
  it('counts calls end to end: rejected creation 0, basic 1, pro trial 0, billing run 1, re-run 0, webhook replays 0', async () => {
    const ctx = createTestContext({ now: START });

    await ctx.api.create(aSubscriptionRequest().forPlan('nope').build());
    expect(ctx.provider.calls).toHaveLength(0);

    const basic = await ctx.api.createOk(aSubscriptionRequest().forPlan('basic').build());
    expect(ctx.provider.calls).toHaveLength(1);

    const pro = await proTrial(ctx, SEED.bob);
    expect(ctx.provider.calls).toHaveLength(1);

    ctx.clock.set(TRIAL_END);
    await ctx.api.runBilling();
    await ctx.api.runBilling();
    expect(ctx.provider.calls).toHaveLength(2);

    const refund = aWebhook().refunded().forInvoice(basic.latestInvoice!.id).withChargeId('ch_mock_1').at(TRIAL_END).build();
    await ctx.webhooks.send(refund);
    await ctx.webhooks.send(refund);
    expect(ctx.provider.calls).toHaveLength(2);

    // Each call's amount equals its invoice amount, which equals the plan price.
    const invoices = [...ctx.inspect.invoicesFor(basic.id), ...ctx.inspect.invoicesFor(pro.id)];
    expect(ctx.provider.calls.map((c) => [c.idempotencyKey, c.amount])).toEqual(invoices.map((i) => [i.id, i.amount]));
    expect(invoices.map((i) => i.amount)).toEqual([999, 2999]);
  });
});
