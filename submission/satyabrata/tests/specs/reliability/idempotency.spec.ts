import { describe, expect, it } from 'vitest';
import { aWebhook, useTestContext } from '../../support';

/** Mandatory: duplicate delivery of the same event_id has exactly-once effects. */
describe('Webhook idempotency — duplicate delivery', () => {
  const world = useTestContext();

  it.each([2, 5])('payment.succeeded delivered %i times → one transition, one paid invoice, one notification, no extra charge', async (times) => {
    const ctx = world();
    const { sub } = await ctx.journeys.awaitingPaymentConfirmation();
    const callsBefore = ctx.provider.calls.length;
    const event = aWebhook().paymentSucceeded().forInvoice(sub.latest_invoice!, sub.id).withEventId('evt_dup').build();

    const responses = await ctx.webhooks.deliverTimes(event, times);

    expect(responses.map((r) => r.body)).toEqual([
      { status: 'processed' },
      ...Array(times - 1).fill({ status: 'duplicate' }),
    ]);
    ctx.db.expectStatusPath(sub.id, ['trialing', 'active']);
    ctx.db.expectInvoiceStatuses(sub.id, ['paid']);
    ctx.db.expectAttemptOutcomes(sub.id, ['succeeded']);
    ctx.db.expectNotifications(sub.id, ['subscription_activated']);
    ctx.db.expectWebhookEvent('evt_dup', { result: 'processed', received_count: times });
    ctx.providerCalls.expectCallCount(callsBefore);
    await ctx.invariants.assertAll(sub.id);
  });

  it('payment.failed delivered twice → past_due once, one failure notification, retry schedule not pushed back', async () => {
    const ctx = world();
    const { sub } = await ctx.journeys.awaitingPaymentConfirmation('timeout');
    const event = aWebhook().paymentFailed().forInvoice(sub.latest_invoice!, sub.id).withEventId('evt_fail').build();

    await ctx.webhooks.deliver(event);
    const afterFirst = ctx.repos.subscriptions.getById(sub.id);
    ctx.clock.advanceDays(1);
    await ctx.webhooks.deliver(event);

    expect(ctx.repos.subscriptions.getById(sub.id)).toEqual(afterFirst);
    ctx.db.expectNotifications(sub.id, ['payment_failed']);
    await ctx.invariants.assertAll(sub.id);
  });

  it('a duplicate changes NOTHING except the redelivery counter', async () => {
    const ctx = world();
    const { sub } = await ctx.journeys.awaitingPaymentConfirmation();
    const event = aWebhook().paymentSucceeded().forInvoice(sub.latest_invoice!, sub.id).withEventId('evt_x').build();
    await ctx.webhooks.deliver(event);
    const before = ctx.db.snapshot();

    ctx.clock.advanceDays(1);
    await ctx.webhooks.deliver(event);

    const after = ctx.db.snapshot();
    expect({ ...after, webhook_events: [] }).toEqual({ ...before, webhook_events: [] });
    expect(after.webhook_events).toMatchObject([{ event_id: 'evt_x', received_count: 2, last_received_at: '2026-01-02T00:00:00.000Z' }]);
  });

  it('second line of defence: the same outcome under a NEW event_id is ignored by state, not re-applied', async () => {
    const ctx = world();
    const { sub } = await ctx.journeys.awaitingPaymentConfirmation();
    const builder = () => aWebhook().paymentSucceeded().forInvoice(sub.latest_invoice!, sub.id);

    await ctx.webhooks.deliver(builder().withEventId('evt_first').build());
    const res = await ctx.webhooks.deliver(builder().withEventId('evt_resent_with_new_id').build());

    expect(res.body).toEqual({ status: 'ignored', reason: 'invoice_already_paid' });
    ctx.db.expectNotifications(sub.id, ['subscription_activated']);
    await ctx.invariants.assertAll(sub.id);
  });

  it('a webhook confirming a charge the service already settled synchronously is a no-op', async () => {
    const ctx = world();
    const { sub } = await ctx.journeys.active(); // provider replied "succeeded" synchronously
    const before = ctx.db.snapshot();

    const res = await ctx.webhooks.deliver(aWebhook().paymentSucceeded().forInvoice(sub.latest_invoice!, sub.id).withEventId('evt_confirm').build());

    expect(res.body).toEqual({ status: 'ignored', reason: 'invoice_already_paid' });
    expect({ ...ctx.db.snapshot(), webhook_events: [] }).toEqual({ ...before, webhook_events: [] });
  });
});
