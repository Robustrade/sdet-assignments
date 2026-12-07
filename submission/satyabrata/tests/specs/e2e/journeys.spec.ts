import { describe, expect, it } from 'vitest';
import { aSubscriptionRequest, aWebhook, useTestContext } from '../../support';

/**
 * Full customer journeys across API → service → DB → provider → webhook → DB, with every
 * invariant checked after every step.
 */
describe('End-to-end journeys', () => {
  const world = useTestContext();

  it('happy path: basic trial → activation → two renewals → refund of the last one → cancel → nothing after', async () => {
    const ctx = world();
    const customer = ctx.seedCustomer();
    const step = (id: string) => ctx.invariants.assertAll(id);

    const sub = await ctx.api.createOk(aSubscriptionRequest().for(customer).onPlan('basic').build());
    await step(sub.id);

    ctx.clock.set(sub.trial_end);
    await ctx.runScheduler();
    await step(sub.id);

    for (let i = 0; i < 2; i++) {
      ctx.clock.set(ctx.repos.subscriptions.getById(sub.id).current_period_end);
      await ctx.runScheduler();
      await step(sub.id);
    }

    const latest = (await ctx.api.getOk(sub.id)).latest_invoice!;
    await ctx.webhooks.deliver(aWebhook().refunded().forInvoice(latest, sub.id).build());
    await step(sub.id);

    await ctx.api.cancelOk(sub.id);
    await step(sub.id);

    ctx.clock.advanceDays(90);
    await ctx.runScheduler();
    await step(sub.id);

    ctx.db.expectStatusPath(sub.id, ['trialing', 'active', 'canceled']);
    ctx.db.expectInvoiceStatuses(sub.id, ['paid', 'paid', 'refunded']);
    ctx.providerCalls.expectCallCount(3);
    ctx.providerCalls.expectCapturedCharges(sub.id, 3);
  });

  it('dunning path: renewal declined → provider redelivers the failure webhook → retry times out → webhook confirms success → active', async () => {
    const ctx = world();
    const { sub } = await ctx.journeys.active();
    const step = () => ctx.invariants.assertAll(sub.id);

    // Renewal outcome unknown, then the provider reports failure — twice (redelivery).
    ctx.provider.respondWith('timeout');
    ctx.clock.set(sub.current_period_end);
    await ctx.runScheduler();
    await step();
    const renewal = (await ctx.api.getOk(sub.id)).latest_invoice!;
    const failed = aWebhook().paymentFailed().forInvoice(renewal, sub.id).withEventId('evt_renewal_failed').build();
    await ctx.webhooks.deliverTimes(failed, 2);
    ctx.db.expectStatus(sub.id, 'past_due');
    await step();

    // Retry: provider takes the money but the response is lost.
    ctx.provider.respondWith('timeout_but_charged');
    await ctx.journeys.nextRetry();
    ctx.db.expectStatus(sub.id, 'past_due');
    await step();

    // Provider confirms by webhook; a stale duplicate of the earlier failure arrives afterwards.
    await ctx.webhooks.deliver(aWebhook().paymentSucceeded().forInvoice(renewal, sub.id).withEventId('evt_retry_ok').build());
    await ctx.webhooks.deliver(failed);
    await step();

    expect(await ctx.api.getOk(sub.id)).toMatchObject({ status: 'active', latest_invoice: { id: renewal.id, status: 'paid' } });
    ctx.db.expectStatusPath(sub.id, ['trialing', 'active', 'past_due', 'active']);
    ctx.db.expectNotifications(sub.id, ['subscription_activated', 'payment_failed', 'subscription_activated']);
    ctx.providerCalls.expectCapturedCharges(sub.id, 2); // initial + renewal, each exactly once
  });

  it('failure path: pro signup declined → 3 failed retries → canceled → stray success webhook → still canceled', async () => {
    const ctx = world();
    const { sub } = await ctx.journeys.pastDue();
    ctx.provider.byDefault('decline');

    for (let i = 0; i < 3; i++) {
      await ctx.journeys.nextRetry();
      await ctx.invariants.assertAll(sub.id);
    }
    const stray = await ctx.webhooks.deliver(aWebhook().paymentSucceeded().forInvoice(sub.latest_invoice!, sub.id).build());

    expect(stray.body).toMatchObject({ status: 'ignored' });
    ctx.db.expectStatusPath(sub.id, ['trialing', 'past_due', 'canceled']);
    ctx.providerCalls.expectCapturedCharges(sub.id, 0);
    await ctx.invariants.assertAll(sub.id);
  });
});
