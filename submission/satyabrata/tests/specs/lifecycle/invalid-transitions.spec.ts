import { describe, expect, it } from 'vitest';
import { aWebhook, useTestContext } from '../../support';

/**
 * Transitions NOT in the diagram must be impossible through every entry point. Each test also
 * proves the attempt had no side effect: state, invoices, provider calls, notifications.
 */
describe('Lifecycle — invalid transitions are impossible', () => {
  const world = useTestContext();

  it('canceled → active: a stray payment.succeeded cannot reactivate a canceled subscription', async () => {
    const ctx = world();
    const { sub } = await ctx.journeys.awaitingPaymentConfirmation(); // charge in flight…
    await ctx.api.cancelOk(sub.id); //                                  …customer cancels
    const before = ctx.db.snapshot();

    const event = aWebhook().paymentSucceeded().forInvoice(sub.latest_invoice!, sub.id).withEventId('evt_stray').build();
    const res = await ctx.webhooks.deliver(event);

    expect(res).toEqual({ status: 200, body: { status: 'ignored', reason: 'subscription_canceled' } });
    ctx.db.expectStatus(sub.id, 'canceled');
    ctx.db.expectWebhookEvent('evt_stray', { result: 'ignored', reason: 'subscription_canceled' });
    expect(ctx.db.snapshot().invoices).toEqual(before.invoices);
    await ctx.invariants.assertAll(sub.id);
  });

  it('canceled → canceled: a second cancel is rejected with 409', async () => {
    const ctx = world();
    const { sub } = await ctx.journeys.canceled();
    const before = ctx.db.snapshot();

    expect((await ctx.api.cancel(sub.id)).status).toBe(409);
    ctx.db.expectUnchangedSince(before);
  });

  it('past_due → canceled via API is rejected (only retry exhaustion may cancel a past_due subscription)', async () => {
    const ctx = world();
    const { sub } = await ctx.journeys.pastDue();
    const before = ctx.db.snapshot();

    const res = await ctx.api.cancel(sub.id);

    expect(res).toEqual({ status: 409, body: { error: 'invalid_transition', from: 'past_due', event: 'CANCEL_REQUESTED' } });
    ctx.db.expectUnchangedSince(before);
  });

  it('active → past_due: payment.failed for an invoice that is already paid is ignored', async () => {
    const ctx = world();
    const { sub } = await ctx.journeys.active();

    const res = await ctx.webhooks.deliver(aWebhook().paymentFailed().forInvoice(sub.latest_invoice!, sub.id).build());

    expect(res).toEqual({ status: 200, body: { status: 'ignored', reason: 'invoice_already_paid' } });
    ctx.db.expectStatus(sub.id, 'active');
    ctx.db.expectNotifications(sub.id, ['subscription_activated']);
    await ctx.invariants.assertAll(sub.id);
  });

  it("trialing → active: a webhook carrying another subscription's invoice cannot activate this one", async () => {
    const ctx = world();
    const victim = (await ctx.journeys.trialing()).sub;
    const other = (await ctx.journeys.active()).sub;

    const res = await ctx.webhooks.deliver(
      aWebhook().paymentSucceeded().forInvoice(other.latest_invoice!, other.id).withSubscriptionId(victim.id).build(),
    );

    expect(res).toEqual({ status: 200, body: { status: 'ignored', reason: 'invoice_subscription_mismatch' } });
    ctx.db.expectStatus(victim.id, 'trialing');
    await ctx.invariants.assertAll(victim.id);
    await ctx.invariants.assertAll(other.id);
  });

  it('canceled → anything: the scheduler never bills or retries a canceled subscription', async () => {
    const ctx = world();
    const { sub } = await ctx.journeys.canceled();
    const callsBefore = ctx.provider.calls.length;

    for (let i = 0; i < 4; i++) {
      ctx.clock.advanceDays(30);
      await ctx.runScheduler();
    }

    ctx.providerCalls.expectCallCount(callsBefore);
    ctx.db.expectStatusPath(sub.id, ['trialing', 'active', 'canceled']);
    await ctx.invariants.assertAll(sub.id);
  });
});
